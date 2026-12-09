import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  ViewEncapsulation,
} from "@angular/core";
import type { PDFDocumentLoadingTask, PDFPageProxy, RenderTask } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");

/**
 * pdf.js's prebuilt modules, worker and font/cmap data, copied to /assets/vendor/pdfjs by angular.json.
 * Like Mermaid, they stay out of the app bundle so the service worker does not prefetch ~2 MB for
 * every install; under /assets/ they are cached on first use. Only browsers without a built-in PDF
 * viewer (Android Chrome) load them at all.
 *
 * The scripts are pdf.js's legacy build: the modern one calls brand-new APIs such as
 * Map.prototype.getOrInsertComputed and Math.sumPrecise without fallbacks, so it throws in Safari and
 * Android Chrome releases that predate them. The legacy build polyfills them.
 */
const PDFJS_BASE = "assets/vendor/pdfjs/";
/** Page gutter inside the scroller, in CSS pixels; matches the padding in the styles below. */
const PAGE_GUTTER_PX = 12;
/** Cap on one page's backing store (4 bytes a pixel) so zoomed pages stay within phone memory. */
const MAX_CANVAS_PIXELS = 8_000_000;
/** Pages this far outside the scroller are rendered ahead and kept; further ones are freed. */
const RENDER_MARGIN = "150% 0px";

let pdfjsModule: Promise<PdfJs> | null = null;

function vendorUrl(path: string): string {
  return new URL(PDFJS_BASE + path, document.baseURI).href;
}

function loadPdfJs(): Promise<PdfJs> {
  pdfjsModule ??= (import(/* @vite-ignore */ vendorUrl("pdf.min.mjs")) as Promise<PdfJs>)
    .then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = vendorUrl("pdf.worker.min.mjs");
      return pdfjs;
    })
    .catch((error: unknown) => {
      // Offline before the first use: forget the failure so the next preview tries again.
      pdfjsModule = null;
      throw error;
    });
  return pdfjsModule;
}

type PageSlot = {
  page: PDFPageProxy;
  box: HTMLDivElement;
  canvas: HTMLCanvasElement;
  /** CSS scale the page is laid out at; a canvas rendered at another scale is stale. */
  cssScale: number;
  renderedScale: number | null;
  task: RenderTask | null;
  visible: boolean;
};

type PinchState = {
  startDistance: number;
  startZoom: number;
  zoom: number;
  /** Pinch midpoint relative to the scroller viewport, and in unscaled content coordinates. */
  viewportX: number;
  viewportY: number;
  contentX: number;
  contentY: number;
};

/**
 * Draws a PDF onto canvases with pdf.js, for browsers whose framed PDF would only show a broken-file
 * icon. Pages render as they near the viewport and are freed when far away, so long documents do
 * not hold every page's bitmap at once.
 */
@Component({
  selector: "k-pdf-canvas-viewer",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The page boxes are created imperatively, so emulated encapsulation would never reach them; the
  // selectors below are prefixed with the component tag instead.
  encapsulation: ViewEncapsulation.None,
  host: {
    role: "document",
    tabindex: "0",
    "[attr.aria-label]": "label()",
    "[attr.aria-busy]": "loading()",
  },
  template: `
    @if (loading()) {
    <span class="pdf-status" i18n>Loading preview…</span>
    }
  `,
  styles: `
    k-pdf-canvas-viewer {
      position: relative;
      display: block;
      overflow: auto;
      overscroll-behavior: contain;
      /* Two-finger pinches are handled here; the app's viewport disables page zoom. */
      touch-action: pan-x pan-y;
      outline: none;
    }

    k-pdf-canvas-viewer .pdf-pages {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: ${PAGE_GUTTER_PX}px;
      width: max-content;
      min-width: 100%;
      padding: ${PAGE_GUTTER_PX}px;
      box-sizing: border-box;
      transform-origin: 0 0;
    }

    k-pdf-canvas-viewer .pdf-page {
      flex: none;
      background: #fff;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
    }

    k-pdf-canvas-viewer .pdf-page canvas {
      display: block;
      width: 100%;
      height: 100%;
    }

    k-pdf-canvas-viewer .pdf-status {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      color: rgba(255, 255, 255, 0.58);
      font-size: var(--text-md);
    }
  `,
})
export class PdfCanvasViewerComponent {
  readonly data = input.required<Blob>();
  readonly zoom = input(1);
  readonly minZoom = input(0.5);
  readonly maxZoom = input(4);
  readonly label = input<string>();
  /** The document could not be loaded or parsed (offline, corrupt, password-protected). */
  readonly failed = output<void>();
  /** A pinch settled on this zoom; the host owns the zoom level and feeds it back in. */
  readonly zoomChange = output<number>();

  readonly loading = signal(true);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly pages = document.createElement("div");
  private slots: PageSlot[] = [];
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private generation = 0;
  private readonly visibility = new IntersectionObserver((entries) => this.onVisibility(entries), {
    root: this.host,
    rootMargin: RENDER_MARGIN,
  });
  private readonly resize = new ResizeObserver(() => this.scheduleLayout());
  private layoutFrame: number | null = null;
  private lastWidth = 0;
  private pinch: PinchState | null = null;
  /** Content point to keep under the pinch midpoint once the committed zoom is laid out. */
  private pendingAnchor: PinchState | null = null;

  constructor() {
    effect(() => {
      const blob = this.data();
      untracked(() => void this.open(blob));
    });
    effect(() => {
      this.zoom();
      untracked(() => this.layoutAll());
    });
    this.pages.className = "pdf-pages";
    this.host.prepend(this.pages);
    this.resize.observe(this.host);
    this.host.addEventListener("touchstart", this.onTouchStart, { passive: true });
    this.host.addEventListener("touchmove", this.onTouchMove, { passive: false });
    this.host.addEventListener("touchend", this.onTouchEnd);
    this.host.addEventListener("touchcancel", this.onTouchEnd);
    // A click inside the document must not reach the lightbox backdrop, which closes it.
    this.host.addEventListener("click", (event) => event.stopPropagation());
    inject(DestroyRef).onDestroy(() => {
      this.generation++;
      this.visibility.disconnect();
      this.resize.disconnect();
      if (this.layoutFrame !== null) cancelAnimationFrame(this.layoutFrame);
      this.closeDocument();
      this.host.removeEventListener("touchstart", this.onTouchStart);
      this.host.removeEventListener("touchmove", this.onTouchMove);
      this.host.removeEventListener("touchend", this.onTouchEnd);
      this.host.removeEventListener("touchcancel", this.onTouchEnd);
    });
  }

  private async open(blob: Blob): Promise<void> {
    const generation = ++this.generation;
    this.closeDocument();
    this.loading.set(true);
    try {
      const [pdfjs, bytes] = await Promise.all([loadPdfJs(), blob.arrayBuffer()]);
      if (generation !== this.generation) return;
      const task = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        cMapUrl: vendorUrl("cmaps/"),
        standardFontDataUrl: vendorUrl("standard_fonts/"),
        wasmUrl: vendorUrl("wasm/"),
        iccUrl: vendorUrl("iccs/"),
      });
      this.loadingTask = task;
      const doc = await task.promise;
      // Pages are appended as they resolve so the first one draws before a long document is read.
      for (let number = 1; number <= doc.numPages; number++) {
        const page = await doc.getPage(number);
        if (generation !== this.generation) return;
        this.addPage(page);
        if (number === 1) this.loading.set(false);
      }
    } catch {
      if (generation !== this.generation) return;
      this.closeDocument();
      this.failed.emit();
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  private addPage(page: PDFPageProxy): void {
    const box = document.createElement("div");
    box.className = "pdf-page";
    const canvas = document.createElement("canvas");
    box.append(canvas);
    const slot: PageSlot = { page, box, canvas, cssScale: 0, renderedScale: null, task: null, visible: false };
    this.slots.push(slot);
    this.pages.append(box);
    this.layout(slot);
    this.visibility.observe(box);
  }

  private closeDocument(): void {
    for (const slot of this.slots) {
      slot.task?.cancel();
      this.visibility.unobserve(slot.box);
    }
    this.slots = [];
    this.pages.replaceChildren();
    void this.loadingTask?.destroy();
    this.loadingTask = null;
  }

  private fitWidth(): number {
    return Math.max(1, this.host.clientWidth - 2 * PAGE_GUTTER_PX);
  }

  private layout(slot: PageSlot): void {
    const base = slot.page.getViewport({ scale: 1 });
    slot.cssScale = (this.fitWidth() / base.width) * this.zoom();
    slot.box.style.width = `${Math.floor(base.width * slot.cssScale)}px`;
    slot.box.style.height = `${Math.floor(base.height * slot.cssScale)}px`;
    if (slot.visible && slot.renderedScale !== slot.cssScale) this.render(slot);
  }

  private scheduleLayout(): void {
    // Only width changes refit the pages; height changes (mobile URL bar) do not.
    if (this.host.clientWidth === this.lastWidth || this.layoutFrame !== null) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = null;
      this.layoutAll();
    });
  }

  private layoutAll(): void {
    this.lastWidth = this.host.clientWidth;
    if (this.slots.length === 0) return;
    const anchor = this.pendingAnchor;
    this.pendingAnchor = null;
    // Keep the point under the pinch midpoint (or the viewport centre) in place across the refit.
    const before = this.pages.getBoundingClientRect();
    const centreX = anchor ? anchor.contentX : this.host.scrollLeft + this.host.clientWidth / 2;
    const centreY = anchor ? anchor.contentY : this.host.scrollTop + this.host.clientHeight / 2;
    const ratioX = centreX / Math.max(1, before.width);
    const ratioY = centreY / Math.max(1, before.height);
    for (const slot of this.slots) this.layout(slot);
    this.pages.style.transform = "";
    const after = this.pages.getBoundingClientRect();
    this.host.scrollLeft = ratioX * after.width - (anchor ? anchor.viewportX : this.host.clientWidth / 2);
    this.host.scrollTop = ratioY * after.height - (anchor ? anchor.viewportY : this.host.clientHeight / 2);
  }

  private onVisibility(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const slot = this.slots.find((candidate) => candidate.box === entry.target);
      if (!slot) continue;
      slot.visible = entry.isIntersecting;
      if (slot.visible && slot.renderedScale !== slot.cssScale) this.render(slot);
      else if (!slot.visible) this.release(slot);
    }
  }

  private render(slot: PageSlot): void {
    slot.task?.cancel();
    const outputScale = Math.min(window.devicePixelRatio || 1, 2);
    let viewport = slot.page.getViewport({ scale: slot.cssScale * outputScale });
    const pixels = viewport.width * viewport.height;
    if (pixels > MAX_CANVAS_PIXELS) {
      viewport = slot.page.getViewport({ scale: slot.cssScale * outputScale * Math.sqrt(MAX_CANVAS_PIXELS / pixels) });
    }
    // Draw into a fresh canvas and swap it in when done, so a re-render after zooming keeps showing
    // the old bitmap instead of a blank page.
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const scale = slot.cssScale;
    const task = slot.page.render({ canvas, viewport });
    slot.task = task;
    task.promise.then(() => {
      if (slot.task !== task) return;
      slot.task = null;
      slot.canvas.replaceWith(canvas);
      slot.canvas = canvas;
      slot.renderedScale = scale;
    }, () => {
      // Cancelled by a newer render or by scrolling away; anything else leaves the page blank.
      if (slot.task === task) slot.task = null;
    });
  }

  private release(slot: PageSlot): void {
    slot.task?.cancel();
    slot.task = null;
    if (slot.renderedScale === null) return;
    // Shrinking the backing store frees its memory; the box keeps the page's size for scrolling.
    slot.canvas.width = 0;
    slot.canvas.height = 0;
    slot.renderedScale = null;
  }

  private readonly onTouchStart = (event: TouchEvent): void => {
    if (event.touches.length !== 2) return;
    const [a, b] = [event.touches[0]!, event.touches[1]!];
    const rect = this.host.getBoundingClientRect();
    const viewportX = (a.clientX + b.clientX) / 2 - rect.left;
    const viewportY = (a.clientY + b.clientY) / 2 - rect.top;
    this.pinch = {
      startDistance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
      startZoom: this.zoom(),
      zoom: this.zoom(),
      viewportX,
      viewportY,
      contentX: this.host.scrollLeft + viewportX,
      contentY: this.host.scrollTop + viewportY,
    };
  };

  private readonly onTouchMove = (event: TouchEvent): void => {
    const pinch = this.pinch;
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    const [a, b] = [event.touches[0]!, event.touches[1]!];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    pinch.zoom = Math.min(this.maxZoom(), Math.max(this.minZoom(), pinch.startZoom * (distance / pinch.startDistance)));
    // Scale the drawn pages live; the pages re-render sharply once the pinch ends.
    const ratio = pinch.zoom / pinch.startZoom;
    const pages = this.pages;
    pages.style.transformOrigin = `${pinch.contentX}px ${pinch.contentY}px`;
    pages.style.transform = `scale(${ratio})`;
  };

  private readonly onTouchEnd = (event: TouchEvent): void => {
    const pinch = this.pinch;
    if (!pinch || event.touches.length >= 2) return;
    this.pinch = null;
    if (pinch.zoom === pinch.startZoom) {
      this.pages.style.transform = "";
      return;
    }
    this.pendingAnchor = pinch;
    this.zoomChange.emit(pinch.zoom);
  };
}

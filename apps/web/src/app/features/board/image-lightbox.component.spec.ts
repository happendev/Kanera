import { DIALOG_DATA, DialogRef } from "@angular/cdk/dialog";
import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageLightboxComponent } from "./image-lightbox.component";

describe("ImageLightboxComponent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("fetches and renders Markdown attachments as sanitized rich content", async () => {
    const markdownUrl = "https://api.test/api/media/client-1/cards/card-1/plan.md?t=token&e=9999999999999";
    const markdown = "# Agent plan\n\n- Inspect inputs\n- Ship output\n\n<script>alert('no')</script>";
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({
      ok: true,
      blob: () => Promise.resolve({
        size: markdown.length,
        text: () => Promise.resolve(markdown),
      }),
    })));

    TestBed.configureTestingModule({
      imports: [ImageLightboxComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: DIALOG_DATA,
          useValue: {
            src: markdownUrl,
            fileName: "plan.md",
            mediaType: "markdown",
            mimeType: "text/markdown",
          },
        },
        { provide: DialogRef, useValue: { close: vi.fn() } },
      ],
    });

    const fixture = TestBed.createComponent(ImageLightboxComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelector(".lb-markdown h1")?.textContent).toBe("Agent plan");
    });

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll(".lb-markdown li")).toHaveLength(2);
    expect(host.querySelector(".lb-markdown script")).toBeNull();
    expect(fetch).toHaveBeenCalledWith(markdownUrl, { signal: expect.any(AbortSignal) });
  });

  it("renders plain text attachments verbatim without Markdown formatting", async () => {
    const text = "# not a heading\n<b>raw</b>";
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({
      ok: true,
      blob: () => Promise.resolve({ size: text.length, text: () => Promise.resolve(text) }),
    })));

    TestBed.configureTestingModule({
      imports: [ImageLightboxComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: DIALOG_DATA,
          useValue: { src: "https://api.test/notes.txt", fileName: "notes.txt", mediaType: "text", mimeType: "text/plain" },
        },
        { provide: DialogRef, useValue: { close: vi.fn() } },
      ],
    });

    const fixture = TestBed.createComponent(ImageLightboxComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.querySelector(".lb-text-body")?.textContent).toBe(text);
    });
    expect(host.querySelector(".lb-text h1, .lb-text b")).toBeNull();
  });

  it("loads a PDF reached through gallery navigation and aborts it when navigating away", async () => {
    let resolvePdf!: (response: Response) => void;
    let resolvePdfBlob!: (blob: Blob) => void;
    const pdfBlob = new Blob(["pdf"], { type: "application/pdf" });
    const pdfBlobPromise = new Promise<Blob>((resolve) => {
      resolvePdfBlob = resolve;
    });
    const readPdfBlob = vi.fn(() => pdfBlobPromise);
    const fetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(() => new Promise<Response>((resolve) => {
      resolvePdf = resolve;
    }));
    vi.stubGlobal("fetch", fetch);
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("about:blank");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    TestBed.configureTestingModule({
      imports: [ImageLightboxComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: DIALOG_DATA,
          useValue: {
            src: "https://example.com/image.png",
            images: [
              { src: "https://example.com/image.png", fileName: "image.png", mediaType: "image" },
              { src: "https://example.com/brief.pdf", fileName: "brief.pdf", mediaType: "pdf" },
            ],
          },
        },
        { provide: DialogRef, useValue: { close: vi.fn() } },
      ],
    });

    const fixture = TestBed.createComponent(ImageLightboxComponent);
    await fixture.whenStable();
    expect(fetch).not.toHaveBeenCalled();

    fixture.componentInstance.showNext();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const signal = fetch.mock.calls[0]![1]!.signal!;
    expect(signal.aborted).toBe(false);

    resolvePdf({ ok: true, blob: readPdfBlob } as unknown as Response);
    await vi.waitFor(() => expect(readPdfBlob).toHaveBeenCalledTimes(1));

    fixture.componentInstance.showPrevious();
    await fixture.whenStable();
    expect(signal.aborted).toBe(true);

    // Finish the response body after cancellation so the stale async load runs its guard before
    // this test restores the URL mocks. Compare against the call count at the abort boundary: URL
    // is a shared browser global, so a full release run can include calls from another fixture.
    const objectUrlCallsAtAbort = createObjectUrl.mock.calls.length;
    resolvePdfBlob(pdfBlob);
    await pdfBlobPromise;
    await Promise.resolve();
    expect(fixture.componentInstance.pdfSrc()).toBeNull();
    expect(createObjectUrl).toHaveBeenCalledTimes(objectUrlCallsAtAbort);
  });
});

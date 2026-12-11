import { Injectable, signal } from "@angular/core";
import { APP_DOM_EVENTS } from "../../core/browser/browser-contracts";

/** What a finger released over the phone drop bar means: a list to move the card to, or Cancel. */
export type DropBarTarget = { kind: "lane"; id: string } | { kind: "cancel" };

/**
 * The phone drop bar (`k-board-lane-strip`) while it is on screen. Pointer hit-testing stays with the
 * bar, which owns its own geometry; the drag owners only ask it questions.
 */
interface DropBarHandle {
  /** Whether the point lies over the bar. Edge scrolling stands down there (see `isOverDropBar`). */
  contains(point: { x: number; y: number }): boolean;
  targetAt(point: { x: number; y: number }): DropBarTarget | null;
}

interface CardDragStartOptions {
  /** The drag began from a touch. Only finger drags get the phone drop bar. */
  touch?: boolean;
  /** The dragged card, named in the drop bar ("Moving DEV-6"). Null for a separator drag. */
  card?: { id: string; label: string } | null;
  /** Ends the drag and puts the card back where it was: the drop bar's Cancel. */
  cancel?: () => void;
}

@Injectable({ providedIn: "root" })
export class CardDragCoordinator {
  readonly active = signal(false);
  readonly sourceListId = signal<string | null>(null);
  readonly targetListId = signal<string | null>(null);
  readonly pointer = signal<{ x: number; y: number } | null>(null);
  readonly touch = signal(false);
  readonly card = signal<{ id: string; label: string } | null>(null);
  private cancelHandler: (() => void) | null = null;
  private dropBar: DropBarHandle | null = null;
  private cursorTarget: { element: HTMLElement; value: string; priority: string } | null = null;
  private readonly onPointerOver = (event: PointerEvent) => {
    const target = event.composedPath().find((node): node is HTMLElement => node instanceof HTMLElement);
    if (target) this.setCursorTarget(target);
  };

  start(sourceListId: string, sourceElement?: HTMLElement, options: CardDragStartOptions = {}): void {
    this.sourceListId.set(sourceListId);
    this.targetListId.set(null);
    this.pointer.set(null);
    this.touch.set(options.touch ?? false);
    this.card.set(options.card ?? null);
    this.cancelHandler = options.cancel ?? null;
    this.active.set(true);
    // The preview ignores pointer events. Change only the hit element's cursor rather than
    // invalidating every descendant with `body.is-card-dragging *` on large boards. Pointerover
    // follows native hit testing, so this adds no layout reads or overlay that can block CDK.
    if (sourceElement) this.setCursorTarget(sourceElement);
    document.addEventListener("pointerover", this.onPointerOver, { capture: true, passive: true });
    document.body.classList.add("is-card-dragging");
    // The board still owns page-level edge-scroll setup. Keep one compatibility event for that
    // surface while list/directive fanout moves onto route-independent signals.
    document.dispatchEvent(new CustomEvent<boolean>(APP_DOM_EVENTS.CARD_DRAG_STATE, { detail: true }));
  }

  move(pointer: { x: number; y: number }): void {
    this.pointer.set(pointer);
  }

  target(listId: string | null): void {
    this.targetListId.set(listId);
  }

  /** The drop bar's Cancel, tapped with a second finger while the first still holds the card. */
  requestCancel(): void {
    this.cancelHandler?.();
  }

  attachDropBar(handle: DropBarHandle | null): void {
    this.dropBar = handle;
  }

  /**
   * True while the pointer sits over the phone drop bar. Its pills reach the screen's side edges
   * and the bar covers the top one, so without this, lining a card up with an edge pill would also
   * scroll the board sideways (or the list upwards) under it.
   */
  isOverDropBar(point: { x: number; y: number } | null): boolean {
    return !!point && !!this.dropBar && this.dropBar.contains(point);
  }

  dropBarTargetAt(point: { x: number; y: number } | null): DropBarTarget | null {
    return point && this.dropBar ? this.dropBar.targetAt(point) : null;
  }

  end(): void {
    if (!this.active()) return;
    this.active.set(false);
    this.sourceListId.set(null);
    this.targetListId.set(null);
    this.pointer.set(null);
    this.touch.set(false);
    this.card.set(null);
    this.cancelHandler = null;
    document.removeEventListener("pointerover", this.onPointerOver, true);
    this.restoreCursorTarget();
    document.body.classList.remove("is-card-dragging");
    document.dispatchEvent(new CustomEvent<boolean>(APP_DOM_EVENTS.CARD_DRAG_STATE, { detail: false }));
  }

  private setCursorTarget(element: HTMLElement): void {
    if (this.cursorTarget?.element === element) return;
    this.restoreCursorTarget();
    this.cursorTarget = { element, value: element.style.getPropertyValue("cursor"), priority: element.style.getPropertyPriority("cursor") };
    element.style.setProperty("cursor", "grabbing", "important");
  }

  private restoreCursorTarget(): void {
    const target = this.cursorTarget;
    if (!target) return;
    if (target.value) target.element.style.setProperty("cursor", target.value, target.priority);
    else target.element.style.removeProperty("cursor");
    this.cursorTarget = null;
  }
}

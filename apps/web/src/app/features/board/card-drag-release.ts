import type { CdkDrag } from "@angular/cdk/drag-drop";

/**
 * Cancelling or redirecting a CDK drag. CDK has no public cancel, so these reach into DragRef's
 * private fields; they are shared by `k-list` and `k-board-group-column` so that knowledge sits in
 * one place.
 */

type DropContainerRef = {
  enter(item: unknown, pointerX: number, pointerY: number, index?: number): void;
  exit(item: unknown): void;
};

/**
 * Moves the live placeholder back to the slot the drag started from, so the release that follows
 * drops the item where it was: `dropped` then fires on the source list with the original index.
 */
export function restoreDragToOrigin(drag: CdkDrag, pointer: { x: number; y: number }): void {
  const dragRef = drag._dragRef as unknown as {
    _dropContainer?: DropContainerRef;
    _initialContainer?: DropContainerRef;
    _initialIndex?: number;
  };
  if (!dragRef._initialContainer || dragRef._initialIndex === undefined) return;
  if (dragRef._dropContainer && dragRef._dropContainer !== dragRef._initialContainer) {
    dragRef._dropContainer.exit(drag._dragRef);
  }
  dragRef._dropContainer = dragRef._initialContainer;
  dragRef._initialContainer.enter(drag._dragRef, pointer.x, pointer.y, dragRef._initialIndex);
}

/**
 * Ends a drag that is still under the pointer, putting the item back. `reset()` only snaps the
 * transform back; CDK's pointer-up path is what cleans up the preview and placeholder. The caller
 * must already have marked the drag as cancelled so its drop handler ignores the drop that follows.
 */
export function cancelDragInFlight(drag: CdkDrag, pointer: { x: number; y: number }): void {
  restoreDragToOrigin(drag, pointer);
  const dragRef = drag._dragRef as unknown as { _pointerUp(event: MouseEvent): void };
  dragRef._pointerUp(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: pointer.x, clientY: pointer.y }));
}

/**
 * A card dropped on the phone drop bar goes to another list, so the preview must not fly back to
 * the slot it left. Called from `cdkDragReleased`, which CDK emits before it reads the preview's
 * transition duration; with none, CDK skips the settle animation and cleans up at once.
 * The class is styled in list.component.scss and board-group-column.component.scss.
 */
export function dismissDragPreview(): void {
  document.querySelector<HTMLElement>(".cdk-drag-preview")?.classList.add("is-dropped-elsewhere");
}

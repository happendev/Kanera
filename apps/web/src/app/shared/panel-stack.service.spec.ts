import { beforeEach, describe, expect, it, vi } from "vitest";
import { PanelStackService, type PanelDismissReason } from "./panel-stack.service";

/**
 * Pure arbitration logic, so these run without a TestBed: detached elements plus fake events with a
 * `composedPath()` stub, which is the only thing the service reads off an event.
 */
function pointerIn(target: Node): Event {
  const path: EventTarget[] = [];
  for (let node: Node | null = target; node; node = node.parentNode) path.push(node);
  return {
    type: "click",
    target,
    composedPath: () => path,
    stopPropagation: vi.fn(),
  } as unknown as Event;
}

function escapeKey(): Event & { stopPropagation: ReturnType<typeof vi.fn> } {
  return {
    type: "keydown",
    key: "Escape",
    stopPropagation: vi.fn(),
  } as unknown as Event & { stopPropagation: ReturnType<typeof vi.fn> };
}

describe("PanelStackService", () => {
  let stack: PanelStackService;

  beforeEach(() => {
    stack = new PanelStackService();
  });

  function layer(
    options: {
      hostEl?: HTMLElement | null;
      canDismiss?: (reason: PanelDismissReason) => boolean;
    } = {},
  ) {
    const hostEl = options.hostEl ?? document.createElement("div");
    const dismiss = vi.fn();
    const unregister = stack.register({
      ...options,
      hostEl: options.hostEl === null ? null : hostEl,
      dismiss,
    });
    return { hostEl, dismiss, unregister };
  }

  // A panel with unsaved edits vetoes dismissal; the vetoing layer must stay open on Escape.
  it("closes nothing when the innermost layer vetoes Escape", () => {
    const outer = layer();
    const inner = layer({
      hostEl: outer.hostEl.appendChild(document.createElement("div")),
      canDismiss: (reason) => reason !== "escape",
    });

    stack.handleEscape(escapeKey());

    expect(inner.dismiss).not.toHaveBeenCalled();
    expect(outer.dismiss).not.toHaveBeenCalled();
  });

  it("lets a veto protect only the vetoing layer", () => {
    const vetoing = layer({ canDismiss: () => false });
    const other = layer({
      hostEl: vetoing.hostEl.appendChild(document.createElement("div")),
    });

    stack.handlePointer(pointerIn(document.createElement("span")));

    expect(vetoing.dismiss).not.toHaveBeenCalled();
    expect(other.dismiss).toHaveBeenCalledWith("outside-pointer");
  });

  it("spares and adopts a nested panel that registered before its opener", () => {
    // Angular runs ngAfterViewInit child-first, so a menu and a submenu that become visible in the
    // same change-detection pass register submenu-first. The submenu must not be superseded when the
    // menu it lives inside arrives a moment later.
    const outerHost = document.createElement("div");
    const inner = layer({ hostEl: outerHost.appendChild(document.createElement("div")) });
    const outer = layer({ hostEl: outerHost });

    expect(inner.dismiss).not.toHaveBeenCalled();

    // Adoption, not just sparing: the click below lands in the submenu, and only a correct opener
    // chain protects the menu underneath it as well.
    stack.handlePointer(pointerIn(inner.hostEl.appendChild(document.createElement("button"))));

    expect(inner.dismiss).not.toHaveBeenCalled();
    expect(outer.dismiss).not.toHaveBeenCalled();
  });
});

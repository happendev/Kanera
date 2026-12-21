import { TestBed } from "@angular/core/testing";
import { provideZonelessChangeDetection } from "@angular/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyboardShortcutsService, formatShortcut } from "./keyboard-shortcuts.service";

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("KeyboardShortcutsService", () => {
  let service: KeyboardShortcutsService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    service = TestBed.inject(KeyboardShortcutsService);
    service.attach();
  });

  afterEach(() => {
    service.detach();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("stands down for bare keys inside inputs but not for modifier chords", () => {
    const bare = vi.fn();
    const chord = vi.fn();
    service.register({ keys: "c", label: "New card", group: "Board", run: bare });
    service.register({ keys: "mod+k", label: "Search", group: "Global", run: chord });
    const input = document.createElement("input");
    document.body.append(input);
    press("c", {}, input);
    press("k", { ctrlKey: true, metaKey: false }, input);
    press("k", { metaKey: true, ctrlKey: false }, input);
    expect(bare).not.toHaveBeenCalled();
    expect(chord).toHaveBeenCalledOnce();
  });

  // Modifier/layout combinations are dispatcher edge cases: exercise the exact KeyboardEvent shapes
  // here without depending on the browser host's keyboard layout.
  it("does not turn unavailable redo into undo or accept extra Shift on other commands", () => {
    const undo = vi.fn();
    const redo = vi.fn();
    const title = vi.fn();
    const complete = vi.fn();
    const mod = formatShortcut("mod")[0][0] === "⌘" ? { metaKey: true } : { ctrlKey: true };
    service.register({ keys: "mod+z", label: "Undo", group: "Map", run: undo });
    service.register({ keys: "mod+shift+z", label: "Redo", group: "Map", when: () => false, run: redo });
    service.register({ keys: "e", label: "Title", group: "Card", run: title });
    service.register({ keys: "mod+enter", label: "Complete", group: "Card", run: complete });

    expect(press("Z", { ...mod, shiftKey: true }).defaultPrevented).toBe(false);
    press("E", { shiftKey: true });
    press("Enter", { ...mod, shiftKey: true });
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
    expect(title).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    press("z", mod);
    expect(undo).toHaveBeenCalledOnce();
  });

  // The card's next/previous-list keys. Layouts report Shift+. as ">" (US) or as "." with Shift
  // set; both must move the card, and neither may fall through to the bare "." scratchpad key.
  it("matches \">\" as typed or as an unshifted Shift+. report, without firing bare \".\"", () => {
    const scratchpad = vi.fn();
    const next = vi.fn();
    service.register({ keys: ".", label: "Scratchpad", group: "Global", run: scratchpad });
    service.register({ keys: ">", label: "Next list", group: "Card", run: next });
    press(">", { shiftKey: true });
    press(".", { shiftKey: true });
    press(">");
    expect(next).toHaveBeenCalledTimes(3);
    expect(scratchpad).not.toHaveBeenCalled();
    press(".");
    expect(scratchpad).toHaveBeenCalledOnce();
    expect(press(">", { altKey: true }).defaultPrevented).toBe(false);
  });
});

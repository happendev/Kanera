import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeService } from "../core/theme/theme.service";
import { ToastLayoutService } from "./toast-layout.service";
import { ToastService, UNDO_WINDOW_MS } from "./toast.service";
import { ToastStackComponent } from "./toast-stack.component";

describe("ToastStackComponent", () => {
  // jsdom has no matchMedia, and ThemeService reads the OS preference when nothing is stored.
  beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it("renders an Undo button that reverses the action and skips the deferred commit", async () => {
    vi.useFakeTimers();
    const fixture = TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    }).createComponent(ToastStackComponent);
    const service = TestBed.inject(ToastService);
    const undo = vi.fn();
    const commit = vi.fn();
    service.undoable({ message: "Label deleted.", icon: "trash", undo, commit });
    fixture.detectChanges();
    const button = [...document.querySelectorAll<HTMLButtonElement>(".toast button")].find((el) => el.textContent?.trim() === "Undo");
    expect(button).toBeDefined();
    button!.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(service.messages()).toEqual([]);
    vi.advanceTimersByTime(10000);
    expect(commit).not.toHaveBeenCalled();
  });

  it("commits a deferred action on expiry, on dismiss, and on pagehide", async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const service = TestBed.inject(ToastService);
    const expired = vi.fn();
    const dismissed = vi.fn();
    const hidden = vi.fn();
    service.undoable({ message: "a", icon: "trash", undo: () => undefined, commit: expired });
    const dismissId = service.undoable({ message: "b", icon: "trash", undo: () => undefined, commit: dismissed });
    service.dismiss(dismissId);
    expect(dismissed).toHaveBeenCalledTimes(1);
    expect(expired).not.toHaveBeenCalled();
    // Undo windows outlast plain toasts so the user can find and read the toast before it goes.
    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledTimes(1);
    service.undoable({ message: "c", icon: "trash", undo: () => undefined, commit: hidden });
    window.dispatchEvent(new Event("pagehide"));
    expect(hidden).toHaveBeenCalledTimes(1);
    expect(service.messages()).toEqual([]);
  });

  it("stops the undo clock while the stack is held and resumes with the time that was left", () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const service = TestBed.inject(ToastService);
    const commit = vi.fn();
    service.undoable({ message: "a", icon: "trash", undo: () => undefined, commit });
    vi.advanceTimersByTime(4000);
    service.hold();
    vi.advanceTimersByTime(UNDO_WINDOW_MS * 2);
    expect(commit).not.toHaveBeenCalled();
    service.release();
    // Crossing the gap between two toasts leaves and re-enters; that must not restart the clocks.
    vi.advanceTimersByTime(100);
    service.hold();
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(commit).not.toHaveBeenCalled();
    service.release();
    vi.advanceTimersByTime(200 + 5999);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("keeps the stack fanned out long enough to use after a tap, but not after a mouse leaves", () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const service = TestBed.inject(ToastService);
    const layout = TestBed.inject(ToastLayoutService);
    service.hold();
    expect(layout.expanded()).toBe(true);
    service.release(true);
    vi.advanceTimersByTime(3999);
    expect(layout.expanded()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(layout.expanded()).toBe(false);
    service.hold();
    service.release();
    vi.advanceTimersByTime(200);
    expect(layout.expanded()).toBe(false);
  });

  it("lets the rest expire after a held toast is dismissed, even if no leave event follows", () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const service = TestBed.inject(ToastService);
    const closed = service.undoable({ message: "a", icon: "trash", undo: () => undefined });
    service.hold();
    service.success("raised while held");
    service.dismiss(closed);
    vi.advanceTimersByTime(60_000);
    expect(service.messages()).toEqual([]);
  });

  it("keeps status in the corner, lands new toasts above it and tucks away all but three", () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const layout = TestBed.inject(ToastLayoutService);
    const ids = ["a", "b", "c", "d", "e", "f"].map((name) => Symbol(name));
    for (const id of ids) layout.register(id, true);
    const status = Symbol("offline");
    layout.register(status, false);
    for (const id of [...ids, status]) layout.updateHeight(id, 50);
    layout.updateHeight(ids[2]!, 90);
    const [a, b, c, d, e, f] = ids.map((id) => layout.placementFor(id));
    expect(layout.placementFor(status)!.y).toBe(0);
    expect([f!.y, e!.y, d!.y]).toEqual([58, 116, 174]);
    // The taller toast peeks 8px over the one in front, and its excess is clipped instead of showing below.
    expect(c).toEqual({ y: 142, depth: 1, hidden: false, clip: 32 });
    expect(b).toMatchObject({ y: 190, depth: 2, hidden: false });
    expect(a!.hidden).toBe(true);
    layout.expanded.set(true);
    expect(ids.map((id) => layout.placementFor(id)!.depth)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(layout.placementFor(ids[0]!)!.y).toBe(388);
    layout.expanded.set(false);
    layout.unregister(ids[5]!);
    expect(layout.placementFor(ids[5]!)).toBeUndefined();
    expect(layout.placementFor(ids[4]!)).toEqual({ y: 58, depth: 0, hidden: false, clip: 0 });
  });

  it("repaints an open toast when the theme changes, including after a change that keeps its surface", async () => {
    localStorage.clear();
    const fixture = TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] }).createComponent(ToastStackComponent);
    const theme = TestBed.inject(ThemeService);
    theme.setTheme("dark");
    TestBed.inject(ToastService).success("a");
    await fixture.whenStable();
    const surface = () => document.querySelector<HTMLElement>(".toast")!.dataset["theme"];
    expect(surface()).toBe("light");
    theme.setTheme("carbon");
    await fixture.whenStable();
    expect(surface()).toBe("light");
    theme.setTheme("light");
    await fixture.whenStable();
    expect(surface()).toBe("dark");
    theme.setTheme("paper");
    await fixture.whenStable();
    expect(surface()).toBe("carbon");
  });
});

import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastService, UNDO_WINDOW_MS } from "./toast.service";
import { ToastStackComponent } from "./toast-stack.component";

describe("ToastStackComponent", () => {
  afterEach(() => {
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
});

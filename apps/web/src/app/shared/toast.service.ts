import type { OnDestroy } from "@angular/core";
import { Injectable, computed, inject, signal } from "@angular/core";
import { ToastLayoutService } from "./toast-layout.service";

/**
 * Visual tone of a toast. Only the icon badge and accents change between variants so a stack of mixed
 * toasts still reads as one system; the copy carries the meaning.
 */
export type ToastVariant = "success" | "error" | "info" | "loading";

export interface Toast {
  id: number;
  message: string;
  icon: string;
  variant: ToastVariant;
  /** Present on undoable toasts; rendered as the toast's single action button. */
  action?: { label: string; run: () => void };
}

/** A toast plus whether it is playing its exit animation. Only the stack renderer needs the flag. */
export interface RenderedToast extends Toast {
  leaving: boolean;
}

/**
 * How long a toast stays mounted after it is dismissed so `k-toast` can animate it out. Must cover
 * the exit keyframes in toast.component.ts; a shorter value would cut the fade and snap the stack.
 */
export const TOAST_EXIT_MS = 260;

export interface UndoableToastOptions {
  message: string;
  icon: string;
  /**
   * Reverses the action. For work that already hit the server (archive) this issues the restoring
   * request; for deferred work (hard deletes) it just puts the locally hidden item back.
   */
  undo: () => void | Promise<void>;
  /**
   * Runs once the toast expires or is dismissed without Undo. Deferred deletes send their DELETE
   * here, so the server never sees a request the user reversed. Must handle its own failures:
   * the toast is gone by the time it runs and nothing else will report the error.
   */
  commit?: () => void | Promise<void>;
  undoLabel?: string;
}

export interface PromiseToastOptions<T> {
  loading: string;
  success: string | ((value: T) => string);
  error: string | ((error: unknown) => string);
  icon?: string;
  /** Starts the undo window only after the operation succeeds. */
  undo?: () => void | Promise<void>;
}

/** Lifetime of a plain confirmation or error toast. */
const TOAST_LIFETIME_MS = 6000;

/** How long the stack stays held after the pointer leaves, so crossing the gap between toasts keeps it open. */
const HOLD_RELEASE_MS = 200;
/** A finger "leaves" as soon as it lifts, so a tap keeps the stack open long enough to use it. */
const TOUCH_HOLD_RELEASE_MS = 4000;

interface ToastTimer {
  remainingMs: number;
  startedAt: number;
  /** Null while the stack is held. */
  handle: ReturnType<typeof setTimeout> | null;
}

/**
 * How long an undo stays available. Longer than a plain toast: the user has to notice the toast,
 * read it and reach the button, and for deferred deletes this is also the grace period before the
 * DELETE is sent, so erring long costs nothing but a slightly later request.
 */
export const UNDO_WINDOW_MS = 10000;

/**
 * The one transient-feedback channel for the app. Every "that worked" / "that failed" message goes
 * through here so confirmations look, stack and expire the same way whether they come from a board
 * menu, a settings form or a background undo. Forms that save themselves use `AutosaveTracker` and
 * the `k-autosave-status` chip instead: a toast per keystroke would be noise.
 */
@Injectable({ providedIn: "root" })
export class ToastService implements OnDestroy {
  private nextId = 0;
  private destroyed = false;
  private readonly layout = inject(ToastLayoutService);
  private readonly timers = new Map<number, ToastTimer>();
  private held = false;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly exitTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly commits = new Map<number, () => void | Promise<void>>();
  private readonly all = signal<RenderedToast[]>([]);
  /** Everything the stack should render, including toasts mid-exit. */
  readonly rendered = this.all.asReadonly();
  /** Live toasts only. A dismissed toast leaves this list at once even though it is still fading out. */
  readonly messages = computed<Toast[]>(() => this.all().filter((toast) => !toast.leaving));

  constructor() {
    // A deferred delete that is still waiting on its toast must not evaporate with the tab. pagehide
    // fires for close, reload and bfcache navigation, and the DELETEs go out with keepalive (see
    // ApiClient.delete) so the browser lets them finish after the document is gone.
    if (typeof window !== "undefined") window.addEventListener("pagehide", this.flushPending);
  }

  // Application ownership keeps confirmations alive after a menu or card drawer closes.
  success(message: string, icon = "check") {
    this.push({ message, icon, variant: "success" }, TOAST_LIFETIME_MS);
  }

  /**
   * Failure the user should know about but that has no form to anchor an inline error to (a failed
   * undo, a background action). Validation errors belong next to the field, not here.
   */
  error(message: string, icon = "exclamation-mark") {
    this.push({ message, icon, variant: "error" }, TOAST_LIFETIME_MS);
  }

  /** Neutral notice. Same slot and lifetime as success. */
  info(message: string, icon: string) {
    this.push({ message, icon, variant: "info" }, TOAST_LIFETIME_MS);
  }

  /** Tracks one operation in one stack slot, preserving its value or rejection for the caller. */
  async promise<T>(operation: Promise<T> | (() => T | Promise<T>), options: PromiseToastOptions<T>): Promise<T> {
    const id = this.push({ message: options.loading, icon: "loader-2", variant: "loading" });
    try {
      const value = await (typeof operation === "function" ? operation() : operation);
      const message = typeof options.success === "function" ? options.success(value) : options.success;
      this.settle(id, {
        message, icon: options.icon ?? "check", variant: "success",
        ...(options.undo ? { action: {
          label: $localize`:Toast button that reverses the action just taken:Undo`,
          run: () => this.undo(id, options.undo!),
        } } : {}),
      }, options.undo ? UNDO_WINDOW_MS : TOAST_LIFETIME_MS);
      return value;
    } catch (error) {
      this.settle(id, {
        message: typeof options.error === "function" ? options.error(error) : options.error,
        icon: "exclamation-mark", variant: "error",
      }, TOAST_LIFETIME_MS);
      throw error;
    }
  }

  /**
   * Success toast with an Undo button. Undo dismisses the toast and skips `commit`; expiry or the
   * close button commits. Returns the toast id so a caller can force an early commit if the same
   * entity is acted on again before the window closes.
   */
  undoable(options: UndoableToastOptions): number {
    const id = this.push({
      message: options.message,
      icon: options.icon,
      variant: "success",
      action: { label: options.undoLabel ?? $localize`:Toast button that reverses the action just taken:Undo`, run: () => this.undo(id, options.undo) },
    }, UNDO_WINDOW_MS);
    if (options.commit) this.commits.set(id, options.commit);
    return id;
  }

  /** Close a toast. Any deferred commit attached to it runs now. */
  dismiss(id: number) {
    const commit = this.commits.get(id);
    this.remove(id);
    if (commit) void this.runCommit(commit);
  }

  /**
   * The user is pointing at or focused in the stack: fan it out and stop every clock, so nothing
   * expires while they are reading it or reaching for Undo. Deferred commits wait too; pagehide
   * still flushes them.
   */
  hold() {
    this.cancelRelease();
    if (this.held) return;
    this.held = true;
    this.layout.expanded.set(true);
    for (const timer of this.timers.values()) {
      this.stopTimer(timer);
      timer.remainingMs -= Date.now() - timer.startedAt;
    }
  }

  release(touch = false) {
    if (!this.held) return;
    this.cancelRelease();
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      this.held = false;
      this.layout.expanded.set(false);
      for (const [id, timer] of this.timers) this.runTimer(id, timer);
    }, touch ? TOUCH_HOLD_RELEASE_MS : HOLD_RELEASE_MS);
  }

  /** Commit every pending deferred action immediately. Used on page hide and service teardown. */
  readonly flushPending = () => {
    for (const id of [...this.commits.keys()]) this.dismiss(id);
  };

  ngOnDestroy() {
    this.destroyed = true;
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.flushPending);
    this.flushPending();
    this.cancelRelease();
    for (const timer of this.timers.values()) this.stopTimer(timer);
    for (const timer of this.exitTimers.values()) clearTimeout(timer);
  }

  private push(toast: Omit<Toast, "id">, lifetimeMs?: number): number {
    const id = ++this.nextId;
    this.all.update((toasts) => [...toasts, { ...toast, id, leaving: false }]);
    if (lifetimeMs !== undefined) this.startTimer(id, lifetimeMs);
    return id;
  }

  private settle(id: number, toast: Omit<Toast, "id">, lifetimeMs: number) {
    // Dismissal belongs to the user: a late response must never resurrect a closed toast.
    if (this.destroyed || !this.messages().some((entry) => entry.id === id)) return;
    this.all.update((toasts) => toasts.map((entry) => entry.id === id ? { ...toast, id, leaving: false } : entry));
    this.startTimer(id, lifetimeMs);
  }

  private startTimer(id: number, remainingMs: number) {
    const timer: ToastTimer = { remainingMs, startedAt: Date.now(), handle: null };
    this.timers.set(id, timer);
    if (!this.held) this.runTimer(id, timer);
  }

  private runTimer(id: number, timer: ToastTimer) {
    timer.startedAt = Date.now();
    timer.handle = setTimeout(() => this.dismiss(id), timer.remainingMs);
  }

  private stopTimer(timer: ToastTimer) {
    if (timer.handle !== null) clearTimeout(timer.handle);
    timer.handle = null;
  }

  private cancelRelease() {
    if (this.releaseTimer !== null) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }

  private remove(id: number) {
    const timer = this.timers.get(id);
    if (timer) this.stopTimer(timer);
    // A toast removed from under the pointer or focus may never report leaving, which would hold the
    // rest forever. If the pointer is over the next one, that toast takes the hold again.
    this.release();
    this.timers.delete(id);
    this.commits.delete(id);
    // Keep the entry mounted with `leaving` set so the primitive can animate out; a second remove for
    // the same id (dismiss racing expiry) must not restart the exit clock.
    if (this.exitTimers.has(id)) return;
    this.all.update((toasts) => toasts.map((toast) => toast.id === id ? { ...toast, leaving: true } : toast));
    this.exitTimers.set(id, setTimeout(() => {
      this.exitTimers.delete(id);
      this.all.update((toasts) => toasts.filter((toast) => toast.id !== id));
    }, TOAST_EXIT_MS));
  }

  private async undo(id: number, undo: () => void | Promise<void>) {
    // Drop the commit before anything async so a timer firing mid-undo cannot delete what the user
    // just asked to keep.
    this.remove(id);
    try {
      await undo();
    } catch {
      this.error($localize`:Toast when an undo fails:Couldn't undo that. Refresh to see the current state.`, "alert-triangle");
    }
  }

  private async runCommit(commit: () => void | Promise<void>) {
    try {
      await commit();
    } catch {
      // Callers own failure handling (restore their local state); see UndoableToastOptions.commit.
    }
  }
}

import { computed, EnvironmentInjector, createEnvironmentInjector, runInInjectionContext, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrawerHistoryService } from "./drawer-history.service";

/**
 * E2E (board-navigation) covers the back gesture itself. These cover orderings a browser test cannot
 * hit reliably: history.back() is asynchronous, so a reopen or a navigation can land before it does.
 */
describe("DrawerHistoryService", () => {
  const open = signal(false);
  const navigation = signal<object | null>(null);
  const close = vi.fn(() => open.set(false));
  let service: DrawerHistoryService;
  let scope: EnvironmentInjector;

  const marked = () => (history.state as Record<string, unknown> | null)?.["kShellDrawer"] === true;
  const popped = () => new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
  const set = (value: boolean) => {
    open.set(value);
    TestBed.tick();
  };

  beforeEach(() => {
    open.set(false);
    navigation.set(null);
    close.mockClear();
    history.pushState({ navigationId: 7 }, "");
    TestBed.configureTestingModule({
      providers: [{ provide: Router, useValue: { currentNavigation: computed(() => navigation()) } }],
    });
    service = TestBed.inject(DrawerHistoryService);
    scope = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    runInInjectionContext(scope, () => service.connect({ open, close }));
    TestBed.tick();
  });

  afterEach(() => {
    if (!scope.destroyed) scope.destroy();
  });

  it("gives an open drawer one entry that keeps the router's state, and closes it on back", async () => {
    set(true);
    expect(history.state).toEqual({ navigationId: 7, kShellDrawer: true });
    expect(service.navigationExtras()).toEqual({ replaceUrl: true });

    const pop = popped();
    history.back();
    await pop;
    expect(close).toHaveBeenCalledOnce();
    expect(marked()).toBe(false);
    expect(service.navigationExtras()).toEqual({});
  });

  it("keeps a drawer open, with its entry, when it reopens before its own step back lands", async () => {
    set(true);
    const pop = popped();
    set(false);
    set(true);
    await pop;
    expect(close).not.toHaveBeenCalled();
    expect(open()).toBe(true);
    expect(marked()).toBe(true);
  });

  it("never steps back while a navigation is running, and not at all once it replaced the entry", () => {
    const back = vi.spyOn(history, "back");
    set(true);
    navigation.set({});
    set(false);
    expect(back).not.toHaveBeenCalled();

    // What the router does for a navigation made with navigationExtras().
    history.replaceState({ navigationId: 8 }, "");
    navigation.set(null);
    TestBed.tick();
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });

  it("steps back once a navigation was cancelled and left the entry behind", async () => {
    set(true);
    navigation.set({});
    set(false);
    const pop = popped();
    navigation.set(null);
    TestBed.tick();
    await pop;
    expect(marked()).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it("steps back only once while its own back is still in flight", async () => {
    const back = vi.spyOn(history, "back");
    set(true);
    const pop = popped();
    set(false);
    // The router's own signal settling re-runs the check before the popstate arrives.
    navigation.set({});
    TestBed.tick();
    navigation.set(null);
    TestBed.tick();
    await pop;
    expect(back).toHaveBeenCalledOnce();
    back.mockRestore();
  });

  it("stops listening once its owner is destroyed", async () => {
    set(true);
    scope.destroy();
    const pop = popped();
    history.back();
    await pop;
    expect(close).not.toHaveBeenCalled();
  });
});

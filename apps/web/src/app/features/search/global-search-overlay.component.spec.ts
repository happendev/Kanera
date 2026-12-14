import { DestroyRef, provideZonelessChangeDetection, signal } from "@angular/core";
import type { ComponentFixture } from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPaletteService } from "../../core/search/command-palette.service";
import { GlobalSearchService } from "../../core/search/global-search.service";
import { ThemeService, type Theme } from "../../core/theme/theme.service";
import { GlobalSearchOverlayComponent } from "./global-search-overlay.component";

describe("GlobalSearchOverlayComponent", () => {
  let fixture: ComponentFixture<GlobalSearchOverlayComponent>;
  let component: GlobalSearchOverlayComponent;
  let search: {
    isOpen: ReturnType<typeof signal<boolean>>;
    query: ReturnType<typeof signal<string>>;
    results: ReturnType<typeof signal<unknown>>;
    loading: ReturnType<typeof signal<boolean>>;
    close: ReturnType<typeof vi.fn>;
    open: ReturnType<typeof vi.fn>;
  };
  let router: { navigate: ReturnType<typeof vi.fn>; url: string };

  beforeEach(async () => {
    search = {
      isOpen: signal(true),
      query: signal("syn"),
      results: signal<unknown>(null),
      loading: signal(false),
      close: vi.fn(),
      open: vi.fn(),
    };
    router = { navigate: vi.fn(() => Promise.resolve(true)), url: "/" };

    TestBed.overrideComponent(GlobalSearchOverlayComponent, { set: { template: "", imports: [] } });
    await TestBed.configureTestingModule({
      imports: [GlobalSearchOverlayComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: GlobalSearchService, useValue: search },
        { provide: ThemeService, useValue: { theme: signal<Theme>("dark"), isDark: signal(true), toggle: vi.fn() } },
        { provide: Router, useValue: router },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(GlobalSearchOverlayComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  // Commands are the only search-overlay logic with a product rule: a filter that matches every token,
  // and actions whose `when` condition hides them from the list.
  it("filters commands by every query token and hides actions whose condition is false", async () => {
    TestBed.inject(CommandPaletteService).registerAll(
      [
        { id: "new-board", label: "Create a new board", detail: "Standalone", icon: "plus", run: vi.fn() },
        { id: "mark-read", label: "Mark all notifications as read", detail: "Clear", icon: "checks", when: () => false, run: vi.fn() },
      ],
      fixture.componentRef.injector.get(DestroyRef),
    );
    search.query.set("");
    await fixture.whenStable();
    expect(component.commands().map((c) => c.id)).not.toContain("mark-read");

    search.query.set("board new");
    await fixture.whenStable();
    expect(component.commands().map((c) => c.id)).toEqual(["new-board"]);

    search.query.set("dark");
    await fixture.whenStable();
    expect(component.commands().map((c) => c.id)).toEqual(["theme"]);

    search.query.set(">");
    await fixture.whenStable();
    expect(component.commands()).toEqual([]);
  });
});

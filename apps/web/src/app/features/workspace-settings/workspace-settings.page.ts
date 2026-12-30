import type { OnDestroy } from "@angular/core";
import { ChangeDetectionStrategy, Component, ElementRef, ViewEncapsulation, computed, effect, inject, input, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterOutlet } from "@angular/router";
import { filter } from "rxjs";
import { AppTitleService } from "../../core/title/app-title.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { applyAccentScope } from "../../shared/accent-scope";
import { HoldHeightOnSwitchDirective } from "../../shared/hold-height-on-switch.directive";
import { PageHeaderComponent } from "../../shared/page-header.component";
import { SettingsNavComponent } from "../../shared/settings-nav.component";
import { SaveTemplateService } from "../workspace-templates/save-template.service";
import { WorkspaceSettingsContext } from "./workspace-settings.context";
import { isWorkspaceSettingsTab, type WorkspaceSettingsTab } from "./workspace-settings.types";
import { GlyphColorPipe } from "../../shared/glyph-color";

function parseWorkspaceSettingsTabFromUrl(url: string): string | undefined {
  const path = url.split(/[?#]/, 1)[0] ?? "";
  const match = /\/settings\/([^/]+)/.exec(path);
  return match?.[1];
}

@Component({
  selector: "k-workspace-settings",
  standalone: true,
  imports: [GlyphColorPipe, PageHeaderComponent, RouterOutlet, SettingsNavComponent, HoldHeightOnSwitchDirective],
  providers: [WorkspaceSettingsContext],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  templateUrl: "./workspace-settings.page.html",
  styleUrl: "./workspace-settings.page.scss",
})
export class WorkspaceSettingsPage implements OnDestroy {
  private readonly appTitle = inject(AppTitleService);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly router = inject(Router);
  private readonly workspaceService = inject(WorkspaceService);
  readonly ctx = inject(WorkspaceSettingsContext);

  // The public input must match the route parameter while the resolved id remains writable for the
  // board-facing route. Angular input signals cannot otherwise share that public binding name.
  // eslint-disable-next-line @angular-eslint/no-input-rename
  readonly routeWorkspaceId = input<string | undefined>(undefined, { alias: "workspaceId" });
  readonly boardId = input<string | undefined>();

  readonly workspaceId = this.ctx.workspaceId;
  readonly workspace = this.ctx.workspace;
  readonly selectedTab = this.ctx.selectedTab;
  readonly icon = this.ctx.icon;
  readonly accentColor = this.ctx.accentColor;
  readonly pageTitle = this.ctx.pageTitle;
  readonly tabStripLabel = this.ctx.tabStripLabel;
  readonly navGroups = computed(() => [{ items: this.ctx.settingsTabs() }]);

  private readonly saveTemplate = inject(SaveTemplateService);
  readonly canSaveTemplate = computed(() => this.saveTemplate.canSave(this.workspace()?.clientId));

  private readonly routeTab = signal<string | undefined>(undefined);

  constructor() {
    this.syncRouteTab();
    this.router.events
      ?.pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.syncRouteTab());

    effect(() => {
      this.ctx.routeWorkspaceId.set(this.routeWorkspaceId());
      this.ctx.boardId.set(this.boardId());
    });

    effect(() => {
      const tab = this.routeTab();
      if (!isWorkspaceSettingsTab(tab)) {
        this.selectedTab.set("general");
        return;
      }
      if (!this.ctx.tabAllowed(tab)) {
        this.selectTab("general", true);
        return;
      }
      this.selectedTab.set(tab);
    });

    effect(() => {
      const tab = this.selectedTab();
      if (!this.ctx.tabAllowed(tab)) {
        this.selectTab("general", true);
      }
    });

    effect(() => {
      this.appTitle.set(this.workspace()?.name ?? $localize`:Fallback page title:Workspace`, $localize`:Page title suffix:Settings`);
    });

    effect(() => {
      const color = this.accentColor();
      applyAccentScope(this.el.nativeElement.style, color);
      this.workspaceService.setActiveAccentColor(color);
    });
  }

  ngOnDestroy(): void {
    this.ctx.flushPendingWork();
    this.workspaceService.setActiveAccentColor(null);
  }

  saveAsTemplate(): void {
    void this.saveTemplate.open({ source: "workspace_settings", workspaceId: this.workspaceId() });
  }

  selectTab(tab: WorkspaceSettingsTab, replaceUrl = false): void {
    if (!this.ctx.tabAllowed(tab)) tab = "general";
    this.selectedTab.set(tab);
    const base = this.boardId() ? ["/b", this.boardId()!, "settings"] : ["/w", this.routeWorkspaceId() || this.workspaceId(), "settings"];
    void this.router.navigate([...base, tab], { replaceUrl });
  }

  private syncRouteTab(): void {
    this.routeTab.set(parseWorkspaceSettingsTabFromUrl(this.router.url ?? ""));
  }
}

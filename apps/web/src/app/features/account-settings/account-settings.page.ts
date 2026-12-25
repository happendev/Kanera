import type { OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, effect, inject, input, signal, ViewEncapsulation } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterLink, RouterOutlet } from "@angular/router";
import { filter } from "rxjs";
import { buildInfo } from "../../../build-info.generated";
import { formatDateTime } from "../../shared/date-format";
import { HoldHeightOnSwitchDirective } from "../../shared/hold-height-on-switch.directive";
import { PageHeaderComponent } from "../../shared/page-header.component";
import { TabStripDirective } from "../../shared/tab-strip.directive";
import {
  AccountSettingsContext,
  ALL_ACCOUNT_SETTINGS_TABS,
  type AccountSettingsTab,
} from "./account-settings.context";

function formatBuildDate(value: string): string {
  return formatDateTime(value, "medium") || value;
}

function parseSettingsTabFromUrl(url: string): string | undefined {
  const path = url.split(/[?#]/, 1)[0] ?? "";
  const match = /\/settings\/([^/]+)/.exec(path);
  return match?.[1];
}

@Component({
  selector: "k-account-settings",
  standalone: true,
  imports: [PageHeaderComponent, RouterLink, RouterOutlet, TabStripDirective, HoldHeightOnSwitchDirective],
  providers: [AccountSettingsContext],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  templateUrl: "./account-settings.page.html",
  styleUrl: "./account-settings.page.scss",
})
export class AccountSettingsPage implements OnInit {
  readonly billing = input<string | undefined>();
  private readonly router = inject(Router);
  readonly ctx = inject(AccountSettingsContext);

  readonly user = this.ctx.user;
  readonly client = this.ctx.client;
  readonly isClientAdmin = this.ctx.isClientAdmin;
  readonly isHosted = this.ctx.isHosted;
  readonly integrationsAvailable = this.ctx.integrationsAvailable;
  readonly selectedTab = this.ctx.selectedTab;
  readonly billingInterval = this.ctx.billingInterval;
  readonly buildVersion = buildInfo.version;
  readonly buildBuiltAt = formatBuildDate(buildInfo.builtAt);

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
      this.ctx.billingQuery.set(this.billing());
    });

    effect(() => {
      if (!this.user()) return;
      const t = this.routeTab();
      if (t && ALL_ACCOUNT_SETTINGS_TABS.includes(t) && !this.ctx.tabAllowed(t as AccountSettingsTab)) {
        this.selectedTab.set("profile");
        void this.router.navigate(["/settings/profile"], { replaceUrl: true });
      } else if (t && ALL_ACCOUNT_SETTINGS_TABS.includes(t)) {
        this.selectedTab.set(t as AccountSettingsTab);
      } else {
        this.selectedTab.set("profile");
      }
    });

    effect(() => {
      const tab = this.selectedTab();
      if (!this.user()) return;
      if (!this.ctx.tabAllowed(tab)) {
        this.selectTab("profile", true);
      }
    });
  }

  ngOnInit(): void {
    this.ctx.init();
  }

  selectTab(tab: AccountSettingsTab, replaceUrl = false): void {
    if (!this.ctx.tabAllowed(tab)) tab = "profile";
    this.selectedTab.set(tab);
    void this.router.navigate(["/settings", tab], { replaceUrl });
  }

  private syncRouteTab(): void {
    this.routeTab.set(parseSettingsTabFromUrl(this.router.url ?? ""));
  }
}

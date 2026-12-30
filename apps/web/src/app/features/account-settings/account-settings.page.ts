import type { OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, ViewEncapsulation } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterOutlet } from "@angular/router";
import { filter } from "rxjs";
import { buildInfo } from "../../../build-info.generated";
import { formatDateTime } from "../../shared/date-format";
import { HoldHeightOnSwitchDirective } from "../../shared/hold-height-on-switch.directive";
import { PageHeaderComponent } from "../../shared/page-header.component";
import { SettingsNavComponent, type SettingsNavGroup } from "../../shared/settings-nav.component";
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
  imports: [PageHeaderComponent, RouterOutlet, SettingsNavComponent, HoldHeightOnSwitchDirective],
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
  readonly selectedTab = this.ctx.selectedTab;
  readonly billingInterval = this.ctx.billingInterval;
  readonly buildVersion = buildInfo.version;
  readonly buildBuiltAt = formatBuildDate(buildInfo.builtAt);

  readonly navGroups = computed<SettingsNavGroup[]>(() => {
    const hosted = this.isHosted();
    const admin = this.isClientAdmin();
    const account: SettingsNavGroup = {
      // With no organisation group beside it, the heading would label the only list there is.
      label: admin ? $localize`:Settings tab group heading:Your account` : undefined,
      items: [
        { id: "profile", icon: "user-circle", label: $localize`:Settings tab:Profile` },
        { id: "account-security", icon: "shield-lock", label: $localize`:Settings tab:Security` },
        { id: "preferences", icon: "adjustments-horizontal", label: $localize`:Settings tab:Preferences` },
        { id: "notifications", icon: "bell", label: $localize`:Settings tab:Notifications` },
        { id: "api-keys", icon: "key", label: $localize`:Settings tab:API Keys`, pro: hosted },
      ],
    };
    if (!admin) return [account];
    return [account, {
      label: $localize`:Settings tab group heading:Organisation`,
      items: [
        { id: "org", icon: "building-skyscraper", label: $localize`:Settings tab - general organisation settings:General` },
        { id: "users", icon: "users", label: $localize`:Settings tab:Users` },
        { id: "security", icon: "shield-lock", label: $localize`:Settings tab:Security` },
        { id: "board-templates", icon: "template", label: $localize`:Settings tab - the organisation's saved board and workspace templates:Board templates` },
        ...(this.ctx.integrationsAvailable() ? [{ id: "integrations", icon: "plug-connected", label: $localize`:Settings tab:Integrations` }] : []),
        { id: "storage", icon: "database", label: $localize`:Settings tab:Storage` },
        ...(hosted ? [{ id: "account-plan", icon: "credit-card", label: $localize`:Settings tab:Account Plan` }] : []),
      ],
    }];
  });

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

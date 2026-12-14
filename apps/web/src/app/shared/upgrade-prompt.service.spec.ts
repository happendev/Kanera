import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalyticsService } from "../core/analytics/analytics.service";
import { ApiClient } from "../core/api/api.client";
import { AuthService } from "../core/auth/auth.service";
import { UpgradePromptService } from "./upgrade-prompt.service";

describe("UpgradePromptService", () => {
  afterEach(() => {
    for (const dialog of Array.from(document.body.querySelectorAll("k-upgrade-prompt-dialog"))) dialog.remove();
    TestBed.resetTestingModule();
  });

  it("opens one closable dialog when a second blocked action arrives while the plan quote loads", async () => {
    let resolveBilling!: (value: null) => void;
    const billing = new Promise<null>((resolve) => { resolveBilling = resolve; });
    const get = vi.fn((path: string) => path === "/billing/me" ? billing : Promise.resolve(null));
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get } },
        { provide: AnalyticsService, useValue: { track: vi.fn() } },
        { provide: AuthService, useValue: { entitlements: () => null, isOrgAdmin: () => true } },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
    const service = TestBed.inject(UpgradePromptService);

    // A double-click: both calls start before /billing/me answers.
    const first = service.open({ reason: "board", source: "home" });
    const second = service.open({ reason: "board", source: "home" });
    resolveBilling(null);
    await Promise.all([first, second]);

    expect(get.mock.calls.filter(([path]) => path === "/billing/me")).toHaveLength(1);
    expect(document.body.querySelectorAll("k-upgrade-prompt-dialog")).toHaveLength(1);

    document.body.querySelector<HTMLElement>("k-upgrade-prompt-dialog .backdrop")!.click();
    expect(document.body.querySelectorAll("k-upgrade-prompt-dialog")).toHaveLength(0);
  });
});

import { Injectable, computed, effect, inject, signal, untracked } from "@angular/core";
import type { BillingInfoResponse, SeatChangeResponse } from "@kanera/shared/dto";
import { AnalyticsService } from "../../../core/analytics/analytics.service";
import { ApiClient, ApiError } from "../../../core/api/api.client";
import { icu } from "../../../core/i18n/icu";
import { appLocale } from "../../../core/i18n/locale";
import { SeatPaymentService } from "../../../shared/seat-payment.service";
import {
  AccountSettingsContext,
  extractAccountSettingsError,
  type BillingPortalIntent,
} from "../account-settings.context";

type BillingSeatErrorBody = { code?: string; message?: string; portalIntent?: BillingPortalIntent };
export type SeatNotice = {
  kind: "info" | "success" | "warning" | "error";
  message: string;
  action?: "refresh_status" | "refresh_capacity" | "payment_method";
};

function formatCents(value: number): string {
  const dollars = value / 100;
  // Prices are always charged in USD; only the number formatting follows the interface language.
  return new Intl.NumberFormat(appLocale(), {
    style: "currency",
    currency: "USD",
    // narrowSymbol renders "$" rather than the locale-dependent "US$" some locales use for USD.
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: Number.isInteger(dollars) ? 0 : 2,
  }).format(dollars);
}

/**
 * Tab-scoped state for `/settings/account-plan`. Provided on `AccountSettingsPlanPage` so Stripe
 * checkout, billing portal, seat stepper, and payment settlement logic live inside the lazy plan chunk.
 */
@Injectable()
export class AccountPlanSettingsService {
  private readonly api = inject(ApiClient);
  private readonly analytics = inject(AnalyticsService);
  private readonly seatPayment = inject(SeatPaymentService);
  private readonly ctx = inject(AccountSettingsContext);

  readonly user = this.ctx.user;
  readonly isHosted = this.ctx.isHosted;
  readonly planTier = this.ctx.planTier;
  readonly trialEndsAt = this.ctx.trialEndsAt;
  readonly trialDaysLeft = this.ctx.trialDaysLeft;
  readonly freePlanMaxBoards = this.ctx.freePlanMaxBoards;
  readonly freePlanMaxOrgMembers = this.ctx.freePlanMaxOrgMembers;
  readonly freePlanMaxEnabledAutomations = this.ctx.freePlanMaxEnabledAutomations;
  readonly freePlanMaxRepeatingCards = this.ctx.freePlanMaxRepeatingCards;
  readonly freePlanMaxAutomationExecutionsPerMonth = this.ctx.freePlanMaxAutomationExecutionsPerMonth;
  readonly billingInterval = this.ctx.billingInterval;
  readonly usedSeats = this.ctx.usedSeats;
  readonly purchasedSeats = this.ctx.purchasedSeats;

  readonly upgradeBusy = signal(false);
  readonly upgradeError = signal<string | null>(null);
  readonly billingPortalBusy = signal<BillingPortalIntent | null>(null);
  readonly cancelError = signal<string | null>(null);

  // How many seats the admin wants to buy / provision. Initialised from the current pool on load.
  readonly desiredSeats = signal(1);
  readonly seatBusy = signal(false);
  readonly seatError = signal<string | null>(null);
  readonly seatNotice = signal<SeatNotice | null>(null);
  readonly seatPaymentActionRequired = signal(false);

  // annualCents is a per-seat yearly total, so the suffix has to follow the selected interval rather
  // than always reading "/mo".
  readonly selectedProPriceLabel = computed(() => {
    const pricing = this.ctx.proPricing();
    if (!pricing) return $localize`:Shown instead of a price:Contact us`;
    return this.billingInterval() === "annual"
      ? $localize`:Price per user per year:${formatCents(pricing.annualCents)}:price:/user/yr`
      : $localize`:Price per user per month:${formatCents(pricing.monthlyCents)}:price:/user/mo`;
  });

  // Cost projections track the desired (to-be-purchased) capacity, since that is what Stripe bills.
  readonly checkoutTotalLabel = computed(() => {
    const pricing = this.ctx.proPricing();
    if (!pricing) return $localize`:Shown instead of a price:Contact us`;
    const seats = this.desiredSeats();
    if (this.billingInterval() === "annual") {
      return $localize`:Checkout total for annual billing:${formatCents(pricing.annualCents * seats)}:price: billed yearly`;
    }
    return $localize`:Checkout total for monthly billing:${formatCents(pricing.monthlyCents * seats)}:price:/mo total`;
  });
  readonly checkoutSeatLabel = computed(() => {
    const seats = this.desiredSeats();
    return icu($localize`:Number of paid seats:{count, plural, one {# seat} other {# seats}}`, { count: seats });
  });
  readonly checkoutAnnualTotalLabel = computed(() => {
    const pricing = this.ctx.proPricing();
    if (!pricing) return "";
    // Rounded because a yearly total need not divide evenly into 12 months.
    return $localize`:Annual price expressed per month:${formatCents(Math.round(pricing.annualCents / 12))}:price:/user/mo equivalent`;
  });
  readonly monthlyBillingLabel = computed(() => {
    const monthlyCents = this.ctx.proPricing()?.monthlyCents;
    return monthlyCents === undefined ? $localize`Monthly billing` : $localize`:Monthly billing option price:${formatCents(monthlyCents)}:price:/user/month`;
  });
  readonly annualBillingLabel = computed(() => {
    const annualCents = this.ctx.proPricing()?.annualCents;
    return annualCents === undefined ? "" : $localize`:Annual billing option price:${formatCents(annualCents)}:price:/user billed yearly`;
  });
  readonly annualSavingsLabel = computed(() => {
    const pricing = this.ctx.proPricing();
    if (!pricing) return "";
    const monthlyYearlyCents = pricing.monthlyCents * 12;
    const savingsCents = monthlyYearlyCents - pricing.annualCents;
    if (savingsCents <= 0 || monthlyYearlyCents <= 0) return "";
    const percent = Math.round((savingsCents / monthlyYearlyCents) * 100);
    return $localize`:Annual billing savings:Save ${percent}:percent:% (${formatCents(savingsCents)}:price:/user/year)`;
  });

  private initializedSeatsForScope: string | null = null;

  constructor() {
    effect(() => {
      const scope = this.ctx.settingsScope();
      const billing = this.ctx.billingInfo();
      if (!billing || !scope || this.initializedSeatsForScope === scope) return;
      this.initializedSeatsForScope = scope;
      // Initialise desiredSeats only once per loaded org/session scope. Later billingInfo refreshes
      // (such as refreshSeatCapacityStatus) intentionally keep the admin's requested count in the
      // picker; confirmed updates write desiredSeats explicitly through applySeatBilling().
      untracked(() => {
        const usedSeats = billing.usedSeats ?? billing.seatCount ?? 1;
        // Paid subscriptions edit purchased capacity; Free/Trial checkout starts from actual usage because
        // Free has an effective member cap and Trial is unlimited until checkout.
        this.desiredSeats.set(this.planTier() === "paid" ? Math.max(billing.seatLimit ?? 1, usedSeats) : usedSeats);
      });
    });
  }

  // If a redirect-wallet authentication (e.g. Revolut Pay) returns with Stripe status params, settle the
  // seat increase and strip the query params so a refresh can't replay it.
  async handleSeatPaymentReturn(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    if (params.get("seat_payment") !== "return") return;
    const status = params.get("redirect_status");
    window.history.replaceState({}, "", "/settings/account-plan");
    if (status === "succeeded") {
      await this.settleSeatPayment();
    } else if (status === "pending") {
      this.setSeatPaymentPendingNotice($localize`Payment submitted. Revolut is still confirming it with Stripe. We haven't added seats yet, and we'll add them automatically once the payment is fully confirmed.`);
    } else if (status) {
      this.seatNotice.set({ kind: "warning", message: $localize`Payment wasn't completed, so no seats were added.` });
    }
  }

  async startUpgrade(): Promise<void> {
    if (!this.isHosted() || this.upgradeBusy()) return;
    this.upgradeBusy.set(true);
    this.upgradeError.set(null);
    this.cancelError.set(null);
    try {
      const checkout = await this.api.post<{ url: string }>("/billing/checkout", {
        interval: this.billingInterval(),
        seatLimit: Math.max(this.desiredSeats(), this.usedSeats()),
      });
      window.location.assign(checkout.url);
    } catch (err) {
      this.upgradeError.set(extractAccountSettingsError(err));
    } finally {
      this.upgradeBusy.set(false);
    }
  }

  trackPricingViewed(): void {
    const tier = this.planTier();
    if (!tier) return;
    this.analytics.track("pricing_viewed_in_app", {
      plan_code: tier === "trial" ? "pro_trial" : tier === "paid" ? "pro" : "free",
      trial_days_remaining: this.trialDaysLeft(),
      upgrade_source: "account_plan",
    });
    // Preserve the original coarse event while the new commercial funnel rolls out.
    this.analytics.track("upgrade_page_viewed", { source_surface: "account_settings" });
  }

  // Seat-picker helpers (templates cannot reference Math). The lower bound is the used-seat count so an
  // admin can never pick fewer seats than are already assigned; the server enforces the same floor.
  incDesiredSeats(): void {
    this.desiredSeats.update((n) => n + 1);
  }
  decDesiredSeats(): void {
    this.desiredSeats.update((n) => Math.max(this.usedSeats(), n - 1));
  }
  setDesiredSeats(value: number): void {
    const floor = this.usedSeats();
    this.desiredSeats.set(Math.max(floor, Math.floor(value) || floor));
  }
  setDesiredSeatsFromInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input) return;
    this.setDesiredSeats(+input.value);
    // If the signal was already at the floor, setting it again will not trigger a DOM update. Normalize
    // the input directly so manually typing below used seats snaps back immediately.
    input.value = String(this.desiredSeats());
  }

  // Buy more / reduce seats on an existing paid subscription. The server invoices an increase
  // immediately on an active subscription; trials are unlimited until checkout.
  async updateSeats(next: number): Promise<void> {
    if (!this.isHosted() || this.seatBusy()) return;
    const target = Math.max(1, Math.floor(next));
    if (target < this.usedSeats()) {
      this.seatError.set(icu($localize`{count, plural, one {You have # seat assigned.} other {You have # seats assigned.}} Remove members or guests before reducing capacity.`, { count: this.usedSeats() }));
      this.seatNotice.set(null);
      this.seatPaymentActionRequired.set(false);
      return;
    }
    this.seatBusy.set(true);
    this.seatError.set(null);
    this.seatNotice.set(null);
    this.seatPaymentActionRequired.set(false);
    try {
      const res = await this.api.post<SeatChangeResponse>("/billing/seats", { seatLimit: target });
      // When the proration charge needs the customer to confirm (3DS/SCA or a redirect wallet), Stripe gives
      // us a PaymentIntent client_secret to confirm in-app. seat_limit is only applied after we settle.
      if (res.paymentConfirmation) {
        await this.confirmSeatPayment(res.paymentConfirmation);
        return;
      }
      this.applySeatBilling(res);
      this.setSeatUpdateSuccessNotice(res.seatLimit);
    } catch (err) {
      // A proxy/network timeout is ambiguous: Stripe and Kanera may have completed the idempotent
      // quantity update after the browser lost the response. Read the authoritative capacity back
      // before showing an error so admins do not have to retry a purchase that already succeeded.
      const ambiguousFailure = err instanceof ApiError ? err.status === 0 || err.status >= 500 : true;
      if (ambiguousFailure && await this.recoverCompletedSeatUpdate(target)) return;
      if (ambiguousFailure) {
        this.seatNotice.set({
          kind: "warning",
          message: $localize`We couldn't confirm the seat update yet. Check its status before trying again so you don't submit the same change twice.`,
          action: "refresh_capacity",
        });
        return;
      }
      const body = err instanceof ApiError ? err.body as BillingSeatErrorBody | undefined : undefined;
      // A genuine decline (no usable payment method) still routes the admin to update their payment method.
      this.seatPaymentActionRequired.set(body?.code === "BILLING_PAYMENT_ACTION_REQUIRED" && body?.portalIntent === "payment_method");
      if (this.seatPaymentActionRequired()) {
        this.seatNotice.set({ kind: "error", message: $localize`We couldn't charge your payment method. Update your payment method, then try adding seats again.`, action: "payment_method" });
      } else {
        this.seatError.set(extractAccountSettingsError(err));
      }
    } finally {
      this.seatBusy.set(false);
    }
  }

  // Confirm the seat-increase proration payment in-app via Stripe.js. Cards authenticate in a 3DS modal;
  // redirect wallets (Revolut Pay) may navigate away and complete asynchronously via Stripe webhooks.
  private async confirmSeatPayment(pc: { clientSecret: string; publishableKey: string }): Promise<void> {
    const result = await this.seatPayment.open({ clientSecret: pc.clientSecret, publishableKey: pc.publishableKey });
    if (result.status === "pending") {
      this.setSeatPaymentPendingNotice($localize`Payment submitted. We're waiting for Stripe to finish confirming it. Seats haven't been added yet, but they'll appear automatically as soon as the payment is fully confirmed.`);
      return;
    }
    if (result.status === "cancelled") {
      this.seatNotice.set({ kind: "warning", message: $localize`Payment wasn't completed, so no seats were added.` });
      return;
    }
    if (result.status === "error") {
      this.seatNotice.set({ kind: "error", message: result.message });
      return;
    }
    await this.settleSeatPayment();
  }

  async refreshSeatPaymentStatus(): Promise<void> {
    if (this.seatBusy()) return;
    this.seatBusy.set(true);
    this.seatError.set(null);
    try {
      await this.settleSeatPayment();
    } finally {
      this.seatBusy.set(false);
    }
  }

  async refreshSeatCapacityStatus(): Promise<void> {
    if (this.seatBusy()) return;
    const target = this.desiredSeats();
    this.seatBusy.set(true);
    this.seatError.set(null);
    try {
      const billing = await this.api.get<BillingInfoResponse>("/billing/me");
      if (billing.seatLimit === target) {
        this.applySeatBilling(billing);
        this.setSeatUpdateSuccessNotice(billing.seatLimit);
      } else {
        // Keep the requested value in the picker so the admin can check again or deliberately retry,
        // while the summary continues to show the currently confirmed capacity.
        this.ctx.billingInfo.set(billing);
        this.seatNotice.set({
          kind: "warning",
          message: $localize`The seat update isn't confirmed yet. Wait a moment and check again before retrying.`,
          action: "refresh_capacity",
        });
      }
    } catch {
      this.seatNotice.set({
        kind: "warning",
        message: $localize`We still couldn't verify the seat update. Wait a moment and check again before retrying.`,
        action: "refresh_capacity",
      });
    } finally {
      this.seatBusy.set(false);
    }
  }

  // Promote the paid-for capacity into seat_limit once the payment is confirmed (idempotent with the
  // invoice.paid webhook), and reflect it in the UI immediately.
  private async settleSeatPayment(): Promise<void> {
    try {
      const billing = await this.api.post<BillingInfoResponse>("/billing/seats/confirm", {});
      this.applySeatBilling(billing);
      this.seatError.set(null);
      this.seatNotice.set({ kind: "success", message: $localize`Payment confirmed. Seats have been added.` });
    } catch (err) {
      const body = err instanceof ApiError ? err.body as { code?: string } | undefined : undefined;
      if (body?.code === "BILLING_PAYMENT_INCOMPLETE") {
        this.setSeatPaymentPendingNotice($localize`Payment submitted. We're finalising your invoice with Stripe. Seats haven't been added yet, and we'll add them automatically once the payment is fully confirmed.`);
      } else {
        this.seatError.set(extractAccountSettingsError(err));
      }
    }
  }

  private applySeatBilling(billing: BillingInfoResponse): void {
    this.ctx.billingInfo.set(billing);
    this.desiredSeats.set(Math.max(billing.seatLimit, billing.usedSeats));
  }

  private async recoverCompletedSeatUpdate(target: number): Promise<boolean> {
    try {
      const billing = await this.api.get<BillingInfoResponse>("/billing/me");
      if (billing.seatLimit !== target) return false;
      this.applySeatBilling(billing);
      this.setSeatUpdateSuccessNotice(billing.seatLimit);
      return true;
    } catch {
      return false;
    }
  }

  private setSeatUpdateSuccessNotice(seatLimit: number): void {
    this.seatError.set(null);
    this.seatNotice.set({
      kind: "success",
      message: icu($localize`Seat update confirmed. Your Pro plan now includes {count, plural, one {# purchased seat} other {# purchased seats}}.`, { count: seatLimit }),
    });
  }

  private setSeatPaymentPendingNotice(message: string): void {
    this.seatNotice.set({ kind: "info", message, action: "refresh_status" });
  }

  async manageBilling(intent: BillingPortalIntent = "home"): Promise<void> {
    if (!this.isHosted() || this.billingPortalBusy()) return;
    this.billingPortalBusy.set(intent);
    this.cancelError.set(null);
    this.upgradeError.set(null);
    try {
      const portal = await this.api.post<{ url: string }>("/billing/portal", { intent });
      window.location.assign(portal.url);
    } catch (err) {
      this.cancelError.set(extractAccountSettingsError(err));
    } finally {
      this.billingPortalBusy.set(null);
    }
  }
}

import { z } from "zod";
import { CLIENT_ROLES } from "../schema/client-roles.js";
import { CLIENT_BILLING_INTERVALS, CLIENT_BILLING_STATUSES, CLIENT_MCP_POLICIES, type ClientBillingStatus } from "../schema/client.js";
import { GENERAL_NAME_MAX_LENGTH } from "./name-limits.js";
import { deploymentModeSchema } from "./deployment.js";

// Self-hosted administrators may use private S3/SMTP servers. Restrict protocol/host syntax,
// without applying the public-internet destination policy used for untrusted webhooks.
const storageHttpUrl = z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash;
  } catch { return false; }
});

export const storageConfigSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("local") }),
  z.object({
    kind: z.literal("s3"),
    endpoint: storageHttpUrl.optional(),
    region: z.string().min(1),
    bucket: z.string().min(1),
    accessKeyId: z.string().min(1),
    secretAccessKey: z.string().min(1),
    publicUrlPrefix: storageHttpUrl.optional(),
  }),
]);
export type StorageConfigInput = z.infer<typeof storageConfigSchema>;

export const s3StorageConfigSchema = z.object({
  kind: z.literal("s3"),
  endpoint: storageHttpUrl.optional(),
  region: z.string().min(1),
  bucket: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  publicUrlPrefix: storageHttpUrl.optional(),
});
export type S3StorageConfigInput = z.infer<typeof s3StorageConfigSchema>;

export const smtpConfigSchema = z.object({
  host: z.union([z.hostname(), z.ipv4(), z.ipv6()]),
  port: z.number().int().min(1).max(65535),
  security: z.enum(["none", "starttls", "tls"]),
  username: z.string().max(255).optional(),
  password: z.string().max(1024).optional(),
  fromEmail: z.email().max(254),
  fromName: z.string().max(GENERAL_NAME_MAX_LENGTH).regex(/^[^\r\n]*$/).optional(),
});
export type SmtpConfigInput = z.infer<typeof smtpConfigSchema>;

export const updateClientBody = z.object({
  name: z.string().min(1).max(GENERAL_NAME_MAX_LENGTH).optional(),
  pushEnabled: z.boolean().optional(),
  requireMfa: z.boolean().optional(),
  inProgressEnabled: z.boolean().optional(),
  dependenciesEnabled: z.boolean().optional(),
  timelineEnabled: z.boolean().optional(),
  mcpPolicy: z.enum(CLIENT_MCP_POLICIES).optional(),
  defaultCompletedCardsActiveDays: z.number().int().min(0).max(365).optional(),
  defaultInactiveCardsDays: z.number().int().min(0).max(365).optional(),
  storageConfig: storageConfigSchema.optional(),
  smtpConfig: smtpConfigSchema.nullable().optional(),
});

export const createClientBody = z.object({
  name: z.string().trim().min(1).max(GENERAL_NAME_MAX_LENGTH),
});
export type CreateClientBody = z.infer<typeof createClientBody>;

export const deleteClientBody = z.object({
  confirmationName: z.string().min(1).max(GENERAL_NAME_MAX_LENGTH),
});
export type DeleteClientBody = z.infer<typeof deleteClientBody>;

export const assignStandaloneBoardGroupBody = z.object({
  groupTitle: z.string().trim().min(1).max(GENERAL_NAME_MAX_LENGTH).nullable(),
});
export type AssignStandaloneBoardGroupBody = z.infer<typeof assignStandaloneBoardGroupBody>;
export type UpdateClientBody = z.infer<typeof updateClientBody>;

export const upgradePlanBody = z.object({
  interval: z.enum(CLIENT_BILLING_INTERVALS),
});
export type UpgradePlanBody = z.infer<typeof upgradePlanBody>;

export const billingCheckoutBody = z.object({
  interval: z.enum(CLIENT_BILLING_INTERVALS),
  // How many seats to purchase. The server floors this at the org's current used-seat count, so a
  // re-purchase after a downgrade can never buy fewer seats than are already assigned.
  seatLimit: z.number().int().positive().max(2147483647),
});
export type BillingCheckoutBody = z.infer<typeof billingCheckoutBody>;

// Set the org's purchased seat capacity (buy more / reduce seats). Only applies to paid subscriptions;
// trials are unlimited until checkout.
export const setSeatCapacityBody = z.object({
  seatLimit: z.number().int().positive().max(2147483647),
});
export type SetSeatCapacityBody = z.infer<typeof setSeatCapacityBody>;

export const billingPortalBody = z
  .object({
    intent: z.enum(["home", "invoices", "cancel_subscription", "payment_method"]).default("home"),
  })
  .optional()
  .default({ intent: "home" });
export type BillingPortalBody = z.infer<typeof billingPortalBody>;

export const testClientSmtpBody = z.object({
  smtpConfig: smtpConfigSchema.optional(),
  to: z.email().max(254),
});
export type TestClientSmtpBody = z.infer<typeof testClientSmtpBody>;

export const testClientStorageBody = z.object({
  storageConfig: s3StorageConfigSchema.optional(),
});
export type TestClientStorageBody = z.infer<typeof testClientStorageBody>;

export const publicClientResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  deploymentMode: deploymentModeSchema,
  pushEnabled: z.boolean(),
  requireMfa: z.boolean(),
  inProgressEnabled: z.boolean(),
  dependenciesEnabled: z.boolean(),
  timelineEnabled: z.boolean(),
  // Hosted only; self-hosted always reports `write` because the policy is not enforced there.
  mcpPolicy: z.enum(CLIENT_MCP_POLICIES),
  defaultCompletedCardsActiveDays: z.number().int().min(0).max(365),
  defaultInactiveCardsDays: z.number().int().min(0).max(365),
  storageConfig: storageConfigSchema,
  storageConfigSource: z.enum(["env", "client"]),
  smtpConfig: smtpConfigSchema.nullable(),
  smtpConfigSource: z.enum(["env", "client"]).nullable(),
  // Display-only seat pricing. monthlyCents is per seat per month; annualCents is the total per seat
  // per year, not a monthly equivalent. Stripe owns what is actually charged.
  proPricing: z.object({
    monthlyCents: z.number().int().nonnegative(),
    annualCents: z.number().int().nonnegative(),
  }).nullable(),
  freePlanLimits: z.object({
    maxBoards: z.number().int().positive(),
    maxOrgMembers: z.number().int().positive(),
    maxEnabledAutomations: z.number().int().positive(),
    maxAutomationExecutionsPerMonth: z.number().int().positive(),
    maxRepeatingCards: z.number().int().positive(),
    apiRequestsPerSecond: z.number().int().positive(),
    apiRequestsPerMinute: z.number().int().positive(),
  }).nullable(),
});
export type PublicClientResponse = z.infer<typeof publicClientResponse>;

export const billingAnalyticsContextResponse = z.object({
  memberCount: z.number().int().nonnegative(),
  activeMemberCount: z.number().int().nonnegative(),
  boardCount: z.number().int().nonnegative(),
});
export type BillingAnalyticsContextResponse = z.infer<typeof billingAnalyticsContextResponse>;

export const billingInfoResponse = z.object({
  billingStatus: z.enum(CLIENT_BILLING_STATUSES),
  billingInterval: z.enum(CLIENT_BILLING_INTERVALS).nullable(),
  // Seats currently occupied (active members + paid guest seats). `seatCount` is kept as a backwards-
  // compatible alias of `usedSeats` for older clients; both carry the same value.
  seatCount: z.number().int().nonnegative(),
  usedSeats: z.number().int().nonnegative(),
  // Effective seat allowance shown to the UI: paid subscription capacity, trial used seats, or the Free cap.
  seatLimit: z.number().int().nonnegative(),
  hasStripeCustomer: z.boolean(),
  hasStripeSubscription: z.boolean(),
  currentPeriodEnd: z.string().nullable(),
  // Display-only seat pricing. monthlyCents is per seat per month; annualCents is the total per seat
  // per year, not a monthly equivalent. Stripe owns what is actually charged.
  proPricing: z.object({
    monthlyCents: z.number().int().nonnegative(),
    annualCents: z.number().int().nonnegative(),
  }),
  // Content-free organisation totals used to attach the same authoritative context to every
  // limit and upgrade event. Optional keeps cached/rolling-deploy clients compatible.
  analyticsContext: billingAnalyticsContextResponse.optional(),
});
export type BillingInfoResponse = z.infer<typeof billingInfoResponse>;

/** Concrete resources affected when a trial organisation falls back to Free. */
export interface BillingDowngradePreviewResponse {
  boards: { id: string; name: string; workspaceName: string }[];
  members: { id: string; displayName: string; email: string }[];
  features: string[];
}

// Response to POST /billing/seats. Same shape as billing info, plus an optional paymentConfirmation: when
// present, the seat increase created a proration invoice that needs the customer to confirm payment in-app
// via Stripe.js (3DS/SCA or a redirect wallet). seatLimit still reflects the OLD capacity until the client
// confirms and calls /billing/seats/confirm.
export const seatChangeResponse = billingInfoResponse.extend({
  paymentConfirmation: z
    .object({ clientSecret: z.string().min(1), publishableKey: z.string().min(1) })
    .nullish(),
});
export type SeatChangeResponse = z.infer<typeof seatChangeResponse>;

export const updateOrgUserBody = z.object({
  role: z.enum(CLIENT_ROLES),
});
export type UpdateOrgUserBody = z.infer<typeof updateOrgUserBody>;

// Plan entitlements surfaced to the client so the UI can gate create affordances. The server is the
// source of truth and still enforces every limit; this payload only drives UX. `null` maxima mean
// unlimited (trial/paid/self-hosted). `limited` is true only for hosted free-tier orgs.
export type Entitlements = {
  tier: "free" | "trial" | "paid";
  // Included so organisation admins can distinguish healthy Pro access from dunning without a
  // separate billing request. Optional for compatibility with older cached auth payloads.
  billingStatus?: ClientBillingStatus;
  // ISO timestamp of when the current trial ends; null unless the org is on a trial. Drives the
  // trial countdown shown on the home page and in organisation settings.
  trialEndsAt: string | null;
  limited: boolean;
  maxBoards: number | null;
  maxOrgMembers: number | null;
  maxEnabledAutomations: number | null;
  maxAutomationExecutionsPerMonth: number | null;
  maxRepeatingCards: number | null;
  guestsAllowed: boolean;
  // Personal API keys and interactive AI agent connections (Claude, ChatGPT, Cursor, the CLI) are
  // available on every plan, metered by the limits below. Workspace API keys and unattended service
  // agents (OAuth client_credentials) stay Pro-only.
  serviceAgentsAllowed: boolean;
  // Agent/API request limits per user on this organisation's boards. Limits follow the organisation
  // that owns the board, so the same user may have different limits in another organisation.
  // Optional for compatibility with cached auth payloads.
  apiRequestsPerSecond?: number;
  apiRequestsPerMinute?: number;
  webhooksAllowed: boolean;
  // Optional for compatibility with cached auth payloads produced before board sync became Pro-only.
  boardSyncAllowed?: boolean;
  /** Saving and using the organisation's own workspace templates. Optional for cached auth payloads. */
  customTemplatesAllowed?: boolean;
};

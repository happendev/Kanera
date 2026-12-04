import { z } from "zod";
import { SERVICE_IMPORT_PROVIDERS, SERVICE_IMPORT_STATUSES } from "../schema/service-import.js";
import { importAttachmentProgress, importResultSummary, trelloImportManifest } from "./imports.js";

/** Cards one service import may read; matches the CSV row cap and Azure DevOps' WIQL result cap. */
export const MAX_SERVICE_IMPORT_CARDS = 20_000;
/** ClickUp lists one import may combine into a single board. */
export const MAX_CLICKUP_IMPORT_LISTS = 25;

const serviceToken = z.string().trim().min(1).max(1_000);

/**
 * An organisation name or any URL a user may paste for it (`https://dev.azure.com/contoso/...`,
 * `contoso.visualstudio.com`). The server always calls `dev.azure.com/{organization}`, so the
 * organisation is all that is kept.
 */
export const azureDevOpsConnectBody = z.object({
  organization: z.string().trim().min(1).max(500),
  token: serviceToken,
});
export type AzureDevOpsConnectBody = z.infer<typeof azureDevOpsConnectBody>;

/** Shared by both services: dates arrive as instants and become calendar dates in this zone. */
const analyzeOptions = {
  includeComments: z.boolean().default(true),
  timezone: z.string().trim().min(1).max(64).default("UTC"),
};

export const azureDevOpsAnalyzeBody = azureDevOpsConnectBody.extend({
  projectId: z.string().trim().min(1).max(200),
  ...analyzeOptions,
});
export type AzureDevOpsAnalyzeBody = z.infer<typeof azureDevOpsAnalyzeBody>;

export const clickUpConnectBody = z.object({ token: serviceToken });
export type ClickUpConnectBody = z.infer<typeof clickUpConnectBody>;

export const clickUpAnalyzeBody = clickUpConnectBody.extend({
  listIds: z.array(z.string().trim().min(1).max(100)).min(1).max(MAX_CLICKUP_IMPORT_LISTS),
  ...analyzeOptions,
});
export type ClickUpAnalyzeBody = z.infer<typeof clickUpAnalyzeBody>;

export const gitHubConnectBody = z.object({ token: serviceToken });
export type GitHubConnectBody = z.infer<typeof gitHubConnectBody>;

/** A GitHub project (v2) is addressed by its GraphQL node id. */
export const gitHubAnalyzeBody = gitHubConnectBody.extend({
  projectId: z.string().trim().min(1).max(200),
  ...analyzeOptions,
});
export type GitHubAnalyzeBody = z.infer<typeof gitHubAnalyzeBody>;

/** Something the user can pick to import: an Azure DevOps or GitHub project, or a ClickUp list. */
export const serviceImportContainer = z.object({
  id: z.string(),
  name: z.string(),
  /** Where it lives, e.g. "Acme workspace / Marketing / Q3"; null when it has no parent. */
  path: z.string().nullable(),
  description: z.string().nullable(),
});
export type ServiceImportContainer = z.infer<typeof serviceImportContainer>;

export const serviceImportContainersResponse = z.object({
  /** The connected account or organisation, shown so users can tell they used the right token. */
  accountName: z.string(),
  containers: z.array(serviceImportContainer),
});
export type ServiceImportContainersResponse = z.infer<typeof serviceImportContainersResponse>;

export const serviceImportManifest = trelloImportManifest.extend({
  source: z.enum(SERVICE_IMPORT_PROVIDERS),
  /** Items the token was not allowed to read (GitHub hides them); they are not in the import. */
  unreadableItems: z.number().int().positive().optional(),
});
export type ServiceImportManifest = z.infer<typeof serviceImportManifest>;

export const serviceImportAnalysisProgress = z.object({
  phase: z.enum(["items", "attachments", "comments", "building"]),
  total: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(),
});
export type ServiceImportAnalysisProgress = z.infer<typeof serviceImportAnalysisProgress>;

export const startServiceImportResponse = z.object({ importId: z.uuid() });
export type StartServiceImportResponse = z.infer<typeof startServiceImportResponse>;

export const serviceImportStatusResponse = z.object({
  provider: z.enum(SERVICE_IMPORT_PROVIDERS),
  status: z.enum(SERVICE_IMPORT_STATUSES),
  sourceName: z.string(),
  error: z.string().nullable(),
  analysis: serviceImportAnalysisProgress.nullable(),
  manifest: serviceImportManifest.nullable(),
  progress: importAttachmentProgress.nullable(),
  result: importResultSummary.nullable(),
});
export type ServiceImportStatusResponse = z.infer<typeof serviceImportStatusResponse>;

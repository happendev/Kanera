import type { CustomFieldTypeName, ServiceImportAnalysisProgress, ServiceImportContainersResponse } from "@kanera/shared/dto";
import { MAX_SERVICE_IMPORT_CARDS } from "@kanera/shared/dto";
import { badRequest } from "../../../lib/errors.js";
import { hexColorToToken } from "../colors.js";
import type { ServiceAttachmentFetcher } from "../kanera-importer.js";
import { mapWithConcurrency } from "../shared.js";
import { ServiceArchiveBuilder, mimeTypeForFileName, type ServiceCard, type ServiceFieldValue } from "./archive-builder.js";
import { htmlImageSources, htmlToMarkdown } from "./html-to-markdown.js";
import { localDate, numericValue, parseInstant, scalarText, serviceFetch, serviceJson } from "./service-http.js";
import type { ServiceAnalysis } from "./types.js";

const API_VERSION = "7.1";
const COMMENTS_API_VERSION = "7.1-preview.4";
const BATCH_SIZE = 200;
const CONCURRENCY = 4;

/**
 * Accepts what people paste for their organisation: `contoso`, `https://dev.azure.com/contoso/Proj`
 * or the legacy `https://contoso.visualstudio.com`. Only the organisation name survives, and every
 * request goes to `https://dev.azure.com/{organisation}`, so the token is only ever sent to
 * Microsoft's own host.
 */
export function azureDevOpsOrganization(input: string): string {
  const raw = input.trim();
  let candidate = raw;
  if (/[/.]/.test(raw)) {
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      const host = url.hostname.toLowerCase();
      if (host === "dev.azure.com") candidate = url.pathname.split("/").find(Boolean) ?? "";
      else if (host.endsWith(".visualstudio.com")) candidate = host.slice(0, -".visualstudio.com".length);
      else candidate = "";
    } catch {
      candidate = "";
    }
  }
  candidate = decodeURIComponent(candidate);
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,49}$/.test(candidate)) throw badRequest("enter an Azure DevOps organization name or URL");
  return candidate;
}

function headers(token: string): Record<string, string> {
  return { Authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}` };
}

function baseUrl(organization: string): string {
  return `https://dev.azure.com/${encodeURIComponent(organization)}`;
}

interface Project { id: string; name: string; description?: string }
interface Identity { id?: string; displayName?: string; uniqueName?: string }
interface Relation { rel: string; url: string; attributes?: { name?: string; resourceCreatedDate?: string; authorizedDate?: string; id?: number } }
interface WorkItem { id: number; fields: Record<string, unknown>; relations?: Relation[] }
interface StateInfo { name: string; color?: string; category?: string }
interface FieldInfo { referenceName: string; name: string; type: string; isIdentity?: boolean; isPicklist?: boolean }
interface CommentInfo { id: number; text?: string; renderedText?: string; format?: string; createdBy?: Identity; createdDate?: string; isDeleted?: boolean }

export async function listAzureDevOpsProjects(organizationInput: string, token: string): Promise<ServiceImportContainersResponse> {
  const organization = azureDevOpsOrganization(organizationInput);
  const projects: Project[] = [];
  let continuation: string | null = null;
  do {
    const query: URLSearchParams = new URLSearchParams({ "api-version": API_VERSION, $top: "500", ...(continuation ? { continuationToken: continuation } : {}) });
    const { data, headers: responseHeaders }: { data: { value: Project[] }; headers: Headers } = await serviceJson<{ value: Project[] }>(`${baseUrl(organization)}/_apis/projects?${query.toString()}`, { headers: headers(token) });
    projects.push(...data.value);
    continuation = responseHeaders.get("x-ms-continuationtoken");
  } while (continuation && projects.length < 5_000);
  projects.sort((a, b) => a.name.localeCompare(b.name));
  return {
    accountName: organization,
    containers: projects.map((project) => ({ id: project.id, name: project.name, path: organization, description: project.description?.trim() || null })),
  };
}

// The order Azure DevOps itself uses for workflow state categories; states become lists in it.
const CATEGORY_ORDER = ["Proposed", "InProgress", "Resolved", "Completed", "Removed"];

/** Built-in fields mapped to dedicated custom fields; everything else under `Custom.` is generic. */
const BUILT_IN_FIELDS: Array<{ reference: string; name: string; type: CustomFieldTypeName }> = [
  { reference: "Microsoft.VSTS.Common.Priority", name: "Priority", type: "select" },
  { reference: "Microsoft.VSTS.Common.Severity", name: "Severity", type: "select" },
  { reference: "Microsoft.VSTS.Scheduling.StoryPoints", name: "Story points", type: "number" },
  { reference: "Microsoft.VSTS.Scheduling.Effort", name: "Effort", type: "number" },
  { reference: "Microsoft.VSTS.Scheduling.Size", name: "Size", type: "number" },
  { reference: "Microsoft.VSTS.Common.BusinessValue", name: "Business value", type: "number" },
  { reference: "Microsoft.VSTS.Scheduling.OriginalEstimate", name: "Original estimate", type: "number" },
  { reference: "Microsoft.VSTS.Scheduling.RemainingWork", name: "Remaining work", type: "number" },
  { reference: "Microsoft.VSTS.Scheduling.CompletedWork", name: "Completed work", type: "number" },
  { reference: "Microsoft.VSTS.Common.ValueArea", name: "Value area", type: "select" },
  { reference: "System.AreaPath", name: "Area path", type: "select" },
  { reference: "System.IterationPath", name: "Iteration", type: "select" },
];

function customFieldType(field: FieldInfo): CustomFieldTypeName | null {
  if (field.isIdentity || field.type === "identity") return "user";
  switch (field.type) {
    case "integer":
    case "double": return field.isPicklist ? "select" : "number";
    case "boolean": return "checkbox";
    case "dateTime": return "date";
    case "string": return field.isPicklist ? "select" : "text";
    case "plainText":
    case "html": return "text";
    default: return null;
  }
}

function identityMember(builder: ServiceArchiveBuilder, value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const identity = value as Identity;
  const key = identity.id ?? identity.uniqueName;
  if (!key) return null;
  return builder.member(key, identity.displayName ?? identity.uniqueName ?? key, { email: identity.uniqueName ?? null, username: identity.uniqueName ?? null });
}

function sectionedDescription(fields: Record<string, unknown>): { markdown: string; html: string } {
  const sections: Array<[string | null, unknown]> = [
    [null, fields["System.Description"]],
    ["Repro steps", fields["Microsoft.VSTS.TCM.ReproSteps"]],
    ["Acceptance criteria", fields["Microsoft.VSTS.Common.AcceptanceCriteria"]],
    ["System info", fields["Microsoft.VSTS.TCM.SystemInfo"]],
  ];
  const html = sections.map(([, value]) => (typeof value === "string" ? value : "")).join("\n");
  const markdown = sections
    .map(([heading, value]) => {
      const text = typeof value === "string" ? htmlToMarkdown(value) : "";
      return text ? (heading ? `## ${heading}\n\n${text}` : text) : "";
    })
    .filter(Boolean)
    .join("\n\n");
  return { markdown, html };
}

function attachmentId(url: string): string {
  return /\/attachments\/([0-9a-f-]{36})/i.exec(url)?.[1] ?? url;
}

/** Reads a whole Azure DevOps project into a board archive; work item states become lists. */
export async function analyzeAzureDevOpsProject(args: {
  organization: string;
  token: string;
  projectId: string;
  includeComments: boolean;
  timezone: string;
  workspaceId: string;
  now: Date;
  onProgress: (progress: ServiceImportAnalysisProgress) => Promise<void>;
}): Promise<ServiceAnalysis> {
  const organization = azureDevOpsOrganization(args.organization);
  const auth = headers(args.token);
  const base = baseUrl(organization);
  const { data: project } = await serviceJson<Project>(`${base}/_apis/projects/${encodeURIComponent(args.projectId)}?api-version=${API_VERSION}`, { headers: auth });
  const projectBase = `${base}/${encodeURIComponent(project.id)}`;

  // The hidden category holds tooling types (code reviews, feedback requests, test artefacts) that
  // never appear on a board.
  const projectFilter = "[System.TeamProject] = @project AND [System.WorkItemType] NOT IN GROUP 'Microsoft.HiddenCategory'";
  const queryIds = async (afterId?: number) => {
    const after = afterId === undefined ? "" : ` AND [System.Id] > ${afterId}`;
    const top = afterId === undefined ? MAX_SERVICE_IMPORT_CARDS : 1;
    const { data } = await serviceJson<{ workItems: Array<{ id: number }> }>(`${projectBase}/_apis/wit/wiql?api-version=${API_VERSION}&$top=${top}`, {
      method: "POST",
      headers: auth,
      body: { query: `SELECT [System.Id] FROM WorkItems WHERE ${projectFilter}${after} ORDER BY [System.Id]` },
    });
    return data.workItems.map((item) => item.id);
  };
  const ids = await queryIds();
  if (ids.length === 0) throw badRequest("this project has no work items to import");
  // WIQL caps the first page at 20,000. One more ID distinguishes a complete project at the limit.
  if (ids.length === MAX_SERVICE_IMPORT_CARDS && (await queryIds(ids.at(-1)!)).length) {
    throw badRequest(`the project has more than ${MAX_SERVICE_IMPORT_CARDS.toLocaleString()} items`);
  }

  const batches: number[][] = [];
  for (let index = 0; index < ids.length; index += BATCH_SIZE) batches.push(ids.slice(index, index + BATCH_SIZE));
  let processed = 0;
  await args.onProgress({ phase: "items", total: ids.length, processed });
  const items = (await mapWithConcurrency(batches, CONCURRENCY, async (batch) => {
    const { data } = await serviceJson<{ value: WorkItem[] }>(`${projectBase}/_apis/wit/workitemsbatch?api-version=${API_VERSION}`, {
      method: "POST",
      headers: auth,
      body: { ids: batch, $expand: "relations", errorPolicy: "omit" },
    });
    processed += batch.length;
    await args.onProgress({ phase: "items", total: ids.length, processed });
    return data.value.filter(Boolean);
  })).flat();

  const types = Array.from(new Set(items.map((item) => scalarText(item.fields["System.WorkItemType"])).filter(Boolean)));
  const [typeInfo, fieldInfo] = await Promise.all([
    serviceJson<{ value: Array<{ name: string; color?: string; states?: StateInfo[] }> }>(`${projectBase}/_apis/wit/workitemtypes?api-version=${API_VERSION}`, { headers: auth }).then((result) => result.data.value),
    serviceJson<{ value: FieldInfo[] }>(`${projectBase}/_apis/wit/fields?api-version=${API_VERSION}`, { headers: auth }).then((result) => result.data.value),
  ]);
  const statesByType = new Map<string, StateInfo[]>();
  await mapWithConcurrency(types, CONCURRENCY, async (type) => {
    const known = typeInfo.find((info) => info.name === type)?.states;
    if (known?.length) {
      statesByType.set(type, known);
      return;
    }
    const { data } = await serviceJson<{ value: StateInfo[] }>(`${projectBase}/_apis/wit/workitemtypes/${encodeURIComponent(type)}/states?api-version=${API_VERSION}`, { headers: auth });
    statesByType.set(type, data.value);
  });

  const builder = new ServiceArchiveBuilder({
    provider: "azure-devops",
    workspaceId: args.workspaceId,
    boardName: project.name,
    boardDescription: project.description?.trim() || null,
    timezone: args.timezone,
    now: args.now,
  });

  // Lists: one per distinct state name, ordered by state category, so "New / Active / Resolved /
  // Closed" read left to right whatever mix of work item types the project uses.
  const stateByName = new Map<string, StateInfo & { order: number }>();
  let firstSeen = 0;
  for (const type of types) {
    for (const state of statesByType.get(type) ?? []) {
      if (!stateByName.has(state.name.toLocaleLowerCase())) stateByName.set(state.name.toLocaleLowerCase(), { ...state, order: firstSeen++ });
    }
  }
  const usedStates = new Set(items.map((item) => scalarText(item.fields["System.State"]).toLocaleLowerCase()));
  const states = Array.from(stateByName.values())
    .filter((state) => usedStates.has(state.name.toLocaleLowerCase()))
    .sort((a, b) => {
      const category = (state: StateInfo) => {
        const index = CATEGORY_ORDER.indexOf(state.category ?? "");
        return index === -1 ? 1.5 : index;
      };
      return category(a) - category(b) || a.order - b.order;
    });
  for (const state of states) {
    builder.list(state.name.toLocaleLowerCase(), state.name, {
      color: hexColorToToken(state.color),
      inProgress: state.category === "InProgress",
      // Removed work is kept in the source for history; offer it, but skipped by default.
      closed: state.category === "Removed",
    });
  }
  const categoryByState = new Map(states.map((state) => [state.name.toLocaleLowerCase(), state.category ?? ""]));

  // Work item types read as labels on a card ("Bug", "User Story"), in the type's own colour.
  const typeColor = new Map(typeInfo.map((info) => [info.name, hexColorToToken(info.color)]));
  const fieldNames = new Map(fieldInfo.map((field) => [field.referenceName, field]));

  // Only fields that carry a value somewhere become custom fields, so a project does not import
  // dozens of empty process fields.
  const presentFields = new Set<string>();
  for (const item of items) for (const [reference, value] of Object.entries(item.fields)) if (value !== null && value !== "" && value !== undefined) presentFields.add(reference);
  const customFieldDefinitions: Array<{ reference: string; name: string; type: CustomFieldTypeName }> = [
    ...BUILT_IN_FIELDS.filter((field) => presentFields.has(field.reference)),
    ...Array.from(presentFields)
      .filter((reference) => reference.startsWith("Custom."))
      .flatMap((reference) => {
        const info = fieldNames.get(reference);
        const type = info ? customFieldType(info) : null;
        return info && type ? [{ reference, name: info.name, type }] : [];
      }),
  ];
  // Area and iteration only help when they distinguish work items.
  const distinct = (reference: string) => new Set(items.map((item) => item.fields[reference]).filter(Boolean)).size;
  const definitions = customFieldDefinitions.filter((field) => !["System.AreaPath", "System.IterationPath"].includes(field.reference) || distinct(field.reference) > 1);
  const fieldIdByReference = new Map(definitions.map((field) => [field.reference, builder.field(field.reference, field.name, field.type, { sourceType: field.reference })]));
  const hasParent = items.some((item) => item.fields["System.Parent"]);
  const parentFieldId = hasParent ? builder.field("System.Parent", "Parent", "text", { sourceType: "System.Parent" }) : null;
  const titleById = new Map(items.map((item) => [item.id, scalarText(item.fields["System.Title"])]));

  // Backlog order is the closest thing to card order a project has.
  const rank = (item: WorkItem) => Number(item.fields["Microsoft.VSTS.Common.BacklogPriority"] ?? item.fields["Microsoft.VSTS.Common.StackRank"] ?? Number.MAX_SAFE_INTEGER);
  items.sort((a, b) => rank(a) - rank(b) || a.id - b.id);

  const cardsById = new Map<number, ServiceCard>();
  for (const item of items) {
    const fields = item.fields;
    const state = scalarText(fields["System.State"]).toLocaleLowerCase();
    if (!builder.hasList(state)) builder.list(state || "imported", (scalarText(fields["System.State"]) || "Imported"));
    const category = categoryByState.get(state);
    const createdAt = parseInstant(fields["System.CreatedDate"]) ?? args.now;
    const updatedAt = parseInstant(fields["System.ChangedDate"]) ?? createdAt;
    const type = scalarText(fields["System.WorkItemType"]);
    const labelIds = [
      type ? builder.label(type, typeColor.get(type) ?? null) : null,
      ...scalarText(fields["System.Tags"]).split(";").map((tag) => builder.label(tag)),
    ].filter((id): id is string => !!id);
    const assignee = identityMember(builder, fields["System.AssignedTo"]);
    const createdBy = identityMember(builder, fields["System.CreatedBy"]);
    const due = parseInstant(fields["Microsoft.VSTS.Scheduling.DueDate"] ?? fields["Microsoft.VSTS.Scheduling.TargetDate"] ?? fields["Microsoft.VSTS.Scheduling.FinishDate"]);
    const start = parseInstant(fields["Microsoft.VSTS.Scheduling.StartDate"]);
    const completedAt = category === "Completed"
      ? parseInstant(fields["Microsoft.VSTS.Common.ClosedDate"]) ?? parseInstant(fields["Microsoft.VSTS.Common.StateChangeDate"]) ?? updatedAt
      : null;

    const fieldValues: NonNullable<ServiceCard["fieldValues"]> = [];
    for (const definition of definitions) {
      const fieldId = fieldIdByReference.get(definition.reference)!;
      const raw = fields[definition.reference];
      if (raw === null || raw === undefined || raw === "") continue;
      let value: ServiceFieldValue | null;
      if (definition.type === "select") {
        const optionId = builder.option(fieldId, scalarText(raw));
        value = optionId ? { type: "options", optionIds: [optionId] } : null;
      } else if (definition.type === "number") {
        const number = numericValue(raw);
        value = number === null ? null : { type: "number", value: number };
      } else if (definition.type === "checkbox") {
        value = { type: "checkbox", value: raw === true || raw === "true" };
      } else if (definition.type === "date") {
        const date = localDate(parseInstant(raw), args.timezone);
        value = date ? { type: "date", value: date } : null;
      } else if (definition.type === "user") {
        const member = identityMember(builder, raw);
        value = member ? { type: "users", memberIds: [member] } : null;
      } else {
        const text = typeof raw === "string" && /<[a-z][\s\S]*>/i.test(raw) ? htmlToMarkdown(raw) : scalarText(raw);
        value = text ? { type: "text", value: text } : null;
      }
      if (value) fieldValues.push({ fieldId, ...value });
    }
    const parentId = Number(fields["System.Parent"]);
    if (parentFieldId && parentId) fieldValues.push({ fieldId: parentFieldId, type: "text", value: `#${parentId} ${titleById.get(parentId) ?? ""}`.trim() });

    const description = sectionedDescription(fields);
    const relationAttachments = (item.relations ?? []).filter((relation) => relation.rel === "AttachedFile");
    const knownAttachmentIds = new Set(relationAttachments.map((relation) => attachmentId(relation.url)));
    const card: ServiceCard = {
      id: String(item.id),
      listId: `list:${state || "imported"}`,
      title: scalarText(fields["System.Title"]),
      description: description.markdown || null,
      createdAt,
      updatedAt,
      createdById: createdBy,
      dueDate: localDate(due, args.timezone),
      startDate: localDate(start, args.timezone),
      completedAt,
      labelIds,
      assigneeIds: assignee ? [assignee] : [],
      fieldValues,
      comments: [],
      attachments: [
        ...relationAttachments.map((relation) => {
          const fileName = relation.attributes?.name ?? "attachment";
          return {
            id: `${item.id}:${attachmentId(relation.url)}`,
            url: relation.url,
            fileName,
            mimeType: mimeTypeForFileName(fileName),
            createdAt: parseInstant(relation.attributes?.resourceCreatedDate ?? relation.attributes?.authorizedDate) ?? createdAt,
          };
        }),
        // Pasted images live only in the HTML; copy them so the rewritten description shows them.
        ...htmlImageSources(description.html)
          .filter((src) => isAzureDevOpsAttachmentUrl(src) && !knownAttachmentIds.has(attachmentId(src)))
          .map((src) => {
            const fileName = new URL(src).searchParams.get("fileName") ?? "image.png";
            return { id: `${item.id}:${attachmentId(src)}`, url: src, fileName, mimeType: mimeTypeForFileName(fileName), createdAt, inline: true };
          }),
      ],
    };
    cardsById.set(item.id, card);
  }

  if (args.includeComments) {
    const commented = items.filter((item) => Number(item.fields["System.CommentCount"] ?? 0) > 0);
    let done = 0;
    await args.onProgress({ phase: "comments", total: commented.length, processed: 0 });
    await mapWithConcurrency(commented, CONCURRENCY, async (item) => {
      const card = cardsById.get(item.id)!;
      let continuation: string | null = null;
      do {
        const query: URLSearchParams = new URLSearchParams({ "api-version": COMMENTS_API_VERSION, $top: "200", order: "asc", $expand: "renderedText", ...(continuation ? { continuationToken: continuation } : {}) });
        const { data }: { data: { comments: CommentInfo[]; continuationToken?: string } } = await serviceJson<{ comments: CommentInfo[]; continuationToken?: string }>(`${projectBase}/_apis/wit/workItems/${item.id}/comments?${query.toString()}`, { headers: auth });
        for (const comment of data.comments) {
          if (comment.isDeleted) continue;
          // Comments are HTML unless the organisation switched to markdown comments.
          const html = comment.format === "markdown" ? comment.renderedText ?? "" : comment.text ?? comment.renderedText ?? "";
          const body = comment.format === "markdown" ? comment.text ?? "" : htmlToMarkdown(html);
          const commentId = `${item.id}:${comment.id}`;
          card.comments!.push({ id: commentId, authorId: identityMember(builder, comment.createdBy), authorName: comment.createdBy?.displayName ?? null, body, createdAt: parseInstant(comment.createdDate) ?? card.createdAt });
          for (const src of htmlImageSources(html).filter(isAzureDevOpsAttachmentUrl)) {
            const fileName = new URL(src).searchParams.get("fileName") ?? "image.png";
            card.attachments!.push({ id: `${commentId}:${attachmentId(src)}`, url: src, fileName, mimeType: mimeTypeForFileName(fileName), createdAt: parseInstant(comment.createdDate) ?? card.createdAt, commentId });
          }
        }
        continuation = data.continuationToken ?? null;
      } while (continuation);
      done += 1;
      await args.onProgress({ phase: "comments", total: commented.length, processed: done });
    });
  }

  await args.onProgress({ phase: "building", total: items.length, processed: items.length });
  for (const item of items) builder.card(cardsById.get(item.id)!);
  return { ...builder.build(), sourceName: `${organization} / ${project.name}` };
}

function isAzureDevOpsAttachmentUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) && /\/_apis\/wit\/attachments\//i.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Attachment downloads need the token, which commit receives again rather than reading it from
 * storage. Only Azure DevOps attachment URLs get it; anything else falls through to the importer's
 * ordinary unauthenticated fetch.
 */
export function azureDevOpsAttachmentFetcher(token: string): ServiceAttachmentFetcher {
  return async (url, maxBytes) => {
    if (!isAzureDevOpsAttachmentUrl(url.toString())) return null;
    const download = new URL(url);
    download.searchParams.set("download", "true");
    download.searchParams.set("api-version", API_VERSION);
    const response = await serviceFetch(download.toString(), { headers: { ...headers(token), Accept: "application/octet-stream" }, maxBytes });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
}

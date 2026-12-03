import type { ColorToken } from "@kanera/shared/colors";
import type { ServiceImportAnalysisProgress, ServiceImportContainersResponse } from "@kanera/shared/dto";
import { MAX_SERVICE_IMPORT_CARDS } from "@kanera/shared/dto";
import { badRequest } from "../../../lib/errors.js";
import { hexColorToToken } from "../colors.js";
import { outboundHttpClient } from "../../../lib/outbound-http.js";
import type { ServiceAttachmentFetcher } from "../kanera-importer.js";
import { mapWithConcurrency } from "../shared.js";
import { ServiceArchiveBuilder, mimeTypeForFileName, type ServiceCard } from "./archive-builder.js";
import { htmlImagesToMarkdown } from "./html-to-markdown.js";
import { ServiceAuthError, numericValue, parseInstant, serviceJson } from "./service-http.js";
import type { ServiceAnalysis } from "./types.js";

/**
 * GitHub Projects (the "new" projects, ProjectV2). They exist only in the GraphQL API. Classic
 * tokens need `read:project`, plus `repo` to read issues from private repositories; items the token
 * cannot see come back as REDACTED and are skipped.
 */
const API = "https://api.github.com/graphql";
// GitHub's secondary rate limits penalise concurrent GraphQL requests from one token.
const CONCURRENCY = 2;
const ITEMS_PER_PAGE = 50;
const INLINE_COMMENTS = 30;

interface GraphQLError { type?: string; message?: string }

async function graphql<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const { data } = await serviceJson<{ data?: T | null; errors?: GraphQLError[] }>(API, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "Kanera" },
    body: { query, variables },
  });
  const errors = data.errors ?? [];
  if (errors.some((error) => error.type === "INSUFFICIENT_SCOPES")) throw new ServiceAuthError("insufficient scopes");
  if (errors.some((error) => error.type === "NOT_FOUND") && !data.data) throw badRequest("the requested item was not found in the connected service");
  // Partial errors are normal here: an organisation that enforces SAML SSO hides its projects from
  // an unauthorised token but the rest of the answer is still good.
  if (!data.data) throw new Error(`GitHub GraphQL request failed: ${errors.map((error) => error.type ?? error.message).join(", ")}`);
  return data.data;
}

interface Actor { login?: string | null; name?: string | null }
interface Owner { login?: string }
interface ProjectSummary { id: string; title: string; number: number; closed: boolean; shortDescription?: string | null; owner?: Owner | null; items?: { totalCount: number } }

// No `email`: GitHub refuses the whole query without the `user:email` scope, which the import does
// not ask for, and the field only ever holds the address a person chose to make public.
const ACTOR = "login ... on User { name }";
const PROJECT_SUMMARY = "id title number closed shortDescription owner { ... on User { login } ... on Organization { login } } items { totalCount }";

export async function listGitHubProjects(token: string): Promise<ServiceImportContainersResponse> {
  const data = await graphql<{
    viewer: Actor & {
      projectsV2: { nodes: Array<ProjectSummary | null> };
      organizations: { nodes: Array<{ login: string; projectsV2?: { nodes: Array<ProjectSummary | null> } | null } | null> };
    };
  }>(token, `query {
    viewer {
      login name
      projectsV2(first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PROJECT_SUMMARY} } }
      organizations(first: 100) { nodes { login projectsV2(first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PROJECT_SUMMARY} } } } }
    }
  }`);
  const projects = [
    ...data.viewer.projectsV2.nodes,
    ...data.viewer.organizations.nodes.flatMap((organization) => organization?.projectsV2?.nodes ?? []),
  ].filter((project): project is ProjectSummary => !!project);
  const seen = new Set<string>();
  const containers = projects.filter((project) => !seen.has(project.id) && !!seen.add(project.id))
    // Open projects first; a closed project is still importable, just rarely the one wanted.
    .sort((a, b) => Number(a.closed) - Number(b.closed) || (a.owner?.login ?? "").localeCompare(b.owner?.login ?? "") || a.title.localeCompare(b.title))
    .map((project) => ({
      id: project.id,
      name: project.title,
      path: `${project.owner?.login ?? data.viewer.login ?? ""} #${project.number}`.trim(),
      description: project.items?.totalCount ? `${project.items.totalCount}` : null,
    }));
  return { accountName: data.viewer.login ?? data.viewer.name ?? "GitHub", containers };
}

interface FieldConfig {
  id?: string;
  name?: string;
  dataType?: string;
  options?: Array<{ id: string; name: string; color?: string | null }>;
  configuration?: { iterations?: Array<{ id: string; title: string; startDate?: string }>; completedIterations?: Array<{ id: string; title: string; startDate?: string }> };
}
interface Project {
  title: string;
  shortDescription?: string | null;
  owner?: Owner | null;
  fields: { nodes: Array<FieldConfig | null> };
  views: { nodes: Array<{ layout?: string; verticalGroupByFields?: { nodes: Array<{ id?: string } | null> } | null } | null> };
}
interface Comment { id: string; body?: string | null; createdAt?: string | null; author?: Actor | null }
interface CommentPage { totalCount?: number; pageInfo?: { hasNextPage: boolean; endCursor?: string | null }; nodes?: Array<Comment | null> }
interface Content {
  __typename?: "DraftIssue" | "Issue" | "PullRequest";
  id?: string;
  number?: number;
  title?: string;
  body?: string | null;
  url?: string;
  closed?: boolean;
  closedAt?: string | null;
  mergedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  author?: Actor | null;
  creator?: Actor | null;
  assignees?: { nodes?: Array<Actor | null> };
  labels?: { nodes?: Array<{ name: string; color?: string | null } | null> };
  milestone?: { title: string } | null;
  repository?: { nameWithOwner: string } | null;
  comments?: CommentPage;
}
interface FieldValue {
  text?: string | null;
  number?: number | null;
  date?: string | null;
  optionId?: string | null;
  name?: string | null;
  iterationId?: string | null;
  title?: string | null;
  field?: { id?: string } | null;
}
interface Item {
  id: string;
  type: "DRAFT_ISSUE" | "ISSUE" | "PULL_REQUEST" | "REDACTED";
  isArchived?: boolean;
  createdAt: string;
  updatedAt: string;
  creator?: Actor | null;
  fieldValues?: { nodes?: Array<FieldValue | null> };
  content?: Content | null;
}

const FIELD_REF = "field { ... on ProjectV2FieldCommon { id } }";
const COMMENTS = `comments(first: ${INLINE_COMMENTS}) @include(if: $withComments) { totalCount pageInfo { hasNextPage endCursor } nodes { id body createdAt author { ${ACTOR} } } }`;
const SHARED_CONTENT = `id number title body url closed closedAt createdAt updatedAt author { ${ACTOR} }
  assignees(first: 20) { nodes { ${ACTOR} } } labels(first: 30) { nodes { name color } }
  milestone { title } repository { nameWithOwner } ${COMMENTS}`;

const PROJECT_QUERY = `query($id: ID!) { node(id: $id) { ... on ProjectV2 {
  title shortDescription owner { ... on User { login } ... on Organization { login } }
  fields(first: 50) { nodes {
    ... on ProjectV2Field { id name dataType }
    ... on ProjectV2SingleSelectField { id name dataType options { id name color } }
    ... on ProjectV2IterationField { id name dataType configuration { iterations { id title startDate } completedIterations { id title startDate } } }
  } }
  views(first: 20) { nodes { layout verticalGroupByFields(first: 1) { nodes { ... on ProjectV2FieldCommon { id } } } } }
} } }`;

const ITEMS_QUERY = `query($id: ID!, $cursor: String, $withComments: Boolean!) { node(id: $id) { ... on ProjectV2 {
  items(first: ${ITEMS_PER_PAGE}, after: $cursor, archivedStates: [ARCHIVED, NOT_ARCHIVED]) {
    totalCount pageInfo { hasNextPage endCursor }
    nodes {
      id type isArchived createdAt updatedAt creator { ${ACTOR} }
      fieldValues(first: 50) { nodes {
        ... on ProjectV2ItemFieldTextValue { text ${FIELD_REF} }
        ... on ProjectV2ItemFieldNumberValue { number ${FIELD_REF} }
        ... on ProjectV2ItemFieldDateValue { date ${FIELD_REF} }
        ... on ProjectV2ItemFieldSingleSelectValue { optionId name ${FIELD_REF} }
        ... on ProjectV2ItemFieldIterationValue { iterationId title ${FIELD_REF} }
      } }
      content {
        __typename
        ... on DraftIssue { title body createdAt updatedAt creator { ${ACTOR} } assignees(first: 20) { nodes { ${ACTOR} } } }
        ... on Issue { ${SHARED_CONTENT} }
        ... on PullRequest { ${SHARED_CONTENT} mergedAt }
      }
    }
  }
} } }`;

const MORE_COMMENTS_QUERY = `query($id: ID!, $cursor: String) { node(id: $id) {
  ... on Issue { comments(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { id body createdAt author { ${ACTOR} } } } }
  ... on PullRequest { comments(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { id body createdAt author { ${ACTOR} } } } }
} }`;

const OPTION_COLORS: Record<string, ColorToken> = {
  BLUE: "blue", GRAY: "gray", GREEN: "green", ORANGE: "orange", PINK: "pink", PURPLE: "purple", RED: "red", YELLOW: "yellow",
};
// Fields GitHub fills from the issue itself (title, assignees, labels...) are read from the content,
// not from the project's field values.
const CUSTOM_FIELD_TYPES = new Set(["TEXT", "NUMBER", "DATE", "SINGLE_SELECT", "ITERATION"]);
const DUE_FIELD = /\b(due|target|deadline|end|finish)\b/i;
const START_FIELD = /\bstart\b/i;
const DONE_OPTION = /^(done|complete|completed|closed|shipped|released)$/i;

// Files uploaded into issues, pull requests and comments: today's `user-attachments` links, the
// 2023-24 repository-scoped `assets` links, and older public `user-images` links.
const FILE_LINK = /https:\/\/(?:github\.com\/(?:user-attachments\/(?:assets\/[0-9a-f-]{36}|files\/\d+\/[^\s)"'<>\]]+)|[\w.-]+\/[\w.-]+\/assets\/\d+\/[0-9a-f-]{36})|user-images\.githubusercontent\.com\/\d+\/[^\s)"'<>\]]+)/gi;
// Where github.com sends an authorised download: short-lived signed object-storage URLs.
const DOWNLOAD_HOSTS = /^(?:[\w-]+\.s3\.amazonaws\.com|objects\.githubusercontent\.com|private-user-images\.githubusercontent\.com)$/i;

function isGitHubFileLink(url: URL): boolean {
  return url.protocol === "https:" && url.hostname === "github.com" && /^\/(?:user-attachments\/(?:assets|files)\/|[\w.-]+\/[\w.-]+\/assets\/\d+\/)/.test(url.pathname);
}

/**
 * The text of the first `[text](url)` link to `url`. Found by position, not by a pattern: issue
 * bodies are other people's text, and a pattern that retries from every "[" in a body full of them
 * takes seconds per link.
 */
function linkText(markdown: string, url: string): string | undefined {
  const target = `](${url})`;
  for (let at = markdown.indexOf(target); at !== -1; at = markdown.indexOf(target, at + 1)) {
    // The text runs from the first "[" after the previous "]" up to this one.
    const open = markdown.indexOf("[", at === 0 ? 0 : markdown.lastIndexOf("]", at - 1) + 1);
    if (open !== -1 && open < at) return markdown.slice(open + 1, at);
  }
  return undefined;
}

/** Files linked from a markdown body, named from their link text where the link has no name. */
function fileLinks(markdown: string): Array<{ url: string; fileName: string; mimeType: string }> {
  const links = new Map<string, { url: string; fileName: string; mimeType: string }>();
  for (const match of markdown.matchAll(FILE_LINK)) {
    const url = match[0];
    if (links.has(url)) continue;
    const path = new URL(url).pathname;
    const named = /\/(?:files\/\d+|\d+)\/([^/]+)$/.exec(path)?.[1];
    if (named && !/^[0-9a-f-]{36}$/.test(named)) {
      const fileName = decodeURIComponent(named);
      links.set(url, { url, fileName, mimeType: mimeTypeForFileName(fileName) });
      continue;
    }
    // `assets` links name nothing; the alt text is the only label, and the type is learned on
    // download (it may be a screenshot or a screen recording).
    const alt = linkText(markdown, url)?.trim();
    const known = alt && mimeTypeForFileName(alt) !== "application/octet-stream";
    links.set(url, { url, fileName: known ? alt : (alt || "image").replace(/\./g, "-"), mimeType: known ? mimeTypeForFileName(alt) : "application/octet-stream" });
  }
  return Array.from(links.values());
}

/**
 * GitHub serves uploaded files only to people who can see the repository: github.com answers an
 * authorised request with a redirect to a signed download that lasts five minutes, so the
 * redirect is followed here, without the token, immediately.
 */
export function gitHubAttachmentFetcher(token: string): ServiceAttachmentFetcher {
  return async (url, maxBytes) => {
    if (!isGitHubFileLink(url)) return null;
    const first = await outboundHttpClient.fetch(url, { redirect: "manual", headers: { Authorization: `Bearer ${token}`, "User-Agent": "Kanera" } }, { timeoutMs: 30_000, maxResponseBytes: 64 * 1024 });
    const location = first.headers.get("location");
    if (first.status < 300 || first.status >= 400 || !location) throw new Error(`HTTP ${first.status}`);
    const target = new URL(location, url);
    if (target.protocol !== "https:" || !DOWNLOAD_HOSTS.test(target.hostname)) throw new Error("unexpected download host");
    const response = await outboundHttpClient.fetch(target, {}, { timeoutMs: 60_000, maxResponseBytes: maxBytes });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { buffer: Buffer.from(await response.arrayBuffer()), mimeType: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || null };
  };
}

function memberFor(builder: ServiceArchiveBuilder, actor: Actor | null | undefined): string | null {
  if (!actor?.login) return null;
  return builder.member(actor.login, actor.name || actor.login, { username: actor.login });
}

/** Reads one GitHub project into a board archive; the board view's column field becomes lists. */
export async function analyzeGitHubProject(args: {
  token: string;
  projectId: string;
  includeComments: boolean;
  timezone: string;
  workspaceId: string;
  now: Date;
  onProgress: (progress: ServiceImportAnalysisProgress) => Promise<void>;
}): Promise<ServiceAnalysis> {
  const { node: project } = await graphql<{ node: Project | null }>(args.token, PROJECT_QUERY, { id: args.projectId });
  if (!project?.fields) throw badRequest("the requested item was not found in the connected service");

  const items: Item[] = [];
  let unreadable = 0;
  for (let cursor: string | null = null; ;) {
    const page: { node: { items: { totalCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<Item | null> } } } =
      await graphql(args.token, ITEMS_QUERY, { id: args.projectId, cursor, withComments: args.includeComments });
    const { totalCount, pageInfo, nodes } = page.node.items;
    if (totalCount > MAX_SERVICE_IMPORT_CARDS) throw badRequest(`the project has more than ${MAX_SERVICE_IMPORT_CARDS.toLocaleString()} items`);
    const readable = nodes.filter((item): item is Item => !!item && item.type !== "REDACTED" && !!item.content);
    unreadable += nodes.length - readable.length;
    items.push(...readable);
    await args.onProgress({ phase: "items", total: totalCount, processed: Math.min(items.length + unreadable, totalCount) });
    if (!pageInfo.hasNextPage || !pageInfo.endCursor) break;
    cursor = pageInfo.endCursor;
  }
  if (items.length === 0) throw badRequest("the project has no items this token can read");

  const fields = project.fields.nodes.filter((field): field is FieldConfig & { id: string; name: string } => !!field?.id && !!field.name);
  const singleSelects = fields.filter((field) => field.dataType === "SINGLE_SELECT");
  // Columns follow the first board view's "Column by" field, as people saw the project; projects
  // without a board view fall back to Status, the field GitHub creates for every project.
  const boardColumnId = project.views.nodes.find((view) => view?.layout === "BOARD_LAYOUT")?.verticalGroupByFields?.nodes[0]?.id;
  const columnField = singleSelects.find((field) => field.id === boardColumnId)
    ?? singleSelects.find((field) => field.name.trim().toLocaleLowerCase() === "status");

  const owner = project.owner?.login;
  const builder = new ServiceArchiveBuilder({
    provider: "github",
    workspaceId: args.workspaceId,
    boardName: project.title,
    boardDescription: project.shortDescription?.trim() || null,
    timezone: args.timezone,
    now: args.now,
  });

  const valueOf = (item: Item, fieldId: string) => item.fieldValues?.nodes?.find((value) => value?.field?.id === fieldId) ?? null;
  const NO_COLUMN = "none";
  const listKeyOf = (item: Item): string => {
    if (columnField) {
      const optionId = valueOf(item, columnField.id)?.optionId;
      return optionId && columnField.options?.some((option) => option.id === optionId) ? optionId : NO_COLUMN;
    }
    return item.content?.closed ? "closed" : "open";
  };
  if (columnField) {
    // GitHub shows items without a value in a leading "No Status" column; keep that order.
    if (items.some((item) => listKeyOf(item) === NO_COLUMN)) builder.list(NO_COLUMN, `No ${columnField.name}`);
    for (const option of columnField.options ?? []) builder.list(option.id, option.name, { color: OPTION_COLORS[option.color ?? ""] ?? null });
  } else {
    builder.list("open", "Open");
    builder.list("closed", "Closed", { color: "purple" });
  }

  const dateFields = fields.filter((field) => field.dataType === "DATE");
  const dueField = dateFields.find((field) => DUE_FIELD.test(field.name));
  const startField = dateFields.find((field) => field !== dueField && START_FIELD.test(field.name));
  const fieldIds = new Map<string, string>();
  for (const field of fields) {
    if (!CUSTOM_FIELD_TYPES.has(field.dataType ?? "") || field === columnField || field === dueField || field === startField) continue;
    if (!items.some((item) => valueOf(item, field.id))) continue;
    if (field.dataType === "SINGLE_SELECT") {
      const fieldId = builder.field(field.id, field.name, "select", { sourceType: "single_select" });
      for (const option of field.options ?? []) builder.option(fieldId, option.name, OPTION_COLORS[option.color ?? ""] ?? null, option.id);
      fieldIds.set(field.id, fieldId);
    } else if (field.dataType === "ITERATION") {
      const fieldId = builder.field(field.id, field.name, "select", { sourceType: "iteration" });
      const iterations = [...(field.configuration?.completedIterations ?? []), ...(field.configuration?.iterations ?? [])]
        .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""));
      for (const iteration of iterations) builder.option(fieldId, iteration.title, null, iteration.id);
      fieldIds.set(field.id, fieldId);
    } else {
      fieldIds.set(field.id, builder.field(field.id, field.name, field.dataType === "NUMBER" ? "number" : field.dataType === "DATE" ? "date" : "text", { sourceType: field.dataType!.toLowerCase() }));
    }
  }
  const repositories = new Set(items.map((item) => item.content?.repository?.nameWithOwner).filter(Boolean));
  const repositoryFieldId = repositories.size > 1 ? builder.field("repository", "Repository", "select", { sourceType: "repository" }) : null;
  const milestoneFieldId = items.some((item) => item.content?.milestone) ? builder.field("milestone", "Milestone", "select", { sourceType: "milestone" }) : null;
  const linkFieldId = items.some((item) => item.content?.url) ? builder.field("url", "GitHub link", "url", { sourceType: "url" }) : null;

  const addComment = (comments: NonNullable<ServiceCard["comments"]>, attachments: NonNullable<ServiceCard["attachments"]>, comment: Comment, fallback: Date) => {
    const body = htmlImagesToMarkdown(comment.body ?? "");
    const at = parseInstant(comment.createdAt) ?? fallback;
    const authorId = memberFor(builder, comment.author);
    comments.push({ id: comment.id, authorId, authorName: comment.author?.name || comment.author?.login || null, body, createdAt: at });
    for (const link of fileLinks(body)) attachments.push({ ...link, id: `${comment.id}:${link.url}`, createdAt: at, uploadedById: authorId, commentId: comment.id });
  };

  const cards = new Map<string, ServiceCard>();
  const moreComments: Array<{ itemId: string; contentId: string; cursor: string }> = [];
  for (const item of items) {
    const content = item.content!;
    const createdAt = parseInstant(content.createdAt) ?? parseInstant(item.createdAt) ?? args.now;
    const updatedAt = parseInstant(content.updatedAt) ?? parseInstant(item.updatedAt) ?? createdAt;
    const listKey = listKeyOf(item);
    const columnName = columnField?.options?.find((option) => option.id === listKey)?.name ?? "";
    // Closed issues (whatever the reason) and merged or closed pull requests are finished work; a
    // draft issue has no state, so a "Done"-style column is the only signal.
    const completedAt = content.mergedAt ? parseInstant(content.mergedAt) ?? updatedAt
      : content.closed ? parseInstant(content.closedAt) ?? updatedAt
        : content.__typename === "DraftIssue" && DONE_OPTION.test(columnName.trim()) ? updatedAt : null;

    const fieldValues: NonNullable<ServiceCard["fieldValues"]> = [];
    for (const [sourceId, fieldId] of fieldIds) {
      const value = valueOf(item, sourceId);
      if (!value) continue;
      if (value.optionId) {
        const optionId = builder.option(fieldId, value.name ?? "", null, value.optionId);
        if (optionId) fieldValues.push({ fieldId, type: "options", optionIds: [optionId] });
      } else if (value.iterationId) {
        const optionId = builder.option(fieldId, value.title ?? "", null, value.iterationId);
        if (optionId) fieldValues.push({ fieldId, type: "options", optionIds: [optionId] });
      } else if (value.date) {
        fieldValues.push({ fieldId, type: "date", value: value.date.slice(0, 10) });
      } else if (value.number !== undefined && value.number !== null) {
        const number = numericValue(value.number);
        if (number !== null) fieldValues.push({ fieldId, type: "number", value: number });
      } else if (value.text?.trim()) {
        fieldValues.push({ fieldId, type: "text", value: value.text });
      }
    }
    const repository = content.repository?.nameWithOwner;
    if (repositoryFieldId && repository) {
      const optionId = builder.option(repositoryFieldId, repository);
      if (optionId) fieldValues.push({ fieldId: repositoryFieldId, type: "options", optionIds: [optionId] });
    }
    if (milestoneFieldId && content.milestone?.title) {
      const optionId = builder.option(milestoneFieldId, content.milestone.title);
      if (optionId) fieldValues.push({ fieldId: milestoneFieldId, type: "options", optionIds: [optionId] });
    }
    if (linkFieldId && content.url && /^https:\/\//i.test(content.url)) fieldValues.push({ fieldId: linkFieldId, type: "url", value: content.url });

    const description = htmlImagesToMarkdown(content.body?.trim() ?? "");
    const attachments: NonNullable<ServiceCard["attachments"]> = fileLinks(description)
      .map((link) => ({ ...link, id: `${item.id}:${link.url}`, createdAt, uploadedById: memberFor(builder, content.author ?? content.creator ?? item.creator), inline: true }));
    const comments: NonNullable<ServiceCard["comments"]> = [];
    for (const comment of content.comments?.nodes ?? []) if (comment) addComment(comments, attachments, comment, createdAt);
    if (content.id && content.comments?.pageInfo?.hasNextPage && content.comments.pageInfo.endCursor) {
      moreComments.push({ itemId: item.id, contentId: content.id, cursor: content.comments.pageInfo.endCursor });
    }

    cards.set(item.id, {
      id: item.id,
      listId: `list:${listKey}`,
      title: content.title?.trim() || "Untitled",
      description: description || null,
      createdAt,
      updatedAt,
      createdById: memberFor(builder, content.author ?? content.creator ?? item.creator),
      dueDate: dueField ? valueOf(item, dueField.id)?.date?.slice(0, 10) ?? null : null,
      startDate: startField ? valueOf(item, startField.id)?.date?.slice(0, 10) ?? null : null,
      completedAt,
      archivedAt: item.isArchived ? parseInstant(item.updatedAt) ?? updatedAt : null,
      labelIds: (content.labels?.nodes ?? []).map((label) => (label ? builder.label(label.name, hexColorToToken(label.color)) : null)).filter((id): id is string => !!id),
      assigneeIds: (content.assignees?.nodes ?? []).map((user) => memberFor(builder, user)).filter((id): id is string => !!id),
      fieldValues,
      comments,
      attachments,
    });
  }

  if (moreComments.length) {
    let done = 0;
    await args.onProgress({ phase: "comments", total: moreComments.length, processed: 0 });
    await mapWithConcurrency(moreComments, CONCURRENCY, async (entry) => {
      const card = cards.get(entry.itemId)!;
      for (let cursor: string | null = entry.cursor; cursor;) {
        const page: { node: { comments?: CommentPage } | null } = await graphql(args.token, MORE_COMMENTS_QUERY, { id: entry.contentId, cursor });
        for (const comment of page.node?.comments?.nodes ?? []) if (comment) addComment(card.comments!, card.attachments!, comment, card.createdAt);
        const info = page.node?.comments?.pageInfo;
        cursor = info?.hasNextPage ? info.endCursor ?? null : null;
      }
      done += 1;
      await args.onProgress({ phase: "comments", total: moreComments.length, processed: done });
    });
  }

  await args.onProgress({ phase: "building", total: items.length, processed: items.length });
  for (const item of items) builder.card(cards.get(item.id)!);
  const { archive, manifest } = builder.build();
  // Usually issues in a private repository the token has no `repo` access to. They are left out,
  // so say how many: the person importing cannot otherwise tell the board is incomplete.
  if (unreadable) manifest.unreadableItems = unreadable;
  return { archive, manifest, sourceName: owner ? `${owner} / ${project.title}` : project.title };
}

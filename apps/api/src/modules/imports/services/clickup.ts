import type { BoardExportArchive, CustomFieldTypeName, ServiceImportAnalysisProgress, ServiceImportContainersResponse } from "@kanera/shared/dto";
import { MAX_SERVICE_IMPORT_CARDS } from "@kanera/shared/dto";
import { badRequest } from "../../../lib/errors.js";
import { outboundHttpClient } from "../../../lib/outbound-http.js";
import { hexColorToToken } from "../colors.js";
import type { ServiceAttachmentFetcher } from "../kanera-importer.js";
import { mapWithConcurrency } from "../shared.js";
import { ServiceArchiveBuilder, mimeTypeForFileName, type ServiceCard, type ServiceFieldValue } from "./archive-builder.js";
import { localDate, numericValue, parseInstant, serviceJson } from "./service-http.js";
import type { ServiceAnalysis } from "./types.js";

const API = "https://api.clickup.com/api/v2";
// ClickUp's lowest plans allow 100 requests a minute per token; staying narrow keeps retries rare.
const CONCURRENCY = 3;

function headers(token: string): Record<string, string> {
  // Personal tokens (pk_...) go in the header as-is, without a scheme.
  return { Authorization: token };
}

async function get<T>(token: string, path: string, query: Record<string, string> = {}): Promise<T> {
  const search = new URLSearchParams(query).toString();
  return (await serviceJson<T>(`${API}${path}${search ? `?${search}` : ""}`, { headers: headers(token) })).data;
}

interface Named { id: string; name: string }
interface Status { status: string; color?: string; type?: string; orderindex?: number | string }
interface ClickUpList extends Named { statuses?: Status[]; folder?: Named & { hidden?: boolean }; space?: Named; task_count?: number | null; content?: string }
interface User { id: number | string; username?: string | null; email?: string | null }
interface FieldOption { id: string; name?: string; label?: string; color?: string | null; orderindex?: number | string }
interface CustomFieldValue { id: string; name: string; type: string; type_config?: { options?: FieldOption[] }; value?: unknown }
interface Task {
  id: string;
  custom_id?: string | null;
  name: string;
  description?: string | null;
  text_content?: string | null;
  markdown_description?: string | null;
  status?: Status;
  date_created?: string | null;
  date_updated?: string | null;
  date_closed?: string | null;
  date_done?: string | null;
  archived?: boolean;
  creator?: User | null;
  assignees?: User[];
  tags?: Array<{ name: string; tag_bg?: string | null }>;
  parent?: string | null;
  priority?: { priority?: string; color?: string | null } | null;
  due_date?: string | null;
  start_date?: string | null;
  points?: number | null;
  time_estimate?: number | null;
  checklists?: Array<{ name: string; items?: Array<{ name: string; resolved?: boolean; assignee?: User | null; orderindex?: number }> }>;
  custom_fields?: CustomFieldValue[];
  attachments?: TaskAttachment[];
  list?: Named;
}
interface TaskAttachment { id: string; title?: string; url?: string; mimetype?: string | null; date?: string | number | null; user?: User | null }
/** Rich comment text: images and files are segments of their own, flattened away in comment_text. */
interface CommentSegment {
  text?: string;
  type?: string;
  image?: { name?: string; title?: string; url?: string } | null;
  attachment?: { title?: string; url?: string; mimetype?: string | null } | null;
}
interface Comment { id: string; comment_text?: string; comment?: CommentSegment[]; user?: User | null; date?: string }

// ClickUp serves files from per-workspace hosts; `attachments.clickup.com` links redirect there.
const ATTACHMENT_LINK = /https:\/\/(?:t\d+\.p\.clickup-attachments\.com|attachments\.clickup\.com)\/[^\s)"'<>\]]+/gi;

function isClickUpAttachment(url: URL): boolean {
  return url.protocol === "https:" && (/^t\d+\.p\.clickup-attachments\.com$/i.test(url.hostname) || url.hostname === "attachments.clickup.com");
}

/** The file's id segment, stable across the expiring query strings ClickUp adds to private links. */
function attachmentKey(raw: string): string {
  try {
    const url = new URL(raw);
    return url.pathname.split("/").find((segment) => /^[0-9a-f-]{36}(?:\.[a-z0-9]+)?$/i.test(segment)) ?? url.pathname;
  } catch {
    return raw;
  }
}

function fileNameOf(raw: string, fallback = "attachment"): string {
  try {
    return decodeURIComponent(new URL(raw).pathname.split("/").pop() || fallback);
  } catch {
    return fallback;
  }
}

/** A comment's markdown, keeping its images and files as links the importer can copy. */
function commentMarkdown(comment: Comment): { body: string; files: Array<{ url: string; fileName: string; mimeType: string | null }> } {
  if (!comment.comment?.length) return { body: comment.comment_text ?? "", files: [] };
  const files: Array<{ url: string; fileName: string; mimeType: string | null }> = [];
  let body = "";
  for (const segment of comment.comment) {
    const file = segment.type === "image" ? segment.image : segment.type === "attachment" ? segment.attachment : null;
    const url = file?.url;
    if (url && /^https:\/\//i.test(url)) {
      const fileName = (segment.image?.name ?? file?.title ?? segment.text ?? "").trim() || fileNameOf(url);
      const mimeType = segment.attachment?.mimetype ?? null;
      const image = segment.type === "image" || mimeType?.startsWith("image/") || mimeTypeForFileName(fileName).startsWith("image/");
      body += `${image ? "!" : ""}[${fileName.replace(/[[\]]/g, "")}](${url})`;
      files.push({ url, fileName, mimeType });
    } else {
      body += segment.text ?? "";
    }
  }
  return { body, files };
}

async function download(url: URL, token: string, maxBytes: number): Promise<{ buffer: Buffer; mimeType: string | null } | null> {
  let target = url;
  for (let hop = 0; hop < 2; hop += 1) {
    // Workspaces with private attachment links serve files only to their members, so the token
    // goes with the request; it is only ever sent to ClickUp's own file hosts.
    if (!isClickUpAttachment(target)) return null;
    const response = await outboundHttpClient.fetch(target, { redirect: "manual", headers: { Authorization: token } }, { timeoutMs: 60_000, maxResponseBytes: maxBytes });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      target = new URL(location, target);
      continue;
    }
    if (!response.ok) return null;
    return { buffer: Buffer.from(await response.arrayBuffer()), mimeType: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || null };
  }
  return null;
}

/**
 * Downloads ClickUp files at commit. Private attachment links expire an hour after ClickUp issues
 * them, which a long mapping session can outlast, so a refused link is exchanged for the task's
 * current one before giving up.
 */
export function clickUpAttachmentFetcher(token: string, archive: Pick<BoardExportArchive, "attachments">): ServiceAttachmentFetcher {
  const taskByFile = new Map(archive.attachments.map((attachment) => [attachmentKey(attachment.url), attachment.cardId.replace(/^card:/, "")]));
  return async (url, maxBytes) => {
    if (!isClickUpAttachment(url)) return null;
    const direct = await download(url, token, maxBytes);
    if (direct) return direct;
    const key = attachmentKey(url.toString());
    const taskId = taskByFile.get(key);
    if (!taskId) throw new Error("attachment could not be downloaded");
    const task = await get<Task>(token, `/task/${encodeURIComponent(taskId)}`);
    const fresh = (task.attachments ?? []).map((attachment) => attachment.url).find((candidate) => candidate && attachmentKey(candidate) === key);
    const retried = fresh ? await download(new URL(fresh), token, maxBytes) : null;
    if (!retried) throw new Error("attachment could not be downloaded");
    return retried;
  };
}

export async function listClickUpLists(token: string): Promise<ServiceImportContainersResponse> {
  const [{ user }, { teams }] = await Promise.all([
    get<{ user: { username?: string; email?: string } }>(token, "/user"),
    get<{ teams: Named[] }>(token, "/team"),
  ]);
  const containers: ServiceImportContainersResponse["containers"] = [];
  for (const team of teams) {
    const { spaces } = await get<{ spaces: Named[] }>(token, `/team/${encodeURIComponent(team.id)}/space`, { archived: "false" });
    await mapWithConcurrency(spaces, CONCURRENCY, async (space) => {
      const [{ folders }, { lists }] = await Promise.all([
        get<{ folders: Array<Named & { lists?: ClickUpList[] }> }>(token, `/space/${encodeURIComponent(space.id)}/folder`, { archived: "false" }),
        get<{ lists: ClickUpList[] }>(token, `/space/${encodeURIComponent(space.id)}/list`, { archived: "false" }),
      ]);
      const prefix = teams.length > 1 ? `${team.name} / ${space.name}` : space.name;
      for (const list of lists) containers.push({ id: list.id, name: list.name, path: prefix, description: list.task_count ? `${list.task_count}` : null });
      for (const folder of folders) {
        for (const list of folder.lists ?? []) containers.push({ id: list.id, name: list.name, path: `${prefix} / ${folder.name}`, description: list.task_count ? `${list.task_count}` : null });
      }
    });
  }
  containers.sort((a, b) => (a.path ?? "").localeCompare(b.path ?? "") || a.name.localeCompare(b.name));
  return { accountName: user.username || user.email || "ClickUp", containers };
}

// Statuses become lists left to right in ClickUp's own workflow order.
const STATUS_TYPE_ORDER = ["open", "custom", "unstarted", "active", "done", "closed"];

function statusKey(status: string): string {
  return status.trim().toLocaleLowerCase();
}

function memberFor(builder: ServiceArchiveBuilder, user: User | null | undefined): string | null {
  if (!user?.id) return null;
  return builder.member(String(user.id), user.username ?? user.email ?? String(user.id), { email: user.email ?? null, username: user.username ?? null });
}

const FIELD_TYPES: Record<string, CustomFieldTypeName> = {
  drop_down: "select",
  labels: "select",
  text: "text",
  short_text: "text",
  email: "text",
  phone: "text",
  location: "text",
  tasks: "text",
  formula: "text",
  url: "url",
  number: "number",
  currency: "number",
  emoji: "number",
  manual_progress: "number",
  automatic_progress: "number",
  checkbox: "checkbox",
  date: "date",
  users: "user",
};

async function allTasks(token: string, listId: string, archived: boolean): Promise<Task[]> {
  const tasks: Task[] = [];
  for (let page = 0; ; page += 1) {
    const data = await get<{ tasks: Task[]; last_page?: boolean }>(token, `/list/${encodeURIComponent(listId)}/task`, {
      page: String(page),
      archived: String(archived),
      include_closed: "true",
      include_timl: "true",
      subtasks: "true",
      include_markdown_description: "true",
    });
    tasks.push(...data.tasks);
    if (tasks.length > MAX_SERVICE_IMPORT_CARDS) throw badRequest(`the selected lists have more than ${MAX_SERVICE_IMPORT_CARDS.toLocaleString()} tasks`);
    // Older API responses omit last_page; a short page is then the last one.
    if (data.last_page ?? data.tasks.length < 100) return tasks;
  }
}

/** Reads one or more ClickUp lists into one board archive; statuses become lists. */
export async function analyzeClickUpLists(args: {
  token: string;
  listIds: string[];
  includeComments: boolean;
  timezone: string;
  workspaceId: string;
  now: Date;
  onProgress: (progress: ServiceImportAnalysisProgress) => Promise<void>;
}): Promise<ServiceAnalysis> {
  const listIds = Array.from(new Set(args.listIds));
  const lists = await mapWithConcurrency(listIds, CONCURRENCY, (id) => get<ClickUpList>(args.token, `/list/${encodeURIComponent(id)}`));
  await args.onProgress({ phase: "items", total: lists.reduce((total, list) => total + (list.task_count ?? 0), 0), processed: 0 });
  let processed = 0;
  const perList = await mapWithConcurrency(lists, CONCURRENCY, async (list) => {
    const [open, archived] = await Promise.all([allTasks(args.token, list.id, false), allTasks(args.token, list.id, true)]);
    processed += open.length + archived.length;
    await args.onProgress({ phase: "items", total: Math.max(processed, lists.reduce((total, entry) => total + (entry.task_count ?? 0), 0)), processed });
    return { list, tasks: [...open, ...archived.map((task) => ({ ...task, archived: true }))] };
  });
  // Tasks shown in several lists come back once per list.
  const seen = new Set<string>();
  const tasks = perList.flatMap(({ list, tasks: listTasks }) => listTasks.map((task) => ({ ...task, list: task.list ?? { id: list.id, name: list.name } })))
    .filter((task) => !seen.has(task.id) && !!seen.add(task.id));
  if (tasks.length === 0) throw badRequest("the selected lists have no tasks to import");
  if (tasks.length > MAX_SERVICE_IMPORT_CARDS) throw badRequest(`the selected lists have more than ${MAX_SERVICE_IMPORT_CARDS.toLocaleString()} tasks`);

  const commonName = (values: Array<string | undefined>) => (values.every((value) => value && value === values[0]) ? values[0] : undefined);
  const boardName = lists.length === 1
    ? lists[0]!.name
    : commonName(lists.map((list) => (list.folder?.hidden ? undefined : list.folder?.name))) ?? commonName(lists.map((list) => list.space?.name)) ?? "ClickUp";
  const builder = new ServiceArchiveBuilder({
    provider: "clickup",
    workspaceId: args.workspaceId,
    boardName,
    boardDescription: lists.length === 1 ? lists[0]!.content?.trim() || null : null,
    timezone: args.timezone,
    now: args.now,
  });

  // Merge statuses across lists by name; the same workflow usually spans a folder's lists.
  const statuses = new Map<string, Status & { order: number }>();
  let firstSeen = 0;
  for (const list of lists) {
    for (const status of [...(list.statuses ?? [])].sort((a, b) => Number(a.orderindex ?? 0) - Number(b.orderindex ?? 0))) {
      if (!statuses.has(statusKey(status.status))) statuses.set(statusKey(status.status), { ...status, order: firstSeen++ });
    }
  }
  for (const task of tasks) {
    if (task.status && !statuses.has(statusKey(task.status.status))) statuses.set(statusKey(task.status.status), { ...task.status, order: firstSeen++ });
  }
  const typeRank = (type?: string) => {
    const index = STATUS_TYPE_ORDER.indexOf(type ?? "custom");
    return index === -1 ? 1 : index;
  };
  for (const status of Array.from(statuses.values()).sort((a, b) => typeRank(a.type) - typeRank(b.type) || a.order - b.order)) {
    builder.list(statusKey(status.status), status.status, { color: hexColorToToken(status.color) });
  }
  const doneTypes = new Set(["done", "closed"]);

  // Custom fields come with each task; collect definitions (and option lists) across them all.
  const definitions = new Map<string, CustomFieldValue>();
  for (const task of tasks) for (const field of task.custom_fields ?? []) if (!definitions.has(field.id) && FIELD_TYPES[field.type]) definitions.set(field.id, field);
  const fieldIds = new Map<string, string>();
  for (const definition of definitions.values()) {
    const type = FIELD_TYPES[definition.type]!;
    const hasValue = tasks.some((task) => task.custom_fields?.some((field) => field.id === definition.id && field.value !== undefined && field.value !== null && field.value !== ""));
    if (!hasValue) continue;
    const fieldId = builder.field(definition.id, definition.name, type, { sourceType: definition.type, allowMultiple: definition.type === "labels" || definition.type === "users" });
    fieldIds.set(definition.id, fieldId);
    for (const option of definition.type_config?.options ?? []) builder.option(fieldId, option.name ?? option.label ?? "", hexColorToToken(option.color), option.id);
  }
  const usesPriority = tasks.some((task) => task.priority?.priority);
  const priorityFieldId = usesPriority ? builder.field("priority", "Priority", "select", { sourceType: "priority" }) : null;
  if (priorityFieldId) {
    // Fixed order and colours, so the options read urgent to low whichever appears first.
    for (const [name, color] of [["urgent", "red"], ["high", "amber"], ["normal", "blue"], ["low", "gray"]] as const) builder.option(priorityFieldId, name[0]!.toUpperCase() + name.slice(1), color, name);
  }
  const pointsFieldId = tasks.some((task) => task.points !== null && task.points !== undefined) ? builder.field("points", "Sprint points", "number", { sourceType: "points" }) : null;
  const estimateFieldId = tasks.some((task) => task.time_estimate) ? builder.field("time_estimate", "Time estimate (hours)", "number", { sourceType: "time_estimate" }) : null;
  const listFieldId = lists.length > 1 ? builder.field("list", "ClickUp list", "select", { sourceType: "list" }) : null;
  const titleById = new Map(tasks.map((task) => [task.id, task.name]));
  const parentFieldId = tasks.some((task) => task.parent) ? builder.field("parent", "Parent task", "text", { sourceType: "parent" }) : null;

  const fieldValue = (definition: CustomFieldValue, fieldId: string, raw: unknown): ServiceFieldValue | null => {
    const options = definition.type_config?.options ?? [];
    const option = (value: unknown) => {
      const match = options.find((entry) => entry.id === value || (typeof value === "number" && Number(entry.orderindex) === value));
      return match ? builder.option(fieldId, match.name ?? match.label ?? "", hexColorToToken(match.color), match.id) : null;
    };
    switch (definition.type) {
      case "drop_down": {
        const id = option(raw);
        return id ? { type: "options", optionIds: [id] } : null;
      }
      case "labels": {
        const ids = (Array.isArray(raw) ? raw : [raw]).map(option).filter((id): id is string => !!id);
        return ids.length ? { type: "options", optionIds: ids } : null;
      }
      case "users": {
        const ids = (Array.isArray(raw) ? raw : [raw]).map((user) => memberFor(builder, user as User)).filter((id): id is string => !!id);
        return ids.length ? { type: "users", memberIds: ids } : null;
      }
      case "checkbox":
        return { type: "checkbox", value: raw === true || raw === "true" };
      case "date": {
        const date = localDate(parseInstant(raw), args.timezone);
        return date ? { type: "date", value: date } : null;
      }
      case "url":
        return typeof raw === "string" && /^https?:\/\//i.test(raw) ? { type: "url", value: raw } : null;
      case "manual_progress":
      case "automatic_progress": {
        const number = numericValue((raw as { percent_complete?: unknown } | null)?.percent_complete ?? raw);
        return number === null ? null : { type: "number", value: number };
      }
      case "number":
      case "currency":
      case "emoji": {
        const number = numericValue(raw);
        return number === null ? null : { type: "number", value: number };
      }
      case "location": {
        const address = (raw as { formatted_address?: string } | null)?.formatted_address;
        return address ? { type: "text", value: address } : null;
      }
      case "tasks": {
        const names = (Array.isArray(raw) ? raw : []).map((task: { id?: string; name?: string }) => task.name ?? (task.id ? titleById.get(task.id) : undefined)).filter(Boolean);
        return names.length ? { type: "text", value: names.join(", ") } : null;
      }
      default:
        return raw === null || raw === undefined || raw === "" ? null : { type: "text", value: typeof raw === "string" ? raw : JSON.stringify(raw) };
    }
  };

  // The task list endpoint may leave attachments out; only the single-task endpoint is sure to
  // include them, so tasks without the key are read once more on their own.
  const withoutAttachments = tasks.filter((task) => !("attachments" in task));
  if (withoutAttachments.length) {
    let read = 0;
    await args.onProgress({ phase: "attachments", total: withoutAttachments.length, processed: 0 });
    await mapWithConcurrency(withoutAttachments, CONCURRENCY, async (task) => {
      const detail = await get<Task>(args.token, `/task/${encodeURIComponent(task.id)}`, { include_markdown_description: "true" });
      task.attachments = detail.attachments ?? [];
      task.markdown_description ??= detail.markdown_description;
      read += 1;
      await args.onProgress({ phase: "attachments", total: withoutAttachments.length, processed: read });
    });
  }

  /** Listed files, plus images pasted into the description that the list does not repeat. */
  const taskAttachments = (task: Task, createdAt: Date): NonNullable<ServiceCard["attachments"]> => {
    const listed = (task.attachments ?? []).filter((attachment) => attachment.url && /^https:\/\//i.test(attachment.url)).map((attachment) => {
      const fileName = attachment.title || fileNameOf(attachment.url!);
      return {
        id: `${task.id}:${attachment.id}`,
        url: attachment.url!,
        fileName,
        mimeType: mimeTypeForFileName(fileName, attachment.mimetype),
        createdAt: parseInstant(attachment.date) ?? createdAt,
        uploadedById: memberFor(builder, attachment.user),
      };
    });
    const known = new Set(listed.map((attachment) => attachmentKey(attachment.url)));
    const inline = Array.from(new Set(task.markdown_description?.match(ATTACHMENT_LINK) ?? []))
      .filter((url) => !known.has(attachmentKey(url)) && !!known.add(attachmentKey(url)))
      .map((url) => {
        const fileName = fileNameOf(url, "image");
        return { id: `${task.id}:${attachmentKey(url)}`, url, fileName, mimeType: mimeTypeForFileName(fileName), createdAt, inline: true };
      });
    return [...listed, ...inline];
  };

  const cards = new Map<string, ServiceCard>();
  for (const task of tasks) {
    const status = statusKey(task.status?.status ?? "");
    if (!builder.hasList(status)) builder.list(status || "imported", task.status?.status ?? "Imported");
    const createdAt = parseInstant(task.date_created) ?? args.now;
    const updatedAt = parseInstant(task.date_updated) ?? createdAt;
    const done = doneTypes.has(task.status?.type ?? "");
    const completedAt = done ? parseInstant(task.date_done) ?? parseInstant(task.date_closed) ?? updatedAt : null;
    const fieldValues: NonNullable<ServiceCard["fieldValues"]> = [];
    for (const field of task.custom_fields ?? []) {
      const fieldId = fieldIds.get(field.id);
      const definition = definitions.get(field.id);
      if (!fieldId || !definition || field.value === undefined || field.value === null || field.value === "") continue;
      const value = fieldValue(definition, fieldId, field.value);
      if (value) fieldValues.push({ fieldId, ...value });
    }
    const priority = task.priority?.priority?.toLocaleLowerCase();
    if (priorityFieldId && priority) {
      const optionId = builder.option(priorityFieldId, priority[0]!.toUpperCase() + priority.slice(1), hexColorToToken(task.priority?.color), priority);
      if (optionId) fieldValues.push({ fieldId: priorityFieldId, type: "options", optionIds: [optionId] });
    }
    const points = numericValue(task.points);
    if (pointsFieldId && points !== null) fieldValues.push({ fieldId: pointsFieldId, type: "number", value: points });
    const hours = task.time_estimate ? numericValue(Math.round(task.time_estimate / 36_000) / 100) : null;
    if (estimateFieldId && hours !== null) fieldValues.push({ fieldId: estimateFieldId, type: "number", value: hours });
    if (listFieldId && task.list) {
      const optionId = builder.option(listFieldId, task.list.name, null, task.list.id);
      if (optionId) fieldValues.push({ fieldId: listFieldId, type: "options", optionIds: [optionId] });
    }
    if (parentFieldId && task.parent) fieldValues.push({ fieldId: parentFieldId, type: "text", value: titleById.get(task.parent) ?? task.parent });

    cards.set(task.id, {
      id: task.id,
      listId: `list:${status || "imported"}`,
      title: task.name,
      description: task.markdown_description?.trim() || task.text_content?.trim() || task.description?.trim() || null,
      createdAt,
      updatedAt,
      createdById: memberFor(builder, task.creator),
      dueDate: localDate(parseInstant(task.due_date), args.timezone),
      startDate: localDate(parseInstant(task.start_date), args.timezone),
      completedAt,
      archivedAt: task.archived ? updatedAt : null,
      labelIds: (task.tags ?? []).map((tag) => builder.label(tag.name, hexColorToToken(tag.tag_bg))).filter((id): id is string => !!id),
      assigneeIds: (task.assignees ?? []).map((user) => memberFor(builder, user)).filter((id): id is string => !!id),
      fieldValues,
      checklists: (task.checklists ?? []).map((checklist) => ({
        title: checklist.name,
        items: [...(checklist.items ?? [])].sort((a, b) => (a.orderindex ?? 0) - (b.orderindex ?? 0)).map((item) => ({
          text: item.name,
          // ClickUp keeps no completion time for checklist items; the task's last update is the
          // closest honest bound.
          completedAt: item.resolved ? updatedAt : null,
          assigneeId: memberFor(builder, item.assignee),
        })),
      })),
      comments: [],
      attachments: taskAttachments(task, createdAt),
    });
  }

  if (args.includeComments) {
    let done = 0;
    await args.onProgress({ phase: "comments", total: tasks.length, processed: 0 });
    await mapWithConcurrency(tasks, CONCURRENCY, async (task) => {
      const card = cards.get(task.id)!;
      const collected: Comment[] = [];
      let page = await get<{ comments: Comment[] }>(args.token, `/task/${encodeURIComponent(task.id)}/comment`);
      // Newest first, 25 at a time; the next page starts from the oldest comment seen so far.
      while (page.comments.length) {
        collected.push(...page.comments);
        if (page.comments.length < 25) break;
        const oldest = page.comments[page.comments.length - 1]!;
        page = await get<{ comments: Comment[] }>(args.token, `/task/${encodeURIComponent(task.id)}/comment`, { start: String(oldest.date ?? ""), start_id: oldest.id });
        page.comments = page.comments.filter((comment) => !collected.some((existing) => existing.id === comment.id));
      }
      for (const comment of collected.reverse()) {
        const commentId = `${task.id}:${comment.id}`;
        const createdAt = parseInstant(comment.date) ?? card.createdAt;
        const authorId = memberFor(builder, comment.user);
        const { body, files } = commentMarkdown(comment);
        card.comments!.push({ id: commentId, authorId, authorName: comment.user?.username ?? comment.user?.email ?? null, body, createdAt });
        for (const file of files) {
          card.attachments!.push({ id: `${commentId}:${attachmentKey(file.url)}`, url: file.url, fileName: file.fileName, mimeType: mimeTypeForFileName(file.fileName, file.mimeType), createdAt, uploadedById: authorId, commentId });
        }
      }
      done += 1;
      await args.onProgress({ phase: "comments", total: tasks.length, processed: done });
    });
  }

  await args.onProgress({ phase: "building", total: tasks.length, processed: tasks.length });
  for (const task of tasks) builder.card(cards.get(task.id)!);
  const spaceName = lists[0]?.space?.name;
  return { ...builder.build(), sourceName: lists.length === 1 && spaceName ? `${spaceName} / ${lists[0]!.name}` : boardName };
}

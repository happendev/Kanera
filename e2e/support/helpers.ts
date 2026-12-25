import { execFileSync } from "node:child_process";
import path from "node:path";
import type { APIRequestContext, APIResponse } from "@playwright/test";

export function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

export async function json<T>(response: APIResponse): Promise<T> {
  if (!response.ok()) throw new Error(`HTTP ${response.status()}: ${await response.text()}`);
  return response.json() as Promise<T>;
}

export type CreatedCard = { id: string; key: string; organisationKey: string; title: string };

export async function createCardApi(
  api: APIRequestContext, boardId: string, listId: string, title: string,
  options: { atTop?: boolean; assigneeIds?: string[]; startDateLocalDate?: string; dueDateLocalDate?: string } = {},
): Promise<CreatedCard> {
  return json(await api.post(`/api/boards/${boardId}/lists/${listId}/cards`, { data: { title, ...options } }));
}

// Only the runner's isolated database may be used for state the API cannot produce or expose.
export function execE2eSql(statement: string): string {
  return execFileSync("docker", [
    "compose", "-p", "kanera-e2e", "-f", path.join(__dirname, "../../docker-compose.e2e.yml"),
    "exec", "-T", "postgres", "psql", "-U", "kanera_test", "-d", "kanera_test_e2e", "-v", "ON_ERROR_STOP=1", "-At", "-c", statement,
  ], { encoding: "utf8", timeout: 10_000 }).trim();
}

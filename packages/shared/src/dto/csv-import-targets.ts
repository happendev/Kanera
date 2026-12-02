/**
 * CSV column-mapping vocabularies shared by the DTO validation and the web wizard.
 *
 * Kept zod-free (like `name-limits.ts`) so the browser bundle can import the tuples without
 * pulling the validation runtime in with them.
 */

/**
 * Targets that accept at most one column. `title` is required at least once and may repeat:
 * hierarchical exports (Azure DevOps' Title 1 / Title 2) put each row's title in a different column,
 * and the first non-empty one wins.
 */
export const CSV_SINGLE_TARGETS = [
  "description", "list", "dueDate", "startDate", "completed", "archived", "createdAt", "cardId",
] as const;
export const CSV_MULTI_VALUE_DELIMITERS = [",", ";", "|", "newline"] as const;
export const CSV_DATE_ORDERS = ["auto", "dmy", "mdy"] as const;

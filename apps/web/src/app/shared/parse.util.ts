/** Filters an untrusted value down to an array of strings, optionally capped at `max` entries. */
export function stringArray(value: unknown, max?: number): string[] {
  if (!Array.isArray(value)) return [];
  const filtered = value.filter((item): item is string => typeof item === "string");
  return max === undefined ? filtered : filtered.slice(0, max);
}

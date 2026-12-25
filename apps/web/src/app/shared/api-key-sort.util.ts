export interface ApiKeyUsageDates {
  lastUsedAt: string | Date | null;
  createdAt: string | Date;
}

function apiKeyUsageTime(value: string | Date | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/** Orders API keys by most recently used first, falling back to most recently created. */
export function sortApiKeysByRecentUsage<T extends ApiKeyUsageDates>(keys: readonly T[]): T[] {
  return [...keys].sort((a, b) =>
    apiKeyUsageTime(b.lastUsedAt) - apiKeyUsageTime(a.lastUsedAt)
    || apiKeyUsageTime(b.createdAt) - apiKeyUsageTime(a.createdAt),
  );
}

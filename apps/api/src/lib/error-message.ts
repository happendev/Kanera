/**
 * A loggable/storable message for any thrown value. Errors give their message and strings pass through.
 * Anything else becomes `fallback` when one is given (outbox and mirror rows store a stable reason),
 * otherwise its JSON form so a thrown object is still readable in logs.
 */
export function errorMessage(error: unknown, fallback?: string): string {
  if (Error.isError(error)) return error.message;
  if (typeof error === "string") return error;
  if (fallback !== undefined) return fallback;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return "Unknown error";
  }
}

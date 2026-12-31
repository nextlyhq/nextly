import { createHash } from "node:crypto";

/** A value with object keys sorted at every depth, so two reads of one value are written alike. */
function sorted(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(sorted);
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, each]) => each !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, each]) => [key, sorted(each)])
  );
}

/**
 * A field's content hash: a SHA-256, as 64 hex digits, of its value alone, so
 * an edit to another field of the entry never makes a suggestion outdated.
 */
export function contentHashOf(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify({ value: sorted(value) }))
    .digest("hex");
}

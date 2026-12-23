import { createHash } from "node:crypto";

/**
 * A value as canonical JSON: object keys sorted at every depth, so two reads
 * of the same value hash alike whatever order a database or a hook answered
 * its keys in. `undefined` (a field the reader didn't answer) is read as
 * null, as JSON has no other spelling for it.
 */
function canonical(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, each]) => each !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(
      entries.map(([key, each]) => [key, canonical(each)])
    );
  }
  return value;
}

/**
 * The content hash of a target field's value: SHA-256, as 64 hex digits, of
 * canonical JSON `{ "value": ... }`. One field's alone, so an edit to another
 * field of the entry never makes a suggestion outdated; and of the value as
 * its reader read it, in the suggestion's language.
 */
export function contentHashOf(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify({ value: canonical(value) }))
    .digest("hex");
}

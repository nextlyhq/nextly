/**
 * Bringing a list of rules in a coding tool's file in step with the rules Nextly writes: each
 * wanted rule added where it is missing, a rule of Nextly's shape that now belongs elsewhere taken
 * out, and every other rule left as it was, in its place.
 *
 * @module cli/agents-setup/string-list
 * @experimental
 */
import type { EntryChange } from "../agents/mcp-files/file-edit";

/** A list after the edit, and what changed in it. */
export interface EditedList {
  readonly list: string[];
  readonly changes: EntryChange[];
}

/**
 * `existing` with every entry `stale` says Nextly wrote for another set taken out, then each of
 * `wanted` added at the end where it is missing. `describe` words an entry for the plan.
 */
export function editStringList(
  existing: readonly string[],
  wanted: readonly string[],
  stale: (entry: string) => boolean,
  describe: (entry: string) => string
): EditedList {
  const changes: EntryChange[] = [];
  const wantedSet = new Set(wanted);
  const list = existing.filter(entry => {
    if (wantedSet.has(entry) || !stale(entry)) return true;
    changes.push({ action: "remove", what: describe(entry) });
    return false;
  });
  for (const entry of wanted) {
    if (list.includes(entry)) continue;
    list.push(entry);
    changes.push({ action: "add", what: describe(entry) });
  }
  return { list, changes };
}

/** `value` as a list of strings, or undefined where it holds anything else. */
export function stringList(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  return Array.isArray(value) &&
    value.every((entry): entry is string => typeof entry === "string")
    ? [...value]
    : undefined;
}

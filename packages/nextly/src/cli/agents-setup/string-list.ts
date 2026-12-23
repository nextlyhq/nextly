/**
 * Bringing a list of rules in a coding tool's file in step with the rules Nextly writes, by what
 * Nextly owns of it (its record): each wanted rule added where it is missing, and owned from then
 * on; a rule Nextly owns that is no longer wanted taken out; and every rule the person wrote left
 * as it was, in its place, even one that reads exactly like Nextly's.
 *
 * @module cli/agents-setup/string-list
 * @experimental
 */
import type { EntryChange } from "../agents/mcp-files/file-edit";

/** A list after the edit, what Nextly owns of it, and what changed in it. */
export interface EditedList {
  readonly list: string[];
  readonly owned: string[];
  readonly changes: EntryChange[];
}

/**
 * `existing` with every entry of `owned` that is not in `wanted` taken out, then each of `wanted`
 * added at the end where it is missing. A wanted entry the person wrote stays theirs. `describe`
 * words an entry for the plan.
 */
export function editOwnedList(
  existing: readonly string[],
  wanted: readonly string[],
  owned: readonly string[],
  describe: (entry: string) => string
): EditedList {
  const changes: EntryChange[] = [];
  const wantedSet = new Set(wanted);
  const ownedSet = new Set(owned);
  const list = existing.filter(entry => {
    if (!ownedSet.has(entry) || wantedSet.has(entry)) return true;
    changes.push({ action: "remove", what: describe(entry) });
    return false;
  });
  const stillOwned = list.filter(
    entry => ownedSet.has(entry) && wantedSet.has(entry)
  );
  for (const entry of wanted) {
    if (list.includes(entry)) continue;
    list.push(entry);
    stillOwned.push(entry);
    changes.push({ action: "add", what: describe(entry) });
  }
  return { list, owned: [...new Set(stillOwned)], changes };
}

/** `value` as a list of strings, or undefined where it holds anything else. */
export function stringList(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  return Array.isArray(value) &&
    value.every((entry): entry is string => typeof entry === "string")
    ? [...value]
    : undefined;
}

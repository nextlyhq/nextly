/**
 * Who a schema-journal row was applied by, as `applied_by` stores it, and as
 * a read gives it back.
 *
 * Written once here and read once here, so the writer and the read cannot
 * come to spell it two ways. A row names someone only where a request was
 * made: a Schema Builder save, or a REST call. A push from code (the dev
 * server's reload) and `nextly db:sync` have no request behind them and name
 * no one, nor does a request made as no staff user or key.
 *
 * Stored as `person:<user id>` or `api-key:<maker's user id>`. A key is kept
 * as a key, so a reader can say a script made the change, and under its
 * maker, the one person a reader can name for it. Any other text in the
 * column (a row from before people were recorded, a migration's runner)
 * reads as no one rather than as an id.
 *
 * @module domains/schema/journal/applied-by
 */

import type { RequestCaller } from "../../../auth/caller-scope";

/** Who applied a journal row: a person, or an API key by its maker. */
export interface JournalAppliedBy {
  kind: "person" | "apiKey";
  /** The person's user id, or the key's maker's. */
  userId: string;
}

const PERSON = "person:";
const API_KEY = "api-key:";

/** What `applied_by` stores for a save made by `caller`, if it names one. */
export function appliedByOfCaller(
  caller: RequestCaller | undefined
): string | undefined {
  if (caller === undefined || caller.userId.length === 0) return undefined;
  switch (caller.actor.type) {
    case "user":
      return `${PERSON}${caller.userId}`;
    case "apiKey":
      return `${API_KEY}${caller.userId}`;
    default:
      // The system, or a plugin's signed-in person: no staff user to name.
      return undefined;
  }
}

/** Who a stored `applied_by` names, or null where it names no one. */
export function readAppliedBy(value: unknown): JournalAppliedBy | null {
  if (typeof value !== "string") return null;
  if (value.startsWith(PERSON) && value.length > PERSON.length)
    return { kind: "person", userId: value.slice(PERSON.length) };
  if (value.startsWith(API_KEY) && value.length > API_KEY.length)
    return { kind: "apiKey", userId: value.slice(API_KEY.length) };
  return null;
}

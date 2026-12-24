/**
 * A read whose access is already settled: the token that marks it, the caps on the ids a
 * waiting filter names, and the conditions those ids become.
 */

import { or, sql, inArray, type SQL, type SQLWrapper } from "drizzle-orm";

import type { RuleFilter } from "../../../../auth/access/rule-answer";
import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";

/**
 * A read's access, settled once: allowed, with the filter a read rule
 * answered where it answered one.
 */
export type SettledRead = {
  readonly denied: null;
  readonly filter?: RuleFilter;
};

/**
 * The key a list's settled access is handed to its own count under. Private to
 * this module, so no other caller can make a count skip judging access: an
 * object without it carries nothing a count reads.
 */
const SETTLED_ACCESS = Symbol("settled read access");

/**
 * How many waiting parts `_waitingForMe` reads at most for one list. More
 * than this and the list keeps the documents of those it read, its total
 * marked a floor (`totalCapped`), as the waiting list's own is.
 */
export const WAITING_FILTER_CAP = 1000;

/**
 * Ids bound per `IN` list: SQLite allows 999 bound values in a statement, the
 * lowest of the supported dialects, so a longer list is split.
 */
const IDS_PER_IN = 500;

/**
 * The scope of an API key's request, or undefined for anyone else's: a person's session carries a
 * scope too (`actorType: "user"`), and stands for the person, never for a key.
 */
export function keyScopeOf(
  scope: AuthenticatedScope | undefined
): AuthenticatedScope | undefined {
  return scope?.actorType === "apiKey" ? scope : undefined;
}

/** The condition keeping the rows whose id is one of `ids`; none for no ids. */
export function idsCondition(
  idColumn: SQLWrapper,
  ids: readonly string[]
): SQL {
  if (ids.length === 0) return sql`1 = 0`;
  const chunks: string[][] = [];
  for (let at = 0; at < ids.length; at += IDS_PER_IN) {
    chunks.push(ids.slice(at, at + IDS_PER_IN));
  }
  return or(...chunks.map(chunk => inArray(idColumn, chunk))) ?? sql`1 = 0`;
}

/** A list's settled access, as only this module can hand it to a count. */
export interface SettledAccessToken {
  readonly [SETTLED_ACCESS]: SettledRead;
}

export const settledAccess = (read: SettledRead): SettledAccessToken =>
  Object.freeze({ [SETTLED_ACCESS]: read });

/** The settled access a token carries, or none for anything else. */
export function settledReadIn(token: unknown): SettledRead | undefined {
  if (token === null || typeof token !== "object") return undefined;
  if (!Object.prototype.hasOwnProperty.call(token, SETTLED_ACCESS)) {
    return undefined;
  }
  return (token as SettledAccessToken)[SETTLED_ACCESS];
}

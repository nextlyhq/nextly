/**
 * A write checked against the caller's write filter: the question asked of a row, the
 * fields a change touches, and the verdict on each row.
 */

import { isDeepStrictEqual } from "node:util";

import type { SQLWrapper } from "drizzle-orm";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import type { RuleFilter } from "../../../../auth/access/rule-answer";
import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import { immutableSystemColumnNames } from "../../../../lib/system-columns";
import { filterKeys } from "../../../../shared/lib/filterable-fields";
import type {
  CollectionAccessService,
  FilteredWrite,
} from "../collection-access-service";
import type { CollectionServiceResult, UserContext } from "../collection-types";
import type { FilteredWriteMatch, ReadReach } from "../write-filter-match";

/** The only things that differ between the two update entry points. */
/**
 * A row's own gate and its answer ({@link CollectionMutationService.rowVerdict}),
 * asked before a batch's transaction opened.
 */
export interface RowVerdict {
  gate: "update" | "publish" | "unpublish";
  denied: CollectionServiceResult | null;
  /**
   * The filter the gate's rule answered, where it was asked of a caller that
   * matches the row against it, with what it was asked as.
   */
  filter?: {
    params: FilteredWriteCheck["params"];
    access: { filter?: RuleFilter; read?: ReadReach };
  };
}

/**
 * One filter a write was judged by: its match, and the gate parameters it was
 * asked with, which name the action and answer an entry outside it.
 */
export interface FilteredWriteCheck {
  match: FilteredWriteMatch;
  params: Parameters<CollectionAccessService["refusalOutsideFilter"]>[0] & {
    operation: FilteredWrite;
  };
  /** The filter itself, which names the fields its match reads. */
  filter: RuleFilter;
  /**
   * Whether the caller may read the entry, as matched beside the filter on
   * the row last judged: a refusal of the write once it is under way is in
   * words where it may, and the missing entry's where it may not.
   */
  reads: boolean;
}

/** A filter a write in the caller's own transaction was judged by. */
export interface FilteredTransactionWrite extends FilteredWriteCheck {
  schema: Record<string, SQLWrapper | undefined> & { id: SQLWrapper };
}

/**
 * The gate question a release asks of a write it will make: asked of a
 * named caller, never as route-authorized, and of the key where one adds the
 * document.
 */
export function writeFilterQuestion(params: {
  collectionName: string;
  action: FilteredWrite;
  user: UserContext;
  authenticatedScope?: AuthenticatedScope;
}) {
  return {
    collectionName: params.collectionName,
    operation: params.action,
    user: params.user,
    overrideAccess: false,
    routeAuthorized: false,
    ...(params.authenticatedScope
      ? { authenticatedScope: params.authenticatedScope }
      : {}),
  };
}

/**
 * Whether a held edit changes a field `filter` names, or may: a filter's
 * match moves only through the fields it reads, so an edit leaving each as
 * the live document holds it cannot take the entry out of the filter. A
 * dotted key names the field it starts with. A name the collection does not
 * declare, and the live document does not hold, cannot be compared, and
 * counts as changed.
 */
export function changesFieldFilterNames(
  filter: RuleFilter,
  draft: Record<string, unknown>,
  live: Record<string, unknown>,
  fields: readonly FieldDefinition[]
): boolean {
  for (const key of filterKeys(filter)) {
    const name = key.split(".")[0];
    const known = fields.some(field => field.name === name) || name in live;
    if (!known || !isDeepStrictEqual(draft[name], live[name])) return true;
  }
  return false;
}

/**
 * The columns an entry's write sets by itself, which no request may send: the
 * projection the activity trail leaves out of a save's changed fields too, so
 * a validator and the trail agree on what a person sent.
 */
const SET_BY_THE_WRITE: ReadonlySet<string> = new Set(
  immutableSystemColumnNames("collection")
);

/**
 * The update's patch without the stamps the write adds to it: `updatedAt`, and
 * any other column the write sets, is never sent, so a validator is not shown
 * it as sent.
 */
export function sentFields(
  updatePayload: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(updatePayload).filter(([key]) => !SET_BY_THE_WRITE.has(key))
  );
}

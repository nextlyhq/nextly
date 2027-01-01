/**
 * Which of the collections a person selected for a delete can still go, and
 * why each other one can't.
 *
 * A selection is made in a list and confirmed later. Meanwhile a collection may
 * have been deleted, replaced by another made under its address, moved into
 * code, given entries, or put to use by a collection that stays. Asked by the bulk delete,
 * under the schema lock it holds and before anything is removed, so what is set
 * aside here is left exactly as it is and the rest goes in one operation.
 *
 * What concerns the operation rather than one collection is not set aside: a
 * record that cannot be read leaves it unknown what depends on any of them, and
 * is thrown, which refuses the delete whole.
 *
 * @module domains/collections/services/collections-that-can-go
 */
import { NextlyError } from "../../../errors/nextly-error";

import {
  dependentsRefusalOf,
  findEntityDependents,
  isReadableBy,
  type DependentsSources,
  type ReadableOwnerSlugs,
} from "./collection-dependents";
import {
  describeEntriesMoved,
  type EntriesMoved,
} from "./collection-entry-counts";
import { creationSecond } from "./creation-time";

/** A collection as the person selected it: by its address, and what it was then. */
export interface ChosenCollection {
  readonly slug: string;
  readonly id: string;
  /**
   * When it was created, as the list showed it. The Builder derives a
   * collection's id from its slug, so another one made under the address has
   * the same id, and only this tells the two apart.
   */
  readonly createdAt: string;
}

/** A collection's registry row, as far as this reads one. */
export interface ChosenRow {
  id?: unknown;
  createdAt?: unknown;
  /** Set on a code-first collection's row: its definition is the code's. */
  locked?: boolean | number | null;
}

/**
 * What became of a collection a bulk delete did not delete: it was `not-found`,
 * deleted by somebody else or not for this person to see, its address names
 * another collection now and it was `replaced`, or it was `kept` as it is.
 */
export type NotDeletedOutcome = "not-found" | "replaced" | "kept";

/** A collection that can go, with its row, or one that can't, with why. */
export interface JudgedCollections<Row extends ChosenRow> {
  readonly going: ReadonlyArray<{ chosen: ChosenCollection; row: Row }>;
  /** In the order they were chosen. */
  readonly staying: ReadonlyArray<{
    chosen: ChosenCollection;
    outcome: NotDeletedOutcome;
    reason: NextlyError;
  }>;
}

/** Judges `chosen`, each read by `load`, against what `sources` says depends on it. */
export async function collectionsThatCanGo<Row extends ChosenRow>(args: {
  chosen: readonly ChosenCollection[];
  /** The registered row of a slug as stored, or null where there is none. */
  load: (slug: string) => Promise<Row | null>;
  /** Every table a collection owns. */
  tablesOf: (row: Row, slug: string) => readonly string[];
  sources: DependentsSources;
  /** Those whose entries are no longer the number the person confirmed. */
  moved: (
    going: ReadonlyArray<{ slug: string; row: Row }>
  ) => Promise<readonly EntriesMoved[]>;
  /**
   * Why each of `going` whose own table something outside them stores in too can't go
   * (`ownTableInUseRefusal`), by its slug.
   */
  ownTablesInUse?: (
    going: ReadonlyArray<{ slug: string; row: Row }>
  ) => Promise<ReadonlyMap<string, NextlyError>>;
  /**
   * What the person deleting may know of. A collection they may not read is
   * answered as one that is not there, and a use by one is counted, not named.
   */
  readable?: ReadableOwnerSlugs;
}): Promise<JudgedCollections<Row>> {
  const readable = args.readable ?? {};
  const reasons = new Map<string, NextlyError>();
  const outcomes = new Map<string, NotDeletedOutcome>();
  let going: { chosen: ChosenCollection; row: Row }[] = [];
  for (const chosen of args.chosen) {
    const mayKnow = isReadableBy(
      { entityType: "collection", entitySlug: chosen.slug },
      readable
    );
    const row = mayKnow ? await args.load(chosen.slug) : null;
    if (row === null) outcomes.set(chosen.slug, "not-found");
    else if (!isTheOneChosen(chosen, row)) {
      outcomes.set(chosen.slug, "replaced");
    }
    const reason = reasonOfItsOwn(chosen, row);
    if (reason !== undefined) reasons.set(chosen.slug, reason);
    else if (row !== null) going.push({ chosen, row });
  }
  const moved = await args.moved(
    going.map(({ chosen: { slug }, row }) => ({ slug, row }))
  );
  for (const entries of moved) {
    reasons.set(entries.slug, entriesMovedReason(entries));
  }
  going = going.filter(({ chosen }) => !reasons.has(chosen.slug));
  // One that stays may use another of the selection, which then stays too: judged again on what is
  // left until nothing more is in use. Each round sets at least one aside, so it ends.
  while (going.length > 0) {
    const used = await findEntityDependents(
      going.map(({ chosen, row }) => ({
        slug: chosen.slug,
        tables: args.tablesOf(row, chosen.slug),
      })),
      args.sources
    );
    const taken =
      (await args.ownTablesInUse?.(
        going.map(({ chosen: { slug }, row }) => ({ slug, row }))
      )) ?? new Map<string, NextlyError>();
    if (used.size === 0 && taken.size === 0) break;
    for (const [slug, dependents] of used) {
      reasons.set(slug, dependentsRefusalOf(slug, dependents, readable));
    }
    for (const [slug, reason] of taken) reasons.set(slug, reason);
    going = going.filter(({ chosen }) => !reasons.has(chosen.slug));
  }
  return {
    going,
    staying: args.chosen.flatMap(chosen => {
      const reason = reasons.get(chosen.slug);
      if (reason === undefined) return [];
      const outcome = outcomes.get(chosen.slug) ?? "kept";
      return [{ chosen, outcome, reason }];
    }),
  };
}

/**
 * Whether `row` is the collection that was chosen, not another made since under
 * its address. A creation time that can't be read is no match, so it stays.
 *
 * Two of the same id are taken for one only where both were created in the same
 * second: the first made, selected and deleted, and the second made, all within
 * it. The second, empty but for what that second put in it, would then be deleted.
 */
function isTheOneChosen(chosen: ChosenCollection, row: ChosenRow): boolean {
  return (
    String(row.id) === chosen.id &&
    creationSecond(row.createdAt) === creationSecond(chosen.createdAt)
  );
}

/** Why a collection whose entries moved since they were confirmed stays. */
function entriesMovedReason(moved: EntriesMoved): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: `${describeEntriesMoved(moved)}. It stays as it is. Review the new count and delete it again.`,
    logContext: { reason: "deletion-count-changed", ...moved },
  });
}

/** Why `chosen` can't go whatever else is chosen with it, or undefined. */
function reasonOfItsOwn(
  chosen: ChosenCollection,
  row: ChosenRow | null
): NextlyError | undefined {
  const { slug } = chosen;
  if (row === null) {
    return NextlyError.notFound({
      message: `"${slug}" is not there, or you may not see it.`,
      logContext: { reason: "collection-not-found", slug },
    });
  }
  // An address deleted and used again names another collection, which nobody chose.
  if (!isTheOneChosen(chosen, row)) {
    return NextlyError.conflict({
      reason: "state",
      message: `"${slug}" is no longer the collection that was selected: another may have been made under its address. It stays as it is. Select it again to delete it.`,
      logContext: { reason: "collection-replaced", slug },
    });
  }
  // Deleted here, the next start would create it again, empty.
  if (row.locked === true || row.locked === 1) {
    return new NextlyError({
      code: "FORBIDDEN",
      publicMessage: `"${slug}" is defined in code, so it can't be deleted here.`,
      logContext: { reason: "collection-locked-delete", slug },
    });
  }
  return undefined;
}

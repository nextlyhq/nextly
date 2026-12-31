/**
 * Which of the collections a person selected for a delete can still go, and
 * why each other one can't.
 *
 * A selection is made in a list and confirmed later. Meanwhile a collection may
 * have been deleted, replaced by another made under its address, moved into
 * code, or put to use by a collection that stays. Asked by the bulk delete,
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
  type DependentsSources,
} from "./collection-dependents";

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
 * What became of a collection a bulk delete did not delete: somebody had
 * `already-deleted` it, or it was `kept` as it is.
 */
export type NotDeletedOutcome = "already-deleted" | "kept";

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
}): Promise<JudgedCollections<Row>> {
  const reasons = new Map<string, NextlyError>();
  const missing = new Set<string>();
  let going: { chosen: ChosenCollection; row: Row }[] = [];
  for (const chosen of args.chosen) {
    const row = await args.load(chosen.slug);
    if (row === null) missing.add(chosen.slug);
    const reason = reasonOfItsOwn(chosen, row);
    if (reason !== undefined) reasons.set(chosen.slug, reason);
    else if (row !== null) going.push({ chosen, row });
  }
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
    if (used.size === 0) break;
    for (const [slug, dependents] of used) {
      reasons.set(slug, dependentsRefusalOf(slug, dependents));
    }
    going = going.filter(({ chosen }) => !used.has(chosen.slug));
  }
  return {
    going,
    staying: args.chosen.flatMap(chosen => {
      const reason = reasons.get(chosen.slug);
      if (reason === undefined) return [];
      const outcome = missing.has(chosen.slug) ? "already-deleted" : "kept";
      return [{ chosen, outcome, reason }];
    }),
  };
}

/** The whole second an instant falls in, all MySQL and SQLite keep of one; NaN where it is none. */
function secondOf(instant: unknown): number {
  const time =
    instant instanceof Date
      ? instant.getTime()
      : typeof instant === "string"
        ? Date.parse(instant)
        : Number.NaN;
  return Math.floor(time / 1000);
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
    secondOf(row.createdAt) === secondOf(chosen.createdAt)
  );
}

/** Why `chosen` can't go whatever else is chosen with it, or undefined. */
function reasonOfItsOwn(
  chosen: ChosenCollection,
  row: ChosenRow | null
): NextlyError | undefined {
  const { slug } = chosen;
  if (row === null) {
    return NextlyError.notFound({
      message: `"${slug}" had been deleted already.`,
      logContext: { reason: "collection-already-deleted", slug },
    });
  }
  // An address deleted and used again names another collection, which nobody chose.
  if (!isTheOneChosen(chosen, row)) {
    return NextlyError.conflict({
      reason: "state",
      message: `"${slug}" was deleted and another collection made under its address, which stays as it is.`,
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

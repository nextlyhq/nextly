/**
 * The deletion a column change that keeps not every value is named as (`file-deletions.ts`).
 *
 * A change that would keep every value but for making a column known to be nullable NOT NULL
 * deletes no value: it puts the column's NULLs at stake. A server in strict mode refuses it while
 * one is there, and any other writes the type's empty value over each. It still needs consent,
 * and is named for what it does (`madeNotNull`), not as the column deleted. A nullability not
 * known leaves it judged as any other change of the column.
 *
 * @module domains/schema/migrate/made-not-null
 */
import type { Deletion } from "./data-loss-consent";

/**
 * `column`'s deletion for `change`, which `keeps` judged as not keeping every value: marked
 * `madeNotNull` where the same change without its NOT NULL keeps them all.
 */
export function columnChangeDeletion<Change extends { notNull?: boolean }>(
  table: string,
  column: string,
  change: Change,
  wasNotNull: boolean | undefined,
  keeps: (change: Change) => boolean
): Deletion {
  const onlyNulls =
    change.notNull === true &&
    wasNotNull === false &&
    keeps({ ...change, notNull: undefined });
  return {
    kind: "column",
    table,
    column,
    ...(onlyNulls ? { madeNotNull: true as const } : {}),
  };
}

/**
 * Whether `next` names more of `held`'s column than `held` does: a change that loses values,
 * listed after one that only made the column NOT NULL. The listing keeps one entry per column,
 * and it must name the larger loss, not the first one found.
 */
export function outranks(next: Deletion, held: Deletion): boolean {
  return (
    next.kind === "column" &&
    held.kind === "column" &&
    next.madeNotNull !== true &&
    held.madeNotNull === true &&
    next.table === held.table &&
    next.column === held.column
  );
}

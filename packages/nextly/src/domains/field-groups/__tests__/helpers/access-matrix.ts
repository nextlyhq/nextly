/**
 * How the field-group access matrices build their rows: every combination of their axes, and a
 * pairwise subset of them chosen without chance, for the dialects that judge fewer rows. One home,
 * so every matrix builds and thins its rows the same way.
 */
import type { TestNextly } from "../../../../plugins/test-nextly";

/** Each axis's values, in the order rows are generated. */
export type AxisValues<Row> = { [K in keyof Row]: readonly Row[K][] };

/** Every combination of the axes' values, in the order the axes and their values are given. */
export function combinations<Row>(axes: AxisValues<Row>): Row[] {
  let rows: Partial<Row>[] = [{}];
  for (const [axis, values] of Object.entries(axes)) {
    rows = rows.flatMap(row =>
      (values as readonly unknown[]).map(value => ({ ...row, [axis]: value }))
    );
  }
  return rows as Row[];
}

/** Each pair of axis values `row` holds, one string apiece. */
export function pairsOf<Row>(row: Row, axes: readonly (keyof Row)[]): string[] {
  const pairs: string[] = [];
  for (let i = 0; i < axes.length; i++)
    for (let j = i + 1; j < axes.length; j++)
      pairs.push(
        `${String(axes[i])}=${String(row[axes[i]])} ${String(axes[j])}=${String(row[axes[j]])}`
      );
  return pairs;
}

/**
 * Rows from `rows` that hold, between them, every pair of axis values any of `rows` holds: greedy,
 * each time the first row that holds the most pairs not held yet, so the same rows give the same
 * subset on every run.
 */
export function pairwise<Row>(
  rows: readonly Row[],
  axes: readonly (keyof Row)[]
): Row[] {
  const held = rows.map(row => pairsOf(row, axes));
  const open = new Set(held.flat());
  const chosen: Row[] = [];
  while (open.size > 0) {
    let best = -1;
    let most = 0;
    held.forEach((pairs, i) => {
      const fresh = pairs.filter(pair => open.has(pair)).length;
      if (fresh > most) {
        best = i;
        most = fresh;
      }
    });
    chosen.push(rows[best]);
    for (const pair of held[best]) open.delete(pair);
  }
  return chosen;
}

/**
 * Takes away every change an earlier row left waiting on the Single `slug`, whoever's and in
 * whichever part, so a row that sets it afresh starts from what is live.
 */
export async function takeAwayWaiting(
  t: TestNextly,
  slug: string
): Promise<void> {
  const waiting = (
    await t.adapter.select<{
      id: string;
      versionNo: number | null;
      scopeSlug: string;
    }>("nextly_versions")
  ).filter(version => version.versionNo == null && version.scopeSlug === slug);
  for (const { id } of waiting) {
    await t.adapter.delete("nextly_versions", {
      and: [{ column: "id", op: "=", value: id }],
    });
  }
}

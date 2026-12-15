/**
 * The one line an approval request is shown as, worked out from what its
 * items' plans say: "Publish 3 posts, delete 1 post", with the counts per
 * kind behind it, and whether any of it can't be undone.
 *
 * @module domains/agent-access/approvals/summary
 */
import type { ApprovalCount, ApprovalItem, ApprovalSummary } from "./types";

/** An item's own words: its plan's count, or the command it runs. */
function countOf(item: ApprovalItem): ApprovalCount {
  return item.summary === null
    ? {
        action: `Run \`nextly ${item.command.join(" ")}\``,
        count: 0,
        unit: null,
      }
    : {
        action: item.summary.action,
        count: item.summary.count,
        unit: item.summary.unit,
      };
}

/**
 * One kind's words: "Delete 40 form submissions", "delete 1 form submission",
 * or the command alone. The form follows the added-up count, so one unit
 * reads right for one and for several.
 */
function wordsOf(count: ApprovalCount, first: boolean): string {
  const action = first
    ? count.action
    : count.action.charAt(0).toLowerCase() + count.action.slice(1);
  if (count.unit === null) return action;
  const unit = count.count === 1 ? count.unit.one : count.unit.other;
  return `${action} ${count.count} ${unit}`;
}

/**
 * The summary of `items`: the counts of each kind (an action and its unit)
 * added up in the order each kind first appears, and the detail where only
 * one item says one.
 *
 * @experimental
 */
export function summaryOf(items: readonly ApprovalItem[]): ApprovalSummary {
  const counts = new Map<string, ApprovalCount>();
  for (const item of items) {
    const count = countOf(item);
    // A kind is its action and its unit, both forms: two plans naming the same
    // words count together.
    const key = JSON.stringify([
      count.action,
      count.unit?.one ?? null,
      count.unit?.other ?? null,
    ]);
    const seen = counts.get(key);
    counts.set(
      key,
      seen === undefined ? count : { ...seen, count: seen.count + count.count }
    );
  }
  const kinds = [...counts.values()];
  const details = items.flatMap(item =>
    item.summary?.detail === undefined ? [] : [item.summary.detail]
  );
  return {
    title: kinds.map((count, index) => wordsOf(count, index === 0)).join(", "),
    detail: details.length === 1 ? details[0] : null,
    counts: kinds,
    cannotBeUndone: items.some(item => item.cannotBeUndone),
  };
}

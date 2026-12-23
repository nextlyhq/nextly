/**
 * The approval page's list held against the operation list, and against
 * the group each operation ID is expected in, written here a second time.
 *
 * The rules the comparison holds:
 *
 * - an operation ID sits in one row at most;
 * - a placed ID is in the operation list, runs through the site's command
 *   door, and is `critical` or has a rule raising it to `critical`;
 * - a pending ID is not in the operation list yet: once it is, it moves to
 *   placed, where the rule above holds it;
 * - every operation that runs through the site's command door and is
 *   `critical`, or can be raised there, is placed;
 * - each ID's row is in the group the expected table names, and every ID of
 *   the expected table is in a row.
 *
 * An operation that runs only on the person's machine is no concern of the
 * page, which nothing on that machine uses.
 */
import type { ListedOperation } from "../../../../operations/list";
import type { ApprovalGroup, ApprovalListRow } from "../approval-list";

/** Whether a run of `op` can be `critical`: declared so, or raised there. */
function canBeCritical(op: ListedOperation): boolean {
  return (
    op.level === "critical" ||
    (op.raise ?? []).some(rule => rule.level === "critical")
  );
}

/** Each difference between the list and the operations, one line each. */
export function approvalListProblems(
  operations: readonly ListedOperation[],
  list: readonly ApprovalListRow[],
  expected: Readonly<Record<string, ApprovalGroup>>
): string[] {
  const problems: string[] = [];
  const byId = new Map(operations.map(op => [op.id, op]));
  const rowOf = new Map<string, ApprovalListRow>();

  for (const row of list) {
    for (const id of [...row.placed, ...row.pending]) {
      // The first row an ID is in stands for it; any other is reported.
      if (rowOf.has(id)) problems.push(`"${id}" is in more than one row`);
      else rowOf.set(id, row);
      if (expected[id] === undefined) {
        problems.push(`"${id}" has no group in the expected table`);
      } else if (expected[id] !== row.group) {
        problems.push(
          `"${id}" is in "${row.group}", expected "${expected[id]}"`
        );
      }
    }
    for (const id of row.placed) {
      const op = byId.get(id);
      if (op === undefined) {
        problems.push(`"${id}" is placed but not in the operation list`);
        continue;
      }
      if (!op.doors.includes("site")) {
        problems.push(`"${id}" is placed but doesn't run on the site's door`);
      }
      if (!canBeCritical(op)) {
        problems.push(
          `"${id}" is on the list but carries a lower level (${op.level}) and no rule raising it to critical`
        );
      }
    }
    for (const id of row.pending) {
      if (byId.has(id)) {
        problems.push(
          `"${id}" is built: move it from pending to placed in its row`
        );
      }
    }
  }

  for (const id of Object.keys(expected)) {
    if (!rowOf.has(id)) problems.push(`"${id}" is expected but in no row`);
  }

  for (const op of operations) {
    if (!op.doors.includes("site") || !canBeCritical(op)) continue;
    const row = rowOf.get(op.id);
    if (row === undefined || !row.placed.includes(op.id)) {
      problems.push(`"${op.id}" can be critical and is missing from the list`);
    }
  }

  return problems;
}

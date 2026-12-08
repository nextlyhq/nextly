/**
 * The expected level, the levels its inputs raise it to, effects, doors and
 * chat mark of every core operation,
 * one row each. A test holds the list to this table, so a level changed by
 * accident, an operation added without a row, or a row left behind for one
 * removed fails it.
 *
 * Every change that adds a core operation adds its row here, written from
 * what the operation does rather than copied from its declaration: the table
 * is the second, independent statement of each risk.
 */
import { isDeepStrictEqual } from "node:util";

import type { Door, OperationEffects, RiskLevel } from "../definition";
import type { ListedOperation } from "../list";

export interface LevelsRow {
  readonly level: RiskLevel;
  readonly alwaysAllow: boolean;
  /**
   * Each rule that raises the level, in declared order: the level it raises
   * to, and whether "Always allow" may still cover such a run.
   */
  readonly raises: readonly {
    readonly level: RiskLevel;
    readonly alwaysAllow: boolean;
  }[];
  readonly effects: OperationEffects;
  readonly doors: readonly Door[];
  readonly chatExposed: boolean;
}

/** Core's rows, by operation ID. Empty while core's list is. */
export const CORE_LEVELS_TABLE: Readonly<Record<string, LevelsRow>> = {};

/**
 * The operations that may run in a deploy pipeline, stated a second time and
 * independently of the list's own set, which the list enforces: a change that
 * widens one without the other fails the table test.
 */
export const DEPLOY_DOOR_ROWS: readonly string[] = [
  "doctor",
  "migrate",
  "migrations.check",
  "migrations.status",
];

/**
 * The only operations that may run with access checks off, as schema upkeep:
 * bringing the schema up to the code, checking that it is, and the repairs.
 * Stated here independently of the declarations, so a content operation
 * declared `maintenance` to skip the checks fails the test that reads this.
 */
export const MAINTENANCE_ROWS: readonly string[] = [
  "db.reset",
  "db.sync",
  "doctor",
  "migrate",
  "migrations.check",
  "migrations.status",
  "repair.columns",
  "repair.field-groups",
  "repair.image-sizes",
  "repair.permissions",
  "repair.plaintext-passwords",
  "repair.zoned-dates",
  "schema.prune",
];

/**
 * The only operations that may run as project work, touching files in the
 * project and no site data: types, migration files, schema pull, widgets and
 * adding plugins.
 */
export const PROJECT_ROWS: readonly string[] = [
  "migrations.create",
  "plugins.add",
  "schema.pull",
  "types.check",
  "types.generate",
  "widgets.new",
];

/**
 * Each operation in `operations` declared to run without access checks
 * (`maintenance` or `project`) that its set does not hold, as a sentence.
 */
export function accessOffProblems(
  operations: readonly Pick<ListedOperation, "id" | "permission">[]
): string[] {
  const sets = { maintenance: MAINTENANCE_ROWS, project: PROJECT_ROWS };
  return operations.flatMap(op => {
    const kind = op.permission.kind;
    if (kind !== "maintenance" && kind !== "project") return [];
    return sets[kind].includes(op.id)
      ? []
      : [
          `"${op.id}" is declared ${kind}, which only the fixed ${kind} set may be`,
        ];
  });
}

/** Each way `operations` differs from `table`, as a sentence. */
export function levelsTableProblems(
  operations: readonly ListedOperation[],
  table: Readonly<Record<string, LevelsRow>>
): string[] {
  const problems: string[] = [];
  const ids = new Set(operations.map(op => op.id));
  for (const op of operations) {
    const row = table[op.id];
    if (!row) {
      problems.push(`"${op.id}" has no row in the levels table`);
      continue;
    }
    const actual: LevelsRow = {
      level: op.level,
      alwaysAllow: op.alwaysAllow,
      raises: (op.raise ?? []).map(rule => ({
        level: rule.level,
        alwaysAllow: rule.alwaysAllow !== false,
      })),
      effects: { ...op.effects },
      doors: [...op.doors].sort(),
      chatExposed: op.chatExposed,
    };
    const expected: LevelsRow = {
      ...row,
      effects: { ...row.effects },
      doors: [...row.doors].sort(),
    };
    // Compared by value: the order of keys in a declaration or a row means
    // nothing.
    if (!isDeepStrictEqual(actual, expected)) {
      problems.push(
        `"${op.id}" differs from its row: declared ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`
      );
    }
  }
  for (const id of Object.keys(table)) {
    if (!ids.has(id))
      problems.push(
        `the levels table has a row for "${id}", which is not in the list`
      );
  }
  return problems;
}

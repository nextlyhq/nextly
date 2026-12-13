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

/** Removes nothing, changes nothing more when run twice, reaches nothing outside, spends no AI. */
const PLAIN = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

/** Core's rows, by operation ID. */
export const CORE_LEVELS_TABLE: Readonly<Record<string, LevelsRow>> = {
  // Lists the durable deliveries that need an operator: reads only.
  "events.list": {
    level: "read",
    alwaysAllow: true,
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
  },
  // Gives a delivery up for good: nothing puts it back in line, though its record is kept.
  "events.abandon": {
    level: "critical",
    alwaysAllow: true,
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
  },
  // Says whether this machine sends usage data: reads only the environment and its setting.
  "telemetry.status": {
    level: "read",
    alwaysAllow: true,
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
  },
  // Turn this machine's usage data on or off: the other one puts it back.
  "telemetry.enable": {
    level: "change",
    alwaysAllow: true,
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
  },
  "telemetry.disable": {
    level: "change",
    alwaysAllow: true,
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
  },
  // Replaces the anonymous ID for good, so it destroys, and each run makes a new one; undo can't
  // bring the old ID back, so it is critical.
  "telemetry.reset": {
    level: "critical",
    alwaysAllow: true,
    raises: [],
    effects: { ...PLAIN, destroys: true, idempotent: false },
    doors: ["local"],
    chatExposed: false,
  },
  // Deletes aged webhook events and finished deliveries for good.
  "webhooks.prune": {
    level: "critical",
    alwaysAllow: true,
    raises: [],
    effects: { ...PLAIN, destroys: true },
    doors: ["local"],
    chatExposed: false,
  },
};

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
 * The operations that may run without access checks, stated a second time and
 * independently of the list's own set (`OPERATIONS_WITHOUT_PERMISSION`),
 * which the list and the run path enforce: a change that widens one without
 * the other fails the test that compares them. Schema upkeep: bringing the
 * schema up to the code, checking that it is, and the repairs.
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
 * Project work, touching files in the project, or this machine's own
 * settings, and no site data: types, migration files, schema pull, widgets,
 * adding plugins and the usage-data setting.
 */
export const PROJECT_ROWS: readonly string[] = [
  "migrations.create",
  "plugins.add",
  "schema.pull",
  "telemetry.disable",
  "telemetry.enable",
  "telemetry.reset",
  "telemetry.status",
  "types.check",
  "types.generate",
  "widgets.new",
];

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

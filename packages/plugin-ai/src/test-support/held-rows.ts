/**
 * A stand-in for a plugin's database, for the unit suites: rows held in memory, the conditions of
 * `@nextlyhq/plugin-sdk/db` answered over them, and each statement counted. A suite hands the module
 * `conditions` in place of the operators it names, with `vi.mock`.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

export type HeldRow = Record<string, unknown>;
type Holds = (row: HeldRow) => boolean;

/** The SDK's query operators, each a question of one held row. */
export const conditions: Readonly<Record<string, unknown>> = {
  eq:
    (column: string, value: unknown): Holds =>
    row =>
      row[column] === value,
  gt:
    (column: string, value: string): Holds =>
    row =>
      String(row[column]) > value,
  inArray:
    (column: string, values: readonly unknown[]): Holds =>
    row =>
      values.includes(row[column]),
  not:
    (holds: Holds): Holds =>
    row =>
      !holds(row),
  and:
    (...all: Holds[]): Holds =>
    row =>
      all.every(holds => holds(row)),
  or:
    (...any: Holds[]): Holds =>
    row =>
      any.some(holds => holds(row)),
  asc: (column: string) => column,
  desc: (column: string) => column,
};

/** The held rows of one suite, and what reaches them. */
export interface HeldRows {
  rows: HeldRow[];
  /** How many statements the database was handed. */
  statements: number;
  readonly db: PluginContext["db"];
}

/** Rows in the order of their ids, whichever order is asked for. */
export function heldRows(): HeldRows {
  const answered = <T>(value: T): Promise<T> => {
    held.statements += 1;
    return Promise.resolve(value);
  };
  const select = () => {
    let where: Holds = () => true;
    let most = Infinity;
    let from = 0;
    const matching = () => held.rows.filter(where);
    const page = () =>
      matching()
        .sort((a, b) => (String(a["id"]) < String(b["id"]) ? -1 : 1))
        .slice(from, from + most);
    const query = {
      where: (holds: Holds) => ((where = holds), query),
      orderBy: () => query,
      limit: (count: number) => ((most = count), query),
      offset: (count: number) => ((from = count), query),
      all: () => answered(page()),
      first: () => answered(page()[0] ?? null),
      count: () => answered(matching().length),
    };
    return query;
  };
  const db = {
    table: () => new Proxy({}, { get: (_table, column) => column }),
    select,
    delete: () => ({
      where: (holds: Holds) => {
        const before = held.rows.length;
        held.rows = held.rows.filter(row => !holds(row));
        return answered(before - held.rows.length);
      },
    }),
    insert: async (_table: unknown, rows: readonly HeldRow[]) => {
      for (const row of rows) {
        if (held.rows.some(({ id }) => id === row["id"])) {
          throw new Error("UNIQUE constraint failed: id");
        }
        held.rows.push(row);
      }
      await answered(undefined);
    },
    transaction: (work: (tx: unknown) => Promise<unknown>) => work(db),
  };
  const held: HeldRows = {
    rows: [],
    statements: 0,
    db: db as unknown as PluginContext["db"],
  };
  return held;
}

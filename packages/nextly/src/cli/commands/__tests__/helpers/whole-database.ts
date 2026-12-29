/**
 * Every table of the database `DATABASE_URL` names, its columns and its rows,
 * for a suite that proves what a command changes and that it changes nothing
 * else.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { createCliAdapter } from "../../../utils/adapter";

type Dialect = "postgresql" | "mysql" | "sqlite";

/** Each table's columns and rows as one text, by the table's name. */
export type WholeDatabase = ReadonlyMap<string, string>;

/** Every table's columns and rows, read over a connection of its own. */
export async function wholeDatabase(dialect: Dialect): Promise<WholeDatabase> {
  const adapter = (await createCliAdapter({
    dialect,
    databaseUrl: process.env.DATABASE_URL as string,
  } as never)) as unknown as DrizzleAdapter & { disconnect(): Promise<void> };
  const q = (name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const schema = dialect === "mysql" ? "DATABASE()" : "current_schema()";
  try {
    const tables = await adapter.executeQuery<{ name: string }>(
      dialect === "sqlite"
        ? "SELECT name FROM sqlite_master WHERE type = 'table'"
        : `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ${schema}`
    );
    const all = new Map<string, string>();
    for (const { name } of tables) {
      const rows = await adapter.executeQuery<Record<string, unknown>>(
        `SELECT * FROM ${q(name)}`
      );
      const columns = await adapter.executeQuery(
        dialect === "sqlite"
          ? `SELECT name FROM pragma_table_info('${name}')`
          : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = '${name}' ORDER BY 1`
      );
      all.set(
        name,
        JSON.stringify([columns, rows.map(row => JSON.stringify(row)).sort()])
      );
    }
    return all;
  } finally {
    await adapter.disconnect();
  }
}

/** The tables that differ between two readings of the database. */
export function changedTables(
  before: WholeDatabase,
  after: WholeDatabase
): string[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter(name => before.get(name) !== after.get(name))
    .sort();
}

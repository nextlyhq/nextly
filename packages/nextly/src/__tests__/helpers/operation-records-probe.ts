/**
 * Whether an operation that changes the site's state records that it did.
 *
 * The instrument behind `operations-write-activity.integration.test.ts`, kept
 * apart so the test runs it over the real operations and over planted ones
 * through the same code.
 *
 * What counts as a change of state is decided by what the operation DID, not
 * by its name or by what anyone says of it: every table the database has is
 * read before and after the operation runs, and a table whose rows differ
 * changed. The two logs are left out of that comparison, since writing to
 * them is what is being checked, and are read on their own: the rows the
 * operation added, by what they record (the security row's `kind`, the
 * activity row's `collection`).
 *
 * Its verdicts, per operation:
 * - `unrecorded`: it changed a table and wrote none of the rows it declares;
 * - `inert`: it was declared to change state and changed nothing, so the
 *   check never saw the change it would have recorded (a fixture that did not
 *   reach the mechanism, not a pass);
 * - `wrote`: it was declared to read and changed a table.
 *
 * What it cannot see, stated rather than covered badly: work an operation
 * leaves to run after it returns (a job queued, an after-commit hook) is read
 * only as far as it ran by then; and a change that undoes itself before the
 * operation returns is no change.
 *
 * @module __tests__/helpers/operation-records-probe
 */
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { TestNextly } from "../../plugins/test-nextly";

/** The two logs, by their names in the database. */
const LOG_TABLES = ["activity_log", "audit_log"] as const;

/** What one operation declares about itself. */
export type Declared =
  /** It changes state and writes one of these rows: kinds or namespaces. */
  | { readonly records: readonly string[] }
  /** It changes nothing. */
  | { readonly reads: true };

/** One operation, as the probe runs it. */
export interface ProbedOperation {
  readonly name: string;
  readonly declared: Declared;
  readonly run: () => Promise<void>;
}

/** One operation's verdict, with what was seen. */
export interface Finding {
  readonly name: string;
  readonly verdict: "unrecorded" | "inert" | "wrote";
  readonly changedTables: readonly string[];
  readonly rowsWritten: readonly string[];
}

/** What the probe read for one operation: present for every one it ran. */
export interface Observation {
  readonly name: string;
  readonly changedTables: readonly string[];
  readonly rowsWritten: readonly string[];
}

interface RawDb {
  execute?: (query: unknown) => Promise<unknown>;
  all?: (query: unknown) => unknown;
}

/** Every table the database has, read from its own catalogue. */
export async function tablesOf(t: TestNextly): Promise<string[]> {
  const dialect = t.adapter.getCapabilities().dialect;
  const db = t.adapter.getDrizzle() as RawDb;
  const query =
    dialect === "sqlite"
      ? sql`SELECT name AS name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
      : dialect === "postgresql"
        ? sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`
        : sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`;
  const result =
    dialect === "sqlite" ? await db.all?.(query) : await db.execute?.(query);
  const rows = (
    Array.isArray(result)
      ? // MySQL answers `[rows, fields]`.
        Array.isArray(result[0])
        ? result[0]
        : result
      : (result as { rows: unknown[] }).rows
  ) as Array<Record<string, unknown>>;
  return rows
    .map(row => String(row.name ?? row.NAME ?? row.TABLE_NAME))
    .filter(name => !(LOG_TABLES as readonly string[]).includes(name))
    .sort();
}

/** Each table's rows, as one digest per table. */
async function digests(
  t: TestNextly,
  tables: readonly string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const table of tables) {
    const rows = await t.adapter.select<Record<string, unknown>>(table);
    const lines = rows.map(row => JSON.stringify(row)).sort();
    out.set(table, createHash("sha256").update(lines.join("\n")).digest("hex"));
  }
  return out;
}

/** Every log row by id, with what it records. */
async function logRows(t: TestNextly): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const row of await t.adapter.select<Record<string, unknown>>(
    "audit_log"
  )) {
    out.set(`audit:${String(row.id)}`, String(row.kind));
  }
  for (const row of await t.adapter.select<Record<string, unknown>>(
    "activity_log"
  )) {
    out.set(`activity:${String(row.id)}`, String(row.collection));
  }
  return out;
}

/** Run `op` and read what it changed and what it wrote. */
export async function observe(
  t: TestNextly,
  tables: readonly string[],
  op: ProbedOperation
): Promise<Observation> {
  const stateBefore = await digests(t, tables);
  const logsBefore = await logRows(t);
  await op.run();
  const stateAfter = await digests(t, tables);
  const logsAfter = await logRows(t);
  return {
    name: op.name,
    changedTables: tables.filter(
      table => stateBefore.get(table) !== stateAfter.get(table)
    ),
    rowsWritten: [...logsAfter]
      .filter(([id]) => !logsBefore.has(id))
      .map(([, what]) => what)
      .sort(),
  };
}

/** The verdict on one observation, against what the operation declares. */
export function judge(
  declared: Declared,
  seen: Observation
): Finding | undefined {
  const changed = seen.changedTables.length > 0;
  if ("reads" in declared) {
    return changed ? { ...seen, verdict: "wrote" } : undefined;
  }
  if (!changed) return { ...seen, verdict: "inert" };
  const recorded = seen.rowsWritten.some(what =>
    declared.records.includes(what)
  );
  return recorded ? undefined : { ...seen, verdict: "unrecorded" };
}

/**
 * Run each operation in turn and judge it. Returns every observation, so a
 * caller can hold the run to having read each one, and the findings.
 */
export async function probeOperations(
  t: TestNextly,
  ops: readonly ProbedOperation[]
): Promise<{ observations: Observation[]; findings: Finding[] }> {
  const tables = await tablesOf(t);
  const observations: Observation[] = [];
  const findings: Finding[] = [];
  for (const op of ops) {
    const seen = await observe(t, tables, op);
    observations.push(seen);
    const finding = judge(op.declared, seen);
    if (finding) findings.push(finding);
  }
  return { observations, findings };
}

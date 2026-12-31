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
 * A read that records it was made (an export of the log) changes no table
 * and is held to writing its row: `unrecorded` where it wrote none.
 *
 * What it cannot see, stated rather than covered badly: work an operation
 * leaves to run after it returns (a job queued, an after-commit hook) is read
 * only as far as it ran by then; and a change that undoes itself before the
 * operation returns is no change.
 *
 * @module __tests__/helpers/operation-records-probe
 */
import { createHash } from "node:crypto";

import { sql, type SQL } from "drizzle-orm";

import type { TestNextly } from "../../plugins/test-nextly";

/** The two logs, by their names in the database. */
const LOG_TABLES = ["activity_log", "audit_log"] as const;

/** What one operation declares about itself. */
export type Declared =
  /**
   * It changes state and writes one of these rows: kinds or namespaces,
   * where `withFacts` is given, with those facts among the row's own (a
   * settings row's `area`, a content row's `translation`).
   */
  | {
      readonly records: readonly string[];
      readonly withFacts?: Readonly<Record<string, unknown>>;
    }
  /**
   * It changes nothing; where `recordsItself` names rows, it writes one of
   * them, the record that it was made.
   */
  | { readonly reads: true; readonly recordsItself?: readonly string[] };

/** One operation, as the probe runs it. */
export interface ProbedOperation {
  readonly name: string;
  readonly declared: Declared;
  readonly run: () => Promise<void>;
  /**
   * What the operation needs made first, run before the tables are read, so
   * the operation alone is judged: an upload started, before the confirm of
   * it is run. What it writes is no part of the operation's verdict.
   */
  readonly prepare?: () => Promise<void>;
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
  /** The facts each row written keeps, beside what it records. */
  readonly factsWritten: readonly WrittenRow[];
}

/** One log row an operation wrote: what it records, and its facts. */
export interface WrittenRow {
  readonly what: string;
  readonly facts: Readonly<Record<string, unknown>>;
}

interface RawDb {
  execute?: (query: unknown) => Promise<unknown>;
  all?: (query: unknown) => unknown;
}

/** Run one query of raw SQL and hand back its rows, on any dialect. */
async function rowsOf(
  t: TestNextly,
  query: SQL
): Promise<Array<Record<string, unknown>>> {
  const db = t.adapter.getDrizzle() as RawDb;
  if (t.adapter.getCapabilities().dialect === "sqlite") {
    return (db.all?.(query) ?? []) as Array<Record<string, unknown>>;
  }
  const result = await db.execute?.(query);
  // PostgreSQL answers `{ rows }`, MySQL `[rows, fields]`.
  if (Array.isArray(result)) {
    return (Array.isArray(result[0]) ? result[0] : result) as Array<
      Record<string, unknown>
    >;
  }
  return (result as { rows: Array<Record<string, unknown>> }).rows;
}

/**
 * Every table the database has, read from its own catalogue rather than from
 * what this instance registered: a table nothing here knows of is still a
 * table an operation could change.
 */
export async function tablesOf(t: TestNextly): Promise<string[]> {
  const dialect = t.adapter.getCapabilities().dialect;
  const rows = await rowsOf(
    t,
    dialect === "sqlite"
      ? sql`SELECT name AS name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
      : dialect === "postgresql"
        ? sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`
        : sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`
  );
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
    const rows = await rowsOf(t, sql`SELECT * FROM ${sql.identifier(table)}`);
    const lines = rows.map(row => JSON.stringify(row)).sort();
    out.set(table, createHash("sha256").update(lines.join("\n")).digest("hex"));
  }
  return out;
}

/** A stored row's metadata, decoded: JSON on PostgreSQL and MySQL, text on SQLite. */
function factsOf(metadata: unknown): Record<string, unknown> {
  const decoded: unknown =
    typeof metadata === "string" ? JSON.parse(metadata) : metadata;
  return decoded !== null && typeof decoded === "object"
    ? (decoded as Record<string, unknown>)
    : {};
}

/** Every log row by id, with what it records and its facts. */
async function logRows(t: TestNextly): Promise<Map<string, WrittenRow>> {
  const out = new Map<string, WrittenRow>();
  for (const row of await t.adapter.select<Record<string, unknown>>(
    "audit_log"
  )) {
    out.set(`audit:${String(row.id)}`, {
      what: String(row.kind),
      facts: factsOf(row.metadata),
    });
  }
  for (const row of await t.adapter.select<Record<string, unknown>>(
    "activity_log"
  )) {
    out.set(`activity:${String(row.id)}`, {
      what: String(row.collection),
      facts: factsOf(row.metadata),
    });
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
  const written = [...logsAfter]
    .filter(([id]) => !logsBefore.has(id))
    .map(([, row]) => row);
  return {
    name: op.name,
    changedTables: tables.filter(
      table => stateBefore.get(table) !== stateAfter.get(table)
    ),
    rowsWritten: written.map(row => row.what).sort(),
    factsWritten: written,
  };
}

/** The verdict on one observation, against what the operation declares. */
export function judge(
  declared: Declared,
  seen: Observation
): Finding | undefined {
  const changed = seen.changedTables.length > 0;
  if ("reads" in declared) {
    if (changed) return { ...seen, verdict: "wrote" };
    const itself = declared.recordsItself;
    return itself === undefined ||
      seen.rowsWritten.some(what => itself.includes(what))
      ? undefined
      : { ...seen, verdict: "unrecorded" };
  }
  if (!changed) return { ...seen, verdict: "inert" };
  const facts = Object.entries(declared.withFacts ?? {});
  const recorded = seen.factsWritten.some(
    row =>
      declared.records.includes(row.what) &&
      facts.every(([key, value]) => row.facts[key] === value)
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
    await op.prepare?.();
    const seen = await observe(t, tables, op);
    observations.push(seen);
    const finding = judge(op.declared, seen);
    if (finding) findings.push(finding);
  }
  return { observations, findings };
}

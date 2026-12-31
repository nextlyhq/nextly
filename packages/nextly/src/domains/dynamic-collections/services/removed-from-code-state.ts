/**
 * Where a collection or Single removed from code stands on its way to being
 * retired, and so the next step the admin names for it.
 *
 * Decided on the server from what the codebase already records, and nothing
 * else: whether the entity's main table exists, which of the app's migration
 * files drop that table (read from each file's UP statements, as `nextly
 * migrate` reads them), what the migration ledger (`nextly_schema_events`)
 * says each of those files came to, and which entities the applied migrations'
 * snapshots record as dropped.
 *
 * The states named here:
 *
 * - `not-dropped`: its tables exist and no migration drops it. The step is
 *   `nextly migrate:create`, then `nextly migrate`.
 * - `drop-pending`: a written migration drops it, not yet applied and with no
 *   attempt to apply it stopped part way, and its main table exists. The step
 *   is `nextly migrate`, and the file is named.
 * - `attempt-stopped`: an attempt to apply a migration that drops it may have
 *   stopped part way, or is still running. The step is `nextly
 *   migrate:resolve`, as the refusal every migrate command then makes says,
 *   and the file is named. Its main table may be there or not, and the state
 *   says which.
 * - `retirement-unfinished`: an applied migration dropped its main table, and
 *   the applied snapshots record the entity as dropped, so `nextly migrate`
 *   removes the registry row still there. That is the step, and the file is
 *   named.
 * - `half-retired`: an applied migration dropped its main table, its registry
 *   row is still there, and no snapshot records the drop, so `nextly migrate`
 *   does not finish it. An earlier release left it part-retired, and `nextly
 *   prune` lists what remains.
 * - `table-lost`: its main table is gone, no applied migration dropped it and
 *   no attempt to apply one stopped part way, whether or not an unapplied one
 *   drops it. The table was lost outside a migration, and `nextly
 *   migrate:status` reports it.
 * - `other`: anything else (a table back after an applied drop, an applied
 *   drop beside a snapshot that cannot be read), and every entity while the
 *   migrations folder cannot be read. The admin still marks the entity and
 *   says it left the configuration; it names no step it cannot vouch for.
 *
 * @module domains/dynamic-collections/services/removed-from-code-state
 */

import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import {
  discoverMigrationGroups,
  getSortedBaseNames,
  selectVariant,
} from "../../../cli/utils/migration-discovery";

import type { RemovableEntityKind } from "./removed-from-code-writes";

/** Where a removed entity's retirement stands, as the admin reads it. */
export type RemovedFromCodeState =
  | { state: "not-dropped" }
  | { state: "drop-pending"; migration: string }
  | { state: "attempt-stopped"; migration: string; mainTablePresent: boolean }
  | { state: "retirement-unfinished"; migration: string }
  | { state: "half-retired" }
  | { state: "table-lost" }
  | { state: "other" };

/**
 * What the ledger says of one migration file. `stopped` is an attempt that may
 * have left part of the file applied; one the database undid whole is
 * `pending`, since `nextly migrate` runs the file again from its start.
 */
export type MigrationLedgerState = "applied" | "stopped" | "pending";

/** One app migration file that drops the entity's main table. */
export interface DroppingMigration {
  /** The file's ledger name, `<base>.sql`. */
  file: string;
  ledger: MigrationLedgerState;
  /**
   * For an applied drop: whether the applied snapshots record this entity as
   * dropped, which is what `nextly migrate` finishes a retirement from.
   * `unread` where the newest one cannot be read. Absent means not recorded.
   */
  retires?: boolean | "unread";
}

/** Everything {@link removedFromCodeState} decides from. */
export interface RetirementEvidence {
  /**
   * Whether the app's migrations folder was read. A server bundle can leave
   * it out (a standalone build or a serverless function traces only what the
   * code imports), and then `drops` is empty because nothing was seen, not
   * because nothing drops the table.
   */
  migrationsRead: boolean;
  mainTablePresent: boolean;
  /** The files dropping the main table, oldest first. */
  drops: readonly DroppingMigration[];
}

/**
 * The state the evidence describes. Pure, so the rule is read and tested
 * apart from the files and the database it is gathered from.
 */
export function removedFromCodeState(
  evidence: RetirementEvidence
): RemovedFromCodeState {
  const { migrationsRead, mainTablePresent, drops } = evidence;
  // Unread files may hold a drop, applied or not: every step would be a guess,
  // and `migrate:create` beside an existing drop writes a second one.
  if (!migrationsRead) return { state: "other" };
  // A stopped attempt is resolved before anything else can move, whatever it
  // did to the main table.
  const stopped = drops.find(drop => drop.ledger === "stopped");
  if (stopped !== undefined) {
    return {
      state: "attempt-stopped",
      migration: stopped.file,
      mainTablePresent,
    };
  }
  // The newest: a table dropped, made again and dropped again went with it.
  const applied = drops.filter(drop => drop.ledger === "applied").at(-1);
  if (!mainTablePresent) return stateWithoutTable(applied);
  if (applied !== undefined) return { state: "other" };
  const pending = drops.find(drop => drop.ledger === "pending");
  return pending === undefined
    ? { state: "not-dropped" }
    : { state: "drop-pending", migration: pending.file };
}

/** The state of an entity whose main table is gone, by the applied drop that took it, if one did. */
function stateWithoutTable(
  applied: DroppingMigration | undefined
): RemovedFromCodeState {
  if (applied === undefined) return { state: "table-lost" };
  if (applied.retires === "unread") return { state: "other" };
  return applied.retires === true
    ? { state: "retirement-unfinished", migration: applied.file }
    : { state: "half-retired" };
}

/** A removed entity whose state is asked for. */
export interface RemovedEntityRef {
  kind: RemovableEntityKind;
  slug: string;
  tableName: string;
}

/** The parts of the adapter the reading uses. */
export interface RetirementAdapter {
  dialect: SupportedDialect;
  tableExists: (name: string) => Promise<boolean>;
  getDrizzle: () => unknown;
}

/** The key a state is answered under: one slug may name one of each kind. */
export function removedEntityKey(
  kind: RemovableEntityKind,
  slug: string
): string {
  return `${kind}:${slug}`;
}

/** One app migration file, as the state is decided from it. */
interface MigrationFile {
  /** The file's ledger name, `<base>.sql`. */
  file: string;
  /** The tables its UP statements drop for good, lower-cased. */
  dropped: ReadonlySet<string>;
  /** SHA-256 of its whole text, as a run records it on its attempt. */
  checksum: string;
  /** False for a file marked to run outside a transaction. */
  transaction: boolean;
}

/**
 * Each app migration file, oldest first, with the tables its UP statements
 * drop. A SQLite rebuild drops the table it renames its copy to, and the table
 * is there after it, so that drop is not counted.
 *
 * Read with the code `nextly migrate` runs a file by: the same discovery and
 * dialect variant, the same UP section, the same statement splitter, and the
 * drop guard's reading of a statement's dropped tables. Loaded on demand, so
 * only a request that has a removed entity to describe pays for it.
 */
async function migrationDrops(
  migrationsDir: string,
  dialect: SupportedDialect
): Promise<MigrationFile[]> {
  const groups = await discoverMigrationGroups(migrationsDir, dialect);
  if (groups.size === 0) return [];
  const [
    { parseSqlSections },
    { splitSqlStatements, marksNoTransaction },
    { rebuildCopyStatements, tablesDroppedIn },
    { checksumOf },
  ] = await Promise.all([
    import("../../schema/migrate/sql-sections"),
    import("../../schema/migrate/split-sql"),
    import("../../schema/ownership/drop-guard"),
    import("../../schema/migrate/applied-checksums"),
  ]);
  const files: MigrationFile[] = [];
  for (const baseName of getSortedBaseNames(groups)) {
    const variant = selectVariant(
      groups.get(baseName)?.variants ?? [],
      dialect
    );
    if (variant === undefined) continue;
    let content: string;
    try {
      content = await readFile(resolve(migrationsDir, variant), "utf-8");
    } catch {
      // A file that cannot be read is not evidence of a drop either way.
      continue;
    }
    const transaction = !marksNoTransaction(content);
    const statements = splitSqlStatements(
      parseSqlSections(content).upSql,
      dialect,
      { transaction }
    );
    // A rebuild's block is its copy's CREATE, the copy, the drop, the rename.
    const copies = rebuildCopyStatements(statements, dialect);
    const dropped = new Set(
      statements.flatMap((statement, index) =>
        copies.has(index - 1) ? [] : tablesDroppedIn(statement, dialect)
      )
    );
    files.push({
      file: `${baseName}.sql`,
      dropped,
      checksum: checksumOf(content),
      transaction,
    });
  }
  return files;
}

/**
 * Whether `dir` is a folder this process can list. The discovery answers an
 * empty list for a folder that is not there and refuses one it cannot list;
 * neither says which entities a migration drops, so both read as no files.
 */
async function folderReadable(dir: string): Promise<boolean> {
  try {
    await readdir(dir);
    return true;
  } catch {
    return false;
  }
}

/** What the ledger records of one migration: applied, or its unresolved attempt. */
interface LedgerRecord {
  applied: boolean;
  /** The checksum its newest unresolved attempt recorded, where it has one. */
  attempt?: { sha256: string | null };
}

/**
 * What the ledger records of each app migration, by ledger filename, by the
 * rule every app reader of the ledger shares (`standingsByFilename`): applied
 * by its latest outcome alone. A database with no ledger yet has applied
 * nothing.
 */
async function ledgerRecords(
  adapter: RetirementAdapter
): Promise<ReadonlyMap<string, LedgerRecord>> {
  if (!(await adapter.tableExists("nextly_schema_events"))) return new Map();
  const [
    { SchemaEventsRepository },
    { standingsByFilename },
    { scopeLedgerRows },
  ] = await Promise.all([
    import("../../schema/events/schema-events-repository"),
    import("../../schema/events/migration-state"),
    import("../../schema/events/ledger-scope"),
  ]);
  const rows = await new SchemaEventsRepository(
    adapter.getDrizzle(),
    adapter.dialect
  ).listFileApplies();
  const records = new Map<string, LedgerRecord>();
  for (const [filename, standing] of standingsByFilename(
    scopeLedgerRows(rows)
  )) {
    const attempt = standing.unresolvedAttempt;
    records.set(filename, {
      applied: standing.state === "applied",
      ...(attempt === undefined ? {} : { attempt: { sha256: attempt.sha256 } }),
    });
  }
  return records;
}

/**
 * Where `file` stands. An unresolved attempt stopped it only where part of the
 * file may have stayed applied, which is where the migrate commands refuse and
 * name `migrate:resolve` (`refuseUnresolvedAttempts`): on MySQL, in a file
 * marked to run outside a transaction, and where the file is no longer the
 * text the attempt ran. Otherwise the database undid the attempt whole.
 *
 * Decided here, not by that module's own predicate, because importing
 * `unresolved-attempt.ts`, or the `drift-reconcile.ts` it reads by, brings the
 * CLI's command modules into the server, which this reader must stay off
 * (`removed-from-code-state-stays-off-the-cli.test.ts`). So the two cannot
 * part, `removed-from-code-state.integration.test.ts` runs the real refusal
 * beside this rule in every combination of the three.
 */
function ledgerStateOf(
  file: MigrationFile,
  record: LedgerRecord | undefined,
  dialect: SupportedDialect
): MigrationLedgerState {
  if (record === undefined) return "pending";
  if (record.applied) return "applied";
  if (record.attempt === undefined) return "pending";
  const mayBePartial =
    record.attempt.sha256 !== file.checksum ||
    !file.transaction ||
    dialect === "mysql";
  return mayBePartial ? "stopped" : "pending";
}

/**
 * The entities the applied migrations' snapshots record as dropped, by kind,
 * read as the registry write of `nextly migrate` reads them; `unread` where
 * the newest applied snapshot cannot be read, which that write writes nothing
 * from.
 */
async function recordedDrops(
  migrationsDir: string,
  ledger: ReadonlyMap<string, LedgerRecord>
): Promise<Record<RemovableEntityKind, ReadonlySet<string>> | "unread"> {
  const [{ readRegistrySource }, { droppedEntities }] = await Promise.all([
    import("../../schema/migrate/registry-source"),
    import("../../schema/migrate/registry-history"),
  ]);
  try {
    const source = await readRegistrySource({
      migrationsDir,
      isApplied: name => Promise.resolve(ledger.get(name)?.applied === true),
    });
    if (source.kind === "none" && source.reason === "unreadable") {
      return "unread";
    }
    return droppedEntities(
      source.kind === "snapshot" ? (source.chain ?? []) : []
    );
  } catch {
    // A `meta` folder this process may not list: a listing still answers.
    return "unread";
  }
}

/**
 * The state of each removed entity, keyed by {@link removedEntityKey}.
 *
 * The migrations and the ledger are read once for all of them, and nothing at
 * all is read when there are none, which is every request on an install with
 * nothing removed.
 */
export async function readRemovedFromCodeStates(args: {
  adapter: RetirementAdapter;
  migrationsDir: string;
  entities: readonly RemovedEntityRef[];
}): Promise<Map<string, RemovedFromCodeState>> {
  const states = new Map<string, RemovedFromCodeState>();
  if (args.entities.length === 0) return states;
  const migrationsRead = await folderReadable(args.migrationsDir);
  const { dialect } = args.adapter;
  const [files, ledger] = await Promise.all([
    migrationsRead ? migrationDrops(args.migrationsDir, dialect) : [],
    ledgerRecords(args.adapter),
  ]);
  // Read once, and only for an entity an applied migration dropped.
  let recorded: ReturnType<typeof recordedDrops> | undefined;
  const retires = async (
    entity: RemovedEntityRef
  ): Promise<boolean | "unread"> => {
    recorded ??= recordedDrops(args.migrationsDir, ledger);
    const drops = await recorded;
    return drops === "unread" ? drops : drops[entity.kind].has(entity.slug);
  };
  for (const entity of args.entities) {
    const table = entity.tableName.toLowerCase();
    const mainTablePresent = await args.adapter.tableExists(entity.tableName);
    const drops: DroppingMigration[] = [];
    for (const file of files.filter(each => each.dropped.has(table))) {
      const state = ledgerStateOf(file, ledger.get(file.file), dialect);
      drops.push({
        file: file.file,
        ledger: state,
        ...(state === "applied" && !mainTablePresent
          ? { retires: await retires(entity) }
          : {}),
      });
    }
    states.set(
      removedEntityKey(entity.kind, entity.slug),
      removedFromCodeState({ migrationsRead, mainTablePresent, drops })
    );
  }
  return states;
}

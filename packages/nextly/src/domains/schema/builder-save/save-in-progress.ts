/**
 * A Builder save's record that it has started, so a save the process never finished is known
 * afterwards.
 *
 * A save writes its definition, its migration files and, in development, its statements, its
 * ledger rows and its registry row, in that order, and a process killed between two of them leaves
 * the project part-way with nothing saying so. The record is written before the first of those
 * writes and cleared once the save has ended, written or refused: a record that stands is a save
 * whose process stopped.
 *
 * It is kept twice, as one record:
 *
 * - a `nextly_meta` row, under a key per entity, for every reader with a database: another
 *   process writing through REST, the development start, `nextly migrate`;
 * - a marker file in the project's `.nextly/` folder, for `migrate:check` and `migrate:create`,
 *   which connect to no database.
 *
 * The marker names the host it was written on and the database it belongs to (a hash of the URL's
 * host, port and database name, never the URL), so a project that commits `.nextly/` does not
 * refuse on another machine or against another database: there it is one line of notice.
 *
 * A record is cleared when the scope that made it ends (`withSaveRecords`): the schema-change
 * exclusion every Builder save runs in, so the registry write after the save's files is inside it,
 * or the writer itself where nothing opened one. It is cleared only where the save's outcome is
 * itself recorded: a save that ended, or one that failed and withdrew everything it wrote. A save
 * that ended with part of it kept and nothing recording what (a MySQL save stopped part-way, whose
 * files stay recorded applied nowhere), or that failed before withdrawing, keeps its record.
 *
 * A record already standing for the entity, from a process that stopped, is neither replaced nor
 * cleared by a later save: it describes where that save started from. Nor is a marker another
 * machine left, which a project committing `.nextly/` carries.
 *
 * @module domains/schema/builder-save/save-in-progress
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join, relative } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { like, type SQL } from "drizzle-orm";
import { z } from "zod";

import { loadedDialect } from "../../../database/dialect-tables";
import { NextlyError } from "../../../errors/nextly-error";
import type { AddressKind } from "../../../shared/address-rule";
import { appDatabaseUrl } from "../../../shared/lib/database-url";
import { consoleLogger } from "../../../shared/types";
import { MetaService } from "../../meta/services/meta-service";
import { busyTableBounds } from "../busy-table/bounds";
import { endedWaiting } from "../busy-table/ended-waiting";
import { readHolders } from "../busy-table/holder";
import { tableBusyError, tryNotice } from "../busy-table/report";
import { boundSqliteWait } from "../busy-table/session-try";
import { withBusyTableTries } from "../busy-table/tries";
import { assertSchemaLockHeld } from "../pipeline/schema-lock";
import { readSchemaVersion } from "../schema-version";

import { databaseIdentity, UNKNOWN_DATABASE } from "./saved-database";

/** The kinds of entity a Builder save writes. */
export type SaveInProgressKind = AddressKind;

/**
 * One save's record that it has started, as it is stored and as a marker is parsed back: a marker
 * of any other shape is one whose save cannot be told, and is read as unreadable.
 */
const savedRecord = z.object({
  /** Tells this save's record from another's for the same entity. */
  id: z.string().min(1),
  kind: z.enum(["collection", "single", "fieldGroup"] satisfies AddressKind[]),
  slug: z.string().min(1),
  /** When the save started, as an ISO timestamp. */
  startedAt: z.string(),
  /** The host the save ran on. */
  host: z.string(),
  /** The database it wrote to, as `savedDatabase` names it: a hash, or `unknown`. */
  database: z.union([
    z.literal(UNKNOWN_DATABASE),
    z.string().regex(/^[0-9a-f]{32}$/),
  ]),
  /** The definition file, relative to the project root. */
  definitionFile: z.string(),
  /** The definition file's text before the save; null where there was none. */
  definitionBefore: z.string().nullable(),
  /**
   * The text the save writes to the definition file, so a settle tells the save's own write from
   * an edit made since. Absent from a record written before it was kept.
   */
  definitionAfter: z.string().optional(),
  /**
   * The snapshot the save's files chain from, which a settle judges "none of it landed" against:
   * the newest on disk when the save started, applied or not. Null where there was none; absent
   * from a record written before it was kept.
   */
  startedFrom: z.string().nullable().optional(),
  /**
   * The migration files the save wrote, as it learned each one's name. A file written after the
   * last of these updates is found by the settle from the folder itself.
   */
  files: z.array(z.string()).optional(),
  /**
   * The moment the save's migration files are named for (`formatTimestamp`), recorded before any
   * is written: a file the record has not named yet is the save's only where its name is of that
   * moment. Absent from a record written before it was kept.
   */
  filesAt: z.string().optional(),
  /**
   * Whether the save applies its files itself (in development), false where it leaves them for
   * `nextly migrate`: such a save's tables stand where they started by design, so no settle judges
   * it from them. Absent from a record written before it was kept.
   */
  applies: z.boolean().optional(),
  /**
   * Where a later step of the save joined the record (`joinedStep`): how many of `files` the
   * earlier steps wrote. The latest step's files are those after them, so a settle can tell a stop
   * before that step wrote anything from a save that landed whole. Absent from a one-step save.
   */
  stepFrom: z.number().int().nonnegative().optional(),
  /**
   * The fields the save renames, as the stopped-save judgement reads them: a settle after the
   * process stopped judges each change it asked for from the live tables. Absent from a record
   * written before it was kept, and from a save that renames nothing.
   */
  renamed: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  /**
   * Whether the save's files carry statements of its own beyond the schema change: its own row
   * changes (a fill, a delete of the rows a required field has no value for, a moved field's
   * values), a junction table's or a key's. Such a save stopped inside a file on MySQL is never
   * judged from its tables, whose shape says nothing of rows changed, and never settled as none of
   * it. The registry row and the stored schema version every file writes are not counted. Absent
   * from a record written before it was kept, which is judged the same way.
   */
  ownStatements: z.boolean().optional(),
});
type SaveInProgress = z.infer<typeof savedRecord>;

/** A record of a save that has started, as a settle reads it. */
export type LeftSave = SaveInProgress;

const KEY_PREFIX = "builder-save-in-progress:";

/** The `nextly_meta` key an entity's record is kept under. */
function saveInProgressKey(kind: SaveInProgressKind, slug: string): string {
  return `${KEY_PREFIX}${kind}:${slug}`;
}

/** The folder of the project's markers. */
export function saveInProgressFolder(projectRoot: string): string {
  return join(projectRoot, ".nextly", "save-in-progress");
}

/**
 * The marker file a record is kept in: one per record, named by its entity and its id, so no
 * marker, another machine's included, is ever in the place of another.
 */
function markerPath(projectRoot: string, record: SaveInProgress): string {
  return join(
    saveInProgressFolder(projectRoot),
    `${record.kind}-${record.slug}-${record.id}.json`
  );
}

/**
 * A record a scope made, and what its save said of how it ended: `withdrawn` where it failed and
 * removed everything it wrote, `settled` where it stopped part way and recorded what applied,
 * `left` where it kept part of itself with nothing recording what.
 */
interface MadeRecord {
  adapter: DrizzleAdapter;
  projectRoot: string;
  record: SaveInProgress;
  ending: "open" | "withdrawn" | "settled" | "left";
  /**
   * The stored schema version's count of registry writes when the record was made (`seq`),
   * undefined where none was stored: a save whose registry write committed moved it since.
   */
  registryWritesBefore: number | undefined;
}

/** What a writer tells its record of how the save went. */
export interface StartedSave {
  /**
   * The save wrote these migration files: they join the record's `files`, in the row and then the
   * marker, so a settle after a stop knows them by name.
   */
  filesWritten(names: readonly string[]): Promise<void>;
  /**
   * The save is about to write another definition and files named for another moment (a stopped
   * save settled to what applied, `settleStoppedSave`): the record says so first, so a stop after
   * that write settles against it. Answers the step that puts the record back as it was, for a
   * settle that puts the save back as the stop left it.
   */
  rewriting(next: {
    definitionAfter: string;
    filesAt: string;
  }): Promise<() => Promise<void>>;
  /** The save failed and withdrew everything it wrote: its record clears with the scope. */
  withdrawn(): void;
  /**
   * The save stopped part way and what applied was recorded (`settleStoppedSave`): its record
   * clears with the scope, though the save is thrown as a failure.
   */
  settled(): void;
  /** Part of the save was kept and nothing records what: its record stays. */
  left(): void;
}

/** For a save that made no record of its own (one already stood for the entity). */
const NO_RECORD: StartedSave = {
  filesWritten: () => Promise.resolve(),
  rewriting: () => Promise.resolve(() => Promise.resolve()),
  withdrawn: () => undefined,
  settled: () => undefined,
  left: () => undefined,
};

const scopes = new AsyncLocalStorage<MadeRecord[]>();

/**
 * The records of `made` an ending clears: one whose save withdrew everything it wrote, or settled
 * what applied of a part-way stop, and, where the work ended without throwing, one whose save's
 * registry write committed, which moves the stored schema version (`registryWritten`). A resolved
 * scope alone says nothing: a service can answer a failed registry write as a result, after the
 * definition, files and statements were written. A record left part-way never clears.
 */
async function clearedBy(
  made: readonly MadeRecord[],
  ended: boolean,
  logger: { warn(message: string): void }
): Promise<MadeRecord[]> {
  const cleared: MadeRecord[] = [];
  for (const entry of made) {
    if (entry.ending === "withdrawn" || entry.ending === "settled") {
      cleared.push(entry);
    } else if (
      ended &&
      entry.ending === "open" &&
      (await registryWritten(entry, logger))
    ) {
      cleared.push(entry);
    }
  }
  return cleared;
}

/** The stored schema version's count of registry writes, or undefined where none is stored. */
async function registryWrites(
  adapter: DrizzleAdapter
): Promise<number | undefined> {
  const stored = await readSchemaVersion(
    adapter.getDrizzle(),
    adapter.getCapabilities().dialect
  );
  return stored.present ? stored.version?.seq : undefined;
}

/**
 * Whether the save's registry write committed since its record was made: the count of registry
 * writes moved. A count that cannot be read keeps the record, which the next start settles.
 */
async function registryWritten(
  entry: MadeRecord,
  logger: { warn(message: string): void }
): Promise<boolean> {
  try {
    const now = await registryWrites(entry.adapter);
    if (now === undefined) return false;
    return (
      entry.registryWritesBefore === undefined ||
      now > entry.registryWritesBefore
    );
  } catch (error) {
    logger.warn(
      `Whether the save of ${entry.record.kind} "${entry.record.slug}" recorded its registry row could not be read (${error instanceof Error ? error.message : String(error)}), so its record that it was in progress stays. ${clearByHand(entry.projectRoot, entry.record)}`
    );
    return false;
  }
}

/**
 * Run `work` in a scope that clears the records made inside it when it ends, as their saves'
 * outcomes allow (`clearedBy`). A scope inside another joins it, so the outermost clears: the
 * schema-change exclusion, around the save and the registry write after it.
 *
 * Clearing that fails is logged, never thrown: the save's own outcome stands, and the record left
 * is one the next start settles, which finds nothing to settle.
 */
export async function withSaveRecords<T>(
  work: () => Promise<T>,
  logger: { warn(message: string): void } = consoleLogger
): Promise<T> {
  if (scopes.getStore() !== undefined) return work();
  const made: MadeRecord[] = [];
  let ended = false;
  try {
    const result = await scopes.run(made, work);
    ended = true;
    return result;
  } finally {
    await clearRecords(await clearedBy(made, ended, logger), logger);
  }
}

/**
 * A scope opened now and ended by the caller later, for a writer whose save ends after it returns
 * (`prepareCollectionSave`): `end(true)` once the save ended, `end(false)` once it failed. Inside a
 * scope already open it joins that one, and `end` does nothing.
 */
export function openSaveRecords(
  logger: { warn(message: string): void } = consoleLogger
): {
  run<T>(work: () => Promise<T>): Promise<T>;
  end(ended: boolean): Promise<void>;
} {
  if (scopes.getStore() !== undefined) {
    return { run: work => work(), end: () => Promise.resolve() };
  }
  const made: MadeRecord[] = [];
  return {
    run: work => scopes.run(made, work),
    end: async ended =>
      clearRecords(await clearedBy(made, ended, logger), logger),
  };
}

/**
 * Record that a save of `kind` `slug` has started: the row, then the marker. Called before the
 * save's first write, inside a scope (`withSaveRecords`), which clears it when it ends.
 *
 * Where a record already stands for the entity, a save whose process stopped, it is kept as it is
 * and this save makes none: it is what that save started from. A marker already in place, another
 * machine's, is kept the same way, and this save's record is the row alone.
 */
export async function recordSaveStarted(args: {
  adapter: DrizzleAdapter;
  projectRoot: string;
  kind: SaveInProgressKind;
  slug: string;
  /** The definition file's absolute path. */
  definitionFile: string;
  definitionBefore: string | undefined;
  /** The text the save is about to write to the definition file. */
  definitionAfter?: string;
  /** The newest snapshot on disk when the save started, which its files chain from. */
  startedFrom?: string | null;
  /** The moment the save's migration files are named for, as an ISO timestamp. */
  filesAt?: string;
  /** Whether the save applies its own files (in development) rather than leaving them. */
  applies?: boolean;
  /** The fields the save renames (`SaveInProgress.renamed`). */
  renamed?: ReadonlyArray<{ from: string; to: string }>;
  /** Whether the save's files carry statements of its own (`SaveInProgress.ownStatements`). */
  ownStatements?: boolean;
  /** The database the save writes to (`savedDatabase`); unknown where not given. */
  database: string | undefined;
  /** The save's log, which a try after the first is noticed in while the database is busy. */
  notify: (line: string) => void;
}): Promise<StartedSave> {
  const made = scopes.getStore();
  // Every writer opens a scope before it gets here; without one, nothing would clear the record.
  if (made === undefined) {
    throw NextlyError.internal({
      logContext: {
        reason: "a save's record made outside a scope",
        slug: args.slug,
      },
    });
  }
  const record: SaveInProgress = {
    id: randomUUID(),
    kind: args.kind,
    slug: args.slug,
    startedAt: new Date().toISOString(),
    host: hostname(),
    database: args.database ?? UNKNOWN_DATABASE,
    definitionFile: relative(args.projectRoot, args.definitionFile),
    definitionBefore: args.definitionBefore ?? null,
    ...(args.definitionAfter === undefined
      ? {}
      : { definitionAfter: args.definitionAfter }),
    ...(args.startedFrom === undefined
      ? {}
      : { startedFrom: args.startedFrom }),
    ...(args.filesAt === undefined ? {} : { filesAt: args.filesAt }),
    ...(args.applies === undefined ? {} : { applies: args.applies }),
    ...(args.renamed === undefined || args.renamed.length === 0
      ? {}
      : { renamed: args.renamed.map(r => ({ from: r.from, to: r.to })) }),
    ...(args.ownStatements === undefined
      ? {}
      : { ownStatements: args.ownStatements }),
  };
  const meta = new MetaService(args.adapter, consoleLogger);
  const key = saveInProgressKey(args.kind, args.slug);
  // Read before anything of the save: its registry write, once it commits, moves the count.
  const registryWritesBefore = await registryWrites(args.adapter);
  await insertInTries(meta, key, record, args.adapter, args.notify);
  // Read back, since the insert does not say whether it wrote: a record that stood already is kept.
  const standing = await meta.get<unknown>(key);
  const stood = savedRecord.safeParse(standing);
  if (!stood.success) throw unreadableOwnRecord(args.kind, key);
  // A later step of the save that made the record in this scope (a Single's save writes a field
  // leaving translation as a step of its own, then the rest): the record is this save's, and goes on
  // for it, saying what the save now writes.
  const own = made.find(entry => entry.record.id === stood.data.id);
  if (own !== undefined) return joinedStep(own, meta, key, args);
  if (stood.data.id !== record.id) {
    return beside(args, key, stood.data);
  }
  const entry: MadeRecord = {
    adapter: args.adapter,
    projectRoot: args.projectRoot,
    record,
    ending: "open",
    registryWritesBefore,
  };
  made.push(entry);
  try {
    await placeMarker(markerPath(args.projectRoot, record), record);
  } catch (error) {
    // Nothing of the save is written yet: without its marker, the row alone would stand for a
    // save the commands with no database cannot see, so it goes too and the save is refused. A
    // marker the failure came after (its temporary copy not removed, say) goes first.
    made.splice(made.indexOf(entry), 1);
    try {
      await removeMarker(markerPath(args.projectRoot, record), record);
    } finally {
      await meta.delete(key);
    }
    throw error;
  }
  return startedSaveOf(entry, meta, key, "first");
}

/**
 * Refuse a save while a save of another entity stands left part-way, asked by the writer before
 * anything of the save is written, the work its caller does first included: one this host's
 * settle, run before the save, could not settle; one whose record cannot be read; or another host's that
 * applied its own files, and may have changed this database part-way. This save would otherwise
 * write its files and snapshot over a state no file finishes describing. A save made outside
 * development changed no table, its files left for `nextly migrate`, so a save goes on beside it,
 * with a notice. The entity's own record is the gate's further on (`beside`), where the same save
 * again goes on to finish it; a record this save's own scope made is its own.
 *
 * @throws NextlyError `CONFLICT` naming each save left and the step that settles it
 */
export async function refuseBesideLeftSaves(args: {
  adapter: DrizzleAdapter;
  projectRoot: string;
  kind: SaveInProgressKind;
  slug: string;
  /** The text the save is about to write to the definition file, which tells the same save again. */
  definitionAfter?: string;
  notify: (line: string) => void;
}): Promise<void> {
  const left = await leftBeside(args);
  // The entity's own record first, refusing as the save's record would (`recordSaveStarted`), but
  // before anything of the save is written.
  if (left.own !== undefined) {
    if (!("record" in left.own)) {
      throw unreadableOwnRecord(args.kind, left.own.key);
    }
    await refuseOverOwnRecord(args, left.own.key, left.own.record);
  }
  if (left.named.length === 0) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `An earlier Builder save was left part-way and is not settled, so this save was not started: ${left.named.join("; ")}. ${waysOut(left).join(" ")}`,
    logContext: {
      reason: "builder-save-left-elsewhere",
      saves: left.named,
    },
  });
}

/**
 * The saves of other entities left part-way that refuse this one, each named, with what settles
 * it: this host's start, or by hand where that start leaves it (`byHand`); another host's start
 * (`elsewhere`); or, for a record that cannot be read, its removal by hand (`unreadable`). A save
 * made outside development is given a notice instead, and the records this save's own scope made
 * (an earlier step of the same save) are its own. The entity's own record is handed back apart
 * (`own`), for the refusal a save of that entity meets.
 */
async function leftBeside(args: {
  adapter: DrizzleAdapter;
  projectRoot: string;
  kind: SaveInProgressKind;
  slug: string;
  notify: (line: string) => void;
}): Promise<LeftBeside> {
  const own = saveInProgressKey(args.kind, args.slug);
  const ours = new Set((scopes.getStore() ?? []).map(entry => entry.record.id));
  const left: LeftBeside = {
    named: [],
    byHand: [],
    elsewhere: new Set<string>(),
    unreadable: [],
  };
  for (const row of await readSavesInProgress(args.adapter)) {
    if (row.key === own) {
      if (!("record" in row) || !ours.has(row.record.id)) left.own = row;
    } else if (!("record" in row)) {
      left.named.push(`the record ${row.key}, which could not be read`);
      left.unreadable.push(unreadableRecordStep(row.key));
    } else if (!ours.has(row.record.id)) {
      addLeftRecord(left, row.record, args);
    }
  }
  return left;
}

/**
 * Add another entity's readable record to what stands beside a save (`leftBeside`): named, with
 * the way out that works for it, or, for a save made outside development, given a notice instead.
 */
function addLeftRecord(
  left: LeftBeside,
  record: SaveInProgress,
  args: { projectRoot: string; notify: (line: string) => void }
): void {
  if (record.applies === false) {
    args.notify(
      `${described(record)} was made outside development and is recorded as left part-way; this save goes on beside it.`
    );
    return;
  }
  left.named.push(described(record));
  if (record.host === hostname()) {
    left.byHand.push(clearByHand(args.projectRoot, record));
  } else {
    left.elsewhere.add(record.host);
  }
}

/** What `leftBeside` finds standing beside a save. */
interface LeftBeside {
  /** The entity's own record, where one stands that this save's scope did not make. */
  own?: ReadRow;
  named: string[];
  byHand: string[];
  elsewhere: Set<string>;
  unreadable: string[];
}

/**
 * A way out that works for each save left (`leftBeside`), each a sentence of its own so the
 * command line's reading of the refusal keeps it whole.
 */
function waysOut(left: {
  byHand: readonly string[];
  elsewhere: ReadonlySet<string>;
  unreadable: readonly string[];
}): string[] {
  const ways: string[] = [];
  if (left.byHand.length > 0) {
    ways.push(
      `To settle it, ${SETTLES}.`,
      `If the start leaves it, as its log then says: ${left.byHand.join(" ")}`
    );
  }
  if (left.elsewhere.size > 0) {
    ways.push(
      `One left on another machine is settled by \`nextly migrate\`, or a development start, on that machine (${[...left.elsewhere].join(", ")}).`
    );
  }
  return [...ways, ...left.unreadable];
}

/**
 * Add `names` to the record's files: the row, only while it is still this record (a row another
 * process moved is left to that process), then the marker, replaced whole. A stop between the two
 * leaves the row ahead of the marker, which the commands with no database read only for the save
 * it names.
 */
/**
 * A save of an entity whose record already stands, a save whose process stopped. Its marker stays
 * in place, put back where it went missing (the row written, the process stopped before the
 * marker), so the commands with no database see it while this save runs. The save goes on beside
 * it, making no record of its own, or is refused (below).
 */
async function beside(
  args: { projectRoot: string; definitionAfter?: string },
  key: string,
  stood: SaveInProgress
): Promise<StartedSave> {
  await refuseOverOwnRecord(args, key, stood);
  return NO_RECORD;
}

/**
 * Refuse a save over its entity's own standing record where that record refuses it, its marker
 * put back first, so the commands with no database see the part-way save. One of this host's that
 * its settle, which ran before this save, could not settle: a save of the entity over it would
 * write past a state nothing has finished. Another host's may have changed this database part-way,
 * and only that host's start, which has its files, settles it. The same save again on this host
 * (its definition the one the left save was writing) goes on: it is the way that save is finished,
 * and the settle after it (`withSchemaChangeExcluded`) judges the record then. Any other save of
 * the entity is refused.
 */
async function refuseOverOwnRecord(
  args: { projectRoot: string; definitionAfter?: string },
  key: string,
  stood: SaveInProgress
): Promise<void> {
  await placeMarker(markerPath(args.projectRoot, stood), stood, {
    kept: true,
  });
  const here = stood.host === hostname();
  const finishing =
    here &&
    args.definitionAfter !== undefined &&
    stood.definitionAfter === args.definitionAfter;
  // A record of a save that applied nothing (outside development, its files left for
  // `nextly migrate`) is not one a settle judges, and changed no table: a save goes on beside it.
  if (stood.applies === false || finishing) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `${described(stood).replace(/^a /, "A ")} was left part-way and could not be settled, so this save was not started. ${here ? clearByHand(args.projectRoot, stood) : `A development start on ${stood.host} settles it.`}`,
    logContext: {
      reason: "builder-save-left-unsettled",
      key,
      record: stood.id,
    },
  });
}

/**
 * The refusal of a save over its entity's own record that cannot be read: it names no save to keep
 * a marker for, so nothing more is written over a part-way state that cannot be told. Nothing
 * settles such a record yet, so the refusal names the one row and the step that clears it by hand.
 */
function unreadableOwnRecord(
  kind: SaveInProgressKind,
  key: string
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: `A Builder save of this ${kind === "fieldGroup" ? "field group" : kind} was left part-way, and its record cannot be read. ${unreadableRecordStep(key)}`,
    logContext: { reason: "builder-save-record-unreadable", key },
  });
}

/**
 * The record a save's later step goes on with: the save's own, made by its first step in this
 * scope, brought to what the step writes (its definition, and the moment its files are named for,
 * which a file not yet noted is of). The step's files join the record; how the save ended stays
 * the first step's to say, except that a step that kept part of what it wrote leaves the record.
 */
async function joinedStep(
  entry: MadeRecord,
  meta: MetaService,
  key: string,
  step: { definitionAfter?: string; filesAt?: string }
): Promise<StartedSave> {
  await amendRecord(entry, meta, key, record => ({
    ...record,
    ...(step.definitionAfter === undefined
      ? {}
      : { definitionAfter: step.definitionAfter }),
    ...(step.filesAt === undefined ? {} : { filesAt: step.filesAt }),
    // The files the earlier steps wrote come first; this step's follow them.
    stepFrom: (record.files ?? []).length,
  }));
  return startedSaveOf(entry, meta, key, "later");
}

/**
 * The record of a save the process left part-way, as the settle that writes for it amends it: the
 * files it writes in the stopped one's place, and the definition and moment they are of, said
 * before they are written (`StartedSave.rewriting`), so a settle stopped itself leaves a record the
 * next one judges against what is there. The settle clears the record itself once it is done.
 */
export function standingRecordHandle(
  adapter: DrizzleAdapter,
  projectRoot: string,
  record: LeftSave
): Pick<StartedSave, "filesWritten" | "rewriting"> {
  const entry: MadeRecord = {
    adapter,
    projectRoot,
    record,
    ending: "open",
    registryWritesBefore: undefined,
  };
  const meta = new MetaService(adapter, consoleLogger);
  return startedSaveOf(
    entry,
    meta,
    saveInProgressKey(record.kind, record.slug),
    "later"
  );
}

/**
 * What a save's step tells the record `entry` holds. A first step says how the save ended; a
 * later step (`joinedStep`) cannot withdraw a save its first step applied, so its withdrawal leaves
 * the ending as it was.
 */
function startedSaveOf(
  entry: MadeRecord,
  meta: MetaService,
  key: string,
  step: "first" | "later"
): StartedSave {
  return {
    filesWritten: names =>
      names.length === 0
        ? Promise.resolve()
        : amendRecord(entry, meta, key, record => ({
            ...record,
            files: [...(record.files ?? []), ...names],
          })),
    rewriting: async next => {
      // Everything the rewrite and the files written after it change, so the record put back
      // describes the stop alone: a replacement left in the folder is not named as the save's.
      const was = {
        definitionAfter: entry.record.definitionAfter,
        filesAt: entry.record.filesAt,
        files: entry.record.files,
      };
      await amendRecord(entry, meta, key, record => ({ ...record, ...next }));
      return () =>
        amendRecord(entry, meta, key, record => ({ ...record, ...was }));
    },
    withdrawn: () => {
      if (step === "first" && entry.ending === "open") {
        entry.ending = "withdrawn";
      }
    },
    settled: () => {
      if (entry.ending === "open") entry.ending = "settled";
    },
    left: () => {
      entry.ending = "left";
    },
  };
}

/**
 * Bring the record `entry` holds to `change` of it, in the row and then the marker: only while
 * the row still holds that record, so a record cleared or replaced since is not written back.
 */
async function amendRecord(
  entry: MadeRecord,
  meta: MetaService,
  key: string,
  change: (record: SaveInProgress) => SaveInProgress
): Promise<void> {
  const next = change(entry.record);
  if (!(await meta.compareAndSet(key, entry.record, next))) return;
  const path = markerPath(entry.projectRoot, entry.record);
  entry.record = next;
  await replaceMarker(path, next);
}

/**
 * Put `record` at `path` in place of the marker there, whole: written aside, then renamed over it,
 * so a reader sees the old marker or the new one, never half of either.
 */
async function replaceMarker(
  path: string,
  record: SaveInProgress
): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: "utf-8",
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Insert `record` under `key` unless one stands, waiting for a busy database as the save's own
 * statements wait. On SQLite another connection's write transaction holds the whole database, so
 * the insert, the save's first write, waits in tries within the save's busy bounds, with a notice
 * at each try after the first, and stops as table busy, nothing changed, where they run out: a
 * save never goes on without its record. Elsewhere a held table holds no other, and it runs once.
 */
async function insertInTries(
  meta: MetaService,
  key: string,
  record: SaveInProgress,
  adapter: DrizzleAdapter,
  notify: (line: string) => void
): Promise<void> {
  const dialect = adapter.getCapabilities().dialect;
  if (dialect !== "sqlite") {
    await meta.insertIfAbsent(key, record);
    return;
  }
  await withBusyTableTries(
    {
      bounds: busyTableBounds({ env: process.env }),
      change: `the record that the save of ${record.kind} "${record.slug}" is in progress`,
      appliedBefore: [],
      notify,
      notice: tryNotice,
      assertHeld: assertSchemaLockHeld,
      stopped: tableBusyError,
    },
    async (_tryNumber, tryMs) => {
      // Each try waits for the database no longer than its own bound, as the save's tries do.
      const restore = await boundSqliteWait(adapter, tryMs);
      try {
        await meta.insertIfAbsent(key, record);
        return { kind: "done", value: undefined };
      } catch (error) {
        if (!endedWaiting(error, dialect, false)) throw error;
        // One statement in no transaction, which did not run: nothing of it stays.
        return {
          kind: "ended",
          ended: {
            table: null,
            holder: await readHolders(adapter, dialect, undefined),
          },
          undone: true,
          committed: [],
        };
      } finally {
        await restore();
      }
    }
  );
}

/**
 * Put `record` at `path` whole: written aside, then linked into place, so a reader never sees half
 * a marker, and a path already taken (a record's own id, so never another's) is never replaced.
 */
async function placeMarker(
  path: string,
  record: SaveInProgress,
  options: {
    /** Putting back a standing record's marker: one already there is that record's, and stays. */
    kept?: boolean;
  } = {}
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: "utf-8",
      flag: "wx",
    });
    await link(temporary, path);
  } catch (error) {
    if (
      !(
        options.kept === true &&
        (error as NodeJS.ErrnoException).code === "EEXIST"
      )
    ) {
      throw error;
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Remove the marker at `path` where it is `record`'s, and leave anyone else's. */
async function removeMarker(
  path: string,
  record: SaveInProgress
): Promise<void> {
  let standing: unknown;
  try {
    standing = JSON.parse(await readFile(path, "utf-8"));
  } catch (error) {
    // No marker there: none was placed, or its folder could not be made (a file in its way).
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw error;
  }
  if ((standing as { id?: unknown } | null)?.id === record.id) {
    await rm(path, { force: true });
  }
}

/**
 * Clear each of `made`, the row and then the marker: a marker left with no row behind it is one
 * the next start removes, while a row left without its marker would go unseen by the commands
 * that read only markers.
 */
async function clearRecords(
  made: readonly MadeRecord[],
  logger: { warn(message: string): void }
): Promise<void> {
  for (const { adapter, projectRoot, record } of made) {
    try {
      await new MetaService(adapter, consoleLogger).delete(
        saveInProgressKey(record.kind, record.slug)
      );
      await removeMarker(markerPath(projectRoot, record), record);
    } catch (error) {
      logger.warn(
        `The save of ${record.kind} "${record.slug}" ended, but its record that it was in progress could not be cleared (${error instanceof Error ? error.message : String(error)}). ${clearByHand(projectRoot, record)}`
      );
    }
  }
}

/**
 * The way out of a record a start may not settle: what its log names, put right first, since a record
 * cleared by hand leaves nothing to say of it; the row and the marker, removed by hand, only where it
 * names nothing and the save is known to have finished.
 */
function clearByHand(projectRoot: string, record: SaveInProgress): string {
  return `A development start settles it, or its log names what keeps it from being settled: put that right, and start again. Only where it names nothing to put right, and once you have checked that the save finished and no Builder save is running, remove the row "${saveInProgressKey(record.kind, record.slug)}" from the nextly_meta table and the file ${relative(projectRoot, markerPath(projectRoot, record))}.`;
}

/** A marker as read: the record, or why it could not be read. */
type ReadMarker =
  | { file: string; record: SaveInProgress }
  | { file: string; unreadable: string };

/** The project's markers, each read, in file-name order. */
async function readSaveMarkers(projectRoot: string): Promise<ReadMarker[]> {
  const folder = saveInProgressFolder(projectRoot);
  let names: string[];
  try {
    names = (await readdir(folder))
      .filter(name => name.endsWith(".json"))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const read: ReadMarker[] = [];
  for (const name of names) {
    const file = join(folder, name);
    try {
      const parsed = savedRecord.safeParse(
        JSON.parse(await readFile(file, "utf-8"))
      );
      read.push(
        parsed.success
          ? { file, record: parsed.data }
          : { file, unreadable: "it is not a save's record" }
      );
    } catch (error) {
      read.push({
        file,
        unreadable: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return read;
}

/** How a record names its save, in a refusal or a notice. */
function described(record: SaveInProgress): string {
  const kind = record.kind === "fieldGroup" ? "field group" : record.kind;
  return `a Builder save of the ${kind} "${record.slug}", started ${record.startedAt} on ${record.host}`;
}

/**
 * The way out of an unreadable record, which nothing settles yet: the one row, removed by hand once
 * no save is running, after which the next save starts its own record.
 */
function unreadableRecordStep(key: string): string {
  return `To clear it, first check that no Builder save is running, then remove the one row "${key}" from the nextly_meta table; the next save then records its own.`;
}

const SETTLES =
  "run `nextly migrate`, or start the app in development (`next dev`), on this project: either settles the save, or names what keeps it from being settled";

/**
 * Refuse while the project's markers record a save left part-way on this host against this
 * database, for the commands that connect to none (`migrate:check`, `migrate:create`): what they
 * would write or check from is not what the database holds. A marker from another host or another
 * database (a committed `.nextly/`, CI, a teammate) does not refuse: `notice` is given one line for
 * it. A marker that cannot be read refuses, since whose it is cannot be told.
 *
 * @throws NextlyError `CONFLICT` naming each save and the one step that settles it
 */
export async function refuseWhileSaveLeftPartWay(args: {
  projectRoot: string;
  /** The URL the command would reach; the app's database URL where not given. */
  databaseUrl?: string;
  /** `db.postgres.schema`, which the URL does not carry. */
  postgresSchema?: string;
  notice(line: string): void;
}): Promise<void> {
  const here = hostname();
  const database = databaseIdentity(args.databaseUrl, args.postgresSchema);
  // A command run with no database named (`migrate:check` in CI, which needs none) cannot tell
  // whose a marker is, so every marker of this host is taken as its database's.
  const url = args.databaseUrl ?? appDatabaseUrl()?.url;
  const anyDatabase = url === undefined || url === "";
  const left: string[] = [];
  for (const marker of await readSaveMarkers(args.projectRoot)) {
    if ("unreadable" in marker) {
      left.push(
        `${relative(args.projectRoot, marker.file)}, which could not be read`
      );
      continue;
    }
    const { record } = marker;
    // Every marker of this host and database refuses, each named with its file: two for one entity
    // (a stopped save whose row was lost, then another) are both named, never one picked. A marker
    // whose database could not be told (an adapter handed in) is taken as this one's: it refuses.
    if (
      record.host === here &&
      (anyDatabase ||
        record.database === database ||
        record.database === UNKNOWN_DATABASE)
    ) {
      left.push(
        `${described(record)} (${relative(args.projectRoot, marker.file)})`
      );
    } else {
      args.notice(
        `${described(record)} is recorded in .nextly/ as left part-way; it is settled by \`nextly migrate\`, or a development start, on that machine.`
      );
    }
  }
  if (left.length === 0) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `A Builder save was left part-way, so the project's migrations do not describe the database yet: ${left.join("; ")}. To settle it, ${SETTLES}.`,
    logContext: { reason: "builder-save-left-part-way", saves: left },
  });
}

/** The `nextly_meta` select this module reads records through, as far as it goes. */
interface RecordRows {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(
        condition: SQL
      ): PromiseLike<Array<{ key: string; value: unknown }>>;
    };
  };
}

/**
 * The records the database holds, in one select over their keys. Each value is the JSON text
 * `MetaService` stores, which MySQL's driver hands back as a string and the others as stored.
 */
export async function readSavesInProgress(
  adapter: DrizzleAdapter
): Promise<ReadRow[]> {
  return readStandingSaves(
    adapter.getDrizzle(),
    adapter.getCapabilities().dialect
  );
}

/**
 * Every record standing, in one read through `db` (the adapter's handle, or an open transaction's,
 * so a write already inside one reads on its own connection). None in the common case.
 */
export async function readStandingSaves(
  db: unknown,
  dialect: SupportedDialect
): Promise<ReadRow[]> {
  const table = loadedDialect(dialect).tables.nextlyMeta;
  const rows = await (db as RecordRows)
    .select({ key: table.key, value: table.value })
    .from(table)
    .where(like(table.key, `${KEY_PREFIX}%`));
  return rows.map(readRowOf);
}

/**
 * Of the records standing (`readStandingSaves`), those over one entity's entries: its own,
 * undefined where none stands, and every field group's, since a field group's save changes the
 * component tables an entity's entries reach.
 */
export function savesStandingOver(
  rows: readonly ReadRow[],
  kind: SaveInProgressKind,
  slug: string
): {
  own: ReadRow | undefined;
  fieldGroups: Array<{ slug: string; row: ReadRow }>;
} {
  const key = saveInProgressKey(kind, slug);
  const groupKey = saveInProgressKey("fieldGroup", "");
  return {
    own: rows.find(row => row.key === key),
    fieldGroups: rows
      .filter(row => row.key.startsWith(groupKey))
      .map(row => ({ slug: row.key.slice(groupKey.length), row })),
  };
}

/** A record's row parsed: its record, or why it could not be read. */
function readRowOf({ key, value }: { key: string; value: unknown }): ReadRow {
  try {
    const parsed = savedRecord.safeParse(
      typeof value === "string" ? JSON.parse(value) : value
    );
    return parsed.success
      ? { key, record: parsed.data }
      : { key, unreadable: "it is not a save's record" };
  } catch (error) {
    return {
      key,
      unreadable: error instanceof Error ? error.message : String(error),
    };
  }
}

/** A record's row as read: the record, or why it could not be read, by its key. */
export type ReadRow =
  | { key: string; record: SaveInProgress }
  | { key: string; unreadable: string };

/**
 * Refuse while the database records a Builder save left part-way, for `nextly migrate`, which
 * would apply files beside a change no file finished recording.
 *
 * @throws NextlyError `CONFLICT` naming each save and the one step that settles it
 */
export async function refuseWhileSaveInProgress(
  adapter: DrizzleAdapter,
  options: {
    /**
     * The records the caller's own run finishes, which do not refuse it: those `nextly migrate`'s
     * settle left pending, whose remaining files its run applies.
     */
    allow?: ReadonlySet<string>;
    /**
     * Given a line for each record of another host's save made outside development whose files
     * are not here (`filesHere`), which does not refuse: that save changed no table here, and its
     * files are on its own host.
     */
    notice?: (line: string) => void;
    /**
     * Whether another host's save made outside development has files in this project's migration
     * folder (`saveFilesPresent`): where hosts share the folder, they are a part of a change that
     * save never finished, which a run would apply, so such a record refuses. Absent, every such
     * record is a notice.
     */
    filesHere?: (record: SaveInProgress) => Promise<boolean>;
  } = {}
): Promise<void> {
  // A database with no meta table yet (a first run) holds no record.
  if (!(await adapter.tableExists("nextly_meta"))) return;
  const here = hostname();
  const rows: ReadRow[] = [];
  for (const row of await readSavesInProgress(adapter)) {
    if (!("record" in row)) {
      rows.push(row);
      continue;
    }
    if (options.allow?.has(row.record.id) === true) continue;
    if (row.record.applies === false && row.record.host !== here) {
      if (
        options.filesHere !== undefined &&
        (await options.filesHere(row.record))
      ) {
        rows.push(row);
        continue;
      }
      options.notice?.(
        `${described(row.record)} was made outside development and is recorded as left part-way; it is settled by \`nextly migrate\` on that machine.`
      );
      continue;
    }
    rows.push(row);
  }
  if (rows.length === 0) return;
  // A row that cannot be read still stands for a save: it refuses, named by its key.
  const named = rows.map(row =>
    "record" in row
      ? described(row.record)
      : `the record ${row.key}, which could not be read (${unreadableRecordStep(row.key)})`
  );
  throw NextlyError.conflict({
    reason: "state",
    message: `A Builder save was left part-way, so the database does not match its migrations yet: ${named.join("; ")}. To settle it, ${SETTLES}.`,
    logContext: {
      reason: "builder-save-left-part-way",
      saves: rows.map(row => row.key),
    },
  });
}

/**
 * Clear a record a settle has settled: its row, only while it is still this record (a save that
 * started since made its own), then its marker, only where it is this record's.
 */
export async function clearSettledSave(
  adapter: DrizzleAdapter,
  projectRoot: string,
  record: LeftSave
): Promise<void> {
  const meta = new MetaService(adapter, consoleLogger);
  const key = saveInProgressKey(record.kind, record.slug);
  const standing = savedRecord.safeParse(await meta.get<unknown>(key));
  if (standing.success && standing.data.id === record.id) {
    await meta.delete(key);
  }
  await removeMarker(markerPath(projectRoot, record), record);
}

/**
 * Remove each marker of this host and `database` that no row stands behind: one left where a save's
 * row was cleared and its marker was not, which the commands with no database would otherwise
 * refuse over for good. A marker of another host or database, or one that cannot be read, stays.
 */
export async function removeStaleMarkers(args: {
  adapter: DrizzleAdapter;
  projectRoot: string;
  /** This process's database (`savedDatabase`). */
  database: string | undefined;
}): Promise<string[]> {
  const here = hostname();
  const rows = await readSavesInProgress(args.adapter);
  const standing = new Set(
    rows.flatMap(row => ("record" in row ? [row.record.id] : []))
  );
  // A row that cannot be read still stands for its entity's save: that entity's markers stay.
  const unreadable = new Set(
    rows.flatMap(row => ("record" in row ? [] : [row.key]))
  );
  const removed: string[] = [];
  for (const marker of await readSaveMarkers(args.projectRoot)) {
    if ("unreadable" in marker) continue;
    const { record } = marker;
    if (record.host !== here) continue;
    if (
      args.database !== undefined &&
      record.database !== args.database &&
      record.database !== UNKNOWN_DATABASE
    ) {
      continue;
    }
    if (standing.has(record.id)) continue;
    if (unreadable.has(saveInProgressKey(record.kind, record.slug))) continue;
    await removeMarker(marker.file, record);
    removed.push(relative(args.projectRoot, marker.file));
  }
  return removed;
}

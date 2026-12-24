/**
 * The schema version this server copy serves, and the signal that tells it
 * another copy changed the schema.
 *
 * The version is the database's stored schema version's `seq`
 * (`domains/schema/schema-version`), which every write of registry rows moves
 * in that write's own transaction, whoever made it: this copy, another copy
 * of the app, `nextly migrate` or a migration file. A copy's definitions (the
 * Drizzle tables its entry reads and writes are built from) are loaded from
 * the registry rows, so a `seq` that moved means they may describe a schema
 * the database no longer has.
 *
 * - **Read rarely, and once for everyone.** The stored version is read at most
 *   once per {@link SCHEMA_VERSION_READ_INTERVAL_MS} per process (through
 *   `stored-schema-seq`, the read the registry row cache follows too), by the first
 *   request to find the last read too old; every request arriving while that
 *   read runs waits for it rather than reading again. Every other request
 *   reads nothing. One indexed read of one row, every couple of seconds while
 *   requests arrive, and none while they do not. The interval runs from when
 *   a read finished, so a slow read answers its requests and only schedules
 *   the next one.
 * - **A change reloads the definitions before the request goes on.** When the
 *   `seq` read differs from the one this copy's definitions were loaded at,
 *   they are loaded again from the registry rows (`reloadDynamicTables`, and
 *   the collection read path's own table cache dropped), and only then do the
 *   waiting requests run. So a change is served everywhere within the interval
 *   plus the reload, with no restart. A reload that did not register every
 *   entity leaves the version served where it was, and is tried again.
 * - **The first read loads them again too.** Nothing records which `seq` the
 *   start loaded the definitions at, so a change made between that load and
 *   this copy's first read would otherwise never be seen. The first read of a
 *   process (or of a new database connection) therefore reloads once.
 * - **A request waits for the routine read only so long.** The read is one
 *   row, but it needs a pooled connection, and where every connection is held
 *   (a small serverless pool, the start's own work) it waits the pool's whole
 *   acquire bound, and every request waits with it, for a check whose failure
 *   already serves what this copy has. So a request waits at most
 *   {@link SCHEMA_VERSION_WAIT_MS} for a routine read, then is served with the
 *   version it served before while the read finishes for later requests, and
 *   the wait is logged once. A read a change marked here asked for, and a
 *   reload a read found it needs, are still waited for in full: those are the
 *   reads whose answer the request is about.
 *
 * The admin reads the same value from the `X-Nextly-Schema-Version` header and
 * refetches its schema when it increases; it is one number for every copy, so
 * a tab that moves between copies sees it only ever increase.
 *
 * Kept in a module of its own so the collection dispatcher marks a change
 * without loading the route handler, which reaches the boot entry and nearly
 * all of the package; the readers and the reload are imported when first
 * needed for the same reason.
 *
 * @module route-handler/schema-version
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../di/container";
import { isServicesRegistered } from "../di/service-access";
import { startSchemaChangeCatchUp } from "../domains/schema/journal/catch-up-in-flight";
import {
  markSchemaChanged,
  SCHEMA_VERSION_READ_INTERVAL_MS,
  storedSchemaSeq,
} from "../domains/schema/stored-schema-seq";
import type { CollectionsHandler } from "../services/collections-handler";
import { isWithinLifetime, monotonicNow } from "../shared/lib/lifetime";
import { consoleLogger } from "../shared/types";

// The interval the stored version is read at, kept beside the read itself
// (`stored-schema-seq`) and named here, where the served version's callers
// have always found it.
export { SCHEMA_VERSION_READ_INTERVAL_MS };

/**
 * The longest a request waits for a routine read of the stored version before
 * it is served with the version this copy served before. The same as the read
 * interval: a change another copy made already goes unseen here for up to that
 * long, so waiting longer for the read buys no freshness the interval does not
 * already give up, while a read that waits for a pooled connection would hold
 * every request for the pool's whole acquire bound.
 */
export const SCHEMA_VERSION_WAIT_MS = SCHEMA_VERSION_READ_INTERVAL_MS;

/** What this process knows of the schema version. */
interface ServedSchema {
  /** The adapter the version was read through: a new one starts afresh. */
  database: object | undefined;
  /** The `seq` this process's definitions were loaded at. */
  seq: number | undefined;
  /**
   * When the last read (and any reload after it) finished, on a clock that
   * never steps back: the interval runs from here, so it only ever schedules
   * later reads, however long that one took.
   */
  readAt: number | undefined;
  /** Set by {@link bumpSchemaVersion}: the next request reads again. */
  stale: boolean;
  /**
   * Moved by every {@link bumpSchemaVersion}: a load recorded by
   * {@link definitionsLoaded} is one no change was marked during.
   */
  marks: number;
  /**
   * Whether the definitions were loaded at `seq`: false from a reload that did
   * not register every entity until one does, and while false every read
   * reloads again, even one finding the version it served.
   */
  inSync: boolean;
  /** The read (and any reload after it) every concurrent request waits on. */
  inFlight: Promise<void> | null;
  /**
   * Whether a request joining `inFlight` may stop waiting for it after
   * {@link SCHEMA_VERSION_WAIT_MS}: true while a routine read (one no change
   * marked here asked for) has not answered yet, false once it has and any
   * reload it found needed runs.
   */
  waitBounded: boolean;
}

// On `globalThis`: a Next.js server holds several copies of a package's
// modules, and a copy each would read and reload once per copy.
const globalForSchema = globalThis as unknown as {
  __nextly_servedSchema?: ServedSchema;
};

function served(): ServedSchema {
  globalForSchema.__nextly_servedSchema ??= {
    database: undefined,
    seq: undefined,
    readAt: undefined,
    stale: false,
    marks: 0,
    inSync: true,
    inFlight: null,
    waitBounded: false,
  };
  const state = globalForSchema.__nextly_servedSchema;
  // A dev server keeps this state across a module reload, and a build from
  // before `marks` or `waitBounded` left none.
  (state as Partial<ServedSchema>).marks ??= 0;
  (state as Partial<ServedSchema>).waitBounded ??= false;
  return state;
}

/** The registered adapter, or undefined while the services are not up. */
function registeredAdapter(): DrizzleAdapter | undefined {
  if (!isServicesRegistered()) return undefined;
  try {
    return container.get<DrizzleAdapter>("adapter");
  } catch {
    return undefined;
  }
}

/**
 * The schema version this copy serves, after making sure its definitions
 * follow the stored one: read again where the last read is older than
 * {@link SCHEMA_VERSION_READ_INTERVAL_MS}, and the definitions reloaded where
 * it moved. Undefined while the services are not started, or where the
 * version could never be read. Never throws: a read that fails keeps what
 * this copy has, and is tried again after the interval.
 *
 * A routine read that has not answered within {@link SCHEMA_VERSION_WAIT_MS}
 * is not waited for: the request is answered with the version this copy
 * served before, as a failed read would answer it, and the read goes on for
 * the requests after it. A read a change marked here asked for, and a reload
 * of the definitions, are waited for in full.
 */
export async function servedSchemaVersion(): Promise<number | undefined> {
  const adapter = registeredAdapter();
  if (adapter === undefined) return undefined;
  const state = served();
  for (;;) {
    if (state.inFlight !== null) {
      const joined = await joinRead(state, adapter, state.inFlight);
      if (joined.answered) return joined.seq;
      continue;
    }
    if (
      state.database === adapter &&
      !state.stale &&
      isWithinLifetime(state.readAt, SCHEMA_VERSION_READ_INTERVAL_MS)
    ) {
      return state.seq;
    }
    const reading = followStoredVersion(state, adapter).finally(() => {
      if (state.inFlight === reading) state.inFlight = null;
    });
    state.inFlight = reading;
  }
}

/** What a request that joined the read under way is answered with, or to look again. */
type Joined = { answered: true; seq: number | undefined } | { answered: false };

/** Whether the read under way is a routine one still reading, with no change marked since. */
function isRoutineRead(state: ServedSchema): boolean {
  return state.waitBounded && !state.stale;
}

/**
 * Join `following`, the read under way, rather than repeating it. A request
 * arriving while a read runs waits for it, never for the version before it:
 * that read may be the one a change marked here asked for. What it settled
 * answers the request, however long it took, unless a change was marked
 * while it ran, which asks for a read of its own.
 *
 * A routine read is waited for only {@link SCHEMA_VERSION_WAIT_MS}, since its
 * failure would serve this copy's definitions as they are anyway: past that,
 * the request is answered with what this copy serves. Where the read moved on
 * to a reload meanwhile, or a change was marked here, the request looks again
 * and waits for that in full.
 */
async function joinRead(
  state: ServedSchema,
  adapter: DrizzleAdapter,
  following: Promise<void>
): Promise<Joined> {
  if (
    isRoutineRead(state) &&
    !(await settlesWithin(following, SCHEMA_VERSION_WAIT_MS))
  ) {
    if (state.inFlight !== following || !isRoutineRead(state)) {
      return { answered: false };
    }
    const seq = state.database === adapter ? state.seq : undefined;
    noteSlowRead(following, seq);
    return { answered: true, seq };
  }
  await following;
  return state.database === adapter && !state.stale
    ? { answered: true, seq: state.seq }
    : { answered: false };
}

/**
 * Run `load`, a load of this copy's definitions from the registry rows made
 * by the start, which answers whether it registered every definition, and
 * record the stored version it loaded them at: the version is read just
 * before, so a change landing while they load is still seen as a move by the
 * next follow. Without the record the first follow (a page's first Direct API
 * call, the first admin request) could not tell what the start loaded, and
 * loaded every definition again to be sure. Recorded only for a complete
 * load ({@link definitionsLoaded} says when else not).
 */
export async function loadingDefinitions(
  load: () => Promise<boolean>,
  options: {
    /** The adapter loaded through; the registered one where not given. */
    adapter?: DrizzleAdapter;
  } = {}
): Promise<boolean> {
  const adapter = options.adapter ?? registeredAdapter();
  // Nothing is recorded while a production start's shared registry reads are
  // open (`di/start-reads`): the load may be answered from rows read before
  // the version below, and a label read after the rows it labels could name a
  // change they do not hold. The start labels its own load itself, with the
  // version it read before those reads began.
  const startReadsOpen =
    (globalThis as { __nextly_startReads?: unknown }).__nextly_startReads !==
    undefined;
  if (adapter === undefined || startReadsOpen) return load();
  const before = await versionBeforeLoading(adapter);
  const complete = await load();
  definitionsLoaded(adapter, before, complete);
  return complete;
}

/** The stored version read just before a load, for {@link definitionsLoaded}. */
export interface VersionBeforeLoading {
  seq: number | undefined;
  /** How many changes this process had marked when it was read. */
  marks: number;
}

/**
 * {@link loadingDefinitions}'s first half, for a caller whose load is not
 * one call: the stored version, read now, before the definitions load. A
 * change this process marked before it (its own registry write, say) is in
 * what it reads, since the read is fresh.
 */
export async function versionBeforeLoading(
  adapter: DrizzleAdapter,
  /**
   * `newDatabase`: the start found the database empty and sets it up itself
   * (`init/new-database-at-start`). Its version's table is not there yet, so
   * nothing is read and the version is unknown, as a failed read leaves it,
   * without the failure a read would report.
   */
  options: { newDatabase?: boolean } = {}
): Promise<VersionBeforeLoading> {
  const marks = served().marks;
  const seq =
    options.newDatabase === true
      ? undefined
      : await storedSchemaSeq(adapter, { fresh: true });
  return { seq, marks };
}

/**
 * {@link loadingDefinitions}'s second half: the definitions loaded, at the
 * version read before the load began, recorded only where `complete` (every
 * definition registered), the version could be read, and no change was
 * marked here since it was read. A change marked before the read is in what
 * the load read, so the record settles it. A load not recorded leaves the
 * first follow to load every definition again, as before.
 */
export function definitionsLoaded(
  adapter: DrizzleAdapter,
  before: VersionBeforeLoading,
  complete: boolean
): void {
  const state = served();
  if (
    !complete ||
    before.seq === undefined ||
    state.marks !== before.marks ||
    state.inFlight !== null
  ) {
    return;
  }
  state.database = adapter;
  state.seq = before.seq;
  state.inSync = true;
  state.stale = false;
  state.readAt = monotonicNow();
}

/**
 * Run `operation` once this copy's definitions follow the stored schema
 * version ({@link servedSchemaVersion}), as every admin API request does
 * before it is handled: for the Direct API, which every page a site renders
 * and every script reads through. A process that serves no admin request
 * (an instance that has only rendered pages since it started, a script)
 * would otherwise keep the definitions it started with however the schema
 * changed elsewhere, and a removed column would fail its reads while an
 * added one went unread.
 *
 * Costs a memory check within the interval, one indexed read after it, and
 * a reload only where the version moved. Nothing is read inside an open
 * transaction: the call is part of a write already under way, which reads
 * the definitions it began with.
 */
export async function withCurrentSchema<T>(
  operation: () => Promise<T>
): Promise<T> {
  const adapter = registeredAdapter() as
    | Partial<Pick<DrizzleAdapter, "transactionOpenInFlow">>
    | undefined;
  if (adapter !== undefined && adapter.transactionOpenInFlow?.() !== true) {
    await servedSchemaVersion();
  }
  return operation();
}

/**
 * When a version this copy did not load from moved the schema, maybe by a
 * deploy's `nextly migrate`, the super admins hear of it, in the background
 * so no request waits. The first read of a process counts as its start,
 * caught up once per process however the site was started.
 */
function catchUpWhenMoved(seq: number, known: number | undefined): void {
  if (seq === known) return;
  // In the background, kept alive past the response and tracked: the
  // notices it writes are no part of serving a request.
  startSchemaChangeCatchUp(known === undefined ? "start" : "version-moved");
}

/**
 * Read the stored version and, where it is not the one the definitions were
 * loaded at, load them again; the version is advanced only once they loaded.
 * Always settles `readAt` and `database`, so a failure (a read, or a reload)
 * is tried again after the interval rather than by every request.
 */
async function followStoredVersion(
  state: ServedSchema,
  adapter: DrizzleAdapter
): Promise<void> {
  // A routine read unless a change marked here asked for it: only a routine
  // read's wait is bounded (`servedSchemaVersion`). Read before `stale` is
  // cleared, which is what says a mark asked.
  state.waitBounded = !state.stale;
  // Cleared as the read begins: a change marked while it runs marks it again.
  state.stale = false;
  const known = state.database === adapter ? state.seq : undefined;
  // Read now, through the one read the process shares (`stored-schema-seq`),
  // so the registry row cache files what it reads under the count this read
  // found rather than reading it again. It never throws.
  let seq: number | undefined;
  try {
    seq = await storedSchemaSeq(adapter, { fresh: true });
  } finally {
    // Answered: a reload from here on is the change the request is about,
    // and is waited for in full.
    state.waitBounded = false;
  }
  if (seq === undefined) {
    // The version could not be read (a database `nextly migrate` has not
    // prepared, a dropped connection): this copy keeps serving what it has.
    if (state.database !== adapter) state.seq = undefined;
  } else if (seq !== known || !state.inSync) {
    // A reload that did not register every entity leaves the version served
    // where it was and marks the definitions out of step, so the next read
    // tries again, whether or not the stored version moved meanwhile.
    try {
      state.inSync = await loadDefinitionsAgain();
      if (state.inSync) state.seq = seq;
      else if (state.database !== adapter) state.seq = undefined;
      catchUpWhenMoved(seq, known);
    } catch {
      // The reload could not run at all: kept as a failed read, served as
      // before and tried again after the interval.
      if (state.database !== adapter) state.seq = undefined;
    }
  }
  state.database = adapter;
  state.readAt = monotonicNow();
}

/**
 * Whether `work` settles within `ms`: true once it has, false where the time
 * ran out first. A rejection of `work` is passed on. The timer never keeps a
 * process alive on its own.
 */
async function settlesWithin(
  work: Promise<void>,
  ms: number
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work.then(() => true as const), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The reads whose slow answer has been logged, so each is logged once. */
const slowReadsNoted = new WeakSet<Promise<void>>();

/**
 * Log, once per read, that a routine read of the stored version is taking
 * longer than {@link SCHEMA_VERSION_WAIT_MS} and requests are being served
 * without it. Such a read is nearly always waiting for a pooled database
 * connection, and without this line the only sign would be slow responses.
 */
function noteSlowRead(read: Promise<void>, seq: number | undefined): void {
  if (slowReadsNoted.has(read)) return;
  slowReadsNoted.add(read);
  consoleLogger.warn(
    `[Nextly] The stored schema version has not answered in ${SCHEMA_VERSION_WAIT_MS} ms, so requests are served with the schema version this process has (${seq ?? "none read yet"}) until it does. A read this slow is usually waiting for a free database connection.`
  );
}

/**
 * Load this copy's definitions again from the registry rows: the entity
 * tables the adapter resolves (`reloadDynamicTables`, which also drops the
 * cached registry rows), and the tables the collection read path keeps a
 * cache of its own of, dropped so each is built from the rows on next use.
 * Answers whether every entity registered.
 */
async function loadDefinitionsAgain(): Promise<boolean> {
  const { reloadDynamicTables } = await import("../init/reload-dynamic-tables");
  const loaded = await reloadDynamicTables("[Nextly]");
  let handler: CollectionsHandler | undefined;
  try {
    handler = container.get<CollectionsHandler>("collectionsHandler");
  } catch {
    // Not registered: there is no collection cache to drop.
    handler = undefined;
  }
  handler?.forgetCollectionSchemas();
  return loaded;
}

/**
 * Say the schema changed in this process (a Schema Builder save, say): the
 * next request reads the stored version at once rather than after the
 * interval, so its response carries the new version. Returns the version this
 * copy serves until then, or 0 where none was read yet.
 */
export function bumpSchemaVersion(): number {
  const state = served();
  state.stale = true;
  state.marks += 1;
  // The shared read too, so the cached registry rows follow the new count
  // from the next read on rather than after the interval.
  markSchemaChanged();
  return state.seq ?? 0;
}

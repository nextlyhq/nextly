/**
 * Whether an entity's companion `_locales` table is physically ready to be read and written.
 *
 * One question, asked by provisioning, by every localized write, and by the read-back that
 * populates a response. It used to be answered independently at each of those points, by querying
 * the database — an uncached existence probe per write, plus a full introspection whenever that
 * probe came back negative. An entry whose dynamic zone holds K distinct localized field-group
 * types paid `1 + K` round trips before its transaction and K more inside it. Local SQLite hides
 * that; managed PostgreSQL at a few milliseconds' latency does not, and the cost grows with the
 * complexity of the content, which is the wrong direction for a page builder.
 *
 * It is also the wrong layer. Physical readiness is schema state: it changes on sync, migrate and
 * boot, and essentially never per request.
 *
 * ## Three states, not a boolean
 *
 * A boolean would remove the existence probe and leave the introspection, which is most of the
 * cost — because "no companion" splits into two situations that want opposite behaviour.
 *
 * | State | Physical shape | What callers do |
 * |---|---|---|
 * | `ready` | companion exists | read and write through the companion |
 * | `pre-migration` | no companion, main still carries the translatable columns | the main-table fallback is legitimate |
 * | `broken` | no companion and main does not carry them | refuse, with an actionable remedy |
 *
 * ## In development, only `ready` is remembered
 *
 * Caching every answer would trade one problem for another: `db:sync` and `nextly migrate` run in
 * a different process from the server, so an in-memory verdict of `pre-migration` can outlive the
 * migration that made it wrong, and the window is no longer "between the check and the write" but
 * "until this process next reloads".
 *
 * So the verdict that is cached is the one that is both common and safe to be stale about.
 * `ready` is the healthy steady state, which is where the whole per-write cost lives, and it is
 * reached by creating a table — something no ordinary operation undoes. The abnormal states are
 * re-resolved every time, so an entity mid-transition keeps exactly the freshness it has today.
 * The result: zero queries on the path that matters, and no new staleness on the path that does
 * not.
 *
 * A `ready` verdict that has gone stale (the companion was dropped out from under a running
 * process) surfaces as a driver error on the next statement, not as silently misplaced content.
 * Provisioning paths that drop or replace a companion call {@link forgetCompanionReadiness}.
 *
 * ## In production, every verdict is remembered
 *
 * A production start answers readiness from one listing of the database's tables, and the
 * process keeps every verdict until it learns of a schema change: the registry reload that
 * follows a moved stored schema count works them all out again and puts them in place at once
 * ({@link replaceCompanionReadiness}). A missing companion asked about on every request paid a
 * probe each time, and a production process changes no schema of its own.
 *
 * A missing companion can appear with no count moved: `nextly migrate` makes the ones its files
 * do not, once its migrations and their count are written. So while any is remembered missing,
 * a request that asks lists the tables again, once for all of them and at most once per read of
 * the stored count ({@link listMissingAgain}): a table is seen as soon as a running server copy
 * sees any other schema change, whatever made it. Nothing is listed once none is missing.
 *
 * That still leaves the moment before the next listing. A repeater or a group keeps its rows on
 * the main table, and an entity whose only text is inside one is `pre-migration` until its
 * companion is made: a default-language save goes to the main table. Made since, the companion
 * holds that text already, so the save would be lost. So a write about to rely on a remembered
 * missing companion asks for that one table first ({@link ReadinessAsk}). A read never asks for
 * a missing companion by name.
 *
 * One rule decides whether a companion is there, wherever it is asked: a statement naming it
 * reaches it, on PostgreSQL through the connection's whole search path. The listing of the
 * current schema's tables answers for the tables it names; a table it does not name is probed, as
 * a statement would reach it, rather than taken for missing. The listing made for the missing ones
 * names every table a statement reaches, so it needs no probe.
 *
 * ## Never resolved inside a transaction
 *
 * Resolving issues a query, and a query against a missing relation marks the whole PostgreSQL
 * transaction aborted — after which the real write dies with `current transaction is aborted` and
 * the reported error names an innocent statement. Callers already inside a transaction use
 * {@link cachedCompanionReadiness}, which cannot query. The write paths resolve before they open
 * one, so by the time the in-transaction read-back asks, the answer is already known.
 *
 * @module domains/i18n/runtime/companion-readiness
 */

import { isProductionStart } from "../../../init/production-start";
import { isWithinLifetime, monotonicNow } from "../../../shared/lib/lifetime";
import {
  asksOnTransaction,
  connectionOf,
} from "../../../shared/lib/read-transaction-scope";
import {
  isMissingTable,
  type MigrationDialect,
} from "../../field-groups/migration/session";
import { SCHEMA_VERSION_READ_INTERVAL_MS } from "../../schema/stored-schema-seq";
import { COMPANION_UPDATED_AT_COLUMN } from "../companion-columns";

import type { CompanionIntrospectAdapter } from "./companion-probes";

export type CompanionReadiness = "ready" | "pre-migration" | "broken";

/**
 * Remembered `ready` verdicts, per adapter, by companion table name.
 *
 * Keyed on the adapter rather than on the table name alone, because a table name does not identify
 * a table. One process can hold two adapters — a second database, a test harness booting a fresh
 * one, an instance replaced on reload — and `dc_posts_locales` in each is a different object. A
 * verdict shared between them lets the first database vouch for a companion the second has never
 * provisioned, and the reads and writes that follow address a table that is not there instead of
 * taking the pre-migration fallback.
 *
 * A `WeakMap` rather than a keyed record, so identity does the scoping and a discarded adapter
 * takes its verdicts with it. There is nothing to clear on shutdown and nothing to leak.
 *
 * On `globalThis` for the same reason the schema-snapshot caches are: Turbopack re-executes
 * modules on every HMR cycle, so a module-scoped map would be emptied constantly and the cache
 * would never pay for itself — while the adapters it keys on survive that re-execution.
 */
interface ReadinessCacheBag {
  __nextly_companionReadiness?: WeakMap<object, Map<string, number>>;
  /**
   * Positive column verdicts, per adapter, by companion table and then by column.
   *
   * Nested rather than keyed on a joined `table:column` string so that forgetting one companion
   * drops every column verdict for it in one operation. A provisioning path that replaces a
   * companion invalidates a TABLE, and it must not leave behind a verdict claiming the
   * replacement carries a column nobody has looked at.
   */
  __nextly_companionColumns?: WeakMap<object, Map<string, Map<string, number>>>;
  /**
   * Remembered verdicts for companions found missing, per adapter, by companion table name, kept
   * in production only (see the module comment): `missing` until a caller has told
   * `pre-migration` from `broken`, then that verdict.
   */
  __nextly_companionMissing?: WeakMap<object, Map<string, MissingVerdict>>;
  /** When the tables were last listed for the missing ones, per adapter: {@link listMissingAgain}. */
  __nextly_companionListedAt?: WeakMap<object, number>;
  /** How many times the verdicts were forgotten or replaced: see {@link verdictsGeneration}. */
  __nextly_companionGeneration?: number;
}

/**
 * How many times the remembered verdicts have been forgotten or replaced, for any connection. A
 * probe reads it before it waits on the database and records what it found only while it has not
 * moved: a verdict observed before a schema change must not land among the verdicts put in place
 * after it, where it would outlive the change it predates.
 */
function verdictsGeneration(): number {
  return (globalThis as ReadinessCacheBag).__nextly_companionGeneration ?? 0;
}

/** Move {@link verdictsGeneration} on, so no probe begun before this records what it found. */
function moveVerdictsGeneration(): void {
  (globalThis as ReadinessCacheBag).__nextly_companionGeneration =
    verdictsGeneration() + 1;
}

/** What is remembered of a companion found missing. */
type MissingVerdict = "missing" | Exclude<CompanionReadiness, "ready">;

/**
 * How long a positive verdict is trusted before it is checked again.
 *
 * A companion is dropped by a disable migration, and `nextly migrate` runs in its own process —
 * one that cannot reach into a running server's memory. During a rolling deployment an old worker
 * would otherwise keep a verdict that the database no longer supports for as long as it lives, and
 * every localized read and write would fail at the driver instead of falling back to the main
 * table. There is no invalidation channel between those processes, so the staleness is bounded by
 * time instead.
 *
 * Thirty seconds costs one plan-only `SELECT` per entity per window on the paths that resolve —
 * against one per write before any of this — and keeps a stale verdict shorter than a deployment.
 */
const VERDICT_TTL_MS = 30_000;

/**
 * Anything that identifies one database connection. Narrower than the adapter on purpose: the
 * cache needs identity, not capability, so every caller can pass what it already holds.
 */
export type ReadinessScope = object;

function readyTables(given: ReadinessScope): Map<string, number> {
  // Keyed by the connection, not a view of it reading on a transaction, so
  // a verdict the pool observed serves such a read without probing again.
  const scope = connectionOf(given);
  const bag = globalThis as ReadinessCacheBag;
  bag.__nextly_companionReadiness ??= new WeakMap<
    object,
    Map<string, number>
  >();
  let tables = bag.__nextly_companionReadiness.get(scope);
  if (!tables) {
    tables = new Map<string, number>();
    bag.__nextly_companionReadiness.set(scope, tables);
  }
  return tables;
}

/**
 * The remembered verdicts for companions found missing, kept in production only, per connection
 * as the `ready` verdicts are.
 */
function missingTables(given: ReadinessScope): Map<string, MissingVerdict> {
  const scope = connectionOf(given);
  const bag = globalThis as ReadinessCacheBag;
  bag.__nextly_companionMissing ??= new WeakMap<
    object,
    Map<string, MissingVerdict>
  >();
  let tables = bag.__nextly_companionMissing.get(scope);
  if (!tables) {
    tables = new Map<string, MissingVerdict>();
    bag.__nextly_companionMissing.set(scope, tables);
  }
  return tables;
}

/** Say the tables behind `given`'s missing verdicts were listed, or are about to be, now. */
function noteListed(given: ReadinessScope): void {
  const bag = globalThis as ReadinessCacheBag;
  bag.__nextly_companionListedAt ??= new WeakMap<object, number>();
  bag.__nextly_companionListedAt.set(connectionOf(given), monotonicNow());
}

/** What the caller asks readiness for. */
export interface ReadinessAsk {
  /**
   * A write, about to rely on the answer: a companion remembered missing is asked for by name
   * first, so a table made since is written to rather than the main table it was made from.
   */
  forWrite?: boolean;
}

/**
 * Whether a verdict is recent enough to act on without checking it again: in production, any
 * remembered one, until a schema change forgets it (see the module comment).
 */
function isFresh(verifiedAt: number | undefined): boolean {
  if (verifiedAt === undefined) return false;
  return isProductionStart() || Date.now() - verifiedAt < VERDICT_TTL_MS;
}

/**
 * The remembered verdict, or undefined when there is none. Never queries, so it is the only form
 * safe to call from inside an open transaction.
 *
 * Undefined is not "not ready" — it means nothing has resolved this entity yet. A caller inside a
 * transaction cannot find out, so it must behave as it would for a companion it cannot use: skip
 * the join rather than attempt one. That is safe because every path that opens a write transaction
 * resolves readiness before opening it, which is also what keeps the verdict this reads fresh.
 */
export function cachedCompanionReadiness(
  scope: ReadinessScope,
  companionTableName: string
): CompanionReadiness | undefined {
  return readyTables(scope).has(companionTableName) ? "ready" : undefined;
}

/**
 * Resolve readiness, querying only when the answer is not already known to be `ready`.
 *
 * MUST NOT be called inside an open transaction — see the module comment.
 *
 * `localizedColumns` are the physical column names the entity's translatable fields map to. They
 * decide the difference between `pre-migration` and `broken`: the fallback can only work while the
 * main table still has somewhere to put the values, and an entity localized from birth never had
 * those columns, so writing to main would reach the driver and fail as an opaque 500.
 */
export async function resolveCompanionReadiness(
  adapter: CompanionIntrospectAdapter,
  args: {
    companionTableName: string;
    mainTableName: string;
    localizedColumns: readonly string[];
  },
  ask: ReadinessAsk = {}
): Promise<CompanionReadiness> {
  if (await isCompanionReady(adapter, args.companionTableName, ask)) {
    await refuseMissingCompanionColumns(
      adapter,
      args.companionTableName,
      args.localizedColumns
    );
    return "ready";
  }
  // In production the verdict is remembered with the companion's absence, until a schema change
  // forgets both. In development it is not: the companion may be created by another process at
  // any moment, and remembering this would keep serving the pre-migration answer until the next
  // reload.
  const remembered = isProductionStart()
    ? missingTables(adapter).get(args.companionTableName)
    : undefined;
  if (remembered !== undefined && remembered !== "missing") return remembered;
  const since = verdictsGeneration();
  const { mainTableHasColumns } = await import("./companion-probes");
  const verdict = (await mainTableHasColumns(
    adapter,
    args.mainTableName,
    args.localizedColumns
  ))
    ? "pre-migration"
    : "broken";
  if (isProductionStart() && verdictsGeneration() === since) {
    missingTables(adapter).set(args.companionTableName, verdict);
  }
  return verdict;
}

/**
 * The refusal for a companion that is there but lacks a column the entity's translated fields
 * are stored in: a release that stores a field in the companion, deployed before the migration
 * that adds its column has run. A read or a write naming the column would fail at the driver as
 * an opaque error, and a read that skipped the companion would serve every translated field
 * empty, so both are refused, saying how to add the columns. The values are where the earlier
 * release left them until then, and the migration moves them.
 */
function companionColumnsMissingMessage(): string {
  const remedy =
    process.env.NODE_ENV === "production"
      ? "Run `nextly migrate` to add them."
      : "Restart the app (or re-run `nextly db:sync`) to add them, then try again.";
  return `Translations are not ready yet: the translation table is missing columns this version keeps translations in. ${remedy}`;
}

/**
 * Refuses (`companionColumnsMissingMessage`) a companion missing any of `columns`. Each column is
 * remembered once seen, as {@link resolveCompanionColumn} remembers it, so a companion in step
 * costs nothing on a later resolve; one read of the column list answers every column not
 * remembered yet.
 */
async function refuseMissingCompanionColumns(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string,
  columns: readonly string[]
): Promise<void> {
  const unseen = columns.filter(
    column => !cachedCompanionColumn(adapter, companionTableName, column)
  );
  if (unseen.length === 0) return;
  const present = new Set(
    await companionColumnsRead(adapter, companionTableName)
  );
  // No column at all is no table: every translations table has `_parent` and `_locale`. One
  // dropped since it was remembered is not a table missing columns; the statement that reaches
  // it finds it missing (`companionFoundMissing`), after the write's own checks, as before.
  if (present.size === 0) return;
  let seen = columnVerdicts(adapter).get(companionTableName);
  if (!seen) {
    seen = new Map<string, number>();
    columnVerdicts(adapter).set(companionTableName, seen);
  }
  for (const column of present) seen.set(column, Date.now());
  const missing = unseen.filter(column => !present.has(column));
  if (missing.length === 0) return;
  const { NextlyError } = await import("../../../errors/nextly-error");
  const refusal = NextlyError.conflict({
    reason: "state",
    message: companionColumnsMissingMessage(),
    logContext: { companionTable: companionTableName, missing },
  });
  columnsMissingRefusals.add(refusal);
  throw refusal;
}

/**
 * The companion's column list, read once for every resolve asking at the same moment on one
 * connection: requests arriving together after a verdict expired share the read on its way, as
 * they share the table probe (`isCompanionReady`), rather than each sending its own.
 */
function companionColumnsRead(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string
): Promise<string[]> {
  // A read on a transaction's connection reads on that connection and never waits for a read on
  // the pool, as `isCompanionReady` probes: on a pool of one, that read waits for the very
  // connection the transaction holds.
  if (asksOnTransaction(adapter)) {
    return import("./companion-probes").then(({ companionTableColumnNames }) =>
      companionTableColumnNames(adapter, companionTableName)
    );
  }
  const scope = connectionOf(adapter);
  let reads = columnReadsInFlight.get(scope);
  if (!reads) {
    reads = new Map<string, Promise<string[]>>();
    columnReadsInFlight.set(scope, reads);
  }
  const inFlight = reads.get(companionTableName);
  if (inFlight !== undefined) return inFlight;
  const read = import("./companion-probes")
    .then(({ companionTableColumnNames }) =>
      companionTableColumnNames(adapter, companionTableName)
    )
    .finally(() => reads.delete(companionTableName));
  reads.set(companionTableName, read);
  return read;
}

const columnReadsInFlight = new WeakMap<
  object,
  Map<string, Promise<string[]>>
>();

/** The refusals `refuseMissingCompanionColumns` threw, so a read that contains failures passes them on. */
const columnsMissingRefusals = new WeakSet<object>();

/**
 * Throws `error` again where it is a companion's missing-columns refusal. A read that turns a
 * failure into a default (a field group read as empty) calls it first: the refusal says how to
 * bring the translations back, and a default in its place would serve the values as gone.
 */
export function rethrowIfCompanionColumnsMissing(error: unknown): void {
  if (error instanceof Error && columnsMissingRefusals.has(error)) throw error;
}

/**
 * {@link resolveCompanionReadiness} for a write of one language, which settles one verdict more
 * beside it: whether the table carries the stamp column.
 *
 * Before such a write moves its language's stamp, it asks the stamp where the language is behind
 * its source, and it asks only of a table known to carry the column. A table made before the
 * column has no stamp to ask for, and a question naming it would fail the write. Inside the
 * transaction only a remembered verdict can be read, so every place that resolves a write's
 * readiness resolves this beside it, before the transaction opens. A table already known to carry
 * the column costs nothing more; any other costs one read of the catalogue.
 *
 * MUST NOT be called inside an open transaction, like {@link resolveCompanionReadiness}.
 */
export async function resolveCompanionWriteReadiness(
  adapter: CompanionIntrospectAdapter,
  args: {
    companionTableName: string;
    mainTableName: string;
    localizedColumns: readonly string[];
  }
): Promise<CompanionReadiness> {
  const readiness = await resolveCompanionReadiness(adapter, args, {
    forWrite: true,
  });
  if (readiness === "ready") {
    await resolveCompanionColumn(
      adapter,
      args.companionTableName,
      COMPANION_UPDATED_AT_COLUMN
    );
  }
  return readiness;
}

/**
 * Whether the companion is there, for callers that do not care why it might not be.
 *
 * Some decisions only branch on `ready`: whether to seed a localized default into the companion,
 * whether an entity has a per-locale publish lifecycle. Telling `pre-migration` from `broken`
 * costs a full table introspection, and paying for an answer the caller then discards is the kind
 * of waste this module exists to remove.
 *
 * Caches a positive result exactly as {@link resolveCompanionReadiness} does — it is the same
 * observation — so a later caller that does need all three states gets `ready` for free.
 */
export async function isCompanionReady(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string,
  ask: ReadinessAsk = {}
): Promise<boolean> {
  const tables = readyTables(adapter);
  if (isFresh(tables.get(companionTableName))) return true;
  // Found missing already, in production, where that is remembered: a read asks the listing made
  // for every missing one, and a write goes on to ask for its own table below.
  if (
    ask.forWrite !== true &&
    isProductionStart() &&
    missingTables(adapter).has(companionTableName)
  ) {
    await listMissingAgain(adapter);
    // Asked again rather than read from `tables`: a reload meanwhile replaces the verdicts whole.
    return isFresh(readyTables(adapter).get(companionTableName));
  }
  // A read on a transaction's connection probes on that connection, through the catalogue
  // (`companionTableExists`), and never waits for a probe on the pool: on a pool of one, that probe
  // waits for the very connection the transaction holds.
  if (asksOnTransaction(adapter)) {
    return probeCompanion(adapter, companionTableName, tables);
  }
  // Otherwise one probe per table at a time: reads arriving together (a document and the
  // relations it populates, two requests of one screen) wait for the probe already on its way
  // rather than each sending its own for the same answer.
  const probes = probesInFlight(adapter);
  const inFlight = probes.get(companionTableName);
  if (inFlight !== undefined) return inFlight;
  const probe = probeCompanion(adapter, companionTableName, tables).finally(
    () => probes.delete(companionTableName)
  );
  probes.set(companionTableName, probe);
  return probe;
}

/** The listings on their way, per connection as the verdicts are. */
const listingsInFlight = new WeakMap<object, Promise<void>>();

/**
 * Lists the tables again for every companion remembered missing, in production, and records at
 * once the ones that are there now. One listing answers for all of them, shared by the callers
 * that arrive while it runs, and it is made at most once per
 * {@link SCHEMA_VERSION_READ_INTERVAL_MS}, as the stored schema count is read. It names every
 * table a statement reaches, on PostgreSQL through the whole search path.
 *
 * Not for a caller whose statements land on a transaction: a listing on the pool may wait for the
 * connection that transaction holds. It answers from what is remembered. A listing that fails
 * leaves the verdicts as they were, and is made again after the interval.
 */
async function listMissingAgain(
  adapter: CompanionIntrospectAdapter
): Promise<void> {
  if (asksOnTransaction(adapter)) return;
  const scope = connectionOf(adapter);
  const running = listingsInFlight.get(scope);
  if (running !== undefined) return running;
  const listedAt = (
    globalThis as ReadinessCacheBag
  ).__nextly_companionListedAt?.get(scope);
  if (isWithinLifetime(listedAt, SCHEMA_VERSION_READ_INTERVAL_MS)) return;
  // Before it is sent, so the interval is kept where it fails too.
  noteListed(scope);
  const listing = recordListed(adapter).finally(() =>
    listingsInFlight.delete(scope)
  );
  listingsInFlight.set(scope, listing);
  return listing;
}

/** The listing {@link listMissingAgain} makes, and the companions it finds recorded as ready. */
async function recordListed(
  adapter: CompanionIntrospectAdapter
): Promise<void> {
  const since = verdictsGeneration();
  let reached: (name: string) => boolean;
  try {
    const [{ readStartCatalog }, { reachableIn }] = await Promise.all([
      import("../../schema/pipeline/diff/start-catalog"),
      import("../../schema/pipeline/diff/start-catalog-scope"),
    ]);
    reached = await reachableIn(
      readStartCatalog(adapter.getDrizzle(), adapter.dialect)
    );
  } catch {
    return;
  }
  // Overtaken by a reload, whose verdicts are the newer ones.
  if (verdictsGeneration() !== since) return;
  const missing = missingTables(adapter);
  const found = [...missing.keys()].filter(reached);
  if (found.length === 0) return;
  // So a probe that began before the tables were there does not record them missing after this.
  moveVerdictsGeneration();
  const ready = readyTables(adapter);
  for (const name of found) {
    missing.delete(name);
    ready.set(name, Date.now());
  }
}

/** The probe {@link isCompanionReady} sends, recording what it finds. */
async function probeCompanion(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string,
  tables: Map<string, number>
): Promise<boolean> {
  const since = verdictsGeneration();
  const { companionTableExists } = await import("./companion-probes");
  const present = await companionTableExists(adapter, companionTableName);
  // Overtaken by a change of the verdicts while it waited: its answer is its caller's, and it
  // records nothing among verdicts worked out after it.
  if (verdictsGeneration() !== since) return present;
  if (!present) {
    // Checked and gone. Dropping it here is what stops an expired verdict lingering as a
    // half-truth for a caller that can only read. In production its absence is remembered.
    tables.delete(companionTableName);
    if (isProductionStart()) {
      const missing = missingTables(adapter);
      if (!missing.has(companionTableName)) {
        missing.set(companionTableName, "missing");
      }
    }
    return false;
  }
  tables.set(companionTableName, Date.now());
  missingTables(adapter).delete(companionTableName);
  return true;
}

/** The probes on their way, per connection as the verdicts are, by companion table name. */
const inFlightProbes = new WeakMap<object, Map<string, Promise<boolean>>>();

function probesInFlight(given: ReadinessScope): Map<string, Promise<boolean>> {
  const scope = connectionOf(given);
  let probes = inFlightProbes.get(scope);
  if (probes === undefined) {
    probes = new Map();
    inFlightProbes.set(scope, probes);
  }
  return probes;
}

/** An adapter that can list its database's tables in one catalogue read. */
function hasListTables(
  adapter: object
): adapter is { listTables(): Promise<string[]> } {
  return typeof (adapter as { listTables?: unknown }).listTables === "function";
}

/**
 * {@link isCompanionReady} for many companions at once, remembering each `ready` verdict.
 *
 * Where the adapter lists its tables, one catalogue read answers them all: every companion it
 * names is `ready`. The listing names the current schema's tables alone, while a probe finds a
 * table anywhere on PostgreSQL's search path, so a companion it does not name is probed on its
 * own, as before: a database that keeps every companion beside its main table pays one read.
 * One probe per companion made a start's statements grow with the number of translated entities,
 * which is every collection and Single once every installation keeps its translatable fields per
 * language. An adapter that cannot list its tables is probed one companion at a time, as before.
 *
 * In production a companion the listing does not name is remembered as missing, with no probe of
 * its own (see the module comment), so a start's reads do not grow with the companions it lacks.
 *
 * Fresh verdicts are not asked again. MUST NOT be called inside an open transaction, like
 * {@link isCompanionReady}.
 */
export async function resolveCompanionsReady(
  adapter: CompanionIntrospectAdapter,
  companionTableNames: readonly string[]
): Promise<void> {
  const tables = readyTables(adapter);
  const missing = isProductionStart() ? missingTables(adapter) : undefined;
  const unknown = [...new Set(companionTableNames)].filter(
    name => !isFresh(tables.get(name)) && missing?.has(name) !== true
  );
  if (unknown.length === 0) return;
  if (!hasListTables(adapter)) {
    await probeEach(adapter, unknown);
    return;
  }
  const since = verdictsGeneration();
  const present = new Set(await adapter.listTables());
  if (verdictsGeneration() !== since) return;
  const verifiedAt = Date.now();
  const unlisted = unknown.filter(name => {
    if (present.has(name)) tables.set(name, verifiedAt);
    return !present.has(name);
  });
  // The listing names the current schema's tables; one it does not name is probed as a statement
  // would reach it, so the verdict follows the one rule (see the module comment).
  await probeEach(adapter, unlisted);
}

/**
 * Every given companion's verdict for `adapter`'s database worked out again, and put in place at
 * once: the registry reload's, in production, once a schema change may have made or dropped one.
 *
 * Until the new verdicts are in place the old ones answer, so a transaction already under way,
 * which can read only a remembered verdict ({@link cachedCompanionReadiness}), goes on reading
 * the ones it began with rather than none. A probe begun before this records nothing
 * ({@link verdictsGeneration}). A companion is ready where the listing names it or a statement
 * reaches it (see the module comment); a column verdict is kept for one still ready. Every other
 * connection's verdicts are forgotten, since which connection the change reached is not known.
 *
 * MUST NOT be called inside an open transaction. Throws as its reads do, the old verdicts then
 * left in place.
 */
export async function replaceCompanionReadiness(
  adapter: CompanionIntrospectAdapter,
  companionTableNames: readonly string[]
): Promise<void> {
  moveVerdictsGeneration();
  noteListed(adapter);
  const listed = new Set(
    hasListTables(adapter) ? await adapter.listTables() : []
  );
  const { companionTableExists } = await import("./companion-probes");
  const ready = new Map<string, number>();
  const missing = new Map<string, MissingVerdict>();
  for (const name of new Set(companionTableNames)) {
    if (listed.has(name) || (await companionTableExists(adapter, name))) {
      ready.set(name, Date.now());
    } else {
      missing.set(name, "missing");
    }
  }
  const scope = connectionOf(adapter);
  const columns = new Map(
    [...columnVerdicts(scope)].filter(([table]) => ready.has(table))
  );
  // In place in one step, nothing awaited between, and the generation moved again, so a probe
  // begun while these were worked out records nothing among them either.
  moveVerdictsGeneration();
  const bag = globalThis as ReadinessCacheBag;
  bag.__nextly_companionReadiness = new WeakMap([[scope, ready]]);
  bag.__nextly_companionMissing = new WeakMap([[scope, missing]]);
  bag.__nextly_companionColumns = new WeakMap([[scope, columns]]);
}

/** {@link isCompanionReady} for each of `names`, every one even after a failure. */
async function probeEach(
  adapter: CompanionIntrospectAdapter,
  names: readonly string[]
): Promise<void> {
  // A probe that fails does not stop the others; the first failure is thrown once all ran.
  let failure: { error: unknown } | undefined;
  for (const name of names) {
    try {
      await isCompanionReady(adapter, name);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure !== undefined) throw failure.error;
}

/**
 * The message a caller gets when its localized write is refused because the companion is not
 * there, phrased for the environment it is running in.
 *
 * One message served both, and it named the wrong command in the one that matters. Boot
 * deliberately refuses to run DDL in production — a running deployment must not alter its own
 * schema because a config file changed — so `db:sync`, which is a development tool, cannot be the
 * remedy there. `nextly migrate` is. Telling an operator to run something that will not help is
 * worse than saying nothing, because it costs them the time to try it before they start looking
 * for the real answer.
 *
 * In development the reverse is true: the reload path provisions the companion in-process, so this
 * refusal should be close to unreachable, and when it does appear the operator can act at once.
 *
 * `subject` names what could not be written ("collection", "single", "field group") so the message
 * reads naturally at each call site without three copies of the sentence drifting apart.
 */
export function companionNotReadyMessage(subject: string): string {
  const remedy =
    process.env.NODE_ENV === "production"
      ? "Run `nextly migrate` to create its translation table."
      : "Restart the app (or re-run `nextly db:sync`) to create its translation table, then try again.";
  return `Translations are not ready for this ${subject} yet. ${remedy}`;
}

/** The parts of a loaded companion schema that readiness is decided from. */
export interface ReadinessSubject {
  companionTableName: string;
  localizedFields: readonly { column: string }[];
}

/**
 * Readiness for an already-loaded companion schema.
 *
 * Every caller has one of these — it is what `loadCompanionSchema` returns — and every caller
 * would otherwise repeat the same three lines to derive the main table's name and the column list
 * from it. The main table is the companion's name without its `_locales` suffix, which is the
 * naming rule the companion is built from, so deriving it here keeps that rule in one place.
 */
export function resolveCompanionSchemaReadiness(
  adapter: CompanionIntrospectAdapter,
  companion: ReadinessSubject
): Promise<CompanionReadiness> {
  return resolveCompanionReadiness(adapter, {
    companionTableName: companion.companionTableName,
    mainTableName: companion.companionTableName.replace(/_locales$/, ""),
    localizedColumns: companion.localizedFields.map(f => f.column),
  });
}

/**
 * Forget a remembered verdict for one connection, or all of that connection's when given no name.
 *
 * Called by anything that removes or replaces a companion — disabling localization, tearing an
 * entity down, a migration reset. Creating one needs no call: `ready` is only ever recorded by
 * observing the table, so an entity that has just gained a companion simply has nothing remembered
 * and resolves on its next write.
 *
 * Only ever affects the connection passed in. Another adapter's verdicts describe another
 * database and are not this caller's to discard.
 */
export function forgetCompanionReadiness(
  scope: ReadinessScope,
  companionTableName?: string
): void {
  moveVerdictsGeneration();
  if (companionTableName === undefined) {
    readyTables(scope).clear();
    columnVerdicts(scope).clear();
    missingTables(scope).clear();
    return;
  }
  readyTables(scope).delete(companionTableName);
  missingTables(scope).delete(companionTableName);
  // Column verdicts describe THIS table, so they die with it. Keeping them would let a replaced
  // companion inherit the shape of the one it replaced, which is the exact claim this whole
  // module exists to stop being made from memory.
  columnVerdicts(scope).delete(companionTableName);
}

/**
 * Record what a production start's own catalogue read says of a companion,
 * there or not, as a probe would have found it, so no request after the start
 * asks about it by name (`init/keep-start-reads`). In production only, where a
 * missing companion is remembered; a development process resolves its own.
 */
export function recordStartReadiness(
  scope: ReadinessScope,
  companionTableName: string,
  present: boolean
): void {
  if (!isProductionStart()) return;
  if (present) {
    readyTables(scope).set(companionTableName, Date.now());
    missingTables(scope).delete(companionTableName);
    return;
  }
  readyTables(scope).delete(companionTableName);
  // The start's own listing says so, so the next one is due an interval from here.
  noteListed(scope);
  const missing = missingTables(scope);
  if (!missing.has(companionTableName)) {
    missing.set(companionTableName, "missing");
  }
}

/**
 * Whether `error` is a statement finding this companion table missing, after a remembered
 * `ready` verdict sent a write to it: the table was dropped while the verdict was still fresh.
 * Forgets that verdict when it is, so the next write resolves readiness again and meets the
 * refusal an unready companion gets.
 *
 * Narrow on purpose: a missing table by the dialect's own error code (`isMissingTable`), named
 * as this companion by the very error that carries that code. A query wrapper's message names
 * every table its statement reads, so a trigger's missing table, or the main table's, would
 * otherwise pass for the companion's. Any other failure is not this companion's to explain and
 * is left to propagate.
 */
export function companionFoundMissing(
  scope: ReadinessScope,
  dialect: MigrationDialect,
  companionTableName: string,
  error: unknown
): boolean {
  const missing = missingTableLink(error, dialect);
  if (!(missing instanceof Error)) return false;
  if (missingTableName(missing.message) !== companionTableName) return false;
  forgetCompanionReadiness(scope, companionTableName);
  return true;
}

/**
 * The table a missing-table message names, without the schema or database it is qualified
 * by, in each dialect's own wording: PostgreSQL `relation "x" does not exist`, MySQL
 * `Table 'db.x' doesn't exist`, SQLite `no such table: x`. Read whole, so a table whose name
 * merely starts or ends with another's is never taken for it. `undefined` for any other words.
 */
function missingTableName(message: string): string | undefined {
  const named =
    /relation "([^"]+)" does not exist/.exec(message)?.[1] ??
    /Table '([^']+)' doesn't exist/.exec(message)?.[1] ??
    /no such table: ([^\s]+)/.exec(message)?.[1];
  return named?.split(".").pop();
}

/**
 * The error in `error`'s cause chain that says a table is missing: the deepest one
 * `isMissingTable` still holds for, since it looks down the chain, and a wrapper above the
 * driver's error holds only through it. `undefined` where none does. Bounded, as
 * `isMissingTable` is, because a cyclic `cause` is a hang.
 */
function missingTableLink(error: unknown, dialect: MigrationDialect): unknown {
  let found: unknown;
  let link: unknown = error;
  for (
    let depth = 0;
    depth < 5 && link !== null && link !== undefined;
    depth++
  ) {
    if (!isMissingTable(link, dialect)) break;
    found = link;
    link = (link as { cause?: unknown }).cause;
  }
  return found;
}

/** Test seam: drop every verdict for this connection and re-verify on the next resolve. */
export function expireCompanionReadiness(scope: ReadinessScope): void {
  for (const table of readyTables(scope).keys()) {
    readyTables(scope).set(table, 0);
  }
  for (const columns of columnVerdicts(scope).values()) {
    for (const column of columns.keys()) columns.set(column, 0);
  }
}

function columnVerdicts(
  given: ReadinessScope
): Map<string, Map<string, number>> {
  // Keyed by the connection, as `readyTables` is.
  const scope = connectionOf(given);
  const bag = globalThis as ReadinessCacheBag;
  bag.__nextly_companionColumns ??= new WeakMap<
    object,
    Map<string, Map<string, number>>
  >();
  let tables = bag.__nextly_companionColumns.get(scope);
  if (!tables) {
    tables = new Map<string, Map<string, number>>();
    bag.__nextly_companionColumns.set(scope, tables);
  }
  return tables;
}

/**
 * The remembered verdict for one column, or `undefined` when there is none. Never queries, so it
 * is the only form safe to call from inside an open transaction.
 *
 * 🔴 `undefined` is NOT "the column is absent". It means nothing has established either way, and
 * a caller that cannot find out must behave as it would for a companion that lacks the column:
 * omit whatever names it. That is the conservative direction — omitting the staleness inputs
 * reports UNKNOWN, while naming a column that is not there fails the whole query for that
 * collection.
 *
 * Only `true` is ever returned, because only `true` is ever stored. See
 * {@link resolveCompanionColumn}.
 */
export function cachedCompanionColumn(
  scope: ReadinessScope,
  companionTableName: string,
  column: string
): true | undefined {
  const columns = columnVerdicts(scope).get(companionTableName);
  return isFresh(columns?.get(column)) ? true : undefined;
}

/**
 * Whether an existing companion physically carries `column`, remembering only that it does.
 *
 * 🔴 MUST NOT be called inside an open transaction. It queries, and a query that fails marks the
 * whole PostgreSQL transaction aborted, after which the real statement dies with
 * `current transaction is aborted` naming an innocent one. Callers resolve before they open one;
 * inside a transaction they read {@link cachedCompanionColumn}, which cannot query.
 *
 * 🔴 ONLY THE POSITIVE ANSWER IS REMEMBERED, and the asymmetry is the whole design — the same one
 * {@link resolveCompanionReadiness} makes about `ready`, for the same reason.
 *
 * A column is added by a migration and never removed: the reconcile is additive by policy, and a
 * field that stops being localized leaves its column in place rather than dropping it. So `true`
 * describes a state nothing ordinary undoes, and a stale `true` is bounded by the TTL anyway.
 *
 * `false` is the opposite. `nextly migrate` runs in a different process from the server, so a
 * negative verdict can outlive the migration that made it wrong — and it would keep the staleness
 * read switched off for that collection until the process reloads, which is a feature silently
 * absent rather than an error anyone sees. Re-asking costs one introspection per resolve on a
 * path that is not the request path.
 */
export async function resolveCompanionColumn(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string,
  column: string
): Promise<boolean> {
  if (cachedCompanionColumn(adapter, companionTableName, column)) {
    // A write resolves its readiness before its transaction and then reads the verdict
    // inside it (`cachedCompanionColumn`). Re-pinning the time here keeps that in-write read
    // fresh for a write whose preflight reused a verdict close to expiry: without it, the
    // remembered answer can expire between the two, and the recovery that asks the stamp
    // would silently skip while the write still moves the stamp.
    columnVerdicts(adapter).get(companionTableName)!.set(column, Date.now());
    return true;
  }
  const since = verdictsGeneration();
  const { companionHasColumn } = await import("./companion-probes");
  // Deliberately not caught. `companionHasColumn` answers from the table's own column list, so
  // absent is absent and anything that stops the list being read is a failure rather than a claim
  // about the schema — see its own comment. Swallowing here would rebuild exactly the collapse it
  // was changed to remove.
  const present = await companionHasColumn(adapter, companionTableName, column);
  if (!present) return false;
  // Overtaken while it waited: the answer is the caller's, recorded nowhere.
  if (verdictsGeneration() !== since) return true;
  let columns = columnVerdicts(adapter).get(companionTableName);
  if (!columns) {
    columns = new Map<string, number>();
    columnVerdicts(adapter).set(companionTableName, columns);
  }
  columns.set(column, Date.now());
  return true;
}

/**
 * Audit domain — one activity row for a whole system run.
 *
 * A database upgrade, a seed, a schema sync, an import, a background job, a
 * scheduled release and a plugin's start-up writes are each recorded ONCE,
 * when they end, with who ran them, what ran, how long it took, how it ended
 * and what it changed, counted. None of the documents such a run changes gets
 * a row of its own: inside a run the per-document recorders count the write
 * here instead of writing a row (`record-activity`, `record-settings-activity`).
 *
 * The run is carried by an `AsyncLocalStorage`, so only the run's own call
 * chain is inside it: a person's write served concurrently, in another
 * request, is neither counted nor kept from its own row. A run started inside
 * another counts into the innermost one only.
 *
 * Nothing is written while a run is going on. A run that could die without
 * reaching its end (an upgrade from its first migration file, a schema sync, a
 * seed, a plugin's start-up from its first write) keeps a marker in
 * `nextly_meta` while it runs, renewed on a lease; the marker is removed in the
 * same transaction as the run's row. A marker whose lease has
 * run out belongs to a run whose process died, and the next start records that
 * run as stopped ({@link recordStoppedRuns}). A job and a release need no
 * marker: their own rows say they are unfinished, and the next pass finishes
 * them.
 *
 * A system write made outside any run is recorded too, as one System row per
 * place it was made from per start ({@link systemWriteRowOnce}): never dropped
 * in silence, and never a row per write.
 *
 * @module domains/audit/system-run
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import type { RequestActor } from "../../auth/request-actor";
import { container } from "../../di/container";
import { NextlyError } from "../../errors";
import { getNextlyLogger } from "../../observability/logger";
import type {
  ActivityLogService,
  ActivityWriteDb,
  LogActivityInput,
  RUN_ACTIVITY_ACTION,
} from "../../services/dashboard/activity-log-service";
import {
  runAdapterTransaction,
  serializeOnSqlite,
} from "../../shared/lib/run-adapter-transaction";
import {
  takesSavepoints,
  underSavepoint,
  type SavepointHolder,
} from "../../shared/lib/under-savepoint";
import { consoleLogger, SYSTEM_CONTEXT, type Logger } from "../../shared/types";
import {
  isWriteIntegrityFailure,
  markWriteIntegrityFailure,
} from "../../shared/write-integrity";
import { isMissingTable } from "../field-groups/migration/session";
import { jobRunOwnerState } from "../jobs/job-run-owner";
import { MetaService } from "../meta/services/meta-service";
import type { RELEASE_ACTIVITY_COLLECTION } from "../releases/release-activity";
import { releaseRunOwnerState } from "../releases/release-run-owner";

import { keepDeclaredFacts } from "./activity-types";
import type { DeploymentAttribution } from "./attribution";
import { SETTINGS_ACTIVITY_KINDS } from "./settings-activity-namespaces";

/** The namespace upgrades, seeds, schema syncs, imports and plugin start-ups are filed under. */
export const SYSTEM_RUN_ACTIVITY_COLLECTION = "system-runs";

/** The namespace a background job's run is filed under. */
export const BACKGROUND_JOB_ACTIVITY_COLLECTION = "background-jobs";

/**
 * A scheduled release's run is filed with the release's own rows, so it is
 * read with the release list's permission. Typed against the release writer's
 * constant, which is not imported as a value: that module records through
 * `record-settings-activity`, which reads this one.
 */
const RELEASE_RUN_COLLECTION: typeof RELEASE_ACTIVITY_COLLECTION =
  "content-releases";

/**
 * What every run row records as its action: the activity service's own
 * declaration of it, by type, which the dashboard's feed leaves out by.
 */
const RUN_ACTION: typeof RUN_ACTIVITY_ACTION = "run";

/** The kinds of run, as a row's `run` fact names them. */
const SYSTEM_RUN_KINDS = [
  "database-upgrade",
  "seed",
  // The first start's seed: the site's permissions and its first account.
  "site-setup",
  "schema-sync",
  "plugin-start",
  "import",
  "system-write",
  "job",
  "scheduled-run",
  // The trash's daily clean-up, one row per batch it removed.
  "trash-purge",
  // One webhook retention pass run from the command line (`nextly webhooks prune`), one row per
  // pass: the rows it removed, counted per table.
  "webhook-prune",
] as const;

/** One kind of run. */
export type SystemRunKind = (typeof SYSTEM_RUN_KINDS)[number];

/** How a run ended, as its row's `outcome` fact says it. */
export type SystemRunOutcome = "finished" | "failed" | "stopped" | "cancelled";

/**
 * Who a run acted as, stored by the actor contract in `actor-kinds`:
 *
 * - `system`: the site's own work, `user_id` `system`, with the deployment
 *   that ran it where one is known.
 * - `person`: a person who started it themselves (loading sample content).
 * - `automation`: a job, with the person it runs as in `user_id`.
 * - `release`: a scheduled release, with the person who scheduled it.
 * - `plugin`: a plugin's own start-up, with its name in `user_id`.
 */
export type SystemRunActor =
  | { kind: "system"; deployment?: DeploymentAttribution }
  | { kind: "person"; userId: string }
  | { kind: "automation"; userId: string }
  | { kind: "release"; userId: string }
  | { kind: "plugin"; plugin: string };

/** What a run is, given when it starts. */
export interface SystemRunSpec {
  kind: SystemRunKind;
  /** What ran, as the row's title: "Database upgrade", a job's or a release's name. */
  title: string;
  actor: SystemRunActor;
  /** The row's entry id: the job's, the release's; a fresh id where omitted. */
  id?: string;
}

/** The database a run's marker and row are written to. */
export interface SystemRunTarget {
  adapter: DrizzleAdapter;
  logger?: Logger;
}

/**
 * Whether the run keeps a marker while it runs, so a death is found at the
 * next start: `eager` from its start, `first-write` once it first changes
 * something (a run that changes nothing has nothing to record if it dies),
 * `none` for a run whose own record says it is unfinished.
 *
 * `carried`: a run whose work may take several goes, each perhaps in another
 * process (a job's attempts, a release applied over several passes). It keeps
 * no marker while it runs, as its own record says it is unfinished; a go that
 * does not end it is set aside ({@link setAsideSystemRun}), its counts kept
 * in a marker under its id until the go that ends it folds them into its row.
 */
export type SystemRunMarker = "eager" | "first-write" | "none" | "carried";

/** What a run's row says beside its counts, from the code that ran it. */
export interface SystemRunFacts {
  /** Migration files applied. */
  files?: number;
  /** A job's attempts. */
  attempts?: number;
  /** Why it failed, as a code: never an error's message. */
  failedReason?: string;
}

/** The actions a run counts, as a row's counts name them. */
const RUN_WRITE_VERBS = [
  "created",
  "updated",
  "published",
  "unpublished",
  "deleted",
  "read",
] as const;

/** A write a run counts: the action it made, as a row's counts name it. */
export type RunWriteVerb = (typeof RUN_WRITE_VERBS)[number];

/** The collections a row names its counts by, at most; beyond it, totals alone. */
const MAX_COUNTED_COLLECTIONS = 20;

/** How long a marker's lease lasts, and how often a live run renews it. */
const DEFAULT_LEASE_MS = 5 * 60 * 1000;

/**
 * How long a set-aside run's counts wait for the go that ends it. A job's next
 * attempt and a release's next pass come long before; one that never comes
 * (the job cancelled by a person while it waited, the release cancelled) is
 * recorded as stopped, with what it changed, by the first start after this.
 */
const CARRY_LEASE_MS = 7 * 24 * 60 * 60 * 1000;

/** The `nextly_meta` keys run markers are kept under. */
const MARKER_PREFIX = "activity.run.";

/** A run's counts as a marker keeps them: by verb, then by collection. */
type StoredCounts = Partial<Record<RunWriteVerb, Record<string, number>>>;

/** What a marker holds: enough to write the run's row without the process that ran it. */
interface RunMarker {
  kind: SystemRunKind;
  id: string;
  title: string;
  actor: SystemRunActor;
  startedAt: string;
  leaseUntil: string;
  /** What the goes set aside so far changed: a carried run's only. */
  counts?: StoredCounts;
  /** How long the goes set aside so far worked, summed: a carried run's only. */
  workedMs?: number;
}

/** A run in progress. Opened by {@link openSystemRun}. */
export interface SystemRun {
  readonly id: string;
  readonly kind: SystemRunKind;
  readonly title: string;
  readonly actor: SystemRunActor;
  readonly startedAt: Date;
  /** Whether it has ended: writes after its end are no longer its own. */
  readonly ended: boolean;
  /**
   * Count a write, by its verb and the collection or namespace it touched:
   * one, or `n` of them, for work that reports what it did as a total.
   */
  count(verb: RunWriteVerb, collection: string, n?: number): void;
  /** Whether it has counted any write. */
  readonly changed: boolean;
}

/**
 * A run as this module keeps it: its counts, its marker while one is kept,
 * and the timer renewing the marker's lease.
 */
class OpenRun implements SystemRun {
  readonly id: string;
  readonly kind: SystemRunKind;
  readonly title: string;
  readonly actor: SystemRunActor;
  /** When it started: a carried run's first go, once its counts are folded in. */
  startedAt: Date = new Date();
  /** When this go of it began, which its own working time runs from. */
  readonly goStartedAt: Date = this.startedAt;
  /** How long a carried run's earlier goes worked, once folded in. */
  earlierWorkMs = 0;
  ended = false;
  /**
   * The run as it stood before an end written in a transaction that has not
   * committed yet. A rollback leaves the run live, as it was: its own counts,
   * not the earlier goes' it folded in, which stay kept under its id.
   */
  pendingEnd: RunBeforeEnd | undefined;
  readonly counts = new Map<RunWriteVerb, Map<string, number>>();
  /** The marker as last stored, while one is. */
  marker: RunMarker | undefined;
  /** A marker being written, awaited before the run's row. */
  markerWrite: Promise<void> | undefined;
  /** A renewal of the marker's lease in flight, awaited before the run's row. */
  renewal: Promise<void> | undefined;
  heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(
    spec: SystemRunSpec,
    readonly target: SystemRunTarget,
    readonly markerMode: SystemRunMarker,
    readonly leaseMs: number
  ) {
    this.id = spec.id ?? randomUUID();
    this.kind = spec.kind;
    this.title = spec.title;
    this.actor = spec.actor;
  }

  get changed(): boolean {
    return this.counts.size > 0;
  }

  count(verb: RunWriteVerb, collection: string, n = 1): void {
    if (this.ended || !(n > 0)) return;
    const byCollection = this.counts.get(verb) ?? new Map<string, number>();
    byCollection.set(collection, (byCollection.get(collection) ?? 0) + n);
    this.counts.set(verb, byCollection);
    if (this.markerMode === "first-write" && this.markerWrite === undefined) {
      this.markerWrite = openMarker(this);
    }
  }
}

/** What a run's end in an uncommitted transaction may have to give back. */
interface RunBeforeEnd {
  counts: Map<RunWriteVerb, Map<string, number>>;
  startedAt: Date;
  earlierWorkMs: number;
}

/** A copy of a run's counts, so changes to one are not the other's. */
function copyCounts(
  counts: ReadonlyMap<RunWriteVerb, ReadonlyMap<string, number>>
): Map<RunWriteVerb, Map<string, number>> {
  return new Map(
    [...counts].map(([verb, byCollection]) => [verb, new Map(byCollection)])
  );
}

const currentRun = new AsyncLocalStorage<OpenRun>();

/** The logger a run reports through. */
function loggerOf(target: SystemRunTarget): Logger {
  return target.logger ?? consoleLogger;
}

/**
 * The activity writer on `target`'s database. Loaded when a run first writes:
 * the activity service reaches, through what it reads, the recorders that
 * count into runs here, so a static import would close a cycle.
 */
async function activityWriterOf(
  target: SystemRunTarget
): Promise<ActivityLogService> {
  const { ActivityLogService: Service } = await import(
    "../../services/dashboard/activity-log-service"
  );
  return new Service(target.adapter, loggerOf(target));
}

/** The `nextly_meta` store on `target`'s database, where markers are kept. */
function metaOf(target: SystemRunTarget): MetaService {
  return new MetaService(target.adapter, loggerOf(target));
}

/**
 * The target of a run inside the app: the container's adapter and logger.
 * `undefined` before the container holds an adapter.
 */
export function appSystemRunTarget(): SystemRunTarget | undefined {
  try {
    const adapter = container.get<DrizzleAdapter>("adapter");
    if (!adapter) return undefined;
    let logger: Logger | undefined;
    try {
      logger = container.get<Logger>("logger");
    } catch {
      logger = undefined;
    }
    return logger ? { adapter, logger } : { adapter };
  } catch {
    return undefined;
  }
}

/**
 * Open a run. Nothing is recorded until {@link finishSystemRun}; a run that
 * keeps a marker writes it now (`eager`) or at its first write.
 *
 * `leaseMs` is how long a marker outlives a run that stops renewing it, and so
 * how long after a death the next start records it as stopped.
 */
export async function openSystemRun(
  spec: SystemRunSpec,
  target: SystemRunTarget,
  options: { marker?: SystemRunMarker; leaseMs?: number } = {}
): Promise<SystemRun> {
  const run = new OpenRun(
    spec,
    target,
    options.marker ?? "eager",
    options.leaseMs ?? DEFAULT_LEASE_MS
  );
  if (run.markerMode === "eager") {
    run.markerWrite = openMarker(run);
    await run.markerWrite;
  }
  return run;
}

/** Run `work` inside `run`: the writes it makes are counted into it. */
export function runInSystemRun<T>(
  run: SystemRun,
  work: () => Promise<T>
): Promise<T> {
  if (!(run instanceof OpenRun)) {
    throw NextlyError.internal({
      logContext: { reason: "system run not opened by openSystemRun" },
    });
  }
  return currentRun.run(run, work);
}

/**
 * The run the calling flow is inside, if any. A run that has ended is no
 * longer one: work it left running (a timer a plugin's start-up set) writes
 * as itself again.
 */
export function currentSystemRun(): SystemRun | undefined {
  const run = currentRun.getStore();
  return run && !run.ended ? run : undefined;
}

/**
 * The marker's key, value and lease, renewed while the run lasts. Written
 * best-effort: a database with no `nextly_meta` yet (an upgrade of an empty
 * database) has nowhere to keep one, and the run goes on without it. Any
 * other failure is warned of, as the run then goes unseen if it dies.
 */
async function openMarker(run: OpenRun): Promise<void> {
  const marker: RunMarker = {
    kind: run.kind,
    id: run.id,
    title: run.title,
    actor: run.actor,
    startedAt: run.startedAt.toISOString(),
    leaseUntil: new Date(Date.now() + run.leaseMs).toISOString(),
  };
  const meta = metaOf(run.target);
  try {
    await onItsOwn(run.target, () =>
      meta.insertIfAbsent(MARKER_PREFIX + run.id, marker)
    );
    run.marker = marker;
  } catch (error) {
    const dialect = run.target.adapter.getCapabilities().dialect;
    if (isMissingTable(error, dialect)) {
      loggerOf(run.target).debug(
        "A system run keeps no marker: nextly_meta is not there yet.",
        { run: run.kind, error: errorText(error) }
      );
    } else {
      loggerOf(run.target).warn(
        "A system run keeps no marker, so the next start will not see it if it stops part-way.",
        { run: run.kind, error: errorText(error) }
      );
    }
    return;
  }
  // A run that ended while its marker was being written keeps no heartbeat:
  // its end has already passed the point where it would clear one. Checked
  // with nothing awaited between here and the interval set below.
  if (run.ended) return;
  // Renewed at a third of the lease, so two missed renewals still leave it
  // standing. Unreferenced: a run's lease never holds a process open.
  run.heartbeat = setInterval(
    () => {
      // One renewal at a time, kept on the run so its end waits for it.
      if (run.renewal === undefined) {
        run.renewal = renewMarker(run, meta).finally(() => {
          run.renewal = undefined;
        });
      }
    },
    Math.max(1, Math.floor(run.leaseMs / 3))
  );
  run.heartbeat.unref?.();
}

/**
 * A marker's write on its own.
 *
 * On PostgreSQL and MySQL that is a pooled connection of its own. On SQLite,
 * the one connection, it is a session (`withSession`): a turn that waits for
 * any other flow's transaction to end, so the write never joins one and goes
 * back with its rollback, and that opens no transaction itself. Opening one
 * would hold a span that an upgrade's own unqueued statements could fall
 * into: the foreign-key switch, which SQLite ignores inside a transaction, or
 * a migration file run outside one. A run whose flow is inside a transaction
 * writes inside it, nested, as the flow's other writes do.
 */
function onItsOwn<T>(
  target: SystemRunTarget,
  work: () => Promise<T>
): Promise<T> {
  const adapter = target.adapter;
  if (adapter.getCapabilities().dialect !== "sqlite") return work();
  // The very check `withSession` refuses on, so the two cannot disagree.
  if (adapter.transactionOpenInFlow()) {
    return serializeOnSqlite(adapter, work);
  }
  return adapter.withSession(() => work());
}

/** Move a live run's lease on, from the value it last stored. */
async function renewMarker(run: OpenRun, meta: MetaService): Promise<void> {
  const held = run.marker;
  if (held === undefined || run.ended) return;
  const next: RunMarker = {
    ...held,
    leaseUntil: new Date(Date.now() + run.leaseMs).toISOString(),
  };
  try {
    const moved = await onItsOwn(run.target, () =>
      meta.compareAndSet(MARKER_PREFIX + run.id, held, next)
    );
    // A run that ended meanwhile deletes its key whatever it holds: what it
    // last stored no longer matters.
    if (moved && !run.ended) run.marker = next;
  } catch (error) {
    loggerOf(run.target).warn("A system run could not renew its marker.", {
      run: run.kind,
      error: errorText(error),
    });
  }
}

/** The namespace a kind of run is filed under. */
function namespaceOf(kind: SystemRunKind): string {
  if (kind === "job") return BACKGROUND_JOB_ACTIVITY_COLLECTION;
  if (kind === "scheduled-run") return RELEASE_RUN_COLLECTION;
  return SYSTEM_RUN_ACTIVITY_COLLECTION;
}

/** A run's actor in the stored columns, by the contract in `actor-kinds`. */
function actorColumns(
  actor: SystemRunActor
): Pick<LogActivityInput, "actorType" | "userId" | "attribution"> {
  switch (actor.kind) {
    case "system":
      return actor.deployment === undefined
        ? { actorType: "system", userId: "system" }
        : {
            actorType: "system",
            userId: "system",
            attribution: { deployment: actor.deployment },
          };
    case "person":
      return { actorType: "user", userId: actor.userId };
    case "automation":
      return { actorType: "automation", userId: actor.userId };
    case "release":
      return { actorType: "release", userId: actor.userId };
    case "plugin":
      return { actorType: "plugin", userId: actor.plugin };
  }
}

/**
 * The counts a row keeps: totals by verb, and, for at most
 * {@link MAX_COUNTED_COLLECTIONS} collections, each collection's own.
 */
function countFacts(
  counts: ReadonlyMap<RunWriteVerb, ReadonlyMap<string, number>>
): Record<string, unknown> {
  if (counts.size === 0) return {};
  const totals: Record<string, number> = {};
  const collections: Record<string, Record<string, number>> = {};
  for (const [verb, byCollection] of counts) {
    let total = 0;
    for (const [collection, n] of byCollection) {
      total += n;
      collections[collection] = { ...collections[collection], [verb]: n };
    }
    totals[verb] = total;
  }
  return Object.keys(collections).length <= MAX_COUNTED_COLLECTIONS
    ? { counts: totals, collections }
    : { counts: totals };
}

/** The row a run is recorded with. */
function runRow(
  run: {
    kind: SystemRunKind;
    id: string;
    title: string;
    actor: SystemRunActor;
    startedAt: Date;
  },
  outcome: SystemRunOutcome,
  facts: Record<string, unknown>
): LogActivityInput {
  const collection = namespaceOf(run.kind);
  const declared =
    SETTINGS_ACTIVITY_KINDS[collection as keyof typeof SETTINGS_ACTIVITY_KINDS]
      .facts;
  return {
    ...actorColumns(run.actor),
    action: RUN_ACTION,
    collection,
    subjectKind: "settings",
    entryId: run.id,
    entryTitle: run.title,
    metadata:
      keepDeclaredFacts(
        {
          run: run.kind,
          outcome,
          startedAt: run.startedAt.toISOString(),
          ...facts,
        },
        declared,
        { trail: "activity", kind: collection }
      ) ?? {},
  };
}

/**
 * Whether a run ending this way gets a row: `always`; `if-changed`, only one
 * that changed something or did not finish (a start-up that wrote nothing is
 * not worth a row on every boot); `never`, which still clears its marker.
 */
export type SystemRunRecord = "always" | "if-changed" | "never";

/**
 * End a run and write its one row.
 *
 * With `tx`, the row is written in the caller's transaction (a job's, which
 * settles its state in the same one), and a failure reaches the caller.
 * Without, the marker is removed and the row written in one transaction of
 * their own, and a failure is logged, never thrown: a run that did its work is
 * not turned into a failed one by its record.
 *
 * A `carried` run's earlier goes, set aside, are folded in first, in the same
 * transaction: their counts added to its own, and its start the first go's.
 * `actor` names who the row is recorded as where it is only known at the end
 * (who last scheduled a release, read under the lock that settles it).
 *
 * Idempotent: a run ends once.
 */
export async function finishSystemRun(
  run: SystemRun,
  outcome: SystemRunOutcome,
  options: FinishOptions = {}
): Promise<void> {
  if (!(run instanceof OpenRun)) return;
  reopenIfUncommitted(run);
  if (run.ended) return;
  if (options.tx !== undefined && keepsLiveMarker(run)) {
    // A marker's renewal waits its turn behind the caller's transaction on
    // SQLite, so waiting for it there stalls, and a marker the caller's
    // transaction does not remove is later taken for a stopped run. Refused
    // before the run ends, so its caller can still end it on its own.
    throw NextlyError.internal({
      logContext: {
        reason: "system run with a marker ended in the caller's transaction",
        run: run.kind,
      },
    });
  }
  if (options.tx !== undefined) await endTentatively(run);
  await stopRun(run);

  const record = options.record ?? "always";
  const carried = run.markerMode === "carried";
  if (!carried && !rowWritten(record, run, outcome) && !run.marker) return;
  // Built once the earlier goes are folded in, which can change both.
  const row = (): LogActivityInput | undefined =>
    rowWritten(record, run, outcome)
      ? finishedRow(run, outcome, options)
      : undefined;

  // In the caller's transaction a failure is the caller's to handle. Only a
  // run that keeps no live marker is ended there (a job's, whose own row says
  // it is unfinished): the guard at the top refuses the others before they end.
  if (options.tx !== undefined) {
    await endInCallersTransaction(run, options.tx, row);
    return;
  }
  await endOnItsOwn(run, outcome, row);
}

/** How {@link finishSystemRun} ends a run. */
interface FinishOptions {
  facts?: SystemRunFacts;
  record?: SystemRunRecord;
  tx?: ActivityWriteDb;
  actor?: SystemRunActor;
}

/**
 * Mark a run ended and let what it has in flight land first: a marker still
 * being written, or a renewal already sent, so the delete that ends it follows
 * them rather than racing them.
 */
async function stopRun(run: OpenRun): Promise<void> {
  run.ended = true;
  if (run.heartbeat !== undefined) clearInterval(run.heartbeat);
  await run.markerWrite;
  await run.renewal;
}

/** The row a run that ended is recorded with, `actor` in its own place where given. */
function finishedRow(
  run: OpenRun,
  outcome: SystemRunOutcome,
  options: Pick<FinishOptions, "facts" | "actor">
): LogActivityInput {
  return runRow(
    options.actor === undefined ? run : { ...run, actor: options.actor },
    outcome,
    {
      durationMs: workedMs(run),
      ...countFacts(run.counts),
      ...options.facts,
    }
  );
}

/** End a run in the caller's transaction: its earlier goes folded in, then its row. */
async function endInCallersTransaction(
  run: OpenRun,
  tx: ActivityWriteDb,
  rowOf: () => LogActivityInput | undefined
): Promise<void> {
  if (run.markerMode === "carried") await foldSetAside(run, tx);
  const row = rowOf();
  if (row === undefined) return;
  await (await activityWriterOf(run.target)).logActivityInTx(tx, row);
}

/**
 * End a run in a transaction of its own. A failure is logged, never thrown,
 * and the run's marker is then cleared on its own: it went back with the
 * row's transaction, and left, the next start would record a run that
 * finished as one that stopped.
 */
async function endOnItsOwn(
  run: OpenRun,
  outcome: SystemRunOutcome,
  rowOf: () => LogActivityInput | undefined
): Promise<void> {
  const marker = run.marker;
  try {
    await endInOwnTransaction(run, rowOf);
  } catch (error) {
    loggerOf(run.target).error("A system run's row could not be written.", {
      run: run.kind,
      outcome,
      error: errorText(error),
    });
    if (marker !== undefined) await clearMarker(run);
  }
}

/**
 * How long a run worked: this go, from its start, and a carried run's earlier
 * goes, summed. Not the time since the first go began, which for a job counts
 * the waits between its attempts and for a release the days it was held.
 */
function workedMs(run: OpenRun): number {
  return run.earlierWorkMs + (Date.now() - run.goStartedAt.getTime());
}

/**
 * End a run in a transaction that may yet roll back: what it stood at is
 * kept until that transaction commits, which forgets it. Until then the run
 * is ended for counting, and {@link reopenIfUncommitted} gives it back.
 */
async function endTentatively(run: OpenRun): Promise<void> {
  run.pendingEnd = {
    counts: copyCounts(run.counts),
    startedAt: run.startedAt,
    earlierWorkMs: run.earlierWorkMs,
  };
  await forgetOnCommit(run);
}

/** Forget a run's state before its end once the flow's transaction commits. */
async function forgetOnCommit(run: OpenRun): Promise<void> {
  const effects = heldEffects();
  if (effects === undefined) {
    run.pendingEnd = undefined;
    return;
  }
  await effects.afterCommit(() => {
    run.pendingEnd = undefined;
  });
}

/**
 * Give a run whose end was written in a transaction that did not commit its
 * life back, as it stood before: the end went back with the transaction, so
 * the run is still going, and what it did is still its own to keep or record.
 */
function reopenIfUncommitted(run: OpenRun): void {
  const before = run.pendingEnd;
  if (before === undefined) return;
  run.counts.clear();
  for (const [verb, byCollection] of before.counts) {
    run.counts.set(verb, byCollection);
  }
  run.startedAt = before.startedAt;
  run.earlierWorkMs = before.earlierWorkMs;
  run.pendingEnd = undefined;
  run.ended = false;
}

/** Whether a run keeps a marker it renews while it runs. */
function keepsLiveMarker(run: OpenRun): boolean {
  return run.markerMode === "eager" || run.markerMode === "first-write";
}

/** Whether a run ending this way gets a row, by its {@link SystemRunRecord}. */
function rowWritten(
  record: SystemRunRecord,
  run: OpenRun,
  outcome: SystemRunOutcome
): boolean {
  if (record === "if-changed") return run.changed || outcome !== "finished";
  return record === "always";
}

/**
 * Remove a run's marker and write its row (where it gets one) in one
 * transaction of their own. The run's own key is removed whatever it holds
 * now, so a start that finds it later finds a run still going, never one
 * already recorded; the key is this run's alone, so nothing another writer
 * stored is lost. A carried run's earlier goes are folded in first.
 */
async function endInOwnTransaction(
  run: OpenRun,
  rowOf: () => LogActivityInput | undefined
): Promise<void> {
  const service = await activityWriterOf(run.target);
  const meta = metaOf(run.target);
  const marker = run.marker;
  await runAdapterTransaction(
    run.target.adapter.transaction.bind(run.target.adapter),
    async tx => {
      const db = tx.getDrizzle();
      if (marker !== undefined) await meta.delete(MARKER_PREFIX + run.id, db);
      if (run.markerMode === "carried") {
        await foldSetAside(run, db as ActivityWriteDb);
      }
      const row = rowOf();
      if (row !== undefined) {
        await service.logActivityInTx(db as ActivityWriteDb, row);
      }
    }
  );
}

/**
 * Set a carried run aside: this go of it ended without ending the run (a job
 * attempt that will be retried, a release pass that leaves it scheduled).
 * Nothing is recorded yet. What this go changed is added to the counts kept
 * under the run's id, in `tx` where given (the transaction that records the
 * go's end, so the two stand or fall together), else in one of their own; the
 * go that ends the run folds them into its row ({@link finishSystemRun}). A
 * go that changed nothing adds nothing, but renews the lease of what earlier
 * goes kept, as the run is still going.
 *
 * A run whose end was written in a transaction that rolled back is set aside
 * as it stood before that end, so what it did then is kept.
 *
 * Idempotent: a run ends, or is set aside, once. Without `tx` a failure is
 * logged, never thrown.
 */
export async function setAsideSystemRun(
  run: SystemRun,
  options: { tx?: ActivityWriteDb } = {}
): Promise<void> {
  if (!(run instanceof OpenRun)) return;
  reopenIfUncommitted(run);
  if (run.ended) return;
  if (run.markerMode !== "carried") {
    throw NextlyError.internal({
      logContext: {
        reason: "system run set aside is not carried",
        run: run.kind,
      },
    });
  }
  if (options.tx !== undefined) {
    await endTentatively(run);
    run.ended = true;
    await keepSetAside(run, options.tx);
    return;
  }
  run.ended = true;
  // A go that changed nothing opens no transaction of its own: what earlier
  // goes kept waits under its lease, which the start's sweep renews for as
  // long as the run's job or release is still going (`settledByOwner`).
  if (!run.changed) return;
  try {
    await runAdapterTransaction(
      run.target.adapter.transaction.bind(run.target.adapter),
      tx => keepSetAside(run, tx.getDrizzle<ActivityWriteDb>())
    );
  } catch (error) {
    loggerOf(run.target).error(
      "What a system run changed so far could not be kept for its row.",
      { run: run.kind, error: errorText(error) }
    );
  }
}

/**
 * The transaction a run's end is recorded in: its own Drizzle handle, and
 * its savepoints where it has them (the context the write that ends the run
 * holds: a job's terminal write, a release's settle).
 */
export type RunEndTransaction = Pick<TransactionContext, "getDrizzle"> &
  SavepointHolder;

/**
 * Record how one go of a run ended, through `write`, on `tx`: the transaction
 * of the write that ended it (a job's terminal write, a release's settle).
 * `write` finishes the run (`finishSystemRun`) or sets it aside
 * (`setAsideSystemRun`) on the Drizzle handle it is given.
 *
 * The record is the work's, never its condition: it runs inside a savepoint
 * of `tx`, so a row that cannot be written (an activity table behind on an
 * upgraded install, say) is rolled back alone and the write that ended the
 * run commits. Without that, a job whose row always fails would stay leased,
 * be claimed again and run its handler again, side effects and all, forever.
 * The loss is logged as an error, naming the run and the failure's code,
 * never its message. A finished run's set-aside counts are then cleared, on a
 * savepoint of their own, so a later start does not record as stopped a run
 * that ended; where even that fails, they are left for their lease.
 *
 * Only a failure that leaves the transaction unusable (its savepoint could
 * not be rolled back) reaches the caller, as it must abort.
 */
export async function recordRunEndIn(
  tx: RunEndTransaction,
  run: SystemRun,
  ending: SystemRunOutcome | "set-aside",
  write: (db: ActivityWriteDb) => Promise<void>
): Promise<void> {
  if (!(run instanceof OpenRun)) return;
  // What the run stood at before this end, kept outside the savepoint: a
  // write that fails inside it may already have folded earlier goes in.
  const before: RunBeforeEnd = {
    counts: copyCounts(run.counts),
    startedAt: run.startedAt,
    earlierWorkMs: run.earlierWorkMs,
  };
  const lost = await writeRunEndIn(
    tx,
    { kind: run.kind, id: run.id },
    ending,
    write
  );
  if (!lost) return;
  // The work ended all the same: the run ends with it once the transaction
  // commits, and is given back as it stood if it does not.
  run.ended = true;
  run.pendingEnd = before;
  await forgetOnCommit(run);
  if (ending !== "set-aside" && run.markerMode === "carried") {
    await clearSetAsideAfterLoss(tx, run.target, run);
  }
}

/**
 * Run `write` in a savepoint of `tx`; whether it was lost. A loss is rolled
 * back alone and logged as an error with the run's kind and id, the ending
 * and the failure's code, never its message. A failure that leaves `tx`
 * unusable is thrown.
 */
async function writeRunEndIn(
  tx: RunEndTransaction,
  about: { kind: SystemRunKind; id: string },
  ending: SystemRunOutcome | "set-aside",
  write: (db: ActivityWriteDb) => Promise<void>
): Promise<boolean> {
  const db = tx.getDrizzle<ActivityWriteDb>();
  try {
    await underSavepoint(tx, () => write(db), "nextly_run_row");
    return false;
  } catch (error) {
    if (isWriteIntegrityFailure(error)) throw error;
    // Without savepoints (TiDB) nothing was rolled back but the statement,
    // unless the server ended the whole transaction: a deadlock, or a lock
    // wait it gave up on. That transaction is gone, and must not be taken
    // for one that can still commit.
    if (!takesSavepoints(tx) && endedTheTransaction(error)) {
      throw markWriteIntegrityFailure(error);
    }
    getNextlyLogger().error({
      kind: "system-run-row-lost",
      message:
        "A run's activity row could not be written; the work it records ended all the same",
      run: about.kind,
      id: about.id,
      outcome: ending,
      code: failureCode(error),
    });
    return true;
  }
}

/** MySQL's codes for a deadlock and a lock wait given up on. */
const TRANSACTION_ENDING_CODES: ReadonlySet<unknown> = new Set([
  "ER_LOCK_DEADLOCK",
  "ER_LOCK_WAIT_TIMEOUT",
  1213,
  1205,
]);

/**
 * Whether `error`, or the driver error it wraps, is a deadlock or a lock wait
 * the server gave up on, either of which can end the whole transaction.
 */
function endedTheTransaction(error: unknown): boolean {
  return [error, causeOf(error)].some(
    source =>
      source !== null &&
      typeof source === "object" &&
      (TRANSACTION_ENDING_CODES.has((source as { code?: unknown }).code) ||
        TRANSACTION_ENDING_CODES.has((source as { errno?: unknown }).errno))
  );
}

/** The error `error` wraps (a query error's driver error), if any. */
function causeOf(error: unknown): unknown {
  return error !== null && typeof error === "object"
    ? (error as { cause?: unknown }).cause
    : undefined;
}

/**
 * Record the row of a carried run whose owner ended outside any go of it (a
 * person cancelling a job that waits for its next attempt, a job withdrawn, a
 * release stopped or cancelled from its own screen), from what its earlier
 * goes kept, on `tx`: the transaction of that end. Nothing ran in this go, so
 * a run that kept nothing gets no row. In a savepoint, as {@link recordRunEndIn}
 * writes: a row that cannot be written is logged as lost, its kept counts are
 * cleared, and the end commits.
 *
 * `actorOf` names who the row is recorded as where that is only known now
 * (who last scheduled a release); otherwise the actor the run kept.
 */
export async function endSetAsideRunIn(
  tx: RunEndTransaction,
  target: SystemRunTarget,
  owner: { kind: "job" | "scheduled-run"; id: string },
  outcome: SystemRunOutcome,
  options: {
    facts?: SystemRunFacts;
    actorOf?: (kept: SystemRunActor) => Promise<SystemRunActor>;
  } = {}
): Promise<void> {
  const lost = await writeRunEndIn(tx, owner, outcome, async db => {
    const kept = await keptMarker(target, owner, db);
    if (kept === undefined) return;
    const run = new OpenRun(
      { kind: kept.kind, id: kept.id, title: kept.title, actor: kept.actor },
      target,
      "carried",
      CARRY_LEASE_MS
    );
    await finishSystemRun(run, outcome, {
      tx: db,
      ...(options.facts === undefined ? {} : { facts: options.facts }),
      ...(options.actorOf === undefined
        ? {}
        : { actor: await options.actorOf(kept.actor) }),
    });
  });
  if (lost) await clearSetAsideAfterLoss(tx, target, owner);
}

/**
 * Clear a carried run's set-aside counts once its row is lost, on a savepoint
 * of `tx` of their own. Where that fails too they are left for their lease,
 * and logged.
 */
async function clearSetAsideAfterLoss(
  tx: RunEndTransaction,
  target: SystemRunTarget,
  run: { kind: SystemRunKind; id: string }
): Promise<void> {
  const db = tx.getDrizzle<ActivityWriteDb>();
  try {
    // Read plainly first, and deleted only where it is there: on MySQL a
    // delete of a key that is not there takes a gap lock until the end's
    // transaction commits (see `keptMarker`). Both inside the savepoint, so
    // a failed read leaves the transaction usable on PostgreSQL.
    await underSavepoint(
      tx,
      async () => {
        const meta = metaOf(target);
        const key = MARKER_PREFIX + run.id;
        if ((await meta.getEntry(key, db)).present) await meta.delete(key, db);
      },
      "nextly_run_carry"
    );
  } catch (error) {
    if (isWriteIntegrityFailure(error)) throw error;
    getNextlyLogger().warn({
      kind: "system-run-carry-left",
      message:
        "A run whose row was lost keeps its earlier counts until their lease runs out",
      run: run.kind,
      id: run.id,
      code: failureCode(error),
    });
  }
}

/** A run's counts as a marker keeps them. */
function storedCounts(
  counts: ReadonlyMap<RunWriteVerb, ReadonlyMap<string, number>>
): StoredCounts {
  const stored: StoredCounts = {};
  for (const [verb, byCollection] of counts) {
    stored[verb] = Object.fromEntries(byCollection);
  }
  return stored;
}

/** Add counts a marker kept to `into`. */
function addStoredCounts(
  into: Map<RunWriteVerb, Map<string, number>>,
  stored: StoredCounts | undefined
): void {
  for (const [verb, byCollection] of Object.entries(stored ?? {}) as [
    RunWriteVerb,
    Record<string, number>,
  ][]) {
    const counted = into.get(verb) ?? new Map<string, number>();
    for (const [collection, n] of Object.entries(byCollection)) {
      counted.set(collection, (counted.get(collection) ?? 0) + n);
    }
    into.set(verb, counted);
  }
}

/**
 * The marker a carried run's earlier goes left under its id, read locked on
 * `db`, or `undefined` where there is none (or a value that is not one).
 */
async function setAsideMarker(
  run: OpenRun,
  db: ActivityWriteDb
): Promise<RunMarker | undefined> {
  return keptMarker(run.target, run, db);
}

/**
 * The marker kept under `run`'s id for a run of its kind, read locked on `db`,
 * or `undefined` where there is none.
 *
 * Read plainly first, and locked only once it is known to exist. A locked read
 * of a key that is not there takes a gap lock on MySQL under repeatable read,
 * and two transactions holding the same gap that then insert into it
 * deadlock; the loser's whole transaction is rolled back, the write that
 * ended a job's attempt included. A key absent at the plain read has nothing
 * to fold or renew, and the same run never ends twice at once.
 */
async function keptMarker(
  target: SystemRunTarget,
  run: { kind: SystemRunKind; id: string },
  db: ActivityWriteDb
): Promise<RunMarker | undefined> {
  const meta = metaOf(target);
  const key = MARKER_PREFIX + run.id;
  if (!(await meta.getEntry(key, db)).present) return undefined;
  return markerFor(run, await meta.getEntry(key, db, { lock: true }));
}

/** A stored entry as `run`'s marker, or `undefined` for none or another's. */
function markerFor(
  run: { kind: SystemRunKind; id: string },
  entry: { present: boolean; value?: unknown }
): RunMarker | undefined {
  if (!entry.present) return undefined;
  const marker = markerOf(entry.value);
  return marker?.id === run.id && marker.kind === run.kind ? marker : undefined;
}

/**
 * Keep what this go of a carried run changed and how long it worked, added to
 * its earlier goes', with the lease renewed. A go that changed nothing renews
 * what earlier goes kept, and keeps nothing where they kept nothing.
 *
 * A go that changed something writes its key first, a fresh marker where none
 * is kept (`insertIfAbsent`: `ON CONFLICT DO NOTHING`, or MySQL's no-op
 * update), and only then locks it: the lock is a record lock on a row that
 * exists, never a gap lock on one that does not (see {@link keptMarker}), so
 * two runs setting aside at once never deadlock. Then what it kept is folded
 * with this go's and written back in one statement (`MetaService.upsert`).
 */
async function keepSetAside(run: OpenRun, db: ActivityWriteDb): Promise<void> {
  const meta = metaOf(run.target);
  const key = MARKER_PREFIX + run.id;
  if (!run.changed) {
    const kept = await keptMarker(run.target, run, db);
    if (kept !== undefined) await meta.upsert(key, keptWith(run, kept), db);
    return;
  }
  // An empty marker, so what is read back under the lock is only what
  // earlier goes kept, never this go's own counts twice.
  await meta.insertIfAbsent(
    key,
    { ...keptWith(run, undefined), counts: {}, workedMs: 0 },
    db
  );
  const kept = markerFor(run, await meta.getEntry(key, db, { lock: true }));
  await meta.upsert(key, keptWith(run, kept), db);
}

/**
 * The marker a carried run keeps once this go is added to what earlier goes
 * kept (`earlier`), its lease renewed.
 */
function keptWith(run: OpenRun, earlier: RunMarker | undefined): RunMarker {
  const counts = copyCounts(run.counts);
  addStoredCounts(counts, earlier?.counts);
  return {
    kind: run.kind,
    id: run.id,
    title: run.title,
    actor: run.actor,
    startedAt: earlier?.startedAt ?? run.startedAt.toISOString(),
    leaseUntil: new Date(Date.now() + CARRY_LEASE_MS).toISOString(),
    counts: storedCounts(counts),
    workedMs: (earlier?.workedMs ?? 0) + workedMs(run),
  };
}

/**
 * Fold a carried run's earlier goes into it, and remove their marker, on `db`:
 * the transaction its row is written in.
 */
async function foldSetAside(run: OpenRun, db: ActivityWriteDb): Promise<void> {
  const earlier = await setAsideMarker(run, db);
  if (earlier === undefined) return;
  addStoredCounts(run.counts, earlier.counts);
  run.earlierWorkMs += earlier.workedMs ?? 0;
  const startedAt = new Date(earlier.startedAt);
  if (startedAt.getTime() < run.startedAt.getTime()) run.startedAt = startedAt;
  await metaOf(run.target).delete(MARKER_PREFIX + run.id, db);
}

/** Remove a run's marker on its own, best-effort. */
async function clearMarker(run: OpenRun): Promise<void> {
  const meta = metaOf(run.target);
  await onItsOwn(run.target, () => meta.delete(MARKER_PREFIX + run.id)).catch(
    () => {
      // Left, it is taken for a stopped run at the next start: the row's
      // failure is logged already.
    }
  );
}

/**
 * Run `work` as one run: opened, counted, and finished `finished` or, when it
 * throws, `failed` with the error's code, the error then rethrown.
 */
export async function recordSystemRun<T>(
  spec: SystemRunSpec,
  target: SystemRunTarget,
  work: () => Promise<T>,
  options: {
    marker?: SystemRunMarker;
    record?: SystemRunRecord;
    leaseMs?: number;
    /** The run's facts, read from what `work` returned. */
    factsOf?: (result: T) => SystemRunFacts;
  } = {}
): Promise<T> {
  const run = await openSystemRun(spec, target, options);
  let result: T;
  try {
    result = await runInSystemRun(run, work);
  } catch (error) {
    await finishSystemRun(run, "failed", {
      facts: { failedReason: failureCode(error) },
      ...(options.record === undefined ? {} : { record: options.record }),
    });
    throw error;
  }
  await finishSystemRun(run, "finished", {
    ...(options.factsOf === undefined
      ? {}
      : { facts: options.factsOf(result) }),
    ...(options.record === undefined ? {} : { record: options.record }),
  });
  return result;
}

/**
 * The target a run is written to through `adapter`, where it is the full
 * database adapter (one that holds transactions); `undefined` for a narrower
 * stand-in, whose run then goes unrecorded.
 */
export function systemRunTargetFor(
  adapter: unknown,
  logger?: Logger
): SystemRunTarget | undefined {
  const full =
    adapter !== null &&
    typeof adapter === "object" &&
    "transaction" in adapter &&
    typeof adapter.transaction === "function" &&
    "getCapabilities" in adapter &&
    typeof adapter.getCapabilities === "function" &&
    "getDrizzle" in adapter &&
    typeof adapter.getDrizzle === "function";
  if (!full) return undefined;
  const target = { adapter: adapter as DrizzleAdapter };
  return logger === undefined ? target : { ...target, logger };
}

/** A database upgrade's run, as `nextly migrate` and a start's migrations record it. */
export interface DatabaseUpgradeRun {
  /**
   * For the upgrade to call before its first migration file applies, every
   * refusal of it passed (`MigrateCoreDeps.beforeFirstFile`): the run starts
   * here, keeping its marker, so an upgrade that dies part-way through its
   * files is recorded as stopped at the next start.
   */
  beforeFirstFile(): Promise<void>;
  /**
   * Run the upgrade's deploy work (a plugin's `onMigrate`, the steps over
   * data an earlier release stored) inside its run, so the content that work
   * writes is counted into the upgrade's one row rather than recorded beside
   * it. An upgrade whose files began is that run; one that applied none
   * gets a run for the work, kept without a marker.
   */
  within<T>(work: () => Promise<T>): Promise<T>;
  /**
   * End it, with one row when it changed the database or failed once it
   * could have:
   *
   * - it applied files (the app's, or a plugin's modules), changed Nextly's
   *   own tables, or its deploy work wrote something: `finished`;
   * - it failed once its files had begun, or after the migration run had
   *   returned (`afterRun`: a plugin's `onMigrate`, the data steps, the
   *   work after the files): `failed`, with the error's code.
   *
   * None for an upgrade with nothing to do, or one refused before it changed
   * anything, which says why itself. Only the first call counts, and it never
   * throws: an upgrade is never turned into a failed one by its record.
   */
  finish(ended: {
    /** The files it applied ({@link appliedFilesOf}); absent where a failure leaves that unknown. */
    files?: number;
    coreChanged?: boolean;
    error?: unknown;
    /** Whether the failure came after the migration run had returned. */
    afterRun?: boolean;
  }): Promise<void>;
}

/**
 * The migration files an upgrade applied: the app's and the plugins'
 * modules alike, as `nextly migrate` reports them, so the command's row and
 * a start's agree.
 */
export function appliedFilesOf(result: {
  applied: number;
  pluginModulesApplied?: number;
}): number {
  return result.applied + (result.pluginModulesApplied ?? 0);
}

/**
 * A database upgrade's run through `adapter`, as the site's own work. Writes
 * nothing until its first file is about to apply, so a start that finds the
 * database up to date, or an older build that stands down, writes nothing.
 * Where `adapter` cannot hold the row, the run goes unrecorded.
 */
export function databaseUpgradeRun(
  adapter: unknown,
  logger?: Logger
): DatabaseUpgradeRun {
  const target = systemRunTargetFor(adapter, logger);
  const spec: SystemRunSpec = {
    kind: "database-upgrade",
    title: "Database upgrade",
    actor: { kind: "system" },
  };
  /** The upgrade's run, once its files or its deploy work began one. */
  let begun: Promise<SystemRun> | undefined;
  /** Whether its files began it: such a run is recorded however it ends. */
  let byFiles = false;
  let finished = false;
  return {
    async beforeFirstFile() {
      if (target === undefined || begun !== undefined) return;
      byFiles = true;
      await (begun = openSystemRun(spec, target));
    },
    async within(work) {
      if (target === undefined) return work();
      begun ??= openSystemRun(spec, target, { marker: "none" });
      return runInSystemRun(await begun, work);
    },
    async finish(ended) {
      if (target === undefined || finished) return;
      finished = true;
      try {
        const run = begun === undefined ? undefined : await begun;
        const failed = ended.error !== undefined;
        if (!upgradeRecorded(ended, byFiles, run?.changed === true)) {
          // Nothing to record; a run the deploy work opened just ends.
          if (run !== undefined) {
            await finishSystemRun(run, "finished", { record: "never" });
          }
          return;
        }
        await finishSystemRun(
          run ?? (await openSystemRun(spec, target, { marker: "none" })),
          failed ? "failed" : "finished",
          {
            facts: {
              ...(ended.files === undefined ? {} : { files: ended.files }),
              ...(failed ? { failedReason: failureCode(ended.error) } : {}),
            },
          }
        );
      } catch (error) {
        loggerOf(target).error(
          "A database upgrade's row could not be written.",
          { error: errorText(error) }
        );
      }
    },
  };
}

/**
 * Whether an ending upgrade gets a row: one its files began, however it
 * ended; one that failed after its migration run returned; one that
 * finished having changed the database (files, Nextly's own tables, or what
 * its deploy work wrote). Never one refused before it changed anything.
 */
function upgradeRecorded(
  ended: Parameters<DatabaseUpgradeRun["finish"]>[0],
  byFiles: boolean,
  deployWrote: boolean
): boolean {
  if (byFiles) return true;
  if (ended.error !== undefined) return ended.afterRun === true;
  return (ended.files ?? 0) > 0 || ended.coreChanged === true || deployWrote;
}

/**
 * Record each run whose marker outlived its lease as stopped: its process
 * died before it ended. Each marker is claimed by deleting it as it was read,
 * in the transaction that writes its row, so two starts sweeping at once
 * record a run once, and a run still renewing its lease is left alone.
 *
 * Returns how many runs it recorded. Never throws: a start goes on whatever
 * this finds.
 */
export async function recordStoppedRuns(
  target: SystemRunTarget,
  options: { now?: Date } = {}
): Promise<number> {
  const now = (options.now ?? new Date()).getTime();
  const meta = metaOf(target);
  let markers: { key: string; value: unknown }[];
  try {
    markers = await meta.entriesWithPrefix(MARKER_PREFIX);
  } catch {
    // No `nextly_meta` yet: no run has kept a marker.
    return 0;
  }
  const service = await activityWriterOf(target);
  let recorded = 0;
  for (const { key, value } of markers) {
    const marker = markerOf(value);
    if (marker === undefined) continue;
    if (Date.parse(marker.leaseUntil) > now) continue;
    try {
      // A carried run's owner says whether it is still going: its record
      // waits for it then, and is never written twice.
      if (await settledByOwner(target, key, value, marker, now)) continue;
      const claimed = await runAdapterTransaction(
        target.adapter.transaction.bind(target.adapter),
        async tx => {
          const db = tx.getDrizzle();
          if (!(await meta.deleteIfEquals(key, value, db))) return false;
          await service.logActivityInTx(
            db as ActivityWriteDb,
            runRow(
              { ...marker, startedAt: new Date(marker.startedAt) },
              "stopped",
              // What a carried run's goes set aside had changed, and how long
              // they worked; nothing for a run that kept a live marker, whose
              // counts died with it.
              {
                ...(marker.workedMs === undefined
                  ? {}
                  : { durationMs: marker.workedMs }),
                ...countFacts(countsOf(marker.counts)),
              }
            )
          );
          return true;
        }
      );
      if (claimed) recorded += 1;
    } catch (error) {
      loggerOf(target).warn("A stopped system run could not be recorded.", {
        run: marker.kind,
        error: errorText(error),
      });
    }
  }
  return recorded;
}

/**
 * Whether the owner of a carried run's expired marker settles it, so no
 * stopped row is written: a job or release still going (waiting for its next
 * attempt or pass, or held) renews the lease, and one that already ended
 * (its row written, or lost and logged, by the end) drops the marker. Only a
 * marker whose owner is gone (deleted, pruned) is left to be recorded as
 * stopped. Each move is a compare-and-set on the marker as read, so a go
 * writing it meanwhile is never overwritten.
 */
async function settledByOwner(
  target: SystemRunTarget,
  key: string,
  value: unknown,
  marker: RunMarker,
  now: number
): Promise<boolean> {
  if (marker.kind !== "job" && marker.kind !== "scheduled-run") return false;
  const owner = await ownerStateOf(target, marker.kind, marker.id);
  const meta = metaOf(target);
  if (owner === "live") {
    await meta.compareAndSet(key, value, {
      ...marker,
      leaseUntil: new Date(now + CARRY_LEASE_MS).toISOString(),
    });
    return true;
  }
  if (owner === "ended") {
    await meta.deleteIfEquals(key, value);
    return true;
  }
  return false;
}

/**
 * Whether the job or release a carried run belongs to is still going, has
 * ended, or is gone. Read through the owners' own leaves, which load nothing
 * of their domains.
 */
async function ownerStateOf(
  target: SystemRunTarget,
  kind: "job" | "scheduled-run",
  id: string
): Promise<"live" | "ended" | "gone"> {
  return kind === "job"
    ? jobRunOwnerState(target.adapter, id)
    : releaseRunOwnerState(target.adapter, id);
}

/** Counts a marker kept, as a run holds them. */
function countsOf(
  stored: StoredCounts | undefined
): Map<RunWriteVerb, Map<string, number>> {
  const counts = new Map<RunWriteVerb, Map<string, number>>();
  addStoredCounts(counts, stored);
  return counts;
}

/** A run's actor as a marker holds it. */
const STORED_RUN_ACTOR = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("system"),
    deployment: z
      .union([
        z.object({ pipeline: z.string(), commit: z.string().nullable() }),
        z.object({ machine: z.string() }),
      ])
      .optional(),
  }),
  z.object({ kind: z.literal("person"), userId: z.string() }),
  z.object({ kind: z.literal("automation"), userId: z.string() }),
  z.object({ kind: z.literal("release"), userId: z.string() }),
  z.object({ kind: z.literal("plugin"), plugin: z.string() }),
]);

/** An instant as a marker holds it: ISO 8601 text a date parses. */
const STORED_INSTANT = z
  .string()
  .refine(value => !Number.isNaN(Date.parse(value)));

/**
 * A marker as `nextly_meta` holds it, parsed rather than trusted: the table
 * is shared, and a value written by another version, or by hand, is not a
 * run's.
 */
const STORED_MARKER = z.object({
  kind: z.enum(SYSTEM_RUN_KINDS),
  id: z.string(),
  title: z.string(),
  actor: STORED_RUN_ACTOR,
  startedAt: STORED_INSTANT,
  leaseUntil: STORED_INSTANT,
  counts: z
    .partialRecord(
      z.enum(RUN_WRITE_VERBS),
      z.record(z.string(), z.number().int().nonnegative())
    )
    .optional(),
  workedMs: z.number().nonnegative().optional(),
});

/** A stored marker, or `undefined` for a value that is not one. */
function markerOf(value: unknown): RunMarker | undefined {
  const parsed = STORED_MARKER.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Whether an actor is the site's own work rather than anyone's: the system
 * actor, or `SYSTEM_CONTEXT`'s reserved user id, which a seed or migration
 * passing that context arrives as.
 */
export function isSystemActor(actor?: RequestActor | null): boolean {
  if (!actor) return false;
  return actor.type === "system" || actor.id === SYSTEM_CONTEXT.user?.id;
}

/** The places a system write outside any run has been recorded from, this start. */
const recordedSystemWrites = new Set<string>();

/**
 * The places whose row an open transaction attempt has written, not yet
 * committed: keyed by the attempt (`transactionInFlow`), which dies with it,
 * so an attempt that rolls back, or is discarded for a retry, takes its
 * places with it and holds none. Each place keeps whether its row has since
 * been undone: a savepoint it was written in rolled back, inside an attempt
 * that goes on.
 */
const tentativeSystemWrites = new WeakMap<object, Map<string, () => boolean>>();

/** The row a system write outside any run is recorded with. */
function systemWriteRow(
  callSite: string,
  write: { verb: RunWriteVerb; collection: string }
): LogActivityInput {
  const counts = new Map([[write.verb, new Map([[write.collection, 1]])]]);
  return runRow(
    {
      kind: "system-write",
      id: callSite,
      title: `System writes: ${write.collection}`,
      actor: { kind: "system" },
      startedAt: new Date(),
    },
    "finished",
    countFacts(counts)
  );
}

/**
 * Record a system write made outside any run, through `insert`: the one System
 * row `callSite` gets this start, the first time it writes; nothing after. Its
 * counts are the first write's. A write is never dropped unrecorded, and a loop
 * of them is not a row each.
 *
 * Where the flow is inside a transaction, the place is taken only once that
 * transaction commits. Until then it is held by the attempt alone, so a second
 * write from the place in the same attempt writes no second row, while an
 * attempt that rolls back, or is discarded for a retry, leaves the place free
 * for the next write, as does a savepoint rolled back over the row inside an
 * attempt that goes on. Outside a transaction the row is written on its own,
 * so it stands once written, and the place is taken then; an `insert` that
 * throws takes nothing.
 *
 * Writes from one place that run at once in one attempt (a `Promise.all` of
 * two) each find the place free and each write a row: the check comes before
 * the insert and the hold after it. That errs toward a row too many, never
 * toward a place taken with no row.
 */
export async function recordSystemWriteOnce(
  callSite: string,
  write: { verb: RunWriteVerb; collection: string },
  insert: (row: LogActivityInput) => Promise<void>
): Promise<void> {
  if (recordedSystemWrites.has(callSite)) return;
  const attempt = transactionAttemptInFlow();
  if (attempt === undefined) {
    // Written on its own, so it stands once written (on SQLite, once any
    // other flow's transaction on the one connection has ended, rather than
    // inside it), and only then is the place taken: an insert that throws
    // takes nothing.
    await writtenOnItsOwn(() => insert(systemWriteRow(callSite, write)));
    recordedSystemWrites.add(callSite);
    return;
  }
  const held =
    tentativeSystemWrites.get(attempt.mark) ?? new Map<string, () => boolean>();
  const earlier = held.get(callSite);
  // Held by a row this attempt wrote that still stands.
  if (earlier !== undefined && !earlier()) return;
  await insert(systemWriteRow(callSite, write));
  // Asked again now the row is written, so a savepoint set while the insert
  // waited counts as holding it. Where the attempt can no longer be told, the
  // row reads as undone: the place is then recorded again rather than held.
  const written = transactionAttemptInFlow();
  const rowUndone =
    written?.mark === attempt.mark ? written.writtenHereUndone : () => true;
  held.set(callSite, rowUndone);
  tentativeSystemWrites.set(attempt.mark, held);
  await attempt.afterCommit(() => {
    // Taken only for a row that still stands: one the adapter cannot vouch
    // for leaves the place free, so a later write records it again.
    if (!rowUndone()) recordedSystemWrites.add(callSite);
  });
}

/**
 * Run a system write's row on its own (`onItsOwn`), through the app's
 * adapter; as it is where the container holds none that can.
 */
function writtenOnItsOwn<T>(work: () => Promise<T>): Promise<T> {
  const target = appSystemRunTarget();
  return target !== undefined && takesSessions(target.adapter)
    ? onItsOwn(target, work)
    : work();
}

/** Whether `adapter` can say its dialect and take a session, as `onItsOwn` asks. */
function takesSessions(adapter: unknown): boolean {
  return (
    typeof adapter === "object" &&
    adapter !== null &&
    "getCapabilities" in adapter &&
    typeof adapter.getCapabilities === "function" &&
    "withSession" in adapter &&
    typeof adapter.withSession === "function"
  );
}

/**
 * The transaction attempt the calling flow is inside, as the adapter knows it
 * (`transactionInFlow`): its mark, the same object for every call inside it,
 * and its after-commit holder. `undefined` outside one, or where the adapter
 * records none.
 */
function transactionAttemptInFlow():
  | {
      mark: object;
      /** Whether a write made before this was asked has since been undone; true where that cannot be told. */
      writtenHereUndone: () => boolean;
      afterCommit(effect: () => unknown): Promise<void>;
    }
  | undefined {
  const effects = heldEffects();
  if (effects === undefined) return undefined;
  const inFlow = effects.transactionInFlow?.();
  if (inFlow === undefined) return undefined;
  return {
    mark: inFlow.transaction,
    writtenHereUndone: () => inFlow.madeHereUndone(),
    afterCommit: effect => effects.afterCommit(effect),
  };
}

/**
 * Count a write into `run` once it commits: a write rolled back (a bulk item
 * that failed, a transaction undone) changed nothing the run's row may claim.
 * Outside any transaction it is counted now, as it is where no adapter holds
 * the effect.
 */
export async function countRunWrite(
  run: SystemRun,
  verb: RunWriteVerb,
  collection: string
): Promise<void> {
  const effects = heldEffects();
  if (effects === undefined) {
    run.count(verb, collection);
    return;
  }
  await effects.afterCommit(() => run.count(verb, collection));
}

/** The part of the adapter that holds an effect until its transaction ends. */
interface HeldEffects {
  afterCommit(effect: () => unknown): Promise<void>;
  /** The transaction attempt the flow is inside, by its mark; see the adapter. */
  transactionInFlow?():
    | { transaction: object; madeHereUndone(): boolean }
    | undefined;
}

/** The adapter the host registered, as the holder of effects; `undefined` before one is. */
function heldEffects(): HeldEffects | undefined {
  try {
    const adapter: unknown = container.get("adapter");
    return adapter !== null &&
      typeof adapter === "object" &&
      "afterCommit" in adapter &&
      typeof adapter.afterCommit === "function"
      ? (adapter as HeldEffects)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Forget which places have been recorded, as a new start would.
 *
 * @internal For tests standing in for a restart.
 */
export function forgetRecordedSystemWrites(): void {
  recordedSystemWrites.clear();
}

/**
 * Why a run failed, as a code a row may keep: the error's own `code`, or the
 * code of the driver error it wraps (a query error carries the database's own
 * as its cause), when it is a plain identifier or a five-character SQLSTATE
 * (`42703`); else the wrapped error's `errno`; otherwise the error's class
 * name. Never its message, which can carry a database's or a remote service's
 * text.
 */
export function failureCode(error: unknown): string {
  for (const source of [error, causeOf(error)]) {
    const code =
      source !== null && typeof source === "object"
        ? (source as { code?: unknown }).code
        : undefined;
    if (typeof code === "string" && isPlainCode(code)) return code;
  }
  const cause = causeOf(error);
  const errno =
    cause !== null && typeof cause === "object"
      ? (cause as { errno?: unknown }).errno
      : undefined;
  if (typeof errno === "number" && Number.isInteger(errno)) {
    return String(errno);
  }
  return error instanceof Error ? error.name : "unknown";
}

/** Whether `code` is an identifier-like code or a SQLSTATE, never free text. */
function isPlainCode(code: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(code) || /^[0-9A-Z]{5}$/.test(code)
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

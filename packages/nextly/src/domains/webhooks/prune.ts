/**
 * Webhook domain — retention pruning.
 *
 * Deletes aged rows from `nextly_events` and `nextly_webhook_deliveries` in
 * bounded batches. Never runs inside a content write's transaction: pruning is
 * housekeeping, and failing a user's save because it hiccuped is the wrong
 * trade. (Version retention deliberately takes the opposite position, because a
 * violated version cap is a correctness bug rather than untidiness.)
 *
 * Two safety rules govern which events may go, both forced by the schema:
 *
 * 1. `fanned_out_at IS NULL` means the event still needs fan-out. Deleting one
 *    would discard an event nobody ever delivered.
 * 2. `nextly_webhook_deliveries.event_id` cascades, so deleting an event takes
 *    its delivery rows with it — including any still pending or retrying. An
 *    event is therefore only prunable once every child delivery is terminal.
 *
 * Deletion is two round trips per batch (select ids, then delete by id) because
 * no single statement batches a delete across all three dialects: PostgreSQL has
 * no `DELETE ... LIMIT`, MySQL rejects a subquery against the delete target, and
 * SQLite only supports it when compiled with a non-default flag. Selecting ids
 * first also confines MySQL's locks to specific records rather than gap-locking
 * a range of the index that concurrent inserts need.
 *
 * @module domains/webhooks/prune
 */

import type { WhereCondition } from "@nextlyhq/adapter-drizzle/types";

import { runAdapterTransaction } from "../../shared/lib/run-adapter-transaction";
import type { Logger } from "../../shared/types";

import { NOT_SENT_STATUS } from "./delivery-policy";
import {
  EVENT_RETENTION_CLASSES,
  windowForClass,
  type EventRetentionClass,
  type ResolvedWebhookRetentionConfig,
} from "./retention-config";

const EVENTS_TABLE = "nextly_events";
const DELIVERIES_TABLE = "nextly_webhook_deliveries";

/** The two tables a pass deletes rows from, for a caller that names or counts them. */
export const PRUNED_TABLES = Object.freeze({
  events: EVENTS_TABLE,
  deliveries: DELIVERIES_TABLE,
} as const);

/** A table a pass deletes rows from. */
export type PrunedTable = (typeof PRUNED_TABLES)[keyof typeof PRUNED_TABLES];
const WEBHOOKS_TABLE = "nextly_webhooks";

/**
 * Delivery states that still represent work the drain may pick up, or work
 * kept unsent while the site is held: neither may be pruned with its event.
 */
const LIVE_DELIVERY_STATUSES = [
  "pending",
  "processing",
  "retrying",
  "held",
] as const;

/**
 * Delivery states that are finished and therefore prunable: a delivery the
 * site's environment kept from being sent is as finished as a failed one.
 */
const TERMINAL_DELIVERY_STATUSES = [
  "delivered",
  "failed",
  NOT_SENT_STATUS,
] as const;

/** The subset of the adapter this module needs, so tests can supply a double. */
/** The statements a pass issues: reads and deletes, on the pool or inside a transaction. */
export interface PruneStatements {
  select<T = unknown>(
    table: string,
    options?: {
      where?: { and: WhereCondition[] };
      orderBy?: { column: string; direction: "asc" | "desc" }[];
      limit?: number;
      offset?: number;
      columns?: string[];
    }
  ): Promise<T[]>;
  delete(table: string, where: { and: WhereCondition[] }): Promise<number>;
}

/** The adapter a pass runs on: its statements, and a transaction to group them in. */
export interface PruneAdapter extends PruneStatements {
  /**
   * Runs `work` in one transaction, handed the statements that run inside it: an event batch's
   * delete takes its deliveries and its events together.
   */
  transaction<T>(work: (tx: PruneStatements) => Promise<T>): Promise<T>;
}

export interface PruneDeps {
  adapter: PruneAdapter;
  /** Injectable so tests can pin the cutoff instead of sleeping. */
  now?: () => Date;
  /**
   * Stop between batches once this passes.
   *
   * A budget bounds the WORK a pass does; this bounds the TIME it takes, and
   * only the second is what a serverless invocation is killed for. It also
   * keeps a sweep here from consuming the whole wall-clock allowance and
   * leaving none for the passes that run after it.
   */
  deadline?: Date;
  logger?: Logger;
}

export interface PruneOptions {
  /** Count what would be deleted without deleting it. */
  dryRun?: boolean;
  /**
   * Told of each batch a real pass deletes, once its delete has returned: the table and how many
   * rows left it. Each batch commits on its own, so a pass that throws part-way has kept every
   * batch before the throw; a caller recording what the pass changed counts them here, where the
   * result it never gets would lose them. Not called in a dry run.
   */
  onDeleted?: (table: PrunedTable, rows: number) => void;
}

export interface PruneResult {
  /** Events removed, per retention class. */
  events: Record<EventRetentionClass, number>;
  /**
   * Terminal delivery rows removed: ahead of their event, on their own window, and with an event
   * the pass removed, which the delivery's foreign key cascades to.
   */
  deliveries: number;
  /** Batches issued, across both tables. */
  batches: number;
  /** True when a bound stopped the pass before it ran out of rows. */
  truncated: boolean;
}

function emptyResult(): PruneResult {
  return {
    events: { webhook: 0, audit: 0 },
    deliveries: 0,
    batches: 0,
    truncated: false,
  };
}

/** A cutoff instant, or null when this class is kept forever. */
function cutoffFor(now: Date, maxAgeMs: number | false): Date | null {
  return maxAgeMs === false ? null : new Date(now.getTime() - maxAgeMs);
}

/**
 * The instants a pass at `now` removes rows older than, per kind of row it
 * removes: terminal deliveries, and events of each retention class. Null where
 * that kind is kept forever. What a pass's record names, beside its counts.
 */
export interface PruneCutoffs {
  deliveries: Date | null;
  webhookEvents: Date | null;
  auditEvents: Date | null;
}

/** The cut-offs of a pass at `now` under `policy` (`PruneCutoffs`). */
export function pruneCutoffs(
  now: Date,
  policy: ResolvedWebhookRetentionConfig
): PruneCutoffs {
  return {
    deliveries: cutoffFor(now, policy.deliveriesMaxAgeMs),
    webhookEvents: cutoffFor(now, windowForClass(policy, "webhook")),
    auditEvents: cutoffFor(now, windowForClass(policy, "audit")),
  };
}

/**
 * Whether any endpoint could ever receive an event.
 *
 * With no enabled endpoint there is nothing to fan out to, so `fanned_out_at`
 * stays NULL forever — the drain only runs where webhooks are configured. That
 * is the majority install, and requiring a completed fan-out there would make
 * retention delete nothing at all, leaving the ledger unbounded for exactly the
 * population the policy exists for.
 *
 * An endpoint added later does not get a backlog of historical events, which is
 * the intended contract: webhooks deliver what happens after you subscribe, not
 * what happened before.
 */
async function deliveryIsPossible(adapter: PruneAdapter): Promise<boolean> {
  const rows = await adapter.select<{ id: string }>(WEBHOOKS_TABLE, {
    where: { and: [{ column: "enabled", op: "=", value: true }] },
    limit: 1,
    columns: ["id"],
  });
  return rows.length > 0;
}

/**
 * Of the given event ids, those whose deliveries must outlive them.
 *
 * Two reasons a delivery holds its event back. It may still be live, in which
 * case removing the event would cascade away work the drain has not finished.
 * Or it may be terminal but younger than the delivery window: the attempt log is
 * the only record of how a webhook was behaving, and a delayed drain routinely
 * produces a fresh terminal delivery on an event that is already past its own
 * window — deleting the event then would cascade an attempt log that is seconds
 * old and silently defeat the configured delivery retention.
 *
 * Expressed as two queries rather than one disjunction because the narrow
 * adapter surface this module declares takes conjunctions only, and widening it
 * to carry an `or` for a single call site buys nothing. The `(event_id)` index
 * serves both.
 */
async function eventIdsWithRetainedDeliveries(
  adapter: PruneAdapter,
  eventIds: string[],
  deliveryCutoff: Date | null
): Promise<Set<string>> {
  if (eventIds.length === 0) return new Set();

  const live = await adapter.select<{ eventId: string }>(DELIVERIES_TABLE, {
    where: {
      and: [
        { column: "eventId", op: "IN", value: eventIds },
        { column: "status", op: "IN", value: [...LIVE_DELIVERY_STATUSES] },
      ],
    },
    columns: ["event_id"],
  });
  const retained = new Set(live.map(r => r.eventId));

  // With deliveries kept forever there is no cutoff to compare against, so any
  // delivery at all pins its event.
  const young = await adapter.select<{ eventId: string }>(DELIVERIES_TABLE, {
    where: {
      and: [
        { column: "eventId", op: "IN", value: eventIds },
        ...(deliveryCutoff
          ? ([
              { column: "updatedAt", op: ">=", value: deliveryCutoff },
            ] as const)
          : []),
      ],
    },
    columns: ["event_id"],
  });
  for (const row of young) retained.add(row.eventId);

  return retained;
}

/**
 * In a dry run, the delivery rows the events `eventIds` hold that this pass has not already counted
 * (`counted`, the rows its delivery prune counted and left in place): the rows a real pass removes
 * with those events (`deleteEventBatch`). Only aged terminal rows remain on such an event, a live or
 * young one having held it back, so these are rows retention removes anyway: those of an endpoint
 * whose resend window is held, and those the delivery prune's budget did not reach. Counted by
 * their ids, as this module counts the rows a dry run would remove; the `(event_id)` index serves
 * the read.
 */
async function deliveriesGoingWith(
  adapter: PruneAdapter,
  eventIds: string[],
  counted: ReadonlySet<string>
): Promise<number> {
  if (eventIds.length === 0) return 0;
  const rows = await adapter.select<{ id: string }>(DELIVERIES_TABLE, {
    where: { and: [{ column: "eventId", op: "IN", value: eventIds }] },
    columns: ["id"],
  });
  return rows.filter(row => !counted.has(String(row.id))).length;
}

/**
 * Deletes the events `eventIds` and the delivery rows they hold, in one transaction, answering how
 * many of each this call removed. The deliveries go by their event first, so the count is of the
 * rows this statement removed: a pass running beside this one that reaches the same rows waits on
 * them and removes none, and a failure keeps both, so no event is left without the deliveries it
 * held (which a held resend window would read as missed). The events' delete then finds no
 * delivery left for the foreign key's cascade.
 */
function deleteEventBatch(
  adapter: PruneAdapter,
  eventIds: string[]
): Promise<{ events: number; deliveries: number }> {
  return runAdapterTransaction(
    run => adapter.transaction(tx => run(tx)),
    async (tx: PruneStatements) => {
      const deliveries = await tx.delete(DELIVERIES_TABLE, {
        and: [{ column: "eventId", op: "IN", value: eventIds }],
      });
      const events = await tx.delete(EVENTS_TABLE, {
        and: [{ column: "id", op: "IN", value: eventIds }],
      });
      return { events, deliveries };
    }
  );
}

/**
 * Prune one class of event. Returns the number deleted, and the delivery rows that went with
 * them.
 *
 * Each batch selects candidate ids oldest-first, drops the ones still holding
 * live deliveries, and deletes the remainder by id. A batch that yields fewer
 * candidates than the batch size means the table is exhausted for this class.
 */
async function pruneEventClass(
  deps: PruneDeps,
  policy: ResolvedWebhookRetentionConfig,
  eventClass: EventRetentionClass,
  cutoff: Date,
  budget: { batchesLeft: number },
  options: PruneOptions,
  requireFanOut: boolean,
  deliveryCutoff: Date | null,
  counted: ReadonlySet<string>
): Promise<{ deleted: number; cascaded: number; exhausted: boolean }> {
  let deleted = 0;
  // The delivery rows the deleted events took with them, or would.
  let cascaded = 0;
  // Rows this pass has looked at and will not delete: those held by a live
  // delivery, and in a dry run every row it merely counted. Deleted rows leave
  // the table, so the skipped ones collect at the front of the next read and
  // the cursor steps over them. Without it a batch-sized wall of stuck
  // deliveries would hide every younger eligible row behind it forever, and a
  // dry run would keep recounting its first batch.
  let skipped = 0;

  const clock = deps.now ?? (() => new Date());
  while (budget.batchesLeft > 0) {
    if (deps.deadline && clock() >= deps.deadline) {
      return { deleted, cascaded, exhausted: false };
    }

    const candidates = await deps.adapter.select<{ id: string }>(EVENTS_TABLE, {
      where: {
        and: [
          { column: "retentionClass", op: "=", value: eventClass },
          ...(requireFanOut
            ? ([{ column: "fannedOutAt", op: "IS NOT NULL" }] as const)
            : []),
          { column: "createdAt", op: "<", value: cutoff },
        ],
      },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: policy.batchSize,
      offset: skipped,
      columns: ["id"],
    });

    // The steady state is "nothing to prune"; that costs one index probe and
    // takes no write lock.
    if (candidates.length === 0) return { deleted, cascaded, exhausted: true };

    const ids = candidates.map(c => c.id);
    const blocked = await eventIdsWithRetainedDeliveries(
      deps.adapter,
      ids,
      deliveryCutoff
    );
    const deletable = ids.filter(id => !blocked.has(id));

    budget.batchesLeft -= 1;

    if (options.dryRun) {
      deleted += deletable.length;
      cascaded += await deliveriesGoingWith(deps.adapter, deletable, counted);
      skipped += candidates.length;
    } else {
      if (deletable.length > 0) {
        const removed = await deleteEventBatch(deps.adapter, deletable);
        deleted += removed.events;
        cascaded += removed.deliveries;
        options.onDeleted?.(EVENTS_TABLE, removed.events);
        if (removed.deliveries > 0) {
          options.onDeleted?.(DELIVERIES_TABLE, removed.deliveries);
        }
      }
      skipped += blocked.size;
    }

    // A short read means no more rows match; a full one may have more behind it.
    if (candidates.length < policy.batchSize) {
      return { deleted, cascaded, exhausted: true };
    }
  }

  return { deleted, cascaded, exhausted: false };
}

/**
 * The endpoints whose delivery rows are kept whatever their age: those the
 * site switched off whose window is still held (still off, or turned back on
 * with the resend offer unanswered). Their missed events are the window's
 * events with no delivery, so a delivered row pruned from inside the window
 * would read as missed and be sent twice. The window is bounded by the
 * events' own retention, which removes the rows with their events.
 *
 * Read a page of the pass's batch size at a time. Few endpoints hold a window
 * at once, and the delivery prune leaves their rows out of its own query, so
 * held rows never take up its batches.
 */
async function endpointsHoldingWindows(
  adapter: PruneAdapter,
  pageSize: number
): Promise<string[]> {
  const held: string[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const rows = await adapter.select<{ id: string }>(WEBHOOKS_TABLE, {
      where: { and: [{ column: "switchedOffAt", op: "IS NOT NULL" }] },
      orderBy: [{ column: "id", direction: "asc" }],
      columns: ["id"],
      limit: pageSize,
      offset,
    });
    held.push(...rows.map(row => String(row.id)));
    if (rows.length < pageSize) return held;
  }
}

/**
 * One page of the terminal delivery rows aged past `cutoff`, oldest first, past the `skipped` a
 * dry run has counted and left in place, leaving out the rows of the endpoints in `held`.
 */
function agedDeliveries(
  adapter: PruneAdapter,
  cutoff: Date,
  held: string[],
  page: { limit: number; offset: number }
): Promise<{ id: string }[]> {
  return adapter.select<{ id: string }>(DELIVERIES_TABLE, {
    where: {
      and: [
        {
          column: "status",
          op: "IN",
          value: [...TERMINAL_DELIVERY_STATUSES],
        },
        // Aged from the terminal transition, which `finalizeDelivery` stamps on `updated_at`,
        // not from creation. A delivery that retried for days before succeeding would otherwise
        // be deleted the moment it finished, losing the attempt log exactly when it became worth
        // reading.
        { column: "updatedAt", op: "<", value: cutoff },
        ...(held.length === 0
          ? []
          : [{ column: "webhookId", op: "NOT IN" as const, value: held }]),
      ],
    },
    orderBy: [{ column: "updatedAt", direction: "asc" }],
    limit: page.limit,
    offset: page.offset,
    columns: ["id"],
  });
}

/**
 * Deletes, or in a dry run counts, the delivery rows `ids`, answering how many. A dry run adds
 * them to `counted`, since they stay in place, so an event's cascade later in the pass doesn't
 * count them twice; a real pass tells its caller of the batch.
 */
async function removeDeliveries(
  adapter: PruneAdapter,
  ids: string[],
  options: PruneOptions,
  counted: Set<string>
): Promise<number> {
  if (options.dryRun) {
    for (const id of ids) counted.add(String(id));
    return ids.length;
  }
  const rows = await adapter.delete(DELIVERIES_TABLE, {
    and: [{ column: "id", op: "IN", value: ids }],
  });
  options.onDeleted?.(DELIVERIES_TABLE, rows);
  return rows;
}

/** Prune terminal delivery rows that have aged out ahead of their event. */
async function pruneDeliveries(
  deps: PruneDeps,
  policy: ResolvedWebhookRetentionConfig,
  cutoff: Date,
  budget: { batchesLeft: number },
  options: PruneOptions,
  counted: Set<string>
): Promise<{ deleted: number; exhausted: boolean }> {
  let deleted = 0;
  // Only meaningful in a dry run, where nothing leaves the table; a real pass
  // deletes every row it reads here, so the next read starts fresh.
  let skipped = 0;
  // Left out by the query itself, so they never take up a batch.
  const held = await endpointsHoldingWindows(deps.adapter, policy.batchSize);
  const clock = deps.now ?? (() => new Date());

  while (budget.batchesLeft > 0) {
    if (deps.deadline && clock() >= deps.deadline) {
      return { deleted, exhausted: false };
    }

    const candidates = await agedDeliveries(deps.adapter, cutoff, held, {
      limit: policy.batchSize,
      offset: skipped,
    });
    if (candidates.length === 0) return { deleted, exhausted: true };

    budget.batchesLeft -= 1;
    const ids = candidates.map(c => c.id);
    deleted += await removeDeliveries(deps.adapter, ids, options, counted);
    if (options.dryRun) skipped += ids.length;

    if (candidates.length < policy.batchSize) {
      return { deleted, exhausted: true };
    }
  }

  return { deleted, exhausted: false };
}

/**
 * Run one retention pass.
 *
 * Deliveries are pruned first and on their own, shorter window: they grow as
 * events x matching endpoints and carry the per-attempt log, so they are the
 * larger share of the volume. Only terminal rows are eligible, which makes the
 * prune set disjoint from the set the drain claims — the two cannot contend for
 * the same rows by construction rather than by locking.
 */
export async function pruneWebhookData(
  deps: PruneDeps,
  policy: ResolvedWebhookRetentionConfig,
  options: PruneOptions = {}
): Promise<PruneResult> {
  const now = (deps.now ?? (() => new Date()))();
  const result = emptyResult();
  const budget = { batchesLeft: policy.maxBatchesPerRun };
  // The delivery rows a dry run has counted and left in place; a real pass removes what it counts.
  const counted = new Set<string>();

  const deliveryCutoff = cutoffFor(now, policy.deliveriesMaxAgeMs);
  if (deliveryCutoff) {
    const outcome = await pruneDeliveries(
      deps,
      policy,
      deliveryCutoff,
      budget,
      options,
      counted
    );
    result.deliveries = outcome.deleted;
    if (!outcome.exhausted) result.truncated = true;
  }

  // Resolved once per pass rather than per class: an install either has an
  // endpoint or it does not, and this decides whether an un-fanned-out event is
  // safe to remove. Skipped entirely when every class is kept forever, so a
  // policy that prunes nothing costs no queries at all.
  const anyClassPrunable = EVENT_RETENTION_CLASSES.some(
    c => windowForClass(policy, c) !== false
  );
  const requireFanOut = anyClassPrunable
    ? await deliveryIsPossible(deps.adapter)
    : false;

  for (const eventClass of EVENT_RETENTION_CLASSES) {
    const cutoff = cutoffFor(now, windowForClass(policy, eventClass));
    if (!cutoff) continue;
    // A delivery can only hold its event back within the event's own window.
    // Otherwise a long delivery window would silently override a short event
    // one — with events kept an hour and deliveries a week, any event that was
    // ever delivered would live the full week. The later of the two cutoffs is
    // the shorter effective window, and a null delivery cutoff means keep
    // forever, which the config already documents as winning over the cascade.
    const pinCutoff =
      deliveryCutoff === null
        ? null
        : new Date(Math.max(deliveryCutoff.getTime(), cutoff.getTime()));

    const outcome = await pruneEventClass(
      deps,
      policy,
      eventClass,
      cutoff,
      budget,
      options,
      requireFanOut,
      pinCutoff,
      counted
    );
    result.events[eventClass] = outcome.deleted;
    result.deliveries += outcome.cascaded;
    if (!outcome.exhausted) result.truncated = true;
  }

  result.batches = policy.maxBatchesPerRun - budget.batchesLeft;

  if (result.batches > 0) {
    deps.logger?.debug?.("webhook retention pass complete", {
      events: result.events,
      deliveries: result.deliveries,
      batches: result.batches,
      truncated: result.truncated,
      dryRun: options.dryRun === true,
    });
  }

  return result;
}

/**
 * Run a pass without letting a failure reach the caller.
 *
 * Used by the seams that hang off a user write. Retention must never turn a
 * successful content save into a failed request, so a prune error is logged and
 * swallowed; the next pass will retry the same rows.
 */
export async function pruneWebhookDataSafely(
  deps: PruneDeps,
  policy: ResolvedWebhookRetentionConfig,
  options: PruneOptions = {}
): Promise<PruneResult> {
  try {
    return await pruneWebhookData(deps, policy, options);
  } catch (error) {
    deps.logger?.warn?.(
      "webhook retention pass failed; rows stay until the next pass",
      {
        error: error instanceof Error ? error.message : String(error),
      }
    );
    return emptyResult();
  }
}

/**
 * What a data run's end does with what its writes held back.
 *
 * A run ends once: done, after its last step, or cancelled, keeping what its
 * steps wrote. Either way {@link endHeldRun} is called in the transaction
 * that marks the end, so the end and what it hands on commit together or not
 * at all, and a step still writing can never race it. It hands on:
 *
 * - one `data.imported` webhook event, recorded in the outbox like every
 *   other event, with the run's id and kind, how it ended, and how many
 *   documents it created and wrote over in each collection and Single, in
 *   place of the per-entry events its writes did not send;
 * - one job (`HELD_RELEASE_JOB`), which expires every cached read the run's
 *   writes made stale, in one flush, then announces `data.imported` in
 *   process, so the plugins that keep bookkeeping in hooks rebuild it once.
 *
 * A run that wrote nothing held nothing, and its end hands on nothing.
 *
 * @module domains/data/held-effects/end-held-run
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { DATA_RUNS_TABLE } from "../../../schemas/data-runs/table-name";
import { enqueueInTransaction } from "../../jobs/jobs-repository";
import { buildEnvelope } from "../../webhooks/envelope";
import { recordEvent } from "../../webhooks/record-event";
import {
  endpointsPresent,
  isWebhookAuditEnabled,
  resolveEventRetentionClass,
  shouldRecordEvent,
} from "../../webhooks/recording-activation";
import { isWebhookRecordingEnabled } from "../../webhooks/recording-policy";
import type {
  DataImportedCount,
  DataImportedWebhookEventData,
  WebhookActor,
} from "../../webhooks/types";
import type { RunHeldEffects } from "../runs/run-held-effects";

import { countsAny, heldCounts, type HeldCounts } from "./held-writes";

/** The job a run's end queues to finish what its writes held back. */
export const HELD_RELEASE_JOB = "nextly:held-writes-release";

/** How a run that held its writes' side effects ended. */
export type HeldRunOutcome = DataImportedWebhookEventData["outcome"];

/**
 * What a run's end hands on: the run, how it ended, and everything it wrote,
 * counted. The job's input and the in-process event's payload; the webhook
 * event carries the same, less what opts out of webhooks.
 */
export type DataImported = DataImportedWebhookEventData;

/** The statements a run's end needs of the transaction that marks it. */
type EndTx = Pick<TransactionContext, "select" | "selectOne" | "insert">;

/**
 * Hand on what run `runId` held, in the transaction that marks its end (see
 * the module note). `finished` from the last step's own write; `cancelled`
 * from a cancel, through {@link heldRunEffects}.
 */
export async function endHeldRun(
  tx: EndTx,
  runId: string,
  outcome: HeldRunOutcome
): Promise<void> {
  const counts = await heldCounts(tx, runId);
  if (!countsAny(counts)) return;
  const run = await tx.selectOne<{
    kind: string;
    startedBy: string | null;
    onBehalfOf: string | null;
  }>(DATA_RUNS_TABLE, {
    columns: ["kind", "startedBy", "onBehalfOf"],
    where: { and: [{ column: "id", op: "=", value: runId }] },
  });
  const imported: DataImported = {
    runId,
    // A run's row is there while its end is written; read as unknown rather
    // than refused, so a run whose row was removed still ends.
    kind: run?.kind ?? "unknown",
    outcome,
    ...counts,
  };
  await recordDataImportedEvent(tx, imported, actorOf(run));
  await enqueueInTransaction(tx, {
    slug: HELD_RELEASE_JOB,
    input: { ...imported },
    runAt: null,
    // The job acts as nobody: it expires caches and announces the run, and
    // what the run was allowed to write was decided before it started.
    runAsUserId: null,
    now: new Date(),
  });
}

/**
 * The cancel side of a run's end, for the runs to call when a person stops a
 * run: what its steps wrote stays, so what they held is handed on, counted as
 * far as it got.
 */
export const heldRunEffects: RunHeldEffects = {
  endEarly: (runId, tx) => endHeldRun(tx, runId, "cancelled"),
};

/**
 * Who the event names: the person the run ran for, or who started it, as a
 * user; the system for a run neither names.
 */
function actorOf(
  run: { startedBy: string | null; onBehalfOf: string | null } | null
): WebhookActor {
  const person = run?.onBehalfOf ?? run?.startedBy ?? null;
  return person === null ? { type: "system" } : { type: "user", id: person };
}

/**
 * Record the run's one webhook event, through the outbox's own gate, as a
 * release's event is: nothing on an install with no endpoint and no audit
 * trail. A collection or Single that opts out of webhooks is left out of the
 * counts, as its entries' own events would have been; a run that wrote only
 * those records nothing.
 */
async function recordDataImportedEvent(
  tx: EndTx,
  imported: DataImported,
  actor: WebhookActor
): Promise<void> {
  const auditEnabled = isWebhookAuditEnabled();
  const hasEndpoints = endpointsPresent();
  if (
    !shouldRecordEvent({ collectionAllows: true, auditEnabled, hasEndpoints })
  ) {
    return;
  }
  const counts: HeldCounts = {
    collections: recorded("collection", imported.collections),
    singles: recorded("single", imported.singles),
  };
  if (!countsAny(counts)) return;
  const data: DataImportedWebhookEventData = { ...imported, ...counts };
  await recordEvent(tx, {
    envelope: buildEnvelope({
      id: crypto.randomUUID(),
      type: "data.imported",
      timestamp: new Date(),
      resource: { kind: "run", id: imported.runId },
      data: { ...data },
      previous: null,
      actor,
    }),
    retentionClass: resolveEventRetentionClass({ auditEnabled, hasEndpoints }),
  });
}

/** The counts of the slugs whose writes webhooks record. */
function recorded(
  scope: "collection" | "single",
  counts: Record<string, DataImportedCount>
): Record<string, DataImportedCount> {
  return Object.fromEntries(
    Object.entries(counts).filter(([slug]) =>
      isWebhookRecordingEnabled(scope, slug)
    )
  );
}

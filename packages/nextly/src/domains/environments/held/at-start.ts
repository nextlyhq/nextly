/**
 * What a site does about held work when it starts.
 *
 * A held site on a copy of a database holds every email and webhook delivery
 * already waiting in it, so none of them goes out and each is counted as
 * waiting from the first page a person opens. On the stamped database itself
 * nothing is touched: those rows are the stamped site's (`gate`).
 *
 * A site that is not held, on a database a held copy marked (`copy-mark`),
 * first holds what that copy left waiting, its events not yet fanned out
 * among it, and only then removes the mark. The gate does this while it
 * decides its answer (`settleHeldCopy`), so no sender, which asks the gate
 * before it sends, can send that work first. Nothing held is ever released
 * here: only a person's choice does that.
 *
 * Events not yet fanned out are fanned out by a drain that holds the
 * deliveries it makes. Running either again holds only what is still
 * waiting, so a restart changes nothing.
 *
 * @module domains/environments/held/at-start
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../../di/container";
import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors";
import type { Logger } from "../../../shared/types";
import { holdWaitingQueuedEmails } from "../../email/queued-send";
import {
  holdWaitingDeliveries,
  type DeliverDatabase,
} from "../../webhooks/deliver";
import type { WebhookDrainDatabase } from "../../webhooks/drain-runner";
import type { WebhookEndpointRegistry } from "../../webhooks/endpoint-registry";

import {
  clearHeldCopyMark,
  readHeldCopyMark,
  type HeldCopyMeta,
} from "./copy-mark";
import type { HeldGate, HeldMode } from "./gate";

/**
 * The most held drain passes one go makes; each fans out up to the drain's
 * own bound, so a copy's whole outbox is reached in all but the largest.
 */
const FAN_OUT_PASSES = 20;

/** Held on a copy: the answer a drain holding a marked database's work is given. */
const HOLDING_COPY: HeldMode = Object.freeze({
  held: true,
  holdsWaiting: true,
  knownCopy: true,
});

/** A gate that answers held on a copy, for a drain that must hold. */
const HOLDING: HeldGate = Object.freeze({
  now: () => Promise.resolve(HOLDING_COPY),
  known: () => HOLDING_COPY,
});

/** The database work holding reads and writes. */
export interface HeldWork {
  adapter: DrizzleAdapter;
  /** The site's meta store, where a held copy's mark is kept. */
  meta: HeldCopyMeta;
  /** The same database, as the webhook drain writes its deliveries. */
  deliveries: Pick<DeliverDatabase, "update">;
  /**
   * One pass of the site's webhook drain, asking `gate` whether to hold: on
   * a held copy it fans events out and holds what it makes, sending nothing.
   * How many events it fanned out.
   */
  drainHeld: (gate: HeldGate) => Promise<number>;
  /** Whether any event is still waiting to be fanned out. */
  eventsLeft: () => Promise<boolean>;
  logger: Pick<Logger, "warn">;
  now: Date;
}

/** The running site's own database work, from its services. */
export function siteHeldWork(): HeldWork {
  const adapter = getService("adapter");
  return {
    adapter,
    meta: getService("metaService"),
    // The same adapter, as the webhook drain reads it.
    deliveries: container.get<DeliverDatabase>("adapter"),
    drainHeld: async gate => {
      const { runWebhookDrain } = await import("../../webhooks/drain-runner");
      const result = await runWebhookDrain(
        container.get<WebhookDrainDatabase>("adapter"),
        container.get<WebhookEndpointRegistry>("webhookEndpointRegistry"),
        { held: gate }
      );
      return result.eventsProcessed;
    },
    eventsLeft: async () =>
      (
        await adapter.select<{ id: unknown }>("nextly_events", {
          columns: ["id"],
          where: {
            and: [{ column: "fannedOutAt", op: "IS NULL", value: null }],
          },
          limit: 1,
        })
      ).length > 0,
    logger: getService("logger"),
    now: new Date(),
  };
}

/**
 * Hold what is waiting in the database where the site is held on a copy of
 * it, and say so in the log. Asks the gate first, which on a site that is not
 * held settles a marked database before it answers.
 *
 * @experimental
 */
export async function holdWaitingAtStart(
  gate: HeldGate,
  work: HeldWork
): Promise<void> {
  const mode = await gate.now();
  if (!mode.held || !mode.holdsWaiting) return;
  const emails = await holdWaiting(work, gate);
  if (emails > 0) {
    work.logger.warn(
      `The site is held: ${emails} queued email${emails === 1 ? "" : "s"} copied with the database will not be sent.`
    );
  }
}

/**
 * On a site that is not held, hold what a held copy left waiting in the
 * database it marked, then remove the mark. Done only once no event is left
 * to fan out, checked in the database: a pass that fanned out nothing may
 * have failed on the ones left. Until then the mark stays and this throws,
 * so the gate's answer fails and nothing is sent; the next ask goes on.
 *
 * @throws {NextlyError} `INTERNAL_ERROR` while events are still left to hold.
 * @experimental
 */
export async function settleHeldCopy(work: HeldWork): Promise<void> {
  const mark = await readHeldCopyMark(work.meta);
  if (mark === null) return;
  await holdWaiting(work, HOLDING);
  if (await work.eventsLeft()) {
    throw NextlyError.internal({
      logContext: {
        reason:
          "events a held copy left are not all fanned out and held yet; nothing is sent until they are",
        heldSince: mark.since,
      },
    });
  }
  await clearHeldCopyMark(work.meta, mark);
  work.logger.warn(
    `The database was run held on a copy since ${mark.since}: what that site left waiting stays held, and is not sent.`
  );
}

/**
 * Hold every email and delivery waiting, then fan out the events not yet
 * fanned out through a drain asking `gate`, which holds what it makes, until
 * a pass fans out none or the passes run out. How many emails it held.
 */
async function holdWaiting(work: HeldWork, gate: HeldGate): Promise<number> {
  const held = await holdWaitingQueuedEmails(work.adapter, work.now);
  await holdWaitingDeliveries(work.deliveries, work.now);
  for (let pass = 0; pass < FAN_OUT_PASSES; pass++) {
    if ((await work.drainHeld(gate)) === 0) break;
  }
  return held;
}

/**
 * What a site does at start about held work.
 *
 * A held site on a copy of a database holds every email and webhook delivery
 * already waiting in it, so none of them goes out and each is counted as
 * waiting from the first page a person opens. On the stamped database itself
 * nothing is touched: those rows are the stamped site's (`gate`).
 *
 * A site that is not held holds nothing, unless its database carries the mark
 * a held copy leaves (`copy-mark`): then what that copy left waiting, its
 * events not yet fanned out among it, is held before any drain could send
 * it, and the mark is removed. Nothing held is ever released here: only a
 * person's choice does that.
 *
 * Events not yet fanned out are fanned out by a drain that holds the
 * deliveries it makes. Run once per start, after the environment is decided.
 * Running it again holds only what is still waiting, so a restart changes
 * nothing.
 *
 * @module domains/environments/held/at-start
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { Logger } from "../../../shared/types";
import { holdWaitingQueuedEmails } from "../../email/queued-send";
import {
  holdWaitingDeliveries,
  type DeliverDatabase,
} from "../../webhooks/deliver";

import {
  clearHeldCopyMark,
  markHeldCopy,
  readHeldCopyMark,
  type HeldCopyMeta,
} from "./copy-mark";
import type { HeldGate, HeldMode } from "./gate";

/**
 * The most held drain passes a start makes; each fans out up to the drain's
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

/** What holding at start reads and writes. */
export interface HoldAtStartDeps {
  gate: HeldGate;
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
  logger: Pick<Logger, "warn">;
  now: Date;
}

/**
 * Hold what is waiting in the database where the site is held on a copy of
 * it, or where a held copy marked it, and say so in the log.
 *
 * @experimental
 */
export async function holdWaitingAtStart(deps: HoldAtStartDeps): Promise<void> {
  const mode = await deps.gate.now();
  if (mode.held) {
    if (!mode.holdsWaiting) return;
    // Marked before anything is held, so a start that stops partway still
    // leaves the mark for the next one.
    if (mode.knownCopy) await markHeldCopy(deps.meta, deps.now);
    const emails = await holdEverythingWaiting(deps, deps.gate);
    if (emails.held > 0) {
      deps.logger.warn(
        `The site is held: ${emails.held} queued email${emails.held === 1 ? "" : "s"} copied with the database will not be sent.`
      );
    }
    return;
  }
  const mark = await readHeldCopyMark(deps.meta);
  if (mark === null) return;
  const left = await holdEverythingWaiting(deps, HOLDING);
  // Kept while events remain not fanned out, so the next start goes on.
  if (left.fannedOutAll) await clearHeldCopyMark(deps.meta, mark);
  deps.logger.warn(
    `The database was run held on a copy since ${mark.since}: what that site left waiting stays held, and is not sent.`
  );
}

/**
 * Hold every email and delivery waiting, then fan out the events not yet
 * fanned out through a drain asking `gate`, which holds what it makes. How
 * many emails it held, and whether the passes fanned out every event.
 */
async function holdEverythingWaiting(
  deps: HoldAtStartDeps,
  gate: HeldGate
): Promise<{ held: number; fannedOutAll: boolean }> {
  const held = await holdWaitingQueuedEmails(deps.adapter, deps.now);
  await holdWaitingDeliveries(deps.deliveries, deps.now);
  // Events not yet fanned out are work waiting too: fanned out now, their
  // deliveries are made held, so none is left to be sent if the site stops
  // being held before a drain runs. Passes until one fans out nothing, a
  // bounded number of them.
  for (let pass = 0; pass < FAN_OUT_PASSES; pass++) {
    if ((await deps.drainHeld(gate)) === 0) return { held, fannedOutAll: true };
  }
  return { held, fannedOutAll: false };
}

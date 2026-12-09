/**
 * What a held site does at start: on a copy of a database, every email and
 * webhook delivery already waiting in it is held, so none of them goes out
 * and each is counted as waiting from the first page a person opens. On the
 * stamped database itself nothing is touched: those rows are the stamped
 * site's (`gate`). A site that is not held does nothing here, and nothing
 * held is released: only a person's choice does that.
 *
 * Its events not yet fanned out are fanned out by the held drain, which holds
 * the deliveries it makes. Run once per start, after the environment is
 * decided. Running it again holds only what is still waiting, so a restart
 * changes nothing.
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

import type { HeldGate } from "./gate";

/**
 * The most held drain passes a start makes; each fans out up to the drain's
 * own bound, so a copy's whole outbox is reached in all but the largest.
 */
const FAN_OUT_PASSES = 20;

/**
 * Hold what is waiting in the database where the site is held on a copy of
 * it, and say so in the log.
 *
 * @experimental
 */
export async function holdWaitingAtStart(deps: {
  gate: HeldGate;
  adapter: DrizzleAdapter;
  /** The same database, as the webhook drain writes its deliveries. */
  deliveries: Pick<DeliverDatabase, "update">;
  /**
   * One pass of the site's webhook drain, which on a held copy fans events
   * out and holds what it makes, sending nothing; how many events it fanned
   * out.
   */
  drainHeld: () => Promise<number>;
  logger: Pick<Logger, "warn">;
  now: Date;
}): Promise<void> {
  const mode = await deps.gate.now();
  if (!mode.held || !mode.holdsWaiting) return;
  const emails = await holdWaitingQueuedEmails(deps.adapter, deps.now);
  await holdWaitingDeliveries(deps.deliveries, deps.now);
  // Events the copy brought with it not yet fanned out are work waiting too:
  // fanned out now, by the held drain, their deliveries are made held, so
  // none is left to be sent if the site stops being held before a drain
  // runs. Passes until one fans out nothing, a bounded number of them.
  for (let pass = 0; pass < FAN_OUT_PASSES; pass++) {
    if ((await deps.drainHeld()) === 0) break;
  }
  if (emails > 0) {
    deps.logger.warn(
      `The site is held: ${emails} queued email${emails === 1 ? "" : "s"} copied with the database will not be sent.`
    );
  }
}

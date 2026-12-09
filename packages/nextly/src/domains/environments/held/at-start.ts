/**
 * What a held site does at start: on a copy of a database, every email and
 * webhook delivery already waiting in it is held, so none of them goes out
 * and each is counted as waiting from the first page a person opens. On the
 * stamped database itself nothing is touched: those rows are the stamped
 * site's (`gate`). A site that is not held does nothing here, and nothing
 * held is released: only a person's choice does that.
 *
 * Run once per start, after the environment is decided. Running it again
 * holds only what is still waiting, so a restart changes nothing.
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
  logger: Pick<Logger, "warn">;
  now: Date;
}): Promise<void> {
  const mode = await deps.gate.now();
  if (!mode.held || !mode.holdsWaiting) return;
  const emails = await holdWaitingQueuedEmails(deps.adapter, deps.now);
  await holdWaitingDeliveries(deps.deliveries, deps.now);
  if (emails > 0) {
    deps.logger.warn(
      `The site is held: ${emails} queued email${emails === 1 ? "" : "s"} copied with the database will not be sent.`
    );
  }
}

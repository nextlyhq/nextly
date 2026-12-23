/**
 * The activity rows Settings › Environments writes: a change to the test
 * inbox (the catch-all address), and a held send released or discarded.
 *
 * Filed under the site's settings with the area `environments`, so the
 * people who may read settings see them. Names, never values, as every
 * settings row: a change to the test inbox says the address changed and who
 * changed it, never the address; a held send's row names it by the title its
 * declarer gave it and says what happened to it.
 *
 * @module domains/environments/settings/activity
 * @experimental
 */

import type { RequestActor } from "../../../auth/request-actor";
import { recordSettingsActivity } from "../../audit/record-settings-activity";
import { PLUGIN_SETTINGS_ACTIVITY_COLLECTION as SETTINGS_ACTIVITY_COLLECTION } from "../../plugins/settings-activity";

/** The settings area these rows name. */
const ENVIRONMENTS_AREA = "environments";

/**
 * Record a change to the test inbox by `actor`, in `tx`, the change's own
 * transaction: the row commits with the change, and a row that cannot be
 * written undoes it.
 *
 * @experimental
 */
export async function recordTestInboxChange(
  actor: RequestActor,
  tx: unknown
): Promise<void> {
  await recordSettingsActivity(
    {
      action: "update",
      collection: SETTINGS_ACTIVITY_COLLECTION,
      entityId: ENVIRONMENTS_AREA,
      entityTitle: "Environments",
      changedFields: ["testInbox"],
      metadata: { area: ENVIRONMENTS_AREA },
      actor,
      required: true,
    },
    { tx }
  );
}

/** What happened to a held send. */
export type HeldSendOutcome = "held-send-released" | "held-send-discarded";

/**
 * Record what `actor` did with a held send: in `tx` where the change has one
 * (a discard), so the row commits with it; after the fact otherwise (a
 * release, whose send happens outside the database).
 *
 * @experimental
 */
export async function recordHeldSendOutcome(
  input: {
    outcome: HeldSendOutcome;
    send: { id: string; owner: string; title: string };
    actor: RequestActor;
  },
  tx?: unknown
): Promise<void> {
  await recordSettingsActivity(
    {
      action: "update",
      collection: SETTINGS_ACTIVITY_COLLECTION,
      entityId: input.send.id,
      entityTitle: input.send.title,
      metadata: {
        area: ENVIRONMENTS_AREA,
        operation: input.outcome,
        plugin: input.send.owner,
      },
      actor: input.actor,
      required: true,
    },
    tx === undefined ? {} : { tx }
  );
}

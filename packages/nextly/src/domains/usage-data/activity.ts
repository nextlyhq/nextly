/**
 * The activity row a change to the "Share anonymous usage data" switch
 * writes.
 *
 * Filed under the site's settings, with the area `usage-data`, so the people
 * who may read settings see it. Names, never values, as every settings row:
 * it says the switch's `enabled` changed and who changed it, and the switch
 * itself says what it is now.
 *
 * @module domains/usage-data/activity
 * @experimental
 */

import type { RequestActor } from "../../auth/request-actor";
import { recordSettingsActivity } from "../audit/record-settings-activity";
import { PLUGIN_SETTINGS_ACTIVITY_COLLECTION as SETTINGS_ACTIVITY_COLLECTION } from "../plugins/settings-activity";

/**
 * Record one change to the switch by `actor`, in `tx`, the change's own
 * transaction: the row commits with the change, and a row that cannot be
 * written undoes it. A change that must be recorded and names no one is
 * refused rather than made unrecorded.
 *
 * @experimental
 */
export async function recordUsageSwitchChange(
  actor: RequestActor,
  tx: unknown
): Promise<void> {
  await recordSettingsActivity(
    {
      action: "update",
      collection: SETTINGS_ACTIVITY_COLLECTION,
      entityId: "usage-data",
      entityTitle: "Usage data",
      changedFields: ["enabled"],
      metadata: { area: "usage-data" },
      actor,
      required: true,
    },
    { tx }
  );
}

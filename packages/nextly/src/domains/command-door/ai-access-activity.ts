/**
 * The activity row a change to the AI access setting writes.
 *
 * Filed under its own namespace, `ai-access`, of the "Agents and AI access"
 * Type, and read by whoever may read the site's settings. It names who
 * changed it and the two levels, from and to, which are short facts out of a
 * closed list of four: never a value anyone typed.
 *
 * @module domains/command-door/ai-access-activity
 * @experimental
 */

import type { RequestActor } from "../../auth/request-actor";
import { recordSettingsActivity } from "../audit/record-settings-activity";

import type { AIAccessLevel } from "./ai-access-level";

/**
 * The activity-log namespace the setting's rows are filed under, declared
 * with its Type and facts in `audit/settings-activity-namespaces`.
 */
export const AI_ACCESS_ACTIVITY_COLLECTION = "ai-access" as const;

/**
 * Record one change of the level by `actor`, in `tx`, the change's own
 * transaction: the row commits with the change, and a row that cannot be
 * written undoes it. A change that names no one is refused rather than made
 * unrecorded.
 *
 * @experimental
 */
export async function recordAIAccessChange(
  change: { actor: RequestActor; from: AIAccessLevel; to: AIAccessLevel },
  tx: unknown
): Promise<void> {
  await recordSettingsActivity(
    {
      action: "update",
      collection: AI_ACCESS_ACTIVITY_COLLECTION,
      entityId: "ai-access",
      entityTitle: "AI access",
      changedFields: ["level"],
      metadata: { from: change.from, to: change.to },
      actor: change.actor,
      required: true,
    },
    { tx }
  );
}

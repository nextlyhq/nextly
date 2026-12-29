/**
 * The activity rows a change to the site's AI settings writes: the AI access
 * level, and who may connect AI apps.
 *
 * Filed under its own namespace, `ai-access`, of the "Agents and AI access"
 * Type, and read by whoever may read the site's settings. It names who
 * changed it and the two levels or choices, from and to, which are short facts
 * out of a closed list, and for chosen roles their ids: never a value anyone
 * typed, a role's name included.
 *
 * @module domains/command-door/ai-access-activity
 * @experimental
 */

import type { RequestActor } from "../../auth/request-actor";
import type { AIAccessLevel } from "../ai/ai-contract";
import { recordSettingsActivity } from "../audit/record-settings-activity";

import type { AIAppConnectorsChoice } from "./ai-app-connectors";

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

/** What a row about who may connect AI apps names itself by, in `setting`. */
export const AI_APP_CONNECTORS_ACTIVITY = "who-may-connect" as const;

/**
 * Record one change of who may connect AI apps, as
 * {@link recordAIAccessChange} records one of the level.
 *
 * @experimental
 */
export async function recordAIAppConnectorsChange(
  change: {
    actor: RequestActor;
    from: AIAppConnectorsChoice | null;
    to: AIAppConnectorsChoice;
  },
  tx: unknown
): Promise<void> {
  const rolesOf = (choice: AIAppConnectorsChoice | null) =>
    choice?.who === "chosen" ? choice.roleIds : [];
  await recordSettingsActivity(
    {
      action: "update",
      collection: AI_ACCESS_ACTIVITY_COLLECTION,
      entityId: AI_APP_CONNECTORS_ACTIVITY,
      entityTitle: "Who may connect AI apps",
      changedFields: [AI_APP_CONNECTORS_ACTIVITY],
      metadata: {
        setting: AI_APP_CONNECTORS_ACTIVITY,
        from: change.from?.who ?? "unreadable",
        to: change.to.who,
        fromRoles: rolesOf(change.from),
        toRoles: rolesOf(change.to),
      },
      actor: change.actor,
      required: true,
    },
    { tx }
  );
}

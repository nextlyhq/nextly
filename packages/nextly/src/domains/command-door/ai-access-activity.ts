/**
 * The activity rows a change to the site's AI settings writes: the AI access
 * level, and who may connect AI apps. And those of ending what is connected
 * to the site: a computer's sign-in, an agent's pass.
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
import {
  recordSettingsActivity,
  recordSettingsActivityIn,
  type SettingsActivityTransaction,
} from "../audit/record-settings-activity";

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

/** What a row about ended connections names itself by, in `setting`. */
export const CONNECTIONS_ACTIVITY = "connected-apps-and-devices" as const;

/**
 * The most ids one row names. An end takes 50 connections at a time, and what
 * worked through them ends too: past this many the row's own count says how
 * many more there were.
 */
const IDS_NAMED = 200;

/**
 * Record in `tx`, the end's own transaction, that `actor` ended these
 * connections of `source`: one row for each person whose they were, with how
 * many of each kind and the ended connections' ids, so whether one was ended,
 * when and by whom can be read from the log. Never a name, which someone
 * typed.
 *
 * @experimental
 */
export async function recordConnectionsEnded(
  {
    actor,
    source,
    rows,
  }: {
    actor: RequestActor;
    source: string;
    rows: ReadonlyArray<{ id: string; userId: string; purpose: string }>;
  },
  tx: SettingsActivityTransaction
): Promise<void> {
  const ofPeople = new Map<string, Array<{ id: string; purpose: string }>>();
  for (const { id, userId, purpose } of rows) {
    ofPeople.set(userId, [...(ofPeople.get(userId) ?? []), { id, purpose }]);
  }
  for (const [person, ended] of ofPeople) {
    const kinds: Record<string, number> = {};
    for (const { purpose } of ended) kinds[purpose] = (kinds[purpose] ?? 0) + 1;
    await recordSettingsActivityIn(tx, {
      action: "update",
      collection: AI_ACCESS_ACTIVITY_COLLECTION,
      entityId: CONNECTIONS_ACTIVITY,
      entityTitle: "Connected apps and devices",
      changedFields: [CONNECTIONS_ACTIVITY],
      metadata: {
        setting: CONNECTIONS_ACTIVITY,
        connectionSource: source,
        person,
        ended: ended.length,
        kinds,
        // An agent's passes last, so a computer's own id is never one left out
        // for the passes that ended with it.
        connections: [
          ...ended.filter(({ purpose }) => purpose !== "agent-pass"),
          ...ended.filter(({ purpose }) => purpose === "agent-pass"),
        ]
          .slice(0, IDS_NAMED)
          .map(({ id }) => id),
      },
      actor,
    });
  }
}

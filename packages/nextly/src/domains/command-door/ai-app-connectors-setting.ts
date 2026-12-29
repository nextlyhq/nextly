/**
 * Changing who may connect AI apps: only by a signed-in person, through the
 * admin's API, exactly as the AI access level is changed (`ai-setting-change`).
 * Not refused while the AI lock holds the level at Off: it opens nothing then,
 * and a site may want it right before it turns AI on.
 *
 * @module domains/command-door/ai-app-connectors-setting
 * @experimental
 */

import { isDeepStrictEqual } from "node:util";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";

import {
  AI_APP_CONNECTORS_META_KEY,
  connectorsLabel,
  connectorsStateOf,
  type AIAppConnectorsChoice,
  type AIAppConnectorsState,
  type SiteRole,
} from "./ai-app-connectors";
import {
  changeStoredSetting,
  type SettingChange,
  type SettingChangeStore,
} from "./ai-setting-change";

/** What {@link changeAIAppConnectors} needs beside the store. */
export interface AIAppConnectorsChangeDeps extends SettingChangeStore {
  /** The roles a site may choose from, as they are now. */
  roles: readonly SiteRole[];
  /** Writes the activity row and queues the owners' email. */
  record: SettingChange<AIAppConnectorsState>["record"];
}

/**
 * Change it for `actor` to `to`, from the version they saw. Refused, before
 * anything is written, for a role the site does not have, the Public role
 * among them: it is nobody's.
 *
 * @experimental
 */
export async function changeAIAppConnectors(
  deps: AIAppConnectorsChangeDeps,
  input: {
    version: string | null;
    to: AIAppConnectorsChoice;
    actor: RequestActor;
  }
): Promise<{ changed: boolean; state: AIAppConnectorsState }> {
  const { to, version, actor } = input;
  const known = new Set(deps.roles.map(role => role.id));
  if (to.who === "chosen" && !to.roleIds.every(id => known.has(id))) {
    throw NextlyError.validation({
      errors: [
        {
          path: "to.roleIds",
          code: "INVALID",
          message: "Choose only roles of this site that a person can hold.",
        },
      ],
    });
  }
  return changeStoredSetting(deps, {
    key: AI_APP_CONNECTORS_META_KEY,
    value: { choice: to },
    read: connectorsStateOf,
    isAsked: current => isDeepStrictEqual(current.choice, to),
    isSeen: current => current.version === version,
    refuseStale: current =>
      NextlyError.conflict({
        reason: "version",
        message: `Who may connect AI apps was changed to ${connectorsLabel(current.choice, deps.roles)} by someone else. Reload to see it, then choose again.`,
        logContext: { current: current.version, seen: version },
      }),
    record: deps.record,
    actor,
  });
}

/**
 * The site's AI access setting, as Settings › AI › Access reads and changes
 * it through `/api/ai-access`.
 *
 * Anyone who may use the admin is answered the level and whether AI is turned
 * off. Changing it asks `manage-ai-access`, and is refused when the level is
 * no longer the one the change was made from. Whoever manages AI access is also
 * told whether AI apps can connect to the site at all.
 *
 * Who may connect AI apps is read and changed beside it, through
 * `/api/ai-access/who-may-connect`, by whoever manages AI access and nobody
 * else, since the answer names the site's roles.
 *
 * @module services/aiAccessApi
 */

import type {
  AI_APP_CONNECTORS_LABELS,
  AIAccessLevel,
} from "nextly/ai-contract";

import { fetcher } from "../lib/api/fetcher";
import type { MutationResponse } from "../lib/api/response-types";

/** How the setting reads. A holder's answer has more than any screen shows. */
export interface AIAccessView {
  /** The level in force: Off while AI is turned off. */
  level: AIAccessLevel;
  /** Whether AI is turned off where the site is deployed, or in its config. */
  turnedOff: boolean;
  /**
   * Whether AI apps can connect to this site at all. Answered only to whoever
   * manages AI access.
   */
  aiAppsCanConnect?: boolean;
}

/** One change: from the level the person saw, to another. */
export interface AIAccessChange {
  from: AIAccessLevel;
  to: AIAccessLevel;
}

/** Read the setting. */
export async function getAIAccess(): Promise<AIAccessView> {
  return fetcher<AIAccessView>("/ai-access", { cache: "no-store" }, true);
}

/** Change the level: the setting as it then reads. */
export async function changeAIAccess(
  change: AIAccessChange
): Promise<AIAccessView> {
  const result = await fetcher<MutationResponse<AIAccessView>>(
    "/ai-access",
    { method: "PATCH", body: JSON.stringify(change) },
    true
  );
  return result.item;
}

/** The choices of who may connect AI apps. */
export type WhoMayConnect = keyof typeof AI_APP_CONNECTORS_LABELS;

/** One choice, the chosen roles by their ids. */
export type WhoMayConnectChoice =
  | { who: Exclude<WhoMayConnect, "chosen"> }
  | { who: "chosen"; roleIds: string[] };

/** A role of the site, by the name it has now. */
export interface ConnectingRole {
  id: string;
  name: string;
}

/** Who may connect AI apps, as the server answers it. */
export interface WhoMayConnectView {
  /** The choice in force; null for one that can't be read: nobody may. */
  choice: WhoMayConnectChoice | null;
  /** The change that made it; null for one nobody has made yet. */
  version: string | null;
  /** Every role to choose from. Super admins always may, and aren't listed. */
  roles: (ConnectingRole & { builtIn: boolean })[];
  /** The site's own roles the choice in force leaves out. */
  leftOut: ConnectingRole[];
}

/** One change: from the version the person saw. */
export interface WhoMayConnectChange {
  version: string | null;
  to: WhoMayConnectChoice;
}

const WHO_MAY_CONNECT = "/ai-access/who-may-connect";

/** Read who may connect AI apps. */
export async function getWhoMayConnect(): Promise<WhoMayConnectView> {
  return fetcher<WhoMayConnectView>(
    WHO_MAY_CONNECT,
    { cache: "no-store" },
    true
  );
}

/** Change it: the setting as it then reads. */
export async function changeWhoMayConnect(
  change: WhoMayConnectChange
): Promise<WhoMayConnectView> {
  const result = await fetcher<MutationResponse<WhoMayConnectView>>(
    WHO_MAY_CONNECT,
    { method: "PATCH", body: JSON.stringify(change) },
    true
  );
  return result.item;
}

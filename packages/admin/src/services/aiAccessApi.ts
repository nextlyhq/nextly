/**
 * The site's AI access setting, as Settings › AI › Access reads and changes
 * it through `/api/ai-access`.
 *
 * Anyone who may use the admin is answered the level and whether AI is turned
 * off. Changing it asks `manage-ai-access`, and is refused when the level is
 * no longer the one the change was made from.
 *
 * @module services/aiAccessApi
 */

import type { AIAccessLevel } from "nextly/ai-contract";

import { fetcher } from "../lib/api/fetcher";
import type { MutationResponse } from "../lib/api/response-types";

/** How the setting reads. A holder's answer has more, which no screen shows. */
export interface AIAccessView {
  /** The level in force: Off while AI is turned off. */
  level: AIAccessLevel;
  /** Whether AI is turned off where the site is deployed, or in its config. */
  turnedOff: boolean;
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

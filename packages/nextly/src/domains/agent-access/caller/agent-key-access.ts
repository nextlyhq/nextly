/**
 * Whether an API key an admin marked as an agent's may be used now, read
 * from the site's AI access setting and the AI lock as they stand.
 *
 * Asked by every way a raw key is judged (REST authentication and the
 * Direct API's `checkApiKey`), only for a marked key, so an ordinary key
 * costs no read. The level is read as the agent pass's issuing reads it
 * (`effectiveAIAccessLevel`), and the decision is the one the agent pass's
 * refusal is made from (`agentKeyAIAccessRefusal`), so an agent pass and an
 * agent's key are shut out at Off alike. A read that fails throws, as a
 * failed read of the key's maker does: the key is never let in on a
 * question nobody answered.
 *
 * @module domains/agent-access/caller/agent-key-access
 * @experimental
 */

import type { NextlyError } from "../../../errors/nextly-error";
import { effectiveAIAccessLevel } from "../../command-door/ai-access-setting";
import { agentKeyAIAccessRefusal } from "../../command-door/door-level";
import type { MetaService } from "../../meta/services/meta-service";

/**
 * Why the agent's key is refused now, naming the switch that holds AI
 * access at Off, or null when it may be used.
 *
 * @experimental
 */
export async function agentKeyRefusalNow(
  meta: Pick<MetaService, "getEntry">
): Promise<NextlyError | null> {
  return agentKeyAIAccessRefusal(await effectiveAIAccessLevel(meta));
}

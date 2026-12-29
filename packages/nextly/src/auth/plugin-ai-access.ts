/**
 * `ctx.auth.aiAccess`: the site's AI access setting, as a plugin that opens a
 * door for AI apps reads it. Core's one reading of the setting, narrowed to
 * what such a plugin shows: never who changed it, when, or what locks it.
 *
 * @module auth/plugin-ai-access
 * @experimental
 */
import type { AIAccessLevel } from "../domains/ai/ai-contract";
import { effectiveAIAccessLevel } from "../domains/command-door/ai-access-setting";
import type { MetaService } from "../domains/meta/services/meta-service";

/**
 * How the site's AI access stands now, as `ctx.auth.aiAccess` answers it.
 *
 * @experimental
 */
export interface PluginAiAccess {
  /**
   * The level in force: `off`, `read-only`, `drafts` or `full`. Always `off`
   * while `paused` is true, and while the site holds AI off, so this alone
   * says whether an AI app may be served.
   */
  readonly level: AIAccessLevel;
  /**
   * Always false in this version. A later one sets it while an owner has
   * paused every agent, so a door tells that from off by it: it only chooses
   * the words a page shows, so look at it before `level`.
   */
  readonly paused: boolean;
}

/**
 * The setting as it is now, read on every call. Off before a boot has
 * decided whether the site holds AI off; a setting that cannot be read
 * rejects.
 */
export async function readPluginAiAccess(
  meta: Pick<MetaService, "getEntry">
): Promise<PluginAiAccess> {
  const { level } = await effectiveAIAccessLevel(meta);
  return { level, paused: false };
}

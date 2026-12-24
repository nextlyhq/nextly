import type { PluginDefinition } from "@nextlyhq/plugin-sdk";

import type { AIOptions } from "./options";
import { aiPlugin } from "./plugin";

export {
  AI_PROVIDER_KINDS,
  type AIModelTarget,
  type AIOptions,
  type AIProviderKind,
  type AIProviderOptions,
  type AIRoleModel,
  type AIShorthandProviderKind,
} from "./options";
export type { AIProviderWarning } from "./providers/warnings";
/** @experimental The code a failed Test my key check carries, each with a docs page. */
export type { AITestCode } from "./test-my-key/codes";
/** @experimental The package's plugin name, which owns its permissions, tables and tasks. */
export { AI_PLUGIN_NAME } from "./name";
export { activityWords, type AIActivityFacts } from "./suggestions/activity";
export type { AIAttribution } from "./suggestions/attribution";
export type { AIVersionOrigin, AIOriginVia } from "./suggestions/origins";
export type {
  AISuggestionReview,
  AISuggestionView,
} from "./suggestions/review";
export type { AISuggestionState } from "./suggestions/states";
/**
 * @experimental The owner's instructions: the collection they are kept in,
 * and the limits a screen counts against as the owner types, with the same
 * count the server holds them to.
 */
export { AI_INSTRUCTIONS_SLUG } from "./instructions/collection";
/**
 * @experimental The instructions' limits, and the count they are held to:
 * in Unicode code points.
 */
export {
  AI_INSTRUCTION_MAX_LENGTH,
  AI_PROTECTED_TERM_MAX_LENGTH,
  AI_PROTECTED_TERMS_MAX_LENGTH,
  characterCount as aiInstructionCharacterCount,
} from "./instructions/limits";

/**
 * @experimental Adds AI to a site: one entry in the Nextly config's `plugins`.
 *
 * ```ts
 * import { ai } from "@nextlyhq/plugin-ai";
 *
 * export default defineConfig({
 *   plugins: [
 *     ai({
 *       providers: [{ kind: "openai" }, { kind: "anthropic" }],
 *       roles: {
 *         fast: { provider: "openai", model: "gpt-6-luna" },
 *         writer: { provider: "anthropic", model: "claude-sonnet-5-5" },
 *       },
 *     }),
 *   ],
 * });
 * ```
 *
 * Requests go only to the providers listed here: every provider calls out
 * through core's plugin transport, which reaches only the hosts the plugin
 * declares for them and refuses an address inside the network. Each provider's key is read
 * from its usual environment variable (`OPENAI_API_KEY` and the others), or
 * from the one its `apiKeyEnv` names, else from a key saved in the AI
 * settings, sealed under the site's secret (`storedKeys: false` turns saving
 * off); never from the config itself.
 *
 * `ai()` with no providers is the plugin added but not set up, which is how
 * `nextly plugins add @nextlyhq/plugin-ai` writes it: the site starts, AI is
 * off and every run is refused until a provider is named.
 */
export function ai(options?: AIOptions): PluginDefinition {
  return aiPlugin(options);
}

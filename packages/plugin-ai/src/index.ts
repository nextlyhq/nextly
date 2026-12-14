import type { PluginDefinition } from "@nextlyhq/plugin-sdk";

import type { AIOptions } from "./options";
import { aiPlugin } from "./plugin";

export {
  AI_PROVIDER_KINDS,
  type AIOptions,
  type AIProviderKind,
  type AIProviderOptions,
  type AIRoleModel,
} from "./options";
export type { AIProviderWarning } from "./providers/warnings";
export { AI_PLUGIN_NAME } from "./name";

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
 *         fast: { provider: "openai", model: "gpt-5-mini" },
 *         writer: { provider: "anthropic", model: "claude-sonnet-5-5" },
 *       },
 *     }),
 *   ],
 * });
 * ```
 *
 * Requests go only to the providers listed here: every provider calls out
 * through a guard that refuses any other address. Each provider's key is read
 * from its usual environment variable (`OPENAI_API_KEY` and the others), or
 * from the one its `apiKeyEnv` names, and never from the config itself.
 */
export function ai(options: AIOptions): PluginDefinition {
  // The global `fetch` is read at each call, not here, so whatever the process
  // has installed as its transport when a request is made is the one used.
  return aiPlugin(options, (input, init) => globalThis.fetch(input, init));
}

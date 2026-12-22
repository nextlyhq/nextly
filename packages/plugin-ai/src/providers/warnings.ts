import type { ResolvedProvider } from "../options";

import { providerOrigin } from "./catalog";

/**
 * @experimental What an owner should know about a provider before content is
 * sent to it, each shown beside the provider in the AI settings:
 *
 * - `free-tier-may-train`: on a free-tier key the provider may use what it is
 *   sent to train its models (Google, Mistral).
 * - `gateway-falls-back-to-vercel-keys`: Vercel AI Gateway, given the owner's
 *   own key, falls back to Vercel's keys unless that is turned off there.
 * - `local-model-best-effort`: a model run on this machine (`localhost`)
 *   follows a structured answer on a best-effort basis.
 * - `unencrypted-address`: an OpenAI-compatible service at a plain `http`
 *   address that isn't this machine, so content travels to it unencrypted.
 *   The options allow plain http only for such a service; every cloud
 *   provider's address is https.
 */
export type AIProviderWarning =
  | "free-tier-may-train"
  | "gateway-falls-back-to-vercel-keys"
  | "local-model-best-effort"
  | "unencrypted-address";

/**
 * Whether a host is a model the owner runs themselves: this machine, named
 * `localhost`. A name on their own network is refused at the plugin's start
 * (`./reach`), since provider requests never reach inside it.
 */
function isOwnModel(host: string): boolean {
  return host === "localhost";
}

/**
 * The warnings that apply to one configured provider, in the order above. Read
 * from the provider's kind and the address it is called at, the same address
 * whose host the plugin declares, so a warning always describes where content
 * really goes.
 */
export function providerWarnings(
  provider: ResolvedProvider
): AIProviderWarning[] {
  const warnings: AIProviderWarning[] = [];
  if (provider.kind === "google" || provider.kind === "mistral") {
    warnings.push("free-tier-may-train");
  }
  if (provider.kind === "gateway") {
    warnings.push("gateway-falls-back-to-vercel-keys");
  }
  const url = new URL(providerOrigin(provider));
  if (provider.kind === "openai-compatible" && isOwnModel(url.hostname)) {
    warnings.push("local-model-best-effort");
  }
  if (url.protocol === "http:" && !isOwnModel(url.hostname)) {
    warnings.push("unencrypted-address");
  }
  return warnings;
}

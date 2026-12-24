import type { ResolvedProvider } from "../options";

import { addressWarnings } from "./address-warnings";
import { providerOrigin } from "./catalog";

/**
 * @experimental What an owner should know about a provider before content is
 * sent to it, each shown beside the provider in the AI settings:
 *
 * - `free-tier-may-train`: the provider may train its models on what it is
 *   sent: Google on a free-tier key; Mistral on its free plan, with an
 *   opt-out switch and nothing said of paid plans.
 * - `gateway-falls-back-to-vercel-keys`: Vercel AI Gateway, given the owner's
 *   own keys, falls back to Vercel's keys unless "No Fallback to Vercel Keys"
 *   is turned on there.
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
  warnings.push(...addressWarnings(provider.kind, providerOrigin(provider)));
  return warnings;
}

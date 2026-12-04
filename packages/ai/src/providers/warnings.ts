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
 * - `local-model-best-effort`: a model run on this machine or the local
 *   network follows a structured answer on a best-effort basis.
 * - `unencrypted-address`: the address is neither HTTPS nor on this machine,
 *   so content travels to it unencrypted.
 */
export type AIProviderWarning =
  | "free-tier-may-train"
  | "gateway-falls-back-to-vercel-keys"
  | "local-model-best-effort"
  | "unencrypted-address";

/** Hosts that are this machine. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether a host is on the local network rather than this machine: a private
 * IPv4 range or a `.local` name. Such a server is usually a model the owner
 * runs themselves, as loopback is.
 */
function isLocalNetwork(host: string): boolean {
  if (host.endsWith(".local")) return true;
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some(n => !Number.isInteger(n)))
    return false;
  const [a, b] = octets as [number, number, number, number];
  return (
    a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
  );
}

/**
 * The warnings that apply to one configured provider, in the order above. Read
 * from the provider's kind and the address it is called at, the same address
 * the guard admits, so a warning always describes where content really goes.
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
  const loopback = LOOPBACK.has(url.hostname) || LOOPBACK.has(url.host);
  if (
    provider.kind === "openai-compatible" &&
    (loopback || isLocalNetwork(url.hostname))
  ) {
    warnings.push("local-model-best-effort");
  }
  if (url.protocol !== "https:" && !loopback) {
    warnings.push("unencrypted-address");
  }
  return warnings;
}

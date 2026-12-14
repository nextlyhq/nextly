import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createGateway } from "@ai-sdk/gateway";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { EmbeddingModel, LanguageModel } from "ai";

import type { AIProviderKind, ResolvedProvider } from "../options";

/**
 * The shape of `fetch`, which every provider is handed in place of its own:
 * core's plugin transport (`ctx.fetch`) has it.
 */
export type FetchFunction = typeof globalThis.fetch;

/**
 * What the package needs of a built provider: a language model and an
 * embedding model by name. The AI SDK's own provider types stay inside this
 * folder and the run code, never in the package's exports.
 */
export interface ModelSource {
  languageModel(modelId: string): LanguageModel;
  embeddingModel(modelId: string): EmbeddingModel;
}

/**
 * Each kind's usual address and the environment variable its key is read from
 * when the owner names no other. One table, so the address a provider is
 * called at and the host the plugin declares can't come apart: the declared
 * hosts are derived from {@link providerHost}, which reads this.
 */
const KINDS: Record<
  AIProviderKind,
  {
    defaultAddress: (provider: ResolvedProvider) => string;
    keyEnv: string | null;
  }
> = {
  openai: {
    defaultAddress: () => "https://api.openai.com/v1",
    keyEnv: "OPENAI_API_KEY",
  },
  anthropic: {
    defaultAddress: () => "https://api.anthropic.com/v1",
    keyEnv: "ANTHROPIC_API_KEY",
  },
  google: {
    defaultAddress: () => "https://generativelanguage.googleapis.com/v1beta",
    keyEnv: "GOOGLE_GENERATIVE_AI_API_KEY",
  },
  mistral: {
    defaultAddress: () => "https://api.mistral.ai/v1",
    keyEnv: "MISTRAL_API_KEY",
  },
  azure: {
    defaultAddress: provider =>
      provider.kind === "azure" && provider.resourceName !== undefined
        ? `https://${provider.resourceName}.openai.azure.com/openai`
        : "",
    keyEnv: "AZURE_API_KEY",
  },
  bedrock: {
    defaultAddress: provider =>
      provider.kind === "bedrock" && provider.region !== undefined
        ? `https://bedrock-runtime.${provider.region}.amazonaws.com`
        : "",
    // Bedrock signs with the AWS variables (AWS_ACCESS_KEY_ID and its
    // siblings), which its provider reads itself.
    keyEnv: null,
  },
  gateway: {
    defaultAddress: () => "https://ai-gateway.vercel.sh/v3/ai",
    keyEnv: "AI_GATEWAY_API_KEY",
  },
  "openai-compatible": { defaultAddress: () => "", keyEnv: null },
};

/**
 * The usual variable of every kind that has one, read from the same table the
 * key is, so the package's declaration lists exactly the variables a provider
 * named without `apiKeyEnv` reads.
 */
export function usualKeyVariables(): string[] {
  return Object.values(KINDS)
    .map(kind => kind.keyEnv)
    .filter((name): name is string => name !== null);
}

/** The kinds called at one address for every site, whatever else the owner sets. */
const FIXED_ADDRESS_KINDS = [
  "openai",
  "anthropic",
  "google",
  "mistral",
  "gateway",
] as const;

/**
 * The host of every kind with one usual address, read from the same table the
 * provider is called at, so the package's declaration lists exactly the hosts
 * a provider named without `baseURL` reaches. Azure's resource, Bedrock's
 * region and any `baseURL` are the owner's, so their hosts come from the
 * site's configuration alone.
 */
export function usualHosts(): string[] {
  return FIXED_ADDRESS_KINDS.map(
    kind => new URL(KINDS[kind].defaultAddress({ kind, id: kind })).host
  );
}

/** The address a provider is called at: the owner's, else the kind's usual one. */
function providerAddress(provider: ResolvedProvider): string {
  return provider.baseURL ?? KINDS[provider.kind].defaultAddress(provider);
}

/**
 * The origin (scheme, host and port) a provider's requests go to. The options
 * guarantee every kind has an address, so this is never empty.
 */
export function providerOrigin(provider: ResolvedProvider): string {
  return new URL(providerAddress(provider)).origin;
}

/**
 * The host a provider's requests go to, as the plugin declares it for core's
 * transport: the name, with the port when it isn't the scheme's usual one
 * (`URL.host` leaves that out), which is how `capabilities.net.outbound`
 * reads an entry.
 */
export function providerHost(provider: ResolvedProvider): string {
  return new URL(providerAddress(provider)).host;
}

/**
 * The key, read from the environment when the provider is built: it is handed
 * to the provider and kept nowhere else.
 *
 * A variable the owner named with `apiKeyEnv` must be set. Left unset, the
 * provider's own code would fall back to the kind's usual variable, and the
 * site would spend on a key the owner never chose for it; so the run is
 * refused instead, the variable's name going to the log alone. With no name
 * given, the kind's usual variable is read, and a provider without one fails
 * its first call saying so.
 */
function keyOf(provider: ResolvedProvider): string | undefined {
  const named = "apiKeyEnv" in provider ? provider.apiKeyEnv : undefined;
  if (named === undefined) {
    const usual = KINDS[provider.kind].keyEnv;
    return usual === null ? undefined : process.env[usual];
  }
  const key = process.env[named];
  if (key === undefined || key === "") {
    throw NextlyError.serviceUnavailable({
      publicMessage: "This AI provider has no key set where the site runs.",
      logMessage: `@nextlyhq/plugin-ai: the provider "${provider.id}" reads its key from ${named}, which is not set.`,
      logContext: {
        reason: "ai-provider-key-missing",
        provider: provider.id,
        variable: named,
      },
    });
  }
  return key;
}

/**
 * Builds the AI SDK provider for one configured provider, calling out through
 * `fetch` (core's plugin transport) at the address whose host the plugin
 * declares.
 */
export function buildModelSource(
  provider: ResolvedProvider,
  fetch: FetchFunction
): ModelSource {
  const baseURL = providerAddress(provider);
  const apiKey = keyOf(provider);
  switch (provider.kind) {
    case "openai":
      return createOpenAI({ baseURL, apiKey, fetch });
    case "anthropic":
      return createAnthropic({ baseURL, apiKey, fetch });
    case "google":
      return createGoogle({ baseURL, apiKey, fetch });
    case "mistral":
      return createMistral({ baseURL, apiKey, fetch });
    case "azure":
      return createAzure({
        baseURL,
        apiKey,
        fetch,
        ...(provider.apiVersion === undefined
          ? {}
          : { apiVersion: provider.apiVersion }),
      });
    case "bedrock":
      return createAmazonBedrock({
        baseURL,
        fetch,
        ...(provider.region === undefined ? {} : { region: provider.region }),
      });
    case "gateway":
      return createGateway({ baseURL, apiKey, fetch });
    case "openai-compatible":
      return createOpenAICompatible({
        name: provider.id,
        baseURL,
        apiKey,
        fetch,
      });
  }
}

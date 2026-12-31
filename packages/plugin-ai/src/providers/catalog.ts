import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createGateway } from "@ai-sdk/gateway";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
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
 * when the owner names no other. The usual address is what the kind's SDK
 * calls when given none, and the package hands an SDK only an address the
 * owner set: this table is what the plugin declares as its outbound hosts,
 * through {@link providerHost}, and a test holds each entry to its SDK's own
 * default, so the two can't come apart.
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
    // Bedrock signs with the AWS variables, or takes a Bedrock API key,
    // which its provider reads itself: see BEDROCK_VARIABLES.
    keyEnv: null,
  },
  gateway: {
    defaultAddress: () => "https://ai-gateway.vercel.sh/v4/ai",
    keyEnv: "AI_GATEWAY_API_KEY",
  },
  "openai-compatible": { defaultAddress: () => "", keyEnv: null },
};

/**
 * The usual variable of every kind that has one, read from the same table the
 * key is, so the package's declaration lists exactly the variables a provider
 * named without `apiKeyEnv` reads.
 */
/**
 * The variables Amazon Bedrock's provider reads itself: a Bedrock API key,
 * or the AWS credentials it signs with, and the region, which it needs to sign
 * when the owner gives an address without one.
 */
const BEDROCK_VARIABLES: readonly { name: string; secret: boolean }[] = [
  { name: "AWS_BEARER_TOKEN_BEDROCK", secret: true },
  { name: "AWS_ACCESS_KEY_ID", secret: true },
  { name: "AWS_SECRET_ACCESS_KEY", secret: true },
  { name: "AWS_SESSION_TOKEN", secret: true },
  { name: "AWS_REGION", secret: false },
];

/**
 * Every variable a provider reads when the owner names no other: each kind's
 * usual key, from the same table the key is read from, and Bedrock's own. The
 * package's declaration lists exactly these.
 */
export function providerVariables(): { name: string; secret: boolean }[] {
  const keys = Object.values(KINDS)
    .map(kind => kind.keyEnv)
    .filter((name): name is string => name !== null)
    .map(name => ({ name, secret: true }));
  return [...keys, ...BEDROCK_VARIABLES];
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
export function providerAddress(provider: ResolvedProvider): string {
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
 * The environment variable a provider's key is read from: the one the owner
 * named with `apiKeyEnv`, else the kind's usual one, or null for a kind with
 * none (Bedrock, which reads its own variables, and an OpenAI-compatible
 * service, which may need no key).
 */
export function keyVariable(provider: ResolvedProvider): string | null {
  const named = "apiKeyEnv" in provider ? provider.apiKeyEnv : undefined;
  return named ?? KINDS[provider.kind].keyEnv;
}

/**
 * How Amazon Bedrock's credentials can be given, as alternatives: a Bedrock
 * API key alone, or an AWS access key with its secret (and a session token
 * with temporary credentials). Each name is one of the list above.
 */
export const BEDROCK_KEY_SETS: readonly {
  readonly variables: readonly string[];
  readonly temporary?: string;
}[] = [
  { variables: ["AWS_BEARER_TOKEN_BEDROCK"] },
  {
    variables: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
    temporary: "AWS_SESSION_TOKEN",
  },
];

/**
 * The variables that give Amazon Bedrock its credentials when set: a Bedrock
 * API key, or the AWS key it signs with. Read from the same list the
 * package's declaration is.
 */
export const BEDROCK_CREDENTIAL_VARIABLES: readonly string[] =
  BEDROCK_VARIABLES.filter(
    variable =>
      variable.name === "AWS_BEARER_TOKEN_BEDROCK" ||
      variable.name === "AWS_ACCESS_KEY_ID"
  ).map(variable => variable.name);

/**
 * Builds the AI SDK provider for one configured provider, calling out through
 * `fetch` (core's plugin transport) at the address whose host the plugin
 * declares, with the key the keys folder settled on (`keys/sources.ts`).
 *
 * Built for each call and kept nowhere, so a key replaced or removed is never
 * sent again, and the key lives no longer than the request that carries it.
 * A kind whose key is required is always handed one: given none, a
 * provider's own code would look for one elsewhere (its usual variable, or,
 * for Vercel AI Gateway, a token it fetches outside the plugin's transport).
 */
export function buildModelSource(
  provider: ResolvedProvider,
  fetch: FetchFunction,
  apiKey: string | undefined
): ModelSource {
  // Only an address the owner set: given none, each SDK calls its own usual
  // address, which the plugin's declared hosts are held to.
  const at =
    provider.baseURL === undefined ? {} : { baseURL: provider.baseURL };
  switch (provider.kind) {
    case "openai":
      return createOpenAI({ ...at, apiKey, fetch });
    case "anthropic":
      return createAnthropic({ ...at, apiKey, fetch });
    case "google":
      return createGoogle({ ...at, apiKey, fetch });
    case "mistral":
      return createMistral({ ...at, apiKey, fetch });
    case "azure":
      return createAzure({
        ...at,
        ...(provider.resourceName === undefined
          ? {}
          : { resourceName: provider.resourceName }),
        apiKey,
        fetch,
        ...(provider.apiVersion === undefined
          ? {}
          : { apiVersion: provider.apiVersion }),
      });
    case "bedrock":
      // Given no key, Bedrock reads its own variables (an API key, or the
      // AWS credentials it signs with); a key saved here is a Bedrock API
      // key, used only when none of those is set.
      return createAmazonBedrock({
        ...at,
        fetch,
        ...(provider.region === undefined ? {} : { region: provider.region }),
        ...(apiKey === undefined ? {} : { apiKey }),
      });
    case "gateway":
      return createGateway({ ...at, apiKey, fetch });
    case "openai-compatible":
      return createOpenAICompatible({
        name: provider.id,
        baseURL: providerAddress(provider),
        ...(apiKey === undefined ? {} : { apiKey }),
        fetch,
      });
  }
}

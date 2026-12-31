import { NextlyError, secret, type Secret } from "@nextlyhq/plugin-sdk";

import type { ResolvedProvider } from "../options";
import {
  BEDROCK_CREDENTIAL_VARIABLES,
  keyVariable,
} from "../providers/catalog";

import type { UnreadableReason } from "./sealing";

/** The environment a key is read from; the process's own unless a test gives one. */
export type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What the server's environment holds for a provider: the variable its key
 * is read from, and whether a key is there. A key is there when the variable
 * is set and not empty; for Bedrock, when any of the variables it reads its
 * credentials from is.
 */
export interface EnvironmentKey {
  /** The variable read, or null for a kind with none of its own. */
  readonly variable: string | null;
  /** The key, when the variable holds one; for Bedrock, never read here. */
  readonly key: string | undefined;
  /** Whether the environment gives the provider its key. */
  readonly present: boolean;
}

function isSet(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

/** What the server's environment gives `provider` as its key. */
export function environmentKey(
  provider: ResolvedProvider,
  environment: Environment = process.env
): EnvironmentKey {
  if (provider.kind === "bedrock") {
    // Bedrock's own provider reads its variables itself, so the key stays
    // out of the package: only whether one is there is asked.
    const present = BEDROCK_CREDENTIAL_VARIABLES.some(name =>
      isSet(environment[name])
    );
    return {
      variable: BEDROCK_CREDENTIAL_VARIABLES[0] ?? null,
      key: undefined,
      present,
    };
  }
  const variable = keyVariable(provider);
  const key = variable === null ? undefined : environment[variable];
  return isSet(key)
    ? { variable, key, present: true }
    : { variable, key: undefined, present: false };
}

/**
 * Whether a provider can run with no key at all: Bedrock, whose provider
 * finds AWS credentials on its own, and an OpenAI-compatible service whose
 * owner named no variable, which may need none (Ollama, LM Studio).
 */
function keyOptional(provider: ResolvedProvider): boolean {
  return keyVariable(provider) === null;
}

/** The refusal a run gets when its provider has no key anywhere. */
function keyMissing(
  provider: ResolvedProvider,
  variable: string | null
): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: "This AI provider has no key set where the site runs.",
    logMessage: `@nextlyhq/plugin-ai: the provider "${provider.id}" reads its key from ${variable ?? "its own variables"}, which is not set, and no key is saved for it.`,
    logContext: {
      reason: "ai-provider-key-missing",
      provider: provider.id,
      variable,
    },
  });
}

/** The refusal a run gets when its saved key can no longer be opened. */
export function keyUnreadable(
  provider: ResolvedProvider,
  reason: UnreadableReason
): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage:
      "The key saved for this AI provider can't be read, so it needs to be entered again.",
    logMessage: `@nextlyhq/plugin-ai: the key saved for the provider "${provider.id}" can't be opened (${reason}); the site's secret may have changed since it was saved.`,
    logContext: {
      reason: "ai-provider-key-unreadable",
      provider: provider.id,
      unreadable: reason,
    },
  });
}

/**
 * The key a provider's requests carry when no saved key is used: the
 * server's, wrapped so it redacts if logged; none for a provider that runs
 * without one, or whose own code reads it (Bedrock); otherwise a refusal
 * naming the variable.
 */
export function serverKey(
  provider: ResolvedProvider,
  server: EnvironmentKey
): Secret<string> | undefined {
  if (server.present) {
    return server.key === undefined ? undefined : secret(server.key);
  }
  if (keyOptional(provider)) return undefined;
  throw keyMissing(provider, server.variable);
}

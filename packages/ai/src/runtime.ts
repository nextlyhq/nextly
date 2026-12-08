import { NextlyError } from "@nextlyhq/plugin-sdk";
import type {
  AIModelRole,
  AIProviderEmbedOutcome,
  AIProviderEmbedRequest,
  AIProviderRunOutcome,
  AIProviderRunRequest,
  AIProviderStream,
} from "nextly/ai-contract";

import { guardedFetch, type FetchFunction } from "./guard/guarded-fetch";
import type { AIRoleModel, ResolvedOptions, ResolvedProvider } from "./options";
import {
  buildModelSource,
  providerOrigin,
  type ModelSource,
} from "./providers/catalog";

/**
 * How a run, a stream and an embedding are carried out once core has admitted
 * them. The package starts with a direct one; the run pipeline replaces it with
 * {@link AIRuntime.useRunner}, from its own folder, without changing this file.
 */
export interface AIRunner {
  run(request: AIProviderRunRequest): Promise<AIProviderRunOutcome>;
  stream(request: AIProviderRunRequest): Promise<AIProviderStream>;
  embed(request: AIProviderEmbedRequest): Promise<AIProviderEmbedOutcome>;
}

/** A role's provider and model, ready to call. */
export interface RoleTarget {
  role: AIModelRole;
  providerId: string;
  model: string;
  source: ModelSource;
}

/** What the package's folders share once the options are checked. */
export interface AIRuntime {
  /** The checked options. */
  readonly options: ResolvedOptions;
  /** The origins requests may go to: the configured providers' and no other. */
  readonly allowedOrigins: ReadonlySet<string>;
  /** Which provider's model serves a role, or undefined when none is set. */
  roleModel(role: AIModelRole): AIRoleModel | undefined;
  /** A role's provider and model, built on first use; throws when unset. */
  target(role: AIModelRole): RoleTarget;
  /** The runner in use. */
  readonly runner: AIRunner;
  /** Replaces the runner; the provider core calls answers through the new one. */
  useRunner(runner: AIRunner): void;
}

/**
 * Builds the runtime for one set of checked options. Providers are built on
 * first use, each handed the guarded fetch over `transport`, so a request can
 * reach only the configured providers' addresses.
 */
export function createAIRuntime(
  options: ResolvedOptions,
  transport: FetchFunction,
  initialRunner: (runtime: AIRuntime) => AIRunner
): AIRuntime {
  const allowedOrigins: ReadonlySet<string> = new Set(
    options.providers.map(providerOrigin)
  );
  const fetch = guardedFetch(allowedOrigins, transport);
  const byId = new Map<string, ResolvedProvider>(
    options.providers.map(provider => [provider.id, provider])
  );
  const sources = new Map<string, ModelSource>();

  const sourceOf = (providerId: string): ModelSource => {
    const built = sources.get(providerId);
    if (built !== undefined) return built;
    const provider = byId.get(providerId);
    // The options refuse a role naming an unknown provider, so this holds;
    // checked here because it costs nothing.
    if (provider === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "ai-provider-unknown", provider: providerId },
      });
    }
    const source = buildModelSource(provider, fetch);
    sources.set(providerId, source);
    return source;
  };

  let runner: AIRunner | undefined;
  const runtime: AIRuntime = {
    options,
    allowedOrigins,
    roleModel: role => options.roles[role],
    target: role => {
      const model = options.roles[role];
      if (model === undefined) {
        throw NextlyError.serviceUnavailable({
          publicMessage: `No AI model is set for the "${role}" role.`,
          logContext: { reason: "ai-role-not-configured", role },
        });
      }
      return {
        role,
        providerId: model.provider,
        model: model.model,
        source: sourceOf(model.provider),
      };
    },
    get runner(): AIRunner {
      runner ??= initialRunner(runtime);
      return runner;
    },
    useRunner: next => {
      runner = next;
    },
  };
  return runtime;
}

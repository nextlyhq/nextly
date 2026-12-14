import { NextlyError } from "@nextlyhq/plugin-sdk";
import type {
  AIModelRole,
  AIProviderEmbedOutcome,
  AIProviderEmbedRequest,
  AIProviderRunOutcome,
  AIProviderRunRequest,
  AIProviderStream,
} from "nextly/ai-contract";

import type { AIRoleModel, ResolvedOptions, ResolvedProvider } from "./options";
import {
  buildModelSource,
  type FetchFunction,
  type ModelSource,
} from "./providers/catalog";
import { providerFetch } from "./providers/reach";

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
  /** Which provider's model serves a role, or undefined when none is set. */
  roleModel(role: AIModelRole): AIRoleModel | undefined;
  /** A role's provider and model, built on first use; throws when unset. */
  target(role: AIModelRole): RoleTarget;
  /** The runner in use. */
  readonly runner: AIRunner;
  /** Replaces the runner; the provider core calls answers through the new one. */
  useRunner(runner: AIRunner): void;
  /**
   * Hands over the transport every provider request goes out through: core's
   * plugin transport, `ctx.fetch`, which the plugin is given when it starts.
   */
  useTransport(transport: FetchFunction): void;
}

/** The refusal a provider request gets before the plugin has started. */
function transportMissing(): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
    logContext: { reason: "ai-transport-missing" },
  });
}

/**
 * Builds the runtime for one set of checked options. Providers are built on
 * first use, each handed the plugin transport as its `fetch`, so a request
 * reaches only the hosts the plugin declared, at an address core has vetted.
 */
export function createAIRuntime(
  options: ResolvedOptions,
  initialRunner: (runtime: AIRuntime) => AIRunner
): AIRuntime {
  let transport: FetchFunction | undefined;
  // What every provider is handed as its `fetch`: the transport the plugin
  // was given at its start, read at each request, so a provider built once
  // keeps using the one in place. Before the start there is none, and a
  // request is refused rather than sent any other way.
  const fetch: FetchFunction = (input, init) =>
    transport === undefined
      ? Promise.reject(transportMissing())
      : transport(input, init);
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
    // Each provider's requests through the transport, a refusal there named
    // for the provider it was for.
    const source = buildModelSource(provider, providerFetch(provider, fetch));
    sources.set(providerId, source);
    return source;
  };

  let runner: AIRunner | undefined;
  const runtime: AIRuntime = {
    options,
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
    useTransport: next => {
      transport = next;
    },
  };
  return runtime;
}

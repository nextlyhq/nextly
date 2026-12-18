import {
  NextlyError,
  type PluginContext,
  type Secret,
} from "@nextlyhq/plugin-sdk";
import type {
  AIModelRole,
  AIProviderEmbedOutcome,
  AIProviderEmbedRequest,
  AIProviderRunOutcome,
  AIProviderRunRequest,
  AIProviderStream,
} from "nextly/ai-contract";

import { environmentKey, serverKey } from "./keys/sources";
import type { AIRoleModel, ResolvedOptions, ResolvedProvider } from "./options";
import {
  buildModelSource,
  type FetchFunction,
  type ModelSource,
} from "./providers/catalog";
import { providerFetch } from "./providers/reach";
import { withFallback, type Answered } from "./roles/fallback";
import {
  resolveRoles,
  type ResolvedRole,
  type ResolvedRoles,
  type RoleModelTarget,
} from "./roles/resolve";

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

/**
 * Where the runtime reads what the owner saved in the AI settings: role
 * mappings beside the config's, and the key each provider's requests carry.
 * Until the plugin starts and hands over its stores, roles come from the
 * config alone and keys from the server's environment alone.
 */
export interface AIStores {
  /** Role mappings saved in the AI settings, by role. */
  storedRoles(): Promise<Partial<Record<AIModelRole, AIRoleModel>>>;
  /** The key a provider's requests carry, or none; refuses when one is required and missing. */
  apiKey(provider: ResolvedProvider): Promise<Secret<string> | undefined>;
  /** Where the runtime notes a fallback answering. */
  readonly logger?: PluginContext["logger"];
}

/** What the package's folders share once the options are checked. */
export interface AIRuntime {
  /** The checked options. */
  readonly options: ResolvedOptions;
  /** Which model serves each role: the config's where it sets one, else the AI settings'. */
  roles(): Promise<ResolvedRoles>;
  /** One role's model and fallback; refuses when the role has no model. */
  role(role: AIModelRole): Promise<ResolvedRole>;
  /** A role's own model, built to call, with no fallback. */
  target(role: AIModelRole): Promise<RoleTarget>;
  /**
   * Calls a role's model through `call`, and the role's fallback only when
   * the first provider fails or can't be reached. The answer says which
   * model gave it.
   */
  call<T>(
    role: AIModelRole,
    call: (target: RoleTarget) => Promise<T>,
    // The role as already resolved, where the caller checked something
    // against it (a budget): the model checked is then the one asked, though
    // the role was saved again since. Resolved afresh when not given.
    resolved?: ResolvedRole
  ): Promise<Answered<T>>;
  /** The runner in use. */
  readonly runner: AIRunner;
  /** Replaces the runner; the provider core calls answers through the new one. */
  useRunner(runner: AIRunner): void;
  /**
   * Hands over the transport every provider request goes out through: core's
   * plugin transport, `ctx.fetch`, which the plugin is given when it starts.
   */
  useTransport(transport: FetchFunction): void;
  /**
   * Hands over what the AI settings hold, when the plugin starts: each
   * folder gives its own part (keys, role mappings), and a part not given
   * keeps reading the config and the environment alone.
   */
  useStores(stores: Partial<AIStores>): void;
}

/** The refusal a provider request gets before the plugin has started. */
function transportMissing(): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
    logContext: { reason: "ai-transport-missing" },
  });
}

/** The refusal a run gets for a role with no model. */
function roleNotConfigured(role: AIModelRole): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: `No AI model is set for the "${role}" role.`,
    logContext: { reason: "ai-role-not-configured", role },
  });
}

/**
 * Builds the runtime for one set of checked options. Each call builds its
 * provider with the key settled for that call, handed the plugin transport as
 * its `fetch`, so a request reaches only the hosts the plugin declared, at an
 * address core has vetted, and a key replaced or removed is never sent again.
 */
export function createAIRuntime(
  options: ResolvedOptions,
  initialRunner: (runtime: AIRuntime) => AIRunner
): AIRuntime {
  let transport: FetchFunction | undefined;
  // What every provider is handed as its `fetch`: the transport the plugin
  // was given at its start, read at each request. Before the start there is
  // none, and a request is refused rather than sent any other way.
  const fetch: FetchFunction = (input, init) =>
    transport === undefined
      ? Promise.reject(transportMissing())
      : transport(input, init);
  const byId = new Map<string, ResolvedProvider>(
    options.providers.map(provider => [provider.id, provider])
  );
  let stores: AIStores = {
    storedRoles: () => Promise.resolve({}),
    apiKey: provider =>
      Promise.resolve().then(() =>
        serverKey(provider, environmentKey(provider))
      ),
  };

  const build = async (
    role: AIModelRole,
    target: RoleModelTarget
  ): Promise<RoleTarget> => {
    const provider = byId.get(target.provider);
    // Roles name only configured providers, which the options and the
    // settings both check, so this holds; checked because it costs nothing.
    if (provider === undefined) {
      throw NextlyError.internal({
        logContext: {
          reason: "ai-provider-unknown",
          provider: target.provider,
        },
      });
    }
    const key = await stores.apiKey(provider);
    // Revealed only here, into the provider that sends it; each provider's
    // requests go through the transport, a refusal there named for it.
    const source = buildModelSource(
      provider,
      providerFetch(provider, fetch),
      key?.reveal()
    );
    return { role, providerId: provider.id, model: target.model, source };
  };

  const roles = async (): Promise<ResolvedRoles> =>
    resolveRoles(options, await stores.storedRoles());

  let runner: AIRunner | undefined;
  const runtime: AIRuntime = {
    options,
    roles,
    role: async role => {
      const resolved = (await roles())[role];
      if (resolved === undefined) throw roleNotConfigured(role);
      return resolved;
    },
    target: async role => build(role, await runtime.role(role)),
    call: async (role, call, given) => {
      const resolved = given ?? (await runtime.role(role));
      return withFallback(
        resolved,
        async target => call(await build(role, target)),
        (failed, fallback) => {
          // Which model answered, in the log: the content went to a second
          // provider because the first failed.
          stores.logger?.warn(
            `@nextlyhq/plugin-ai: the "${role}" role's provider "${failed.provider}" failed; its fallback "${fallback.provider}" (${fallback.model}) was asked instead.`
          );
        }
      );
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
    useStores: next => {
      stores = { ...stores, ...next };
    },
  };
  return runtime;
}

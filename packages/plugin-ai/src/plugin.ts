import {
  definePlugin,
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { AI_CAPABILITY, AI_SERVICE } from "nextly/ai-contract";

// The Nextly versions the plugin works with are its declaration's: one range,
// which `nextly plugins add` reads before any code runs and the definition
// below states, so the two can't differ.
import {
  nextly as PLUGIN_DECLARATION,
  version as PLUGIN_VERSION,
} from "../package.json";

import { registerAdmin } from "./admin/register";
import { registerBudgets } from "./budgets/register";
import { registerBulk } from "./bulk/register";
import { registerCache } from "./cache/register";
import { registerInstructions } from "./instructions/register";
import { registerKeys } from "./keys/register";
import { registerLedger } from "./ledger/register";
import { AI_PLUGIN_NAME } from "./name";
import { registerOperations } from "./operations/register";
import { isSetUp, NOT_SET_UP_NOTE, resolveOptions } from "./options";
import { AI_PERMISSIONS } from "./permissions";
import { pipelineSiteOf, registerPipeline } from "./pipeline/register";
import { pipelineRunner } from "./pipeline/runner";
import { gatherContributions, type FolderRegister } from "./plugin-builder";
import { createAIProvider } from "./provider";
import { providerHost, type FetchFunction } from "./providers/catalog";
import { registerRoles } from "./roles/register";
import { createAIRuntime, type AIRunner, type AIRuntime } from "./runtime";
import { aiSchema } from "./schema/definition";
import { SCHEMA_VERSION } from "./schema/tables";
import { registerSettings } from "./settings/register";
import { registerSuggestions } from "./suggestions/register";
import { registerTestMyKey } from "./test-my-key/register";
import { registerVersions } from "./versions/register";

/**
 * Every folder's register, in the order their contributions are joined. Each
 * folder adds its own routes, jobs and collections from inside itself, so
 * this list is the only place the package's parts meet.
 */
const FOLDERS: readonly FolderRegister[] = [
  registerRoles,
  registerKeys,
  registerPipeline,
  registerLedger,
  registerBudgets,
  registerSuggestions,
  registerVersions,
  registerCache,
  registerInstructions,
  registerBulk,
  registerTestMyKey,
  registerOperations,
  registerSettings,
  registerAdmin,
];

/**
 * How long core's transport lets one provider request run: one try's 60
 * seconds (`CALL_LIMITS.perAttemptMs`) and a margin. Declared in the
 * package's `access.timeoutSeconds` too, where a site reads it before it
 * installs the package.
 */
const OUTBOUND_TIMEOUT_SECONDS = 75;

/**
 * The transport core gives the plugin at its start, `ctx.fetch`. Core gives it
 * to a plugin that declares outbound hosts, and this one declares one for each
 * configured provider; a set-up start without it is refused here rather than
 * left to fail at a first request.
 */
function transportOf(ctx: PluginContext): FetchFunction {
  if (ctx.fetch === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-plugin-transport-missing" },
    });
  }
  return ctx.fetch;
}

/**
 * The plugin `ai(...)` returns.
 *
 * Every provider request goes out through core's plugin transport, the
 * `ctx.fetch` the plugin is given at its start: the plugin declares the
 * configured providers' hosts as its outbound hosts and no other, and core
 * resolves each name itself, vets every address it answers with, and sends
 * the request to the address it vetted. Which addresses may be reached is the
 * transport's to decide, with the site owner's own rules for private hosts:
 * the plugin refuses none at its start, and a request the transport refuses
 * fails naming the provider and its address (`providers/reach.ts`).
 *
 * The plugin provides core's "ai" capability (core refuses a second package
 * offering it, naming both), registers the three AI permissions, owns the
 * package's tables, and calls each folder's register.
 */
export function aiPlugin(
  options: unknown,
  // The runner every run goes through: the run pipeline, over the site the
  // plugin started in, made at the first run, after the start. Given here
  // rather than set at the start, so a test can pass the pipeline with its
  // own limits, or the direct runner, and keep it.
  initialRunner: (runtime: AIRuntime) => AIRunner = runtime =>
    pipelineRunner(runtime, { site: pipelineSiteOf(runtime) })
): PluginDefinition {
  const resolved = resolveOptions(options);
  const setUp = isSetUp(resolved);
  const runtime = createAIRuntime(resolved, initialRunner);
  const provider = createAIProvider(runtime);
  const { contributions, initHooks } = gatherContributions(FOLDERS, runtime, {
    services: { [AI_SERVICE]: () => provider },
    permissions: AI_PERMISSIONS,
    schema: aiSchema,
  });
  return definePlugin({
    name: AI_PLUGIN_NAME,
    version: PLUGIN_VERSION,
    nextly: PLUGIN_DECLARATION.core,
    provides: [AI_CAPABILITY],
    schemaVersion: SCHEMA_VERSION,
    // The configured providers' hosts, each once: the only hosts `ctx.fetch`
    // may reach, listed where a reviewer reads them. The time limit covers
    // one try at a model, 60 seconds and a margin: the pipeline stops each
    // try itself at 60 seconds and the whole call at 150, so this is only
    // the transport's backstop, set past the pipeline's own limit so the
    // pipeline's, which it can retry within, is the one that fires.
    //
    // Not set up, the plugin has no provider to reach, so it declares no host
    // and is given no transport: nothing it does can call out.
    ...(setUp
      ? {
          capabilities: {
            net: {
              outbound: [...new Set(resolved.providers.map(providerHost))],
              timeoutSeconds: OUTBOUND_TIMEOUT_SECONDS,
            },
          },
        }
      : {}),
    contributes: contributions,
    init: async ctx => {
      if (setUp) {
        runtime.useTransport(transportOf(ctx));
      } else {
        // Said at each start, so the owner learns why AI is off from the log
        // as well as from the AI settings.
        ctx.logger.warn(NOT_SET_UP_NOTE);
      }
      for (const hook of initHooks) await hook(ctx);
    },
  });
}

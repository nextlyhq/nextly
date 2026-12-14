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
import { resolveOptions } from "./options";
import { AI_PERMISSIONS } from "./permissions";
import { registerPipeline } from "./pipeline/register";
import { gatherContributions, type FolderRegister } from "./plugin-builder";
import { createAIProvider, pipelinePendingRunner } from "./provider";
import { providerHost, type FetchFunction } from "./providers/catalog";
import { assertProvidersReachable } from "./providers/reach";
import { registerRoles } from "./roles/register";
import { createAIRuntime, type AIRunner, type AIRuntime } from "./runtime";
import { aiSchema } from "./schema/definition";
import { SCHEMA_VERSION } from "./schema/tables";
import { registerSuggestions } from "./suggestions/register";
import { registerTestMyKey } from "./test-my-key/register";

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
  registerCache,
  registerInstructions,
  registerBulk,
  registerTestMyKey,
  registerOperations,
  registerAdmin,
];

/**
 * The transport core gives the plugin at its start, `ctx.fetch`. Core gives it
 * to a plugin that declares outbound hosts, and this one always declares at
 * least one, since the options name at least one provider; a start without it
 * is refused here rather than left to fail at a first request.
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
 * the request to the address it vetted. A host the owner didn't configure is
 * refused, and so is an address inside the network (a private range, the
 * cloud metadata address), except `localhost` while the site runs in
 * development or a test, where core allows it for a model on the same
 * machine.
 *
 * The plugin provides core's "ai" capability (core refuses a second package
 * offering it, naming both), registers the three AI permissions, owns the
 * package's tables, and calls each folder's register.
 */
export function aiPlugin(
  options: unknown,
  // The runner a run starts with: the pipeline-pending one, which refuses a
  // task until the pipeline replaces it. The package's own tests pass the
  // direct runner here to reach a provider through core's run.
  initialRunner: (runtime: AIRuntime) => AIRunner = pipelinePendingRunner
): PluginDefinition {
  const resolved = resolveOptions(options);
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
    // may reach, listed where a reviewer reads them.
    capabilities: {
      net: { outbound: [...new Set(resolved.providers.map(providerHost))] },
    },
    contributes: contributions,
    init: async ctx => {
      // Before anything starts: a provider the transport would refuse stops
      // the start, naming it, rather than failing its first run.
      assertProvidersReachable(resolved.providers);
      runtime.useTransport(transportOf(ctx));
      for (const hook of initHooks) await hook(ctx);
    },
  });
}

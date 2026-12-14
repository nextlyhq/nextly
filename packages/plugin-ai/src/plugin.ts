import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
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
import type { FetchFunction } from "./guard/guarded-fetch";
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
 * The plugin `ai(...)` returns, with the transport its requests go out
 * through. The transport is a parameter so the package's own tests can answer
 * from recorded responses; the guard sits between it and every provider
 * either way.
 *
 * The plugin provides core's "ai" capability (core refuses a second package
 * offering it, naming both), registers the three AI permissions, owns the
 * package's tables, and calls each folder's register.
 */
export function aiPlugin(
  options: unknown,
  transport: FetchFunction,
  // The runner a run starts with: the pipeline-pending one, which refuses a
  // task until the pipeline replaces it. The package's own tests pass the
  // direct runner here to reach a provider through core's run.
  initialRunner: (runtime: AIRuntime) => AIRunner = pipelinePendingRunner
): PluginDefinition {
  const resolved = resolveOptions(options);
  const runtime = createAIRuntime(resolved, transport, initialRunner);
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
    contributes: contributions,
    init: async ctx => {
      for (const hook of initHooks) await hook(ctx);
    },
  });
}

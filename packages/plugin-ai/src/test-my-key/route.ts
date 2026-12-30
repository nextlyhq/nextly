import { respondAction, type PluginRoute } from "@nextlyhq/plugin-sdk";

import { MANAGE_AI_SETTINGS } from "../keys/routes";
import type { AIRuntime } from "../runtime";

import { testKeys } from "./started";

/** A key test's answer is the settings', for those who manage them. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/**
 * `POST /test`, the AI settings' Test my key: asks for "Manage AI settings"
 * in the route itself, before anything is read or sent, whatever the budgets
 * say. A check that fails is part of the answer, not a failure of the
 * request: the answer is `{ message, report }`, the report's lines each
 * passed, failed or not tested.
 */
export function keyTestRoutes(runtime: AIRuntime): PluginRoute[] {
  return [
    {
      method: "POST",
      path: "/test",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (_req, ctx) => {
        const report = await testKeys(runtime, {
          personId: ctx.user?.id ?? null,
          // Attribution only: a person in the admin, or an API key.
          startedBy: ctx.caller?.authMethod === "api-key" ? "api" : "admin",
        });
        const failures = report.checks.filter(
          check => check.result === "failed"
        ).length;
        return respondAction(
          failures === 0
            ? "Every check passed."
            : `${failures} of ${report.checks.length} checks failed.`,
          { report },
          PRIVATE
        );
      },
    },
  ];
}

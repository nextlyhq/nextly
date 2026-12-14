/**
 * Type-level test: the operations seam is re-exported from the SDK boundary.
 * A plugin declares an operation with `defineOperation` and lists it in
 * `contributes.operations`; its examples, `plan` and `run` are typed by its
 * own schemas; and it never names where it comes from, which the plugin that
 * lists it decides. Checked by `tsc --noEmit` (check-types).
 *
 * Each `@ts-expect-error` below is paired with an assertion the checker
 * evaluates, so a directive that went on suppressing an unrelated error would
 * leave that assertion failing.
 */
import { expectTypeOf } from "vitest";

import {
  defineOperation,
  definePlugin,
  type Door,
  type OperationDefinition,
  type OperationEffects,
  type PluginContributions,
  type RiskLevel,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

const exportPages = defineOperation({
  id: "pages.export",
  version: 1,
  command: ["pages", "export"],
  aliases: [],
  summary: "Export pages",
  description: "Lists every page the person may read. Changes nothing.",
  input: z.object({ limit: z.number().optional() }),
  output: z.object({ titles: z.array(z.string()) }),
  level: "read",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: { kind: "permission", name: "read-pages" },
  dryRun: false,
  long: false,
  examples: [{ summary: "Ten pages", input: { limit: 10 } }],
  exitCodes: [],
  stability: "experimental",
  run(context, input) {
    // Typed by the operation's own input schema, and handed the person's
    // context.
    expectTypeOf(input).toEqualTypeOf<{ limit?: number | undefined }>();
    expectTypeOf(context).toHaveProperty("access");
    expectTypeOf(context).toHaveProperty("site");
    return Promise.resolve({ titles: [] });
  },
});

// A declaration fits the list `contributes.operations` holds, through the
// plugin entry point.
expectTypeOf(exportPages).toExtend<OperationDefinition>();
expectTypeOf<
  NonNullable<PluginContributions["operations"]>[number]
>().toEqualTypeOf<OperationDefinition>();
definePlugin({
  name: "@acme/pages",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { operations: [exportPages] },
});

// The facts a declaration states.
expectTypeOf<RiskLevel>().toEqualTypeOf<
  "read" | "draft" | "change" | "critical"
>();
expectTypeOf<Door>().toEqualTypeOf<"local" | "deploy" | "site" | "chat">();
expectTypeOf<keyof OperationEffects>().toEqualTypeOf<
  "destroys" | "idempotent" | "outside" | "spendsAi"
>();

// A plugin never names where its operation comes from.
expectTypeOf<OperationDefinition>().not.toHaveProperty("source");
defineOperation({
  ...exportPages,
  // @ts-expect-error The plugin that lists an operation is where it comes from.
  source: { kind: "core" },
});

// An example is checked against the input schema.
expectTypeOf<{ limit: string }>().not.toExtend<{
  limit?: number | undefined;
}>();
defineOperation({
  ...exportPages,
  // @ts-expect-error `limit` is a number in the input schema.
  examples: [{ summary: "Ten", input: { limit: "10" } }],
});

/**
 * Type-level test: the operations seam is re-exported from the SDK boundary.
 * A plugin declares an operation with `defineOperation` and lists it in
 * `contributes.operations`; its examples, `plan` and `run` are typed by its
 * own schemas; and it never names where it comes from, which the plugin that
 * lists it decides. Checked by `tsc --noEmit` (check-types).
 *
 * The one `@ts-expect-error` below is paired with an assertion the checker
 * evaluates, so a directive that went on suppressing an unrelated error would
 * leave that assertion failing; the examples' typing is asserted on types read
 * from the declaration, with no directive at all.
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

/** The schemas of the operation below, named so its types can be read from them. */
const exportInput = z.object({ limit: z.number().optional() });
const exportOutput = z.object({ titles: z.array(z.string()) });

const exportPages = defineOperation({
  id: "pages.export",
  version: 1,
  command: ["pages", "export"],
  aliases: [],
  summary: "Export pages",
  description: "Lists every page the person may read. Changes nothing.",
  input: exportInput,
  output: exportOutput,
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
    expectTypeOf(input).toEqualTypeOf<z.output<typeof exportInput>>();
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

// An example is checked against the input schema. What an example's input
// may be is read from the declaration `defineOperation` returned, and from the
// parameter it takes for these schemas, never written out here: a seam that
// stopped carrying the schema's type to the examples makes it `unknown`, and
// each assertion below fails.
type DeclaredExampleInput = (typeof exportPages)["examples"][number]["input"];
type AcceptedExampleInput = Parameters<
  typeof defineOperation<typeof exportInput, typeof exportOutput>
>[0]["examples"][number]["input"];
expectTypeOf<DeclaredExampleInput>().toEqualTypeOf<
  z.input<typeof exportInput>
>();
expectTypeOf<AcceptedExampleInput>().toEqualTypeOf<
  z.input<typeof exportInput>
>();
// `limit` is a number in the input schema, so text is refused and a number
// accepted (the control).
expectTypeOf<{ limit: string }>().not.toExtend<AcceptedExampleInput>();
expectTypeOf<{ limit: number }>().toExtend<AcceptedExampleInput>();

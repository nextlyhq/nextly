/**
 * The facts an operation must declare are required by its type, so a
 * declaration that leaves one out does not compile. The checker evaluates
 * each assertion below; a field made optional, or a new required field,
 * fails the equality by name.
 */
import { expectTypeOf } from "vitest";
import { z } from "zod";

import {
  defineOperation,
  type OperationDefinition,
  type OperationRun,
  type OperationRunInput,
} from "../definition";
import { levelForRun, type RunLevel } from "../levels";
import type { ListedOperation } from "../list";

/** The keys of `T` that a value must have. */
type RequiredKeys<T> = {
  [K in keyof T]-?: Record<string, never> extends Pick<T, K> ? never : K;
}[keyof T];

/** The keys of `T` a value may leave out. */
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;

expectTypeOf<RequiredKeys<OperationDefinition>>().toEqualTypeOf<
  | "id"
  | "version"
  | "command"
  | "aliases"
  | "summary"
  | "description"
  | "input"
  | "output"
  | "level"
  | "effects"
  | "doors"
  | "permission"
  | "dryRun"
  | "long"
  | "examples"
  | "exitCodes"
  | "source"
  | "stability"
  | "run"
>();

// Off unless declared, or only present to replace a derived value.
expectTypeOf<OptionalKeys<OperationDefinition>>().toEqualTypeOf<
  | "raise"
  | "chatExposed"
  | "toolName"
  | "toolNameAliases"
  | "docs"
  | "printsSecret"
  | "personOnly"
  | "pageOnly"
  | "handsOver"
  | "content"
  | "positional"
  | "retiredFlags"
  | "plan"
  | "text"
  | "secretInputs"
  | "showsSiteData"
  | "savesDraftsOnly"
  | "codingTools"
>();

// Each effect is required too.
expectTypeOf<RequiredKeys<OperationDefinition["effects"]>>().toEqualTypeOf<
  "destroys" | "idempotent" | "outside" | "spendsAi"
>();

// At least one example: an empty list is not one.
expectTypeOf<readonly []>().not.toExtend<OperationDefinition["examples"]>();

// The schemas type the rest of the declaration: an example is the input as
// written, and a raise rule reads the input as parsed.
const update = defineOperation({
  id: "content.update",
  version: 1,
  command: ["content", "update"],
  aliases: [],
  summary: "Update entries",
  description: "Saves changes to entries as drafts.",
  input: z.object({ ids: z.array(z.string()), limit: z.number().default(20) }),
  output: z.object({ updated: z.number() }),
  level: "draft",
  raise: [
    {
      when: "more than 25",
      level: "change",
      applies: ({ input }) => input.ids.length > 25,
    },
  ],
  effects: {
    destroys: true,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: { kind: "permission", name: "update-posts" },
  dryRun: true,
  long: false,
  examples: [{ summary: "One entry", input: { ids: ["1"] } }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: () => Promise.resolve({ steps: [], triggers: [], target: {} }),
  run: (_context, input) => Promise.resolve({ updated: input.ids.length }),
});
expectTypeOf(update.examples[0].input).toEqualTypeOf<{
  ids: string[];
  limit?: number | undefined;
}>();
expectTypeOf<
  Parameters<NonNullable<typeof update.raise>[number]["applies"]>[0]
>().toEqualTypeOf<OperationRun<{ ids: string[]; limit: number }>>();

// A typed declaration fits in the list's untyped one.
expectTypeOf(update).toExtend<OperationDefinition>();

// The list's view of an operation decides a run's level as its declaration
// does.
declare const listedOp: ListedOperation;
expectTypeOf(levelForRun(listedOp, { input: {} })).toEqualTypeOf<RunLevel>();

// Its own code reads the input as parsed, and answers with the output's shape.
expectTypeOf<Parameters<typeof update.run>[1]>().toEqualTypeOf<{
  ids: string[];
  limit: number;
}>();
expectTypeOf<ReturnType<typeof update.run>>().toEqualTypeOf<
  Promise<{ updated: number }>
>();

// A long operation's own code answers its background run's input, never its output: the run
// path records the run and hands its ID back, and the result comes later, in the output's shape.
const exportAll = defineOperation({
  ...update,
  id: "content.export",
  command: ["content", "export"],
  long: true,
  run: (_context, input) => Promise.resolve({ ids: input.ids }),
});
expectTypeOf<ReturnType<typeof exportAll.run>>().toEqualTypeOf<
  Promise<OperationRunInput>
>();
expectTypeOf(exportAll.long).toEqualTypeOf<true>();
// And still fits in the list's untyped declaration beside short ones.
expectTypeOf(exportAll).toExtend<OperationDefinition>();
// A short operation's `run` keeps the output's shape: the run input is not one.
expectTypeOf<OperationRunInput>().not.toExtend<
  Awaited<ReturnType<typeof update.run>>
>();

// What the list shows a door holds none of an operation's own code, so a door
// can only run one through the list's run path.
expectTypeOf<
  Extract<keyof ListedOperation, "plan" | "run">
>().toEqualTypeOf<never>();

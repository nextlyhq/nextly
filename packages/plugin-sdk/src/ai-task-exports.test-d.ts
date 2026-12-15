/**
 * Type-level test: the AI task surface is re-exported from the SDK boundary,
 * a declaration says what the task needs and where its result goes, and a
 * task's context holds the content API and nothing that reaches a model, a
 * key or the network. Checked by `tsc --noEmit` (check-types).
 *
 * Each `@ts-expect-error` below has a control: the same access written
 * against a type that does have the member compiles. A directive still
 * accepts any error on its line, so each property it shows is also pinned by
 * an assertion the checker evaluates: the role union, the context's and the
 * reader's keys, and how many arguments each read takes.
 */
import { expectTypeOf } from "vitest";

import {
  defineAITask,
  type AITaskAbilities,
  type AITaskContentReader,
  type AITaskContext,
  type AITaskCostHint,
  type AITaskDeclaration,
  type AITaskPerson,
  type AITaskResultTarget,
  type AITaskShape,
  type PluginCollectionService,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

const altText = defineAITask({
  name: "alt-text",
  version: 1,
  title: "Alt text",
  description: "Describes an image for people who can't see it.",
  input: z.object({ image: z.string() }),
  output: z.object({ alt: z.string() }),
  role: "vision",
  abilities: { structuredOutput: true, imageInput: true },
  instructions: "Describe the image in one sentence.",
  reads: ["image", "title"],
  resultGoesTo: "suggestion",
  cacheable: true,
  bulk: true,
  costHint: { inputTokens: 800, outputTokens: 40 },
  toResult(output, ctx) {
    // Typed by the task's own output shape, and handed the context.
    expectTypeOf(output).toEqualTypeOf<{ alt: string }>();
    expectTypeOf(ctx).toEqualTypeOf<AITaskContext>();
    return output.alt;
  },
});

// A declaration fits the list `contributes.aiTasks` holds.
expectTypeOf(altText).toMatchTypeOf<AITaskDeclaration>();
expectTypeOf<AITaskShape>().not.toBeAny();
expectTypeOf<AITaskAbilities>().toHaveProperty("imageInput");
expectTypeOf<AITaskCostHint>().toHaveProperty("outputTokens");

// Where a result goes is one of three, and nothing else.
expectTypeOf<AITaskResultTarget>().toEqualTypeOf<
  "suggestion" | "draft" | "caller"
>();
defineAITask({
  name: "publish-it",
  version: 1,
  title: "x",
  description: "x",
  input: z.object({}),
  output: z.object({}),
  role: "writer",
  instructions: "x",
  // @ts-expect-error A task never publishes: "publish" is not a result target.
  resultGoesTo: "publish",
});

// A role is one the site maps to a model.
defineAITask({
  name: "guess",
  version: 1,
  title: "x",
  description: "x",
  input: z.object({}),
  output: z.object({}),
  // @ts-expect-error "telepathy" is no model role.
  role: "telepathy",
  instructions: "x",
  resultGoesTo: "caller",
});
// Evaluated: the roles are exactly the five the site maps, and "telepathy"
// is not one of them.
expectTypeOf<AITaskDeclaration["role"]>().toEqualTypeOf<
  "fast" | "writer" | "vision" | "embedding" | "image"
>();
expectTypeOf<"telepathy">().not.toExtend<AITaskDeclaration["role"]>();

// The context: the content API, and nothing that reaches a model, a key or
// the network.
declare const ctx: AITaskContext;
expectTypeOf(ctx).toHaveProperty("content");
expectTypeOf<keyof AITaskContext>().toEqualTypeOf<"content">();

/** The control: a context that did carry these would let each line compile. */
declare const leaky: AITaskContext & {
  provider: unknown;
  apiKey: string;
  fetch: typeof fetch;
  services: unknown;
};
void leaky.provider;
void leaky.apiKey;
void leaky.fetch;
void leaky.services;

// @ts-expect-error A task's context holds no provider.
void ctx.provider;
// @ts-expect-error A task's context holds no key.
void ctx.apiKey;
// @ts-expect-error A task's context holds no network client.
void ctx.fetch;
// @ts-expect-error A task's context holds no services namespace, through
// which another plugin's provider could be reached.
void ctx.services;

// The content a task reads: four reads, made as the person, and no write.
expectTypeOf<keyof AITaskContentReader>().toEqualTypeOf<
  "listEntries" | "findEntryById" | "count" | "findSingle"
>();
expectTypeOf<AITaskPerson>().toHaveProperty("id");

/**
 * The controls: the collection service a plugin's own code holds does take
 * the options and does delete, so the two expected errors below are about
 * the task's reader, not about the call.
 */
declare const service: PluginCollectionService;
void service.listEntries("posts", {}, { as: "system" });
void service.deleteEntry;

// @ts-expect-error A task cannot ask to read as the system: no options argument.
void ctx.content.listEntries("posts", {}, { as: "system" });
// @ts-expect-error A task's reader cannot delete.
void ctx.content.deleteEntry;

// Evaluated: no read takes a third argument, so none takes the service's
// options. The service's own read does take `{ as: "system" }` third; the
// task's reader does not.
expectTypeOf<
  Parameters<AITaskContentReader["listEntries"]>["length"]
>().toEqualTypeOf<1 | 2>();
expectTypeOf<
  Parameters<AITaskContentReader["findEntryById"]>["length"]
>().toEqualTypeOf<2>();
expectTypeOf<
  Parameters<AITaskContentReader["count"]>["length"]
>().toEqualTypeOf<1 | 2>();
expectTypeOf<
  Parameters<AITaskContentReader["findSingle"]>["length"]
>().toEqualTypeOf<1 | 2>();
type ReadAsSystem = [string, {}, { as: "system" }];
expectTypeOf<ReadAsSystem>().toExtend<
  Parameters<PluginCollectionService["listEntries"]>
>();
expectTypeOf<ReadAsSystem>().not.toExtend<
  Parameters<AITaskContentReader["listEntries"]>
>();

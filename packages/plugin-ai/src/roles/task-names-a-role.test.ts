/**
 * A task names a role, never a model: the declaration a plugin writes, and
 * the reference core hands the package for a run, carry a role and no model.
 * The type checker evaluates each assertion (`check-types` covers tests); the
 * runtime half only keeps the file a discovered suite.
 */
import type { AITaskDeclaration } from "@nextlyhq/plugin-sdk";
import type { AIModelRole, AIProviderRunRequest } from "nextly/ai-contract";
import { describe, expectTypeOf, it } from "vitest";

describe("a task", () => {
  it("declares a role, of the five, and no model", () => {
    expectTypeOf<AITaskDeclaration["role"]>().toEqualTypeOf<AIModelRole>();
    expectTypeOf<
      Extract<keyof AITaskDeclaration, "model" | "provider" | "apiKey">
    >().toEqualTypeOf<never>();
  });

  it("reaches the package for a run by its role, naming no model", () => {
    type Task = AIProviderRunRequest["task"];
    expectTypeOf<Task["role"]>().toEqualTypeOf<AIModelRole>();
    expectTypeOf<
      Extract<keyof Task, "model" | "provider" | "apiKey">
    >().toEqualTypeOf<never>();
  });
});

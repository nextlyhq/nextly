/**
 * The AI task registry: what a start records from the plugins it starts, the
 * refusals that stop a start, and the context a task's result function gets.
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { recordedAITasks } from "../../../domains/ai/ai-task-list";
import { NextlyError } from "../../../errors/nextly-error";
import type { PluginDefinition } from "../../plugin-context";
import {
  collectAITasks,
  createAITaskContext,
  forgetAITaskRegistry,
  recordStartedAITasks,
  registeredAITask,
} from "../registry";
import type { AITaskDeclaration } from "../types";

function task(over: Partial<AITaskDeclaration> = {}): AITaskDeclaration {
  return {
    name: "alt-text",
    version: 1,
    title: "Alt text",
    description: "Describes an image for people who can't see it.",
    input: z.object({ image: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "vision",
    instructions: "Describe the image in one sentence.",
    resultGoesTo: "suggestion",
    ...over,
  };
}

function plugin(
  name: string,
  aiTasks: unknown[],
  over: Partial<PluginDefinition> = {}
): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: { aiTasks: aiTasks as AITaskDeclaration[] },
    ...over,
  } as PluginDefinition;
}

/** The refusal's reason and what it names, for the start that throws it. */
function refusalOf(fn: () => unknown): Record<string, unknown> | undefined {
  try {
    fn();
  } catch (error) {
    if (NextlyError.is(error)) return error.logContext ?? {};
    throw error;
  }
  return undefined;
}

afterEach(() => forgetAITaskRegistry());

describe("the AI tasks a start records", () => {
  it("keeps two owners' tasks of one name apart, by owner-qualified name", () => {
    const tasks = collectAITasks([
      plugin("@test/seo", [task()]),
      plugin("@test/media", [task({ resultGoesTo: "caller" })]),
    ]);
    expect(tasks.map(t => [t.owner, t.name])).toEqual([
      ["@test/seo", "alt-text"],
      ["@test/media", "alt-text"],
    ]);
  });

  it("records them for the AI contract, with where each result goes", () => {
    recordStartedAITasks([
      plugin("@test/seo", [task()]),
      plugin("@test/media", [
        task({ name: "caption", resultGoesTo: "caller" }),
      ]),
    ]);
    expect(recordedAITasks()).toEqual([
      {
        owner: "@test/seo",
        name: "alt-text",
        role: "vision",
        writesToTarget: true,
      },
      {
        owner: "@test/media",
        name: "caption",
        role: "vision",
        writesToTarget: false,
      },
    ]);
    // Looked up by owner and name, so the other owner's task is never the one found.
    expect(registeredAITask("@test/media", "caption")?.resultGoesTo).toBe(
      "caller"
    );
    expect(registeredAITask("@test/media", "alt-text")).toBeUndefined();
  });

  it("leaves out a turned-off plugin's tasks, and forgets the last start's", () => {
    recordStartedAITasks([plugin("@test/seo", [task()])]);
    recordStartedAITasks([
      plugin("@test/seo", [task()], { enabled: false }),
      plugin("@test/media", [task({ name: "caption" })]),
    ]);
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/media/caption",
    ]);
    expect(registeredAITask("@test/seo", "alt-text")).toBeUndefined();
  });

  it("records none for a start whose plugins declare none", () => {
    recordStartedAITasks([plugin("@test/seo", [task()])]);
    recordStartedAITasks([plugin("@test/plain", [])]);
    expect(recordedAITasks()).toEqual([]);
  });
});

describe("a start refuses", () => {
  it("one owner's two tasks of the same name, naming both", () => {
    expect(
      refusalOf(() =>
        collectAITasks([plugin("@test/seo", [task(), task({ version: 2 })])])
      )
    ).toMatchObject({
      reason: "ai-task-name-taken",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it("a task with no output shape, naming it and its owner", () => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/seo", [task({ output: undefined as never })]),
        ])
      )
    ).toMatchObject({
      reason: "ai-task-no-output",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it.each([
    ["none", undefined],
    ["one no model answers", "telepathy"],
  ])("a task with %s as its role, naming it and its owner", (_what, role) => {
    expect(
      refusalOf(() =>
        collectAITasks([plugin("@test/seo", [task({ role: role as never })])])
      )
    ).toMatchObject({
      reason: "ai-task-no-role",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it("nothing from a turned-off plugin, whose tasks are not read", () => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/seo", [task(), task()], { enabled: false }),
        ])
      )
    ).toBeUndefined();
  });
});

describe("the context a task's result function gets", () => {
  it("holds the content API and nothing that reaches a model, a key or the network", async () => {
    const content = { find: async () => ({ items: [] }) };
    const ctx = createAITaskContext({ content: content as never });
    // A task that goes looking for anything beyond the content API.
    const looking = task({
      toResult: (_output, context) => {
        const found: string[] = [];
        const seen = context as unknown as Record<string, unknown>;
        for (const key of Object.keys(seen))
          if (key !== "content") found.push(key);
        for (const name of [
          "provider",
          "key",
          "apiKey",
          "fetch",
          "env",
          "services",
          "plugins",
        ]) {
          if (name in seen) found.push(name);
        }
        return found;
      },
    });
    expect(await looking.toResult?.({ alt: "x" }, ctx)).toEqual([]);
    expect(Object.keys(ctx)).toEqual(["content"]);
    expect(ctx.content).toBe(content);
    // Frozen, so a task cannot add what it was not given.
    expect(Object.isFrozen(ctx)).toBe(true);
  });
});

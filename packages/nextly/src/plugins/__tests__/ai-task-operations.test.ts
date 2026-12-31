/**
 * The operations the plugin that provides AI makes from every plugin's AI
 * tasks (`contributes.aiTaskOperations`), as the one list is given them.
 *
 * What separates a correct seam from a plausible broken one: one that hands the
 * maker its own plugin's tasks alone; one that joins two plugins' tasks of one
 * name; one that asks any plugin that carries a maker, or asks it with AI off;
 * and one that adds what it answers past the list's own checks.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { aiPluginsForStart } from "../../domains/ai/ai-switch";
import { NextlyError } from "../../errors/nextly-error";
import { CORE_OPERATIONS } from "../../operations/core";
import { assembleOperationList } from "../../operations/list";
import { collectAITasks } from "../ai-tasks/registry";
import type { AITaskDeclaration, AITaskOfPlugin } from "../ai-tasks/types";
import { definePlugin } from "../define-plugin";
import type { PluginDefinition } from "../plugin-context";
import {
  pluginOperationSources,
  type PluginOperationDefinition,
} from "../plugin-operations";

import { pagesOperations } from "./fixtures/pages-operations-plugin";

const AI = "@nextly-test/plugin-ai";

const altText: AITaskDeclaration = {
  name: "alt-text",
  version: 1,
  title: "Alt text",
  description: "Describes an image.",
  input: z.object({ image: z.string() }),
  output: z.object({ alt: z.string() }),
  role: "vision",
  instructions: "Describe the image in one sentence.",
  resultGoesTo: "caller",
};

/** One operation for each task, named by its owner and its name, that needs `permission`. */
const maker = (permission = "use-ai") =>
  vi.fn((tasks: readonly AITaskOfPlugin[]): PluginOperationDefinition[] =>
    tasks.map(({ owner, name }) => ({
      ...pagesOperations().importPages,
      id: `ai.tasks.${owner}.${name}`,
      command: ["ai", "tasks", owner, name],
      permission: { kind: "permission", name: permission },
    }))
  );

function aiPlugin(
  makes: ReturnType<typeof maker>,
  provides = ["ai"]
): PluginDefinition {
  return definePlugin({
    name: AI,
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides,
    contributes: {
      permissions: [{ action: "use", resource: "ai", label: "Use AI" }],
      aiTaskOperations: makes,
    },
  });
}

const withTask = (name: string): PluginDefinition =>
  definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { aiTasks: [altText] },
  });

const listOf = (plugins: readonly PluginDefinition[]) =>
  assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources(plugins),
  });

/** The IDs of the plugins' operations on the list. */
const added = async (plugins: readonly PluginDefinition[]) =>
  (await listOf(plugins)).operations
    .filter(op => op.source.kind === "plugin")
    .map(op => op.id);

describe("AI tasks as operations", () => {
  it("are one operation each, two plugins' of one name too, all from the plugin that provides AI", async () => {
    const list = await listOf([
      withTask("first"),
      aiPlugin(maker()),
      withTask("second"),
    ]);
    const made = list.operations.filter(op => op.source.kind === "plugin");
    expect(made.map(op => op.id)).toEqual([
      "ai.tasks.first.alt-text",
      "ai.tasks.second.alt-text",
    ]);
    for (const op of made) {
      expect(op.source).toEqual({ kind: "plugin", name: AI });
    }
  });

  it("are none on a site no plugin gives AI, and none for a plugin turned off", async () => {
    expect(await added([withTask("first")])).toEqual([]);
    expect(
      await added([{ ...withTask("first"), enabled: false }, aiPlugin(maker())])
    ).toEqual([]);
  });

  it("are none while AI is turned off, and nothing is asked for them", async () => {
    const makes = maker();
    const plugins = [withTask("first"), aiPlugin(makes)];
    expect(
      await added(aiPluginsForStart(plugins, { environment: {} }))
    ).toEqual(["ai.tasks.first.alt-text"]);
    makes.mockClear();
    expect(
      await added(
        aiPluginsForStart(plugins, { environment: { NEXTLY_AI: "off" } })
      )
    ).toEqual([]);
    expect(makes).not.toHaveBeenCalled();
  });

  it("are not asked of a plugin that doesn't provide AI", async () => {
    const makes = maker();
    expect(await added([withTask("first"), aiPlugin(makes, [])])).toEqual([]);
    expect(makes).not.toHaveBeenCalled();
  });

  it("are made of no declaration the start refuses, so the start is what names it", async () => {
    const makes = maker();
    const broken = {
      ...withTask("first"),
      contributes: {
        aiTasks: [undefined, "x", {}, { name: "" }, altText, altText],
      },
    } as unknown as PluginDefinition;
    expect(await added([broken, aiPlugin(makes)])).toEqual([
      "ai.tasks.first.alt-text",
    ]);
    expect(() => collectAITasks([broken])).toThrow();
  });

  it("are held to the list's checks, as the plugin's own are", async () => {
    const error = await listOf([
      withTask("first"),
      aiPlugin(maker("update-everything")),
    ]).then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    if (!NextlyError.is(error)) throw new Error("the list started");
    expect(String(error.logContext?.problems)).toContain(
      'its permission "update-everything" is not one the plugin declares'
    );
  });
});

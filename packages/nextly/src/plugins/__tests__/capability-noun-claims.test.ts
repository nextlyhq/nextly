/**
 * Core keeps the `ai` noun as part of the AI contract, and the plugin that provides the "ai"
 * capability fills it with its own operations (`nextly ai roles set`). Only that plugin, and only
 * verbs of its own: core's `ai setup`, `ai test` and `ai status` stay core's, and a plugin that
 * provides nothing gets the refusal every core noun gets.
 *
 * What separates a correct rule from a plausible broken one: a rule that opens `ai` to every
 * plugin, one that keys on the plugin's name rather than what it provides, and one that lets the
 * provider take a verb core keeps.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import { CORE_OPERATIONS } from "../../operations/core";
import { assembleOperationList } from "../../operations/list";
import { definePlugin } from "../define-plugin";
import type { PluginDefinition } from "../plugin-context";
import {
  pluginOperationSources,
  type PluginOperationDefinition,
} from "../plugin-operations";

import { pagesOperations } from "./fixtures/pages-operations-plugin";

const PROVIDER = "@nextly-test/plugin-ai";

/** A plugin, providing `provides`, whose one operation reads its own data under `command`. */
function pluginWith(
  name: string,
  provides: string[],
  command: string[]
): PluginDefinition {
  const op: PluginOperationDefinition = {
    ...pagesOperations().exportPages,
    id: command.join("."),
    command,
    permission: { kind: "own-data", reason: "Reads only its own rows." },
  };
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides,
    contributes: { operations: [op] },
  });
}

/** The list's problems, or none where it starts. */
async function problemsOf(plugins: PluginDefinition[]): Promise<string[]> {
  const error = await assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources(plugins),
  }).then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (error === undefined) return [];
  if (!NextlyError.is(error)) throw error;
  return (error.logContext?.problems as unknown[]).map(String);
}

describe("the ai noun", () => {
  it("takes the AI provider's own verbs", async () => {
    expect(
      await problemsOf([pluginWith(PROVIDER, ["ai"], ["ai", "roles", "set"])])
    ).toEqual([]);
  });

  it("refuses a plugin that does not provide AI, as every core noun is refused", async () => {
    const problems = await problemsOf([
      pluginWith("@nextly-test/plugin-other", [], ["ai", "roles", "set"]),
    ]);
    expect(problems).toEqual([
      `Operation "ai.roles.set" from plugin "@nextly-test/plugin-other": its command "nextly ai roles set" leads with "ai", one of core's nouns; a plugin's commands go under a noun of its own`,
    ]);
  });

  it.each(["setup", "test", "status"])(
    "keeps core's own %s from the provider",
    async verb => {
      const problems = await problemsOf([
        pluginWith(PROVIDER, ["ai"], ["ai", verb]),
      ]);
      expect(problems).toEqual([
        `Operation "ai.${verb}" from plugin "${PROVIDER}": its command "nextly ai ${verb}" is one of core's own commands under "ai"; add a verb of its own`,
      ]);
    }
  );

  it("opens no other core noun to the provider", async () => {
    const problems = await problemsOf([
      pluginWith(PROVIDER, ["ai"], ["telemetry", "export"]),
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      `leads with "telemetry", one of core's nouns`
    );
  });
});

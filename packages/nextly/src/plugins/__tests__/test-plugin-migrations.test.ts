/**
 * A stopping point that names none of a plugin's modules is refused before
 * anything is applied, naming the modules the plugin has.
 */
import { describe, expect, it } from "vitest";

import { definePlugin } from "../define-plugin";
import { applyPluginMigrations } from "../test-plugin-migrations";

import { moduleFor } from "./fixtures/generated-plugin-module";

const PLUGIN = "stops";

/** An adapter any use of which fails the test: a refusal must come before it is touched. */
const untouchable = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(
        `the adapter was used (${String(property)}) before the refusal`
      );
    },
  }
) as { dialect: string; getDrizzle(): unknown };

describe("applyPluginMigrations' stopping point", () => {
  it("refuses a name that is none of the plugin's modules before touching the database, naming the modules it has", async () => {
    const one = await moduleFor(PLUGIN, "0001_first", 1, ["first"], []);
    const two = await moduleFor(
      PLUGIN,
      "0002_second",
      2,
      ["first", "second"],
      [one]
    );
    const plugin = definePlugin({
      name: PLUGIN,
      version: "0.0.0",
      nextly: "*",
      schemaVersion: 2,
      contributes: {
        schema: { prefix: PLUGIN, tables: [], migrations: [one, two] },
      },
    });

    const refused = await applyPluginMigrations(
      { adapter: untouchable },
      plugin,
      { through: "0003_missing" }
    ).catch((error: unknown) => error);

    expect(refused).toMatchObject({ code: "INVALID_INPUT" });
    expect((refused as Error).message).toBe(
      `The plugin "stops" has no migration module named "0003_missing". Its modules are "${one.name}", "${two.name}".`
    );
  });

  it("refuses a stopping point for a plugin that ships no modules", async () => {
    const plugin = definePlugin({
      name: "bare",
      version: "0.0.0",
      nextly: "*",
    });
    const refused = await applyPluginMigrations(
      { adapter: untouchable },
      plugin,
      { through: "0001_any" }
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: "INVALID_INPUT" });
    expect((refused as Error).message).toBe(
      'The plugin "bare" ships no migration modules to stop at "0001_any".'
    );
  });
});

/**
 * The options an update checks a newer version with, from the plugin's entry
 * in the site's config: a required option the entry does not set refuses
 * the update, and an optional one it does not set is not given.
 */
import { describe, expect, it } from "vitest";

import { CliError } from "../../errors/cli-error";

import { optionsToCheckWith } from "./listed-options";

/** A newer version asking for a colour it needs and a size it can do without. */
const MANIFEST = {
  name: "@acme/opts",
  version: "2.0.0",
  nextly: {
    plugin: {
      export: "optsPlugin",
      call: true,
      options: {
        color: { description: "The colour notes are shown in" },
        size: { description: "The size notes are shown at", required: false },
      },
    },
  },
};

/** The options checked with, for an entry that sets `values` as plain strings. */
const checkedWith = (values: Record<string, string>) =>
  optionsToCheckWith({
    listed: { local: "optsPlugin", values, unread: [], fromEnv: {} },
    manifest: MANIFEST,
    cwd: "/site",
    file: "/site/nextly.config.ts",
    name: "@acme/opts",
  });

describe("an option the newer version can do without", () => {
  it("is not given, and does not refuse the update, where the entry does not set it", () => {
    expect(checkedWith({ color: "blue" })).toEqual(["color=blue"]);
  });

  it("is given as the entry sets it", () => {
    expect(checkedWith({ color: "blue", size: "large" })).toEqual([
      "color=blue",
      "size=large",
    ]);
  });

  it("leaves a required option the entry does not set refusing the update, named alone", () => {
    let refused: unknown;
    try {
      checkedWith({});
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CliError);
    expect((refused as CliError).code).toBe("PLUGIN_UPDATE_OPTION_NOT_SET");
    expect((refused as CliError).what).toContain("needs color,");
  });
});

/**
 * A plugin's mark of where it was defined survives the boot: the definition
 * the site boots with, as `bootedPlugins()` holds it for the check a plugin's
 * email to the owners makes, still names the file that called `definePlugin`.
 *
 * What separates a correct boot from a plausible broken one: a step that
 * rebuilds a definition field by field instead of copying it, which would
 * drop the mark, and with it every first-party plugin's label.
 */
import { afterEach, describe, expect, it } from "vitest";

import { bootedPlugins } from "../../route-handler/handler-config";
import { definePlugin } from "../define-plugin";
import { definedIn } from "../defined-in";
import { bootNameOf } from "../plugin-consent";
import { createTestNextly, type TestNextly } from "../test-nextly";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe("a plugin's mark of where it was defined", () => {
  it("is still on the definition the site booted with", async () => {
    const plugin = definePlugin({
      name: "acme-boot-mark",
      version: "1.0.0",
      nextly: ">=0.0.0",
    });
    expect(definedIn(plugin)).toBe(new URL(import.meta.url).pathname);

    current = await createTestNextly({ plugins: [plugin] });

    const booted = bootedPlugins().find(
      each => bootNameOf(each) === "acme-boot-mark"
    );
    expect(booted).toBeDefined();
    expect(definedIn(booted)).toBe(definedIn(plugin));
  });
});

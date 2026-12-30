/** What a plugin may declare in `contributes.connections`, checked at start. */
import { afterEach, describe, expect, it } from "vitest";

import type { PluginContext } from "../../../plugins/plugin-context";
import {
  clearConnectionSources,
  pluginConnectionSources,
  registerConnectionSources,
  type PluginConnectionSource,
} from "../plugin-sources";

const ctx = { self: "the plugin's own" } as unknown as PluginContext;
const asked: unknown[] = [];

const declared = (
  over: Record<string, unknown> = {}
): PluginConnectionSource => ({
  name: "apps",
  title: "Apps",
  kinds: { app: { one: "app", many: "apps" } },
  list: async (given, ask) => {
    asked.push([given, ask]);
    return { rows: [], total: 0 };
  },
  standing: async () => ({ rows: [], total: 0 }),
  end: async () => ({ ended: [] }),
  ...over,
});

afterEach(() => {
  clearConnectionSources();
  asked.length = 0;
});

/** Why registering `connections` was refused, as the log says it. */
function refusalOf(connections: unknown): string {
  try {
    registerConnectionSources("@acme/ai", connections as never, ctx);
  } catch (error) {
    return String((error as { logMessage?: unknown }).logMessage);
  }
  return "taken";
}

describe("a plugin's connections", () => {
  it("are named by the plugin and asked with its context", async () => {
    registerConnectionSources("@acme/ai", [declared()], ctx);
    const [source, ...others] = pluginConnectionSources();
    expect(others).toEqual([]);
    expect(source?.name).toBe("@acme/ai:apps");
    const ask = {
      person: "ada",
      page: 1,
      limit: 5,
      signal: new AbortController().signal,
    };
    await source?.list(ask);
    expect(asked).toEqual([[ctx, ask]]);
  });

  it("of two plugins under one name are two sources", () => {
    registerConnectionSources("@acme/ai", [declared()], ctx);
    registerConnectionSources("@acme/shop", [declared()], ctx);
    expect(pluginConnectionSources().map(each => each.name)).toEqual([
      "@acme/ai:apps",
      "@acme/shop:apps",
    ]);
  });

  it.each([
    ["not a list", {}, /which is not a list/],
    ["no declaration", [null], /\[0\], which is not a declaration/],
    [
      "a name with a colon",
      [declared({ name: "a:b" })],
      /\[0\], which has no name/,
    ],
    [
      "one name twice",
      [declared(), declared()],
      /\[1\], which declares "apps" twice/,
    ],
    [
      "a title on two lines",
      [declared({ title: "Apps\nNow" })],
      /no title of one line/,
    ],
    [
      "a title that turns the text around",
      [declared({ title: "Apps\u202E" })],
      /no title of one line/,
    ],
    [
      "a line about it on two lines",
      [declared({ about: "Apps\nyou approved" })],
      /an "about" that is not one line/,
    ],
    [
      "a line about it that is too long",
      [declared({ about: "a".repeat(201) })],
      /at most 200 characters/,
    ],
    ["no kinds", [declared({ kinds: {} })], /names no kinds/],
    [
      "a kind without its words",
      [declared({ kinds: { app: { one: "app" } } })],
      /the kind "app" without its words/,
    ],
    [
      "no way to end one",
      [declared({ end: undefined })],
      /has no function "end"/,
    ],
  ])("refuse the start for %s, naming the plugin", (_name, given, why) => {
    const refused = refusalOf(given);
    expect(refused).toContain(
      'Plugin "@acme/ai" declares contributes.connections'
    );
    expect(refused).toMatch(why);
  });

  it("are taken when nothing is wrong with them", () => {
    expect(refusalOf([declared(), declared({ name: "devices" })])).toBe(
      "taken"
    );
    expect(refusalOf(undefined)).toBe("taken");
    clearConnectionSources();
    expect(refusalOf([declared({ about: "Apps you approved." })])).toBe(
      "taken"
    );
    expect(pluginConnectionSources()[0]?.about).toBe("Apps you approved.");
  });
});

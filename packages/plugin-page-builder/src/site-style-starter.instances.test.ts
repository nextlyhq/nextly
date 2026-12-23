/**
 * What the boot found about a new site, read by another copy of the module.
 *
 * The boot judges the site (`judgeStarterAtStart`) and core later asks the
 * `tokens` field's default (`firstTokensOf`) for the same definition. A
 * host's bundler can load this package more than once, and the two can then
 * run in different copies of the module. Each copy has its own module
 * state, so the finding must travel with the definition's key. Two fresh
 * copies of the module stand in for that here.
 */
import { DEFAULT_FLUID_RANGE } from "@nextlyhq/blocks-engine";
import { describe, expect, it, vi } from "vitest";

type StarterModule = typeof import("./site-style-starter");

/** A fresh copy of the module, with module state of its own. */
async function freshCopy(): Promise<StarterModule> {
  vi.resetModules();
  return import("./site-style-starter");
}

/** Judge `key` in `copy` as a boot of a site with the given facts. */
async function judge(
  copy: StarterModule,
  key: object,
  isNew: boolean
): Promise<void> {
  await copy.judgeStarterAtStart(key, {
    facts: async () => ({ accounts: !isNew, pages: false }),
    // A record already holding variables: the boot step writes nothing.
    readRecord: async () => ({ tokens: {}, rev: "1" }),
    writeTokens: async () => undefined,
    defaults: undefined,
    info: () => undefined,
    warn: () => undefined,
  });
}

describe("the new-site finding, judged by one copy of the module and read by another", () => {
  it("gives the record's first creation the starter values, as in one copy", async () => {
    const one = await freshCopy();
    const key = {};
    await judge(one, key, true);
    // CONTROL: one copy judges and reads.
    expect(one.firstTokensOf(key, undefined)()).toEqual({
      tokens: [
        ...one.STARTER_DESIGN_VALUES,
        ...one.STARTER_HEADING_SIZES,
        ...one.STARTER_WIDTHS,
      ],
      fluidRange: DEFAULT_FLUID_RANGE,
    });

    const other = await freshCopy();
    expect(other).not.toBe(one);
    expect(other.firstTokensOf(key, undefined)()).toEqual({
      tokens: [
        ...other.STARTER_DESIGN_VALUES,
        ...other.STARTER_HEADING_SIZES,
        ...other.STARTER_WIDTHS,
      ],
      fluidRange: DEFAULT_FLUID_RANGE,
    });
  });

  it("follows a later boot's finding in every copy, and leaves the key's own shape alone", async () => {
    const one = await freshCopy();
    const other = await freshCopy();
    const key = { installed: null };
    await judge(one, key, true);
    // A later boot, in the other copy, finds an account: never new again.
    await judge(other, key, false);
    expect(one.firstTokensOf(key, undefined)()).toBeUndefined();
    expect(other.firstTokensOf(key, undefined)()).toBeUndefined();
    // Nothing a spread, Object.keys or JSON reads.
    expect(Object.keys(key)).toEqual(["installed"]);
    expect(JSON.stringify(key)).toBe('{"installed":null}');
  });
});

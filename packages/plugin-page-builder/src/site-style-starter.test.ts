/**
 * The starter values and the new-site rule, apart from a database: what the
 * twelve values are, that no core block reads them, when a record's first
 * creation carries them, and that a boot that cannot judge the site seeds
 * nothing.
 */
import { dtcgToTokens, tokensToDtcg } from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { describe, expect, it, vi } from "vitest";

import { PRICING_STARTER } from "./starter-pages/first-party/pricing";
import {
  STARTER_DESIGN_VALUES,
  firstTokensOf,
  isNewSite,
  judgeStarterAtStart,
  suppliesStarterGroups,
} from "./site-style-starter";

const row = (name: string) =>
  STARTER_DESIGN_VALUES.find(token => token.name === name);

describe("the starter values", () => {
  it("are eight spacing steps under Spacing steps and four radius values, Round a pill", () => {
    expect(
      STARTER_DESIGN_VALUES.map(
        token =>
          `${token.label ?? ""} ${token.values.light} ${token.group ?? ""}`
      )
    ).toEqual([
      "2XS 4px Spacing steps",
      "XS 8px Spacing steps",
      "S 12px Spacing steps",
      "M 16px Spacing steps",
      "L 24px Spacing steps",
      "XL 32px Spacing steps",
      "2XL 48px Spacing steps",
      "3XL 64px Spacing steps",
      "Small 4px ",
      "Medium 8px ",
      "Large 16px ",
      "Round 9999px ",
    ]);
    // Ordinary variables: lengths, named by the code-name rule, with no id.
    for (const token of STARTER_DESIGN_VALUES) {
      expect(token.kind).toBe("dimension");
      expect(token.id).toBeUndefined();
    }
    expect(row("space.2xs")?.label).toBe("2XS");
    expect(row("radius.round")?.label).toBe("Round");
  });

  it("are read by no core block, so removing one changes no block", () => {
    const names = STARTER_DESIGN_VALUES.map(token => token.name);
    // CONTROL: the scan reads the core blocks' defaults, which do name
    // built-in variables.
    const written = JSON.stringify(coreBlocks);
    expect(written).toContain("$token");
    for (const name of names) {
      expect(written).not.toContain(`"${name}"`);
    }
  });

  it("leave the Pricing starter on the built-in space.4", () => {
    expect(JSON.stringify(PRICING_STARTER)).toContain('"space.4"');
  });
});

describe("the starter values in an export", () => {
  it("are written as ordinary variables, and read back as they were", () => {
    const { document, issues } = tokensToDtcg({
      tokens: [...STARTER_DESIGN_VALUES],
    });
    expect(issues).toEqual([]);
    const space = document.space as Record<string, Record<string, unknown>>;
    const radius = document.radius as Record<string, Record<string, unknown>>;
    expect(space.m?.$type).toBe("dimension");
    expect(space.m?.$value).toEqual({ value: 16, unit: "px" });
    expect(radius.round?.$value).toEqual({ value: 9999, unit: "px" });
    // The names, and the spacing steps' group, come back with an import.
    const back = dtcgToTokens(document);
    expect(back.issues).toEqual([]);
    expect(back.tokens).toEqual(
      STARTER_DESIGN_VALUES.map(token => expect.objectContaining(token))
    );
  });
});

describe("the new-site rule", () => {
  it("is a database with no account and no page", () => {
    expect(isNewSite({ accounts: false, pages: false })).toBe(true);
    expect(isNewSite({ accounts: true, pages: false })).toBe(false);
    expect(isNewSite({ accounts: false, pages: true })).toBe(false);
  });

  it("gives a record's first creation the values only while the boot found the site new", async () => {
    const key = {};
    const first = firstTokensOf(key, undefined);
    // Before any boot has judged the site.
    expect(first()).toBeUndefined();

    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: false, pages: false }),
      createRecord: async () => undefined,
      warn: () => undefined,
    });
    expect(first()).toEqual({ tokens: STARTER_DESIGN_VALUES });
    // A copy each time: nothing a write does to one reaches the next.
    expect(first()?.tokens[0]).not.toBe(STARTER_DESIGN_VALUES[0]);

    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: true, pages: false }),
      createRecord: async () => undefined,
      warn: () => undefined,
    });
    expect(first()).toBeUndefined();
  });

  it("creates the record after the boot only on a new site", async () => {
    const createRecord = vi.fn(async () => undefined);
    await judgeStarterAtStart(
      {},
      {
        facts: async () => ({ accounts: true, pages: true }),
        createRecord,
        warn: () => undefined,
      }
    );
    expect(createRecord).not.toHaveBeenCalled();
    await judgeStarterAtStart(
      {},
      {
        facts: async () => ({ accounts: false, pages: false }),
        createRecord,
        warn: () => undefined,
      }
    );
    expect(createRecord).toHaveBeenCalledTimes(1);
  });

  it("seeds nothing, and says so, when the site can't be judged", async () => {
    const key = {};
    const warn = vi.fn();
    const createRecord = vi.fn(async () => undefined);
    await judgeStarterAtStart(key, {
      facts: async () => {
        throw new Error("users table unreadable");
      },
      createRecord,
      warn,
    });
    expect(firstTokensOf(key, undefined)()).toBeUndefined();
    expect(createRecord).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("seeds nothing where the host's code supplies spacing steps or radius values", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: false, pages: false }),
      createRecord: async () => undefined,
      warn: () => undefined,
    });
    const radius = {
      tokens: {
        tokens: [
          {
            name: "radius.card",
            kind: "dimension" as const,
            values: { light: "8px" },
          },
        ],
      },
    };
    const steps = {
      tokens: {
        tokens: [
          {
            name: "space.gutter",
            kind: "dimension" as const,
            values: { light: "8px" },
            group: "Spacing steps",
          },
        ],
      },
    };
    const colour = {
      tokens: {
        tokens: [
          {
            name: "color.brand",
            kind: "color" as const,
            values: { light: "#123456" },
          },
        ],
      },
    };
    expect(suppliesStarterGroups(radius.tokens)).toBe(true);
    expect(firstTokensOf(key, radius)()).toBeUndefined();
    expect(firstTokensOf(key, steps)()).toBeUndefined();
    // A host's own value under a starter's code name, in no group, stays
    // the host's: that one starter value isn't seeded over it.
    const ownM = {
      tokens: {
        tokens: [
          {
            name: "space.m",
            kind: "dimension" as const,
            values: { light: "20px" },
          },
        ],
      },
    };
    const seeded = firstTokensOf(key, ownM)();
    expect(seeded?.tokens.map(token => token.name)).not.toContain("space.m");
    expect(seeded?.tokens).toHaveLength(11);
    // CONTROL: a host supplying other variables still seeds.
    expect(firstTokensOf(key, colour)()).toEqual({
      tokens: STARTER_DESIGN_VALUES,
    });
  });
});

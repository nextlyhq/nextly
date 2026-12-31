/**
 * The starter values and the new-site rule, apart from a database: what the
 * twelve values are, that no core block reads them, when a record's first
 * creation carries them, and that a boot that cannot judge the site seeds
 * nothing.
 */
import {
  DEFAULT_FLUID_RANGE,
  defaultSiteTokens,
  dtcgToTokens,
  fluidValue,
  tokensToDtcg,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { describe, expect, it, vi } from "vitest";

import { PRICING_STARTER } from "./starter-pages/first-party/pricing";
import {
  STARTER_DESIGN_VALUES,
  STARTER_HEADING_SIZES,
  STARTER_WIDTHS,
  firstTokensOf,
  isNewSite,
  judgeStarterAtStart,
  storeStarterOnNewSite,
  suppliesStarterGroups,
  suppliesTypeSizes,
  suppliesWidths,
  type StarterBootDeps,
} from "./site-style-starter";

/** Everything a new site's first record is given, in order. */
const EVERY_STARTER = [
  ...STARTER_DESIGN_VALUES,
  ...STARTER_HEADING_SIZES,
  ...STARTER_WIDTHS,
];

/** A boot step's reads and writes that do nothing and say nothing. */
const QUIET: Omit<StarterBootDeps, "facts"> = {
  readRecord: async () => ({ tokens: {}, rev: "1" }),
  writeTokens: async () => undefined,
  defaults: undefined,
  info: () => undefined,
  warn: () => undefined,
};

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

describe("the starter heading sizes", () => {
  it("grow H1 from 32 to 48px, H2 from 28 to 36px and H3 from 24 to 28px across the default fluid range", () => {
    expect(
      STARTER_HEADING_SIZES.map(token => [
        token.name,
        token.fluid?.small,
        token.fluid?.large,
      ])
    ).toEqual([
      ["font-size.h1", 32, 48],
      ["font-size.h2", 28, 36],
      ["font-size.h3", 24, 28],
    ]);
    for (const token of STARTER_HEADING_SIZES) {
      expect(token.kind).toBe("dimension");
      // The value "Fluid" writes for its two sizes, so the editor opens on
      // them as fluid, and a range change remakes it.
      expect(token.values.light).toBe(
        fluidValue(
          { small: token.fluid?.small ?? 0, large: token.fluid?.large ?? 0 },
          DEFAULT_FLUID_RANGE
        )
      );
      expect(token.values.light).toMatch(/^clamp\(/);
    }
    expect(STARTER_HEADING_SIZES[0]?.values.light).toBe(
      "clamp(2rem, 1.6087rem + 1.7391vw, 3rem)"
    );
  });

  it("leave H4 to H6 and Small on their fixed built-in sizes", () => {
    const names = STARTER_HEADING_SIZES.map(token => token.name);
    for (const fixed of ["h4", "h5", "h6", "small"]) {
      expect(names).not.toContain(`font-size.${fixed}`);
    }
    expect(names.some(name => name.startsWith("line-height."))).toBe(false);
  });

  it("are not among the values an existing site can add by hand", () => {
    expect(
      STARTER_DESIGN_VALUES.some(token => token.name.startsWith("font-size."))
    ).toBe(false);
  });
});

describe("the starter widths", () => {
  it("are Content width at the built-in's width, then Reading width at 720px", () => {
    expect(STARTER_WIDTHS).toEqual([
      {
        name: "content.width",
        kind: "dimension",
        values: { light: "72rem" },
        purpose: "width",
      },
      {
        name: "content.reading-width",
        label: "Reading width",
        kind: "dimension",
        values: { light: "720px" },
        purpose: "width",
      },
    ]);
    // The built-in's own place and width, so a page drawn at the built-in
    // content width is drawn the same on a new site.
    const builtIn = defaultSiteTokens().find(
      token => token.name === "content.width"
    );
    expect(STARTER_WIDTHS[0]?.values).toEqual(builtIn?.values);
  });

  it("are not among the values an existing site can add by hand", () => {
    expect(
      STARTER_DESIGN_VALUES.some(token => token.name.startsWith("content."))
    ).toBe(false);
  });

  it("are written to an export as dimensions, and read back as they were", () => {
    const { document, issues } = tokensToDtcg({ tokens: [...STARTER_WIDTHS] });
    expect(issues).toEqual([]);
    const content = document.content as Record<string, Record<string, unknown>>;
    expect(content.width?.$type).toBe("dimension");
    expect(content.width?.$value).toEqual({ value: 72, unit: "rem" });
    expect(content["reading-width"]?.$type).toBe("dimension");
    expect(content["reading-width"]?.$value).toEqual({
      value: 720,
      unit: "px",
    });
    const back = dtcgToTokens(document);
    expect(back.issues).toEqual([]);
    expect(back.tokens).toEqual(
      STARTER_WIDTHS.map(token => expect.objectContaining(token))
    );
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
      ...QUIET,
    });
    // The heading sizes are stored with the range they were made across.
    expect(first()).toEqual({
      tokens: EVERY_STARTER,
      fluidRange: DEFAULT_FLUID_RANGE,
    });
    // A copy each time: nothing a write does to one reaches the next.
    expect(first()?.tokens[0]).not.toBe(STARTER_DESIGN_VALUES[0]);

    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: true, pages: false }),
      ...QUIET,
    });
    expect(first()).toBeUndefined();
  });

  it("reads the record after the boot only on a new site", async () => {
    const readRecord = vi.fn(async () => ({ tokens: {}, rev: "1" }));
    await judgeStarterAtStart(
      {},
      {
        facts: async () => ({ accounts: true, pages: true }),
        ...QUIET,
        readRecord,
      }
    );
    expect(readRecord).not.toHaveBeenCalled();
    await judgeStarterAtStart(
      {},
      {
        facts: async () => ({ accounts: false, pages: false }),
        ...QUIET,
        readRecord,
      }
    );
    await vi.waitFor(() => expect(readRecord).toHaveBeenCalledTimes(1));
  });

  it("seeds nothing, and says so, when the site can't be judged", async () => {
    const key = {};
    const warn = vi.fn();
    const readRecord = vi.fn(async () => ({ tokens: null, rev: "1" }));
    await judgeStarterAtStart(key, {
      facts: async () => {
        throw new Error("users table unreadable");
      },
      ...QUIET,
      readRecord,
      warn,
    });
    expect(firstTokensOf(key, undefined)()).toBeUndefined();
    expect(readRecord).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("seeds no spacing or radius where the host's code supplies spacing steps or radius values", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: false, pages: false }),
      ...QUIET,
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
    // The heading sizes and the widths are their own questions: still seeded.
    expect(firstTokensOf(key, radius)()).toEqual({
      tokens: [...STARTER_HEADING_SIZES, ...STARTER_WIDTHS],
      fluidRange: DEFAULT_FLUID_RANGE,
    });
    expect(firstTokensOf(key, steps)()).toEqual({
      tokens: [...STARTER_HEADING_SIZES, ...STARTER_WIDTHS],
      fluidRange: DEFAULT_FLUID_RANGE,
    });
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
    expect(seeded?.tokens).toHaveLength(EVERY_STARTER.length - 1);
    // A code name that writes the same CSS variable counts the same.
    const dashed = firstTokensOf(key, {
      tokens: {
        tokens: [
          {
            name: "space-m",
            kind: "dimension" as const,
            values: { light: "20px" },
          },
        ],
      },
    })();
    expect(dashed?.tokens.map(token => token.name)).not.toContain("space.m");
    // CONTROL: a host supplying other variables still seeds.
    expect(firstTokensOf(key, colour)()).toEqual({
      tokens: EVERY_STARTER,
      fluidRange: DEFAULT_FLUID_RANGE,
    });
  });

  it("grows the heading sizes across the fluid range the host's code sets, and stores that range with them", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: false, pages: false }),
      ...QUIET,
    });
    const range = { min: 320, max: 1440 };
    const seeded = firstTokensOf(key, {
      tokens: { tokens: [], fluidRange: range },
    })();
    expect(seeded?.fluidRange).toEqual(range);
    const h1 = seeded?.tokens.find(token => token.name === "font-size.h1");
    expect(h1?.fluid).toEqual({ small: 32, large: 48 });
    // 32px at 320 and 48px at 1440, not across 360 to 1280.
    expect(h1?.values.light).toBe(fluidValue({ small: 32, large: 48 }, range));
    expect(h1?.values.light).not.toBe(STARTER_HEADING_SIZES[0]?.values.light);
    // A range the validator refuses is never stored: the default is used.
    const refused = firstTokensOf(key, {
      tokens: { tokens: [], fluidRange: { min: 900, max: 400 } },
    })();
    expect(refused?.fluidRange).toEqual(DEFAULT_FLUID_RANGE);
  });

  it("seeds no heading sizes where the host's code supplies type sizes, and still seeds spacing and radius", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: false, pages: false }),
      ...QUIET,
    });
    // A coded type size of any level, H1 to H3 or not.
    const typeSize = {
      tokens: {
        tokens: [
          {
            name: "font-size.h5",
            kind: "dimension" as const,
            values: { light: "18px" },
          },
        ],
      },
    };
    expect(suppliesTypeSizes(typeSize.tokens)).toBe(true);
    expect(firstTokensOf(key, typeSize)()).toEqual({
      tokens: [...STARTER_DESIGN_VALUES, ...STARTER_WIDTHS],
    });
    // Every kit in code: nothing is seeded at all.
    const every = {
      tokens: {
        tokens: [
          ...typeSize.tokens.tokens,
          {
            name: "radius.card",
            kind: "dimension" as const,
            values: { light: "8px" },
          },
          {
            name: "content.wide",
            kind: "dimension" as const,
            values: { light: "90rem" },
          },
        ],
      },
    };
    expect(firstTokensOf(key, every)()).toBeUndefined();
  });

  it("seeds no widths where the host's code supplies one, and still seeds the rest", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: false, pages: false }),
      ...QUIET,
    });
    const rest = {
      tokens: [...STARTER_DESIGN_VALUES, ...STARTER_HEADING_SIZES],
      fluidRange: DEFAULT_FLUID_RANGE,
    };
    // The content width itself, or any width beside it.
    for (const name of ["content.width", "content.wide"]) {
      const coded = {
        tokens: {
          tokens: [
            {
              name,
              kind: "dimension" as const,
              values: { light: "80rem" },
            },
          ],
        },
      };
      expect(suppliesWidths(coded.tokens)).toBe(true);
      expect(firstTokensOf(key, coded)()).toEqual(rest);
    }
    // One that says it is a width counts under any name, and one that says
    // it is spacing doesn't, though it is named as a width.
    const said = (name: string, purpose: "width" | "gap") =>
      suppliesWidths({
        tokens: [
          { name, kind: "dimension", values: { light: "80rem" }, purpose },
        ],
      });
    expect(said("size.article", "width")).toBe(true);
    expect(said("content.gap", "gap")).toBe(false);
    // CONTROL: a color named for the content is no width.
    expect(
      suppliesWidths({
        tokens: [
          {
            name: "content.background",
            kind: "color",
            values: { light: "#ffffff" },
          },
        ],
      })
    ).toBe(false);
  });

  it("seeds no heading sizes on a site the boot found existing", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      facts: async () => ({ accounts: true, pages: true }),
      ...QUIET,
    });
    expect(firstTokensOf(key, undefined)()).toBeUndefined();
  });
});

describe("storing the starter values on a new site's record", () => {
  async function judgedNew(): Promise<object> {
    const key = {};
    await judgeStarterAtStart(key, {
      ...QUIET,
      facts: async () => ({ accounts: false, pages: false }),
    });
    return key;
  }

  it("writes them over the version read where the record holds no variables", async () => {
    const key = await judgedNew();
    const writeTokens = vi.fn(async () => undefined);
    await storeStarterOnNewSite(key, {
      ...QUIET,
      readRecord: async () => ({ tokens: null, rev: "3" }),
      writeTokens,
    });
    expect(writeTokens).toHaveBeenCalledWith(
      { tokens: EVERY_STARTER, fluidRange: DEFAULT_FLUID_RANGE },
      "3"
    );
  });

  it("leaves a record holding variables as it is, even an empty list", async () => {
    const key = await judgedNew();
    const writeTokens = vi.fn(async () => undefined);
    for (const tokens of [{ tokens: [] }, { tokens: [{ name: "color.x" }] }]) {
      await storeStarterOnNewSite(key, {
        ...QUIET,
        readRecord: async () => ({ tokens, rev: "3" }),
        writeTokens,
      });
    }
    expect(writeTokens).not.toHaveBeenCalled();
  });

  it("writes nothing for a site the boot found existing", async () => {
    const key = {};
    await judgeStarterAtStart(key, {
      ...QUIET,
      facts: async () => ({ accounts: true, pages: false }),
    });
    const writeTokens = vi.fn(async () => undefined);
    await storeStarterOnNewSite(key, {
      ...QUIET,
      readRecord: async () => ({ tokens: null, rev: "3" }),
      writeTokens,
    });
    expect(writeTokens).not.toHaveBeenCalled();
  });
});

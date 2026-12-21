/**
 * A colour an import changes, from a file that states no dark value for it,
 * keeps the dark value this site had: the preview says so in the colour's
 * own row, and offers, unticked, to remove those dark values with the import.
 *
 * @module import-dark-values.test
 */
import { type SiteTokenSet, tokenIdentity } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { offersDarkRemoval, withoutKeptDarks } from "./import-dark-values";
import { applyImport, planImport } from "./tokens-transfer";

/** A site whose brand and ink colours have dark values, and whose muted has none. */
const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      kind: "color",
      values: { light: "#1d4ed8", dark: "#60a5fa" },
    },
    {
      name: "color.ink",
      kind: "color",
      values: { light: "#111827", dark: "#f9fafb" },
    },
    { name: "color.muted", kind: "color", values: { light: "#6b7280" } },
  ],
};

/** A DTCG colour, its components read from the hex as the format asks. */
const hex = (value: string) => ({
  $type: "color",
  $value: {
    colorSpace: "srgb",
    components: [1, 3, 5].map(
      at => parseInt(value.slice(at, at + 2), 16) / 255
    ),
    hex: value,
  },
});

/** A file of light values only: a new brand, the ink as it is, a new muted. */
const LIGHT_ONLY = JSON.stringify({
  color: {
    brand: hex("#1a4c8b"),
    ink: hex("#111827"),
    muted: hex("#555555"),
  },
});

function plan(text: string, into: SiteTokenSet = SITE) {
  const planned = planImport([{ name: "kit.tokens.json", text }], into);
  if (!planned.ok) throw new Error(planned.error);
  return planned;
}

const conflictOf = (planned: ReturnType<typeof plan>, identity: string) =>
  planned.conflicts.find(conflict => conflict.identity === identity);

const stored = (tokens: SiteTokenSet, name: string) =>
  tokens.tokens.find(token => tokenIdentity(token) === name);

describe("a dark value a changed colour keeps", () => {
  it("is shown in the colour's row, beside its new light value", () => {
    const brand = conflictOf(plan(LIGHT_ONLY), "color.brand");
    expect(brand?.fields).toEqual([
      { field: "Light", mine: "#1d4ed8", imported: "#1a4c8b" },
      {
        field: "Dark",
        mine: "#60a5fa",
        imported: "kept (the file has none)",
        keptDark: true,
      },
    ]);
  });

  it("is not shown where the light value stays: the pair is unchanged", () => {
    const planned = plan(LIGHT_ONLY);
    expect(conflictOf(planned, "color.ink")).toBeUndefined();
    // And a colour with no dark value of its own has none to keep.
    expect(
      conflictOf(planned, "color.muted")?.fields.map(field => field.field)
    ).toEqual(["Light"]);
  });

  it("is kept by an import left as it is, as before", () => {
    const planned = plan(LIGHT_ONLY);
    const applied = applyImport(planned, SITE, new Map());
    if (!applied.ok) throw new Error(applied.error);
    expect(stored(applied.tokens, "color.brand")?.values).toEqual({
      light: "#1a4c8b",
      dark: "#60a5fa",
    });
  });
});

describe("removing the dark values an import would keep", () => {
  it("is offered for a file with no dark values", () => {
    expect(offersDarkRemoval(plan(LIGHT_ONLY))).toBe(true);
  });

  it("is not offered for a file with a dark value of its own", () => {
    const mixed = JSON.stringify({
      color: {
        brand: hex("#1a4c8b"),
        muted: {
          ...hex("#555555"),
          $extensions: {
            "com.nextlyhq.nextly": {
              css: { light: "#555555", dark: "#aaaaaa" },
              kind: "color",
            },
          },
        },
      },
    });
    const planned = plan(mixed);
    // The file states a dark value, so it has a dark mode of its own.
    expect(
      stored({ tokens: [...planned.incoming] }, "color.muted")?.values
    ).toEqual({ light: "#555555", dark: "#aaaaaa" });
    expect(offersDarkRemoval(planned)).toBe(false);
  });

  it("is not offered where no changed colour has a dark value to keep", () => {
    const into: SiteTokenSet = {
      tokens: SITE.tokens.filter(token => token.name !== "color.brand"),
    };
    expect(offersDarkRemoval(plan(LIGHT_ONLY, into))).toBe(false);
  });

  it("says none in the row, and stores the colour with its light value only", () => {
    const ticked = withoutKeptDarks(plan(LIGHT_ONLY));
    expect(conflictOf(ticked, "color.brand")?.fields).toEqual([
      { field: "Light", mine: "#1d4ed8", imported: "#1a4c8b" },
      { field: "Dark", mine: "#60a5fa", imported: "none" },
    ]);
    const applied = applyImport(ticked, SITE, new Map());
    if (!applied.ok) throw new Error(applied.error);
    expect(stored(applied.tokens, "color.brand")?.values).toEqual({
      light: "#1a4c8b",
    });
    // A colour whose light value stays keeps its pair.
    expect(stored(applied.tokens, "color.ink")?.values).toEqual({
      light: "#111827",
      dark: "#f9fafb",
    });
  });

  it("leaves a colour the author keeps as this site has it", () => {
    const ticked = withoutKeptDarks(plan(LIGHT_ONLY));
    const applied = applyImport(
      ticked,
      SITE,
      new Map([["color.brand", "keep" as const]])
    );
    if (!applied.ok) throw new Error(applied.error);
    expect(stored(applied.tokens, "color.brand")?.values).toEqual({
      light: "#1d4ed8",
      dark: "#60a5fa",
    });
  });
});

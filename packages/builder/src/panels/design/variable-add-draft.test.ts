/**
 * A variable made from an add form: named from its kind and value when no
 * name was typed, never "New …"; its code name made once, with it; and put
 * into the variables as they are when it is added.
 */
import {
  MAX_TOKEN_LABEL_LENGTH,
  tokenNamingProblem,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  fluidRangeOf,
  relabelToken,
  setFluidRange,
  setFluidSize,
  SPACING_STEPS_GROUP,
  writeTokenValue,
  type NewVariable,
} from "./tokens-studio";
import {
  addedVariable,
  startedDraft,
  type AddDraft,
} from "./variable-add-draft";

const SITE: SiteTokenSet = {
  tokens: [
    { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
};

/** A draft holding a value, as its fields would leave it. */
function drafted(what: NewVariable, value: string, site = SITE): AddDraft {
  const draft = startedDraft(site, what);
  const written = writeTokenValue(draft.tokens, draft.at, "light", value);
  if ("issue" in written) throw new Error(written.issue);
  return { ...draft, tokens: written.tokens };
}

/** The variable an add makes, and the set it is in. */
function made(
  draft: AddDraft,
  name = "",
  site = SITE,
  group?: string
): { token: SiteToken; tokens: SiteTokenSet } {
  const added = addedVariable(site, draft, name, group);
  if ("issue" in added) throw new Error(added.issue);
  const token = added.tokens.tokens[added.at];
  if (token === undefined) throw new Error("nothing was added");
  return { token, tokens: added.tokens };
}

describe("a value left unnamed", () => {
  it.each<[NewVariable, string, string, string]>([
    ["radius", "12px", "Radius 12 px", "radius.12-px"],
    ["spacing", "45rem", "Spacing 45 rem", "space.45-rem"],
    ["type size", "1.25rem", "Type size 1.25 rem", "font-size.1-25-rem"],
    ["dimension", "50%", "Size 50%", "size.50"],
    ["number", "3", "Number 3", "number.3"],
    ["duration", "200ms", "Duration 200 ms", "duration.200-ms"],
    ["fontWeight", "700", "Font weight 700", "weight.700"],
    ["fontFamily", "Inter, sans-serif", "Inter", "font.inter"],
    ["colour", "#1d2b6b", "Color #1D2B6B", "color.1d2b6b"],
    [
      "shadow",
      "0px 4px 12px 0px rgba(0, 0, 0, 0.12)",
      "Shadow 0 4 12 0 px",
      "shadow.0-4-12-0-px",
    ],
    ["custom", "auto", "Custom value auto", "custom.auto"],
  ])("a %s of %s is called %s", (what, value, label, name) => {
    const { token } = made(drafted(what, value));
    expect(token.label).toBe(label);
    expect(token.label).not.toMatch(/^New\b/);
    expect(token.name).toBe(name);
  });

  it("a fluid size says its two sizes", () => {
    const draft = startedDraft(SITE, "radius");
    const fluid = setFluidSize(
      draft.tokens,
      draft.at,
      { small: 8, large: 16 },
      fluidRangeOf(draft.tokens)
    );
    const { token } = made({ ...draft, tokens: fluid });
    expect(token.label).toBe("Radius 8 → 16 px");
    expect(token.fluid).toEqual({ small: 8, large: 16 });
  });

  it("takes the next number where the name is taken", () => {
    const first = made(drafted("radius", "12px"));
    const second = made(
      drafted("radius", "12px", first.tokens),
      "",
      first.tokens
    );
    expect(second.token.label).toBe("Radius 12 px 2");
    expect(second.token.name).not.toBe(first.token.name);
  });

  it("is cut to what a name may hold", () => {
    const long = `calc(${"1px + ".repeat(40)}1px)`;
    const { token } = made(drafted("custom", long));
    expect(token.label?.length).toBeLessThanOrEqual(MAX_TOKEN_LABEL_LENGTH);
    expect(token.label).toMatch(/^Custom value calc\(1px/);
  });

  describe("with a value longer than a CSS name may be", () => {
    const long = `calc(${"1px + ".repeat(100)}1px)`;

    it("is written under a CSS name the site can store", () => {
      const { token } = made(drafted("custom", long));
      expect(token.values.light).toBe(long);
      expect(tokenNamingProblem(token)).toBeUndefined();
      expect(token.name).toMatch(/^custom\.calc-1px-1px-.*[a-z0-9]$/);
    });

    it("takes a CSS name of its own beside another that starts the same", () => {
      const first = made(drafted("custom", long));
      const other = long.replace(/1px\)$/, "2px)");
      const second = made(
        drafted("custom", other, first.tokens),
        "",
        first.tokens
      );
      expect(tokenNamingProblem(second.token)).toBeUndefined();
      expect(second.token.name).not.toBe(first.token.name);
      expect(second.token.name).toMatch(/-2$/);
    });

    it("keeps a type size and its line height within it, under one name", () => {
      const { tokens } = made(drafted("type size", long));
      const [size, line] = tokens.tokens.slice(-2);
      expect(size && tokenNamingProblem(size)).toBeUndefined();
      expect(line && tokenNamingProblem(line)).toBeUndefined();
      expect(line?.name).toBe(
        size?.name.replace(/^font-size\./, "line-height.")
      );
      expect(size?.name).toMatch(/^font-size\.calc-/);
    });
  });
});

describe("a value given a name", () => {
  it("is called that, and makes its code name from it", () => {
    const { token } = made(drafted("radius", "12px"), "Pill");
    expect(token.label).toBe("Pill");
    expect(token.name).toBe("radius.pill");
  });

  it("is refused a name another variable has, on its name", () => {
    expect(
      addedVariable(SITE, drafted("radius", "12px"), "md", undefined)
    ).toMatchObject({ field: "name" });
  });

  it("keeps its CSS name when it is renamed, named or not", () => {
    for (const name of ["", "Pill"]) {
      const { token, tokens } = made(drafted("radius", "12px"), name);
      const at = tokens.tokens.indexOf(token);
      const renamed = relabelToken(tokens, at, "Button corner");
      expect(renamed.tokens[at]?.label).toBe("Button corner");
      expect(renamed.tokens[at]?.name).toBe(token.name);
    }
  });
});

describe("what an add writes", () => {
  it("is nothing while there is no value, and says which field is missing it", () => {
    expect(
      addedVariable(SITE, startedDraft(SITE, "radius"), "Pill", undefined)
    ).toEqual({ issue: "Type a value first.", field: "value" });
    expect(
      addedVariable(SITE, startedDraft(SITE, "fontFamily"), "", undefined)
    ).toEqual({ issue: "Choose a font first.", field: "value" });
  });

  it("is put into the variables as they are then, keeping what changed meanwhile", () => {
    const draft = drafted("radius", "12px");
    const changed: SiteTokenSet = {
      tokens: [
        { name: "radius.md", kind: "dimension", values: { light: "10px" } },
      ],
    };
    const { tokens } = made(draft, "Pill", changed);
    expect(
      tokens.tokens.map(token => [token.name, token.values.light])
    ).toEqual([
      ["radius.md", "10px"],
      ["radius.pill", "12px"],
    ]);
  });

  it("is a type size with its line height, under one name", () => {
    const draft = drafted("type size", "1.25rem");
    const line = writeTokenValue(draft.tokens, draft.at + 1, "light", "1.6");
    if ("issue" in line) throw new Error(line.issue);
    const { tokens } = made({ ...draft, tokens: line.tokens }, "Intro");
    expect(
      tokens.tokens.slice(2).map(token => [token.name, token.values.light])
    ).toEqual([
      ["font-size.intro", "1.25rem"],
      ["line-height.intro", "1.6"],
    ]);
  });

  it("files a spacing in the list whose add made it", () => {
    const { token } = made(
      drafted("spacing", "12px"),
      "",
      SITE,
      SPACING_STEPS_GROUP
    );
    expect(token.group).toBe(SPACING_STEPS_GROUP);
  });

  it("sets the site's fluid range only where the form changed it", () => {
    const draft = drafted("radius", "12px");
    expect(made(draft).tokens.fluidRange).toBeUndefined();
    const ranged = setFluidRange(draft.tokens, { min: 400, max: 1400 });
    expect(made({ ...draft, tokens: ranged }).tokens.fluidRange).toEqual({
      min: 400,
      max: 1400,
    });
  });
});

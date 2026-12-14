/**
 * The colour "Save as color" adds to the site: named by what was searched
 * for, never "New color", with " 2" on where that name is taken, holding
 * the colour, and under a code name made from its name.
 *
 * @module save-colour-variable.test
 */
import { tokenDisplayLabel, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { withSavedColour } from "./save-colour-variable";

const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#1d2b6b" } },
    { name: "space.4", kind: "dimension", values: { light: "16px" } },
  ],
};

const added = (tokens: SiteTokenSet, before: SiteTokenSet) =>
  tokens.tokens.slice(before.tokens.length);

describe("a colour saved from a block's picker", () => {
  it("is named by the colour word, holds the colour, and is the identity answered", () => {
    const saved = withSavedColour(SITE, { name: "White", value: "#FFFFFF" });
    const [token] = added(saved.tokens, SITE);
    expect(token).toMatchObject({
      kind: "color",
      values: { light: "#FFFFFF" },
    });
    expect(tokenDisplayLabel(token!)).toBe("White");
    expect(token?.name).toBe("color.white");
    expect(saved.identity).toBe("color.white");
    // Nothing else in the set changed.
    expect(saved.tokens.tokens.slice(0, 2)).toEqual(SITE.tokens);
  });

  it("is named by its capital hex for any other colour", () => {
    const saved = withSavedColour(SITE, { name: "#1E40AF", value: "#1E40AF" });
    const [token] = added(saved.tokens, SITE);
    expect(tokenDisplayLabel(token!)).toBe("#1E40AF");
    expect(saved.identity).toBe(token?.name);
    expect(token?.name).not.toContain("new");
  });

  it('adds " 2" where a colour is called that already, and " 3" after', () => {
    const once = withSavedColour(SITE, { name: "White", value: "#FFFFFF" });
    const twice = withSavedColour(once.tokens, {
      name: "White",
      value: "#FFFFFF",
    });
    const thrice = withSavedColour(twice.tokens, {
      name: "white",
      value: "#FFFFFF",
    });
    const labels = thrice.tokens.tokens
      .filter(token => token.kind === "color")
      .map(token => tokenDisplayLabel(token));
    expect(labels).toEqual(["Brand", "White", "White 2", "white 3"]);
    // Three colours, three identities.
    expect(new Set([once.identity, twice.identity, thrice.identity]).size).toBe(
      3
    );
  });

  it("checks the name against colours only: a spacing step of the name is no clash", () => {
    const set: SiteTokenSet = {
      tokens: [
        {
          name: "space.white",
          kind: "dimension",
          label: "White",
          values: { light: "8px" },
        },
      ],
    };
    const saved = withSavedColour(set, { name: "White", value: "#FFFFFF" });
    expect(tokenDisplayLabel(saved.tokens.tokens[1]!)).toBe("White");
  });

  it("adds to a site that has no colours of its own yet", () => {
    const saved = withSavedColour(undefined, {
      name: "Black",
      value: "#000000",
    });
    expect(saved.tokens.tokens).toHaveLength(1);
    expect(saved.identity).toBe("color.black");
  });
});

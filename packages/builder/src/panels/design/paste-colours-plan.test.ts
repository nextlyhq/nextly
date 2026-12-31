/**
 * What a pasted list of colours does, line by line: every form the reader
 * takes, mixed in one paste; "New", "Updates <name>" and "Can't read this
 * line" with its reason; "Color 1", "Color 2" for lines with no name; the
 * pasted order kept; and the whole paste as one set, which its Undo takes
 * back on the variables as they are by then.
 */
import {
  tokenDisplayLabel,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { colourGroups } from "./colour-groups";
import { planPaste, unpasted } from "./paste-colours-plan";

const colour = (
  name: string,
  label: string,
  light: string,
  extra: Partial<SiteToken> = {}
): SiteToken => ({ name, label, kind: "color", values: { light }, ...extra });

const KIT: SiteTokenSet = {
  tokens: [
    colour("color.brand", "Brand", "#1d4ed8", {
      group: "Brand",
      values: { light: "#1d4ed8", dark: "#93c5fd" },
    }),
    colour("color.yellow-50", "Yellow 50", "#fffbe0", { group: "Yellow" }),
    {
      name: "space.small",
      label: "Small",
      kind: "dimension",
      values: { light: "8px" },
    },
  ],
};

/** The labels of a group's colours, in the order listed. */
function inGroup(tokens: SiteTokenSet, group: string): string[] {
  const identities =
    colourGroups(tokens).find(each => each.name === group)?.identities ?? [];
  return identities.map(identity => {
    const token = tokens.tokens.find(each => each.name === identity);
    return token === undefined ? identity : tokenDisplayLabel(token);
  });
}

describe("planPaste", () => {
  it("reads every agreed form, mixed in one paste, in the order pasted", () => {
    const plan = planPaste(
      [
        "Sun 50 #FFFBE0",
        "Sun 100: #FFF3B0",
        "--sun-200: #ffe680;",
        "sun-300 = rgb(255 214 64)",
        "#FC0",
        "Sky #0ea5e980",
        "Sea hsl(200 80% 40%)",
        "Ink rgba(0, 0, 0, 0.5)",
      ].join("\n"),
      KIT,
      { group: "Sun" }
    );
    expect(
      plan.rows.map(row => [row.name, row.value, row.status.kind])
    ).toEqual([
      ["Sun 50", "#fffbe0", "new"],
      ["Sun 100", "#fff3b0", "new"],
      ["sun-200", "#ffe680", "new"],
      ["sun-300", "#ffd640", "new"],
      ["Color 1", "#ffcc00", "new"],
      ["Sky", "#0ea5e980", "new"],
      ["Sea", expect.stringMatching(/^#[0-9a-f]{6}$/), "new"],
      ["Ink", "#00000080", "new"],
    ]);
    expect(plan.adds).toBe(8);
    expect(inGroup(plan.tokens, "Sun")).toEqual([
      "Sun 50",
      "Sun 100",
      "sun-200",
      "sun-300",
      "Color 1",
      "Sky",
      "Sea",
      "Ink",
    ]);
  });

  it("keeps a name's capitals as written", () => {
    const plan = planPaste("Yellow 950 #422006", KIT, { group: "Yellow" });
    expect(plan.rows[0]?.name).toBe("Yellow 950");
    const added = plan.tokens.tokens.at(-1);
    expect(added).toMatchObject({
      label: "Yellow 950",
      name: "color.yellow-950",
    });
  });

  it("says a line it can't read, with the reader's reason, and skips it", () => {
    const plan = planPaste("nonsense here\nBlue #12345\nSun #ffcc00", KIT, {
      group: "Brand",
    });
    expect(plan.rows.map(row => row.status)).toEqual([
      { kind: "unreadable", reason: "No color value on this line." },
      {
        kind: "unreadable",
        reason: "#12345 isn't a color: use 3, 4, 6 or 8 hex digits.",
      },
      { kind: "new" },
    ]);
    expect([plan.adds, plan.updates, plan.skipped]).toEqual([1, 0, 2]);
    expect(plan.tokens.tokens).toHaveLength(KIT.tokens.length + 1);
  });

  it("updates a colour of the same name, by its name or code name, leaving its group and dark value", () => {
    const plan = planPaste("yellow 50 #FFFFFF\n--brand: #000000;", KIT, {
      group: "Other",
    });
    expect(plan.rows.map(row => row.status)).toEqual([
      { kind: "updates", name: "Yellow 50" },
      { kind: "updates", name: "Brand" },
    ]);
    expect(plan.tokens.tokens).toHaveLength(KIT.tokens.length);
    expect(plan.tokens.tokens[0]).toMatchObject({
      group: "Brand",
      values: { light: "#000000", dark: "#93c5fd" },
    });
    expect(plan.tokens.tokens[1]).toMatchObject({
      group: "Yellow",
      values: { light: "#ffffff" },
    });
  });

  it("names lines with no name Color 1, Color 2…, past names the kit has", () => {
    const kit: SiteTokenSet = {
      tokens: [...KIT.tokens, colour("color.color-1", "Color 1", "#000000")],
    };
    const plan = planPaste("#111111\nNamed #222222\n#333333", kit, {
      group: "Brand",
    });
    expect(plan.rows.map(row => [row.name, row.status.kind])).toEqual([
      ["Color 2", "new"],
      ["Named", "new"],
      ["Color 3", "new"],
    ]);
  });

  it("uses a name the author typed in the list", () => {
    const plan = planPaste("#FFC800", KIT, {
      group: "Yellow",
      renamed: new Map([[0, "Yellow 400"]]),
    });
    expect(plan.rows[0]?.name).toBe("Yellow 400");
    expect(inGroup(plan.tokens, "Yellow")).toEqual(["Yellow 50", "Yellow 400"]);
  });

  it("updates, from a later line, a colour an earlier line of the same paste adds", () => {
    const plan = planPaste("Coral #ff7f50\ncoral #ff6347", KIT, {
      group: "Brand",
    });
    expect(plan.rows.map(row => row.status)).toEqual([
      { kind: "new" },
      { kind: "updates", name: "Coral" },
    ]);
    expect(plan.tokens.tokens.at(-1)).toMatchObject({
      label: "Coral",
      values: { light: "#ff6347" },
    });
  });

  it("refuses a name another kind of variable shows, and skips it", () => {
    const plan = planPaste("Small #000000", KIT, { group: "Brand" });
    expect(plan.rows[0]?.status).toEqual({
      kind: "refused",
      reason: 'Another variable is already called "Small".',
    });
    expect(plan.tokens).toEqual(KIT);
  });

  it("makes a new group, in the order pasted", () => {
    const plan = planPaste("A #000001\nB #000002\nC #000003", KIT, {
      group: "Fresh",
    });
    expect(colourGroups(plan.tokens).map(group => group.name)).toContain(
      "Fresh"
    );
    expect(inGroup(plan.tokens, "Fresh")).toEqual(["A", "B", "C"]);
  });

  it("ignores blank lines, and counts lines as pasted", () => {
    const plan = planPaste("\n  \nA #000001\r\n\r\nB #000002", KIT, {
      group: "Brand",
    });
    expect(plan.rows.map(row => row.line)).toEqual([2, 4]);
  });
});

describe("unpasted", () => {
  it("takes the paste back on the variables as they are now, keeping a later edit", () => {
    const plan = planPaste("New one #123456\nYellow 50 #000000", KIT, {
      group: "Brand",
    });
    // An edit made after the paste: Brand's light value changed.
    const later: SiteTokenSet = {
      ...plan.tokens,
      tokens: plan.tokens.tokens.map(token =>
        token.name === "color.brand"
          ? { ...token, values: { ...token.values, light: "#ff0000" } }
          : token
      ),
    };
    const undone = unpasted(later, plan);
    expect(undone.tokens.map(token => token.name)).toEqual(
      KIT.tokens.map(token => token.name)
    );
    expect(undone.tokens[0]?.values.light).toBe("#ff0000");
    expect(undone.tokens[1]).toEqual(KIT.tokens[1]);
  });
});

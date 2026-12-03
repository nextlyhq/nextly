import {
  resolveSiteTokens,
  tokenIdentity,
  type NamedClass,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { guideKit } from "./style-guide-kit";

/** A kit with every kind the guide lists, in an order the author chose. */
const TOKENS: SiteTokenSet = {
  tokens: [
    {
      name: "color.primary",
      kind: "color",
      values: { light: "#2563EB", dark: "#60A5FA" },
      label: "Primary",
      group: "Brand",
    },
    {
      name: "color.yellow",
      kind: "color",
      values: { light: "#FFDE00" },
      label: "Yellow",
      group: "Brand",
    },
    {
      name: "color.text",
      kind: "color",
      values: { light: "#111827", dark: "#F9FAFB" },
      label: "Text",
      group: "Text and surfaces",
    },
    {
      name: "font-size.lg",
      kind: "dimension",
      values: { light: "24px" },
      label: "Large",
    },
    {
      name: "font-size.sm",
      kind: "dimension",
      values: { light: "14px" },
      label: "Small",
    },
    {
      name: "space.4",
      kind: "dimension",
      values: { light: "16px" },
      label: "Space 4",
      group: "Spacing steps",
    },
    {
      name: "space.section",
      kind: "dimension",
      values: { light: "clamp(2rem, 1rem + 4vw, 5rem)" },
      label: "Section",
    },
    {
      name: "radius.sm",
      kind: "dimension",
      values: { light: "4px" },
      label: "Small",
    },
    {
      name: "shadow.card",
      kind: "shadow",
      values: { light: "0 4px 12px rgba(0,0,0,0.12)" },
      label: "Card",
    },
  ],
  // The author put Small before Large.
  order: ["font-size.sm", "font-size.lg"],
} as SiteTokenSet;

const CLASSES: readonly NamedClass[] = [
  { id: "eyebrow", label: "Eyebrow", slug: "eyebrow", styles: {} },
  {
    id: "display",
    label: "Display",
    slug: "display",
    role: "text",
    styles: {},
  },
  {
    id: "look:core/button:outline",
    label: "Outline",
    slug: "outline",
    blockType: "core/button",
    styles: {},
  },
] as unknown as readonly NamedClass[];

/** The engine's own colors this kit doesn't state, hidden as Design hides them. */
const OURS = new Set(TOKENS.tokens.map(tokenIdentity));
const BUILT_IN_HIDDEN = new Set(
  resolveSiteTokens(undefined)
    .tokens.filter(t => t.kind === "color")
    .map(tokenIdentity)
    .filter(identity => !OURS.has(identity))
);

describe("the kit the style guide lists", () => {
  const kit = guideKit(TOKENS, CLASSES, "light", BUILT_IN_HIDDEN);

  it("lists colors by group, with their names and their light and dark values, leaving out the ones Design hides", () => {
    expect(
      kit.colours.map(group => [
        group.name,
        group.colours.map(c => `${c.name} ${c.light} ${c.dark ?? "-"}`),
      ])
    ).toEqual([
      ["Brand", ["Primary #2563EB #60A5FA", "Yellow #FFDE00 -"]],
      ["Text and surfaces", ["Text #111827 #F9FAFB"]],
    ]);
  });

  it("lists every color the canvas draws with, the engine's own included, while none is hidden", () => {
    const all = guideKit(TOKENS, CLASSES, "light");
    const listed = all.colours.flatMap(g => g.colours.map(c => c.identity));
    expect(listed).toEqual(expect.arrayContaining([...BUILT_IN_HIDDEN]));
  });

  it("lists type sizes in the author's order, as Design does", () => {
    const ours = kit.typeSizes.filter(e => OURS.has(e.row.identity));
    expect(ours.map(entry => entry.label)).toEqual(["Small", "Large"]);
  });

  it("parts the spacing steps from the other spacing, and lists radius and shadows", () => {
    const ours = (entries: typeof kit.spacing) =>
      entries.filter(e => OURS.has(e.row.identity)).map(e => e.label);
    expect(ours(kit.spacingSteps)).toEqual(["Space 4"]);
    expect(ours(kit.spacing)).toEqual(["Section"]);
    expect(ours(kit.radius)).toEqual(["Small"]);
    expect(ours(kit.shadows)).toEqual(["Card"]);
  });

  it("lists every Default text row, the text styles, block styles by type and the shared styles", () => {
    expect(kit.siteText.map(row => row.role)).toEqual([
      "body",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "link",
      "button",
      "caption",
    ]);
    expect(kit.textStyles.map(style => style.name)).toEqual(["Display"]);
    expect(
      kit.blockStyles.map(group => [
        group.blockType,
        group.rows.map(row => row.name),
      ])
    ).toEqual([["core/button", ["Outline"]]]);
    expect(kit.sharedStyles.map(row => row.name)).toEqual(["Eyebrow"]);
  });

  it("lists no styles while the site's library is unread", () => {
    const empty = guideKit(undefined, undefined, "light");
    expect(empty.textStyles).toEqual([]);
    expect(empty.blockStyles).toEqual([]);
    expect(empty.sharedStyles).toEqual([]);
  });
});

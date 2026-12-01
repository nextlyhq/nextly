import type { NamedClass, SiteTokenSet } from "@nextlyhq/blocks-engine";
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

describe("the kit the style guide lists", () => {
  const kit = guideKit(TOKENS, CLASSES, "light");

  it("lists colors by group, with their names and their light and dark values", () => {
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

  it("lists type sizes in the author's order, as Design does", () => {
    expect(kit.typeSizes.map(entry => entry.label)).toEqual(["Small", "Large"]);
  });

  it("parts the spacing steps from the other spacing, and lists radius and shadows", () => {
    expect(kit.spacingSteps.map(e => e.label)).toEqual(["Space 4"]);
    expect(kit.spacing.map(e => e.label)).toEqual(["Section"]);
    expect(kit.radius.map(e => e.label)).toEqual(["Small"]);
    expect(kit.shadows.map(e => e.label)).toEqual(["Card"]);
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

  it("lists nothing while the site's kit is unread", () => {
    const empty = guideKit(undefined, undefined, "light");
    expect(empty.colours).toEqual([]);
    expect(empty.textStyles).toEqual([]);
    expect(empty.blockStyles).toEqual([]);
  });
});

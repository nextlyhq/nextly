/**
 * The Style tab's arrangement, held to the catalog it arranges.
 *
 * The table in `inspector-sections.ts` is the first release's placement
 * catalogue. These cases are what keep it complete as the engine's catalog
 * grows: every property placed once, nothing placed that does not exist, and
 * the two properties the old "Advanced" style section held sitting where the
 * catalogue now puts them.
 */
import { STYLE_CATALOG } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  INSPECTOR_SECTIONS,
  placementOf,
  tierShows,
  type TierContext,
} from "./inspector-sections";

const placed = INSPECTOR_SECTIONS.flatMap(section =>
  section.properties.map(([property]) => property)
);

describe("the placement table", () => {
  it("orders the sections the same way for every block, with plain names", () => {
    expect(INSPECTOR_SECTIONS.map(section => section.label)).toEqual([
      "Block style",
      "Layout",
      "Inside its parent",
      "Spacing",
      "Size",
      "Position",
      "Text",
      "Background",
      "Border",
      "Effects",
      "Icon",
      // A Menu's parts, drawn only for a block that draws a menu.
      "Menu",
      "Links",
      "Current page",
      "Current section",
      "Dropdown",
      "☰ button",
      "Phone menu",
      "CSS properties",
    ]);
  });

  it("calls no section Typography", () => {
    expect(INSPECTOR_SECTIONS.map(section => section.label)).not.toContain(
      "Typography"
    );
  });

  it("names no style section Advanced", () => {
    expect(INSPECTOR_SECTIONS.map(section => section.label)).not.toContain(
      "Advanced"
    );
  });

  it("places every catalog property exactly once", () => {
    const catalog = STYLE_CATALOG.map(entry => entry.property);
    // The positive control: the catalog is the one the engine ships.
    expect(catalog.length).toBeGreaterThan(40);
    const twice = placed.filter(
      (property, index) => placed.indexOf(property) !== index
    );
    expect(twice).toEqual([]);
    expect([...placed].sort()).toEqual([...catalog].sort());
  });

  it("places the container query in Layout and box sizing in Size, both to add", () => {
    expect(placementOf("containerType", "container")).toMatchObject({
      section: "layout",
      tier: "more",
    });
    expect(placementOf("boxSizing", "layout")).toMatchObject({
      section: "size",
      tier: "more",
    });
  });

  it("puts colour and list in Typography and shadow in Effects", () => {
    expect(placementOf("color", "color").section).toBe("typography");
    expect(placementOf("linkColor", "color").section).toBe("typography");
    expect(placementOf("listStyleType", "list").section).toBe("typography");
    expect(placementOf("boxShadow", "shadow").section).toBe("effects");
  });

  it("places a property the table has not met yet in its engine group's section, to add", () => {
    const fresh = placementOf("acmeNewProperty", "shadow");
    expect(fresh).toMatchObject({ section: "effects", tier: "more" });
    // After every property the table places in that section.
    const effects = INSPECTOR_SECTIONS.find(
      section => section.key === "effects"
    );
    for (const [property] of effects?.properties ?? []) {
      expect(placementOf(property, "effects").order).toBeLessThan(fresh.order);
    }
  });
});

describe("which tier shows without being asked", () => {
  const plain: TierContext = { state: "base" };

  it("shows common always and more never", () => {
    expect(tierShows("common", plain)).toBe(true);
    expect(tierShows("more", plain)).toBe(false);
  });

  it("keeps no tier of its own for flex, grid or media", () => {
    // Whether a property has an effect is the engine's `applies`; a tier
    // that also answered it would be a second answer, free to disagree.
    const tiers = new Set(
      INSPECTOR_SECTIONS.flatMap(section =>
        section.properties.map(([, tier]) => tier)
      )
    );
    expect([...tiers].sort()).toEqual([
      "common",
      "common-on-media",
      // An Accordion's icon, chosen in its Content tab: a tab, not an
      // answer to whether it applies.
      "content",
      "focus-state",
      // A Button's icon size and gap: only while it has an icon to size.
      "icon-chosen",
      "icon-drawn",
      "more",
      // A Menu's parts: only in Normal, since a state on the Menu is the
      // whole menu hovered.
      "normal-state",
      "state",
    ]);
  });

  it("makes every Layout and Size property that depends on the block common", () => {
    // They show where they apply and nowhere else, so none needs adding to
    // stay out of a block it does nothing for.
    for (const property of [
      "flexDirection",
      "flexWrap",
      "justifyContent",
      "alignItems",
      "gap",
      "gridTemplateColumns",
      "gridTemplateRows",
      "objectFit",
      "objectPosition",
      "flexGrow",
      "flexShrink",
      "flexBasis",
      "alignSelf",
      "justifySelf",
      "order",
    ]) {
      expect(placementOf(property, "layout").tier, property).toBe("common");
    }
    expect(placementOf("justifyItems", "layout").tier).toBe("more");
  });

  it("puts an image's fit and focal point first in Size, a child's share inside its parent", () => {
    // What an author changes first on an image is how it fills its box.
    const order = (property: string) =>
      placementOf(property, "dimensions").order;
    expect(placementOf("objectFit", "dimensions").section).toBe("size");
    expect(order("objectFit")).toBeLessThan(order("objectPosition"));
    expect(order("objectPosition")).toBeLessThan(order("width"));
    expect(order("maxWidth")).toBeLessThan(order("aspectRatio"));
    // A child's share of a Row or a Grid is in "Inside its parent".
    expect(placementOf("flexGrow", "dimensions").section).toBe("inside-parent");
  });

  it("shows an aspect ratio at once on an image, and offers it to add on a box", () => {
    expect(placementOf("aspectRatio", "dimensions").tier).toBe(
      "common-on-media"
    );
    expect(tierShows("common-on-media", { ...plain, replaced: true })).toBe(
      true
    );
    expect(tierShows("common-on-media", { ...plain, replaced: false })).toBe(
      false
    );
    // Not yet known: shown, as anything that cannot be read is.
    expect(tierShows("common-on-media", plain)).toBe(true);
  });

  it("shows transition in a state", () => {
    expect(tierShows("state", plain)).toBe(false);
    expect(tierShows("state", { ...plain, state: "hover" })).toBe(true);
  });

  it("puts outline in Border, to add, shown unasked in the Focus state", () => {
    // A focus ring is what an outline is mostly for, so it is offered where
    // the focused look is edited and is added everywhere else.
    const outline = placementOf("outline", "border");
    expect(outline.section).toBe("border");
    expect(outline.tier).toBe("focus-state");
    expect(outline.order).toBeGreaterThan(
      placementOf("borderRadius", "border").order
    );
    expect(tierShows("focus-state", plain)).toBe(false);
    expect(tierShows("focus-state", { ...plain, state: "hover" })).toBe(false);
    expect(tierShows("focus-state", { ...plain, state: "focus" })).toBe(true);
  });

  it("places a menu's rows in a section per part, shown only while Normal is edited", () => {
    const sections: Record<string, readonly string[]> = {
      menu: ["menuGap", "menuAlign"],
      "menu-links": [
        "menuLinkColor",
        "menuLinkBackground",
        "menuLinkHoverColor",
        "menuLinkHoverBackground",
        "menuLinkFocusColor",
        "menuLinkFocusBackground",
        "menuLinkPressedColor",
        "menuLinkPressedBackground",
        "menuFocusRing",
      ],
      "menu-current": [
        "menuCurrentColor",
        "menuCurrentBackground",
        "menuCurrentWeight",
      ],
      "menu-area": ["menuAreaColor", "menuAreaBackground", "menuAreaWeight"],
      "menu-dropdown": [
        "menuDropdownBackground",
        "menuDropdownCorners",
        "menuDropdownShadow",
        "menuDropdownPadding",
      ],
      "menu-button": [
        "menuButtonColor",
        "menuButtonBackground",
        "menuButtonCorners",
        "menuButtonPadding",
      ],
      "menu-panel": [
        "menuPanelColor",
        "menuPanelBackground",
        "menuPanelPadding",
      ],
    };
    for (const [section, properties] of Object.entries(sections)) {
      expect(
        INSPECTOR_SECTIONS.find(each => each.key === section)?.properties.map(
          ([property, tier]) => `${property} ${tier}`
        ),
        section
      ).toEqual(properties.map(property => `${property} normal-state`));
    }
    expect(
      INSPECTOR_SECTIONS.filter(each => each.key.startsWith("menu")).map(
        each => each.label
      )
    ).toEqual([
      "Menu",
      "Links",
      "Current page",
      "Current section",
      "Dropdown",
      "☰ button",
      "Phone menu",
    ]);
    // A property the table doesn't name still lands with the menu's.
    expect(placementOf("menuSomethingNew", "menu").section).toBe("menu");
    expect(tierShows("normal-state", plain)).toBe(true);
    expect(tierShows("normal-state", { ...plain, state: "hover" })).toBe(false);
    expect(tierShows("normal-state", { ...plain, state: "active" })).toBe(
      false
    );
  });

  it("shows a button's icon size and gap only while it has an icon", () => {
    expect(placementOf("iconSize", "icon")).toMatchObject({
      section: "icon",
      tier: "icon-chosen",
    });
    expect(placementOf("iconGap", "icon")).toMatchObject({
      section: "icon",
      tier: "icon-chosen",
    });
    expect(tierShows("icon-chosen", plain)).toBe(false);
    expect(tierShows("icon-chosen", { ...plain, iconChosen: false })).toBe(
      false
    );
    expect(tierShows("icon-chosen", { ...plain, iconChosen: true })).toBe(true);
  });
});

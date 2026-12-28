/**
 * The `menu` style group: a Menu's parts, styled from the Menu's own Style.
 *
 * Every value is a custom property on the Menu's root, which the Menu's own
 * rules read on the element each one is for (a link, a hovered link, the
 * dropdown, "☰", the panel). A custom property inherits down the DOM, into
 * a dropdown or a panel drawn in the top layer too, so one value on the root
 * reaches every copy of the part it names.
 */
import { describe, expect, it } from "vitest";

import { getStyleProperty, stylePropertiesInGroup } from "./catalog";
import { STYLE_GROUPS } from "./catalog-types";
import { compileStyleValues } from "./declarations";
import { stylePropertiesForSupports } from "./supports-map";
import { tokenKindsForProperty } from "./validate-style-value";

/** Each part's properties, and the custom property each one writes. */
const MENU_PROPERTIES: Readonly<Record<string, string>> = {
  menuGap: "--nx-pb-menu-gap",
  menuAlign: "--nx-pb-menu-align",
  menuLinkColor: "--nx-pb-menu-link-color",
  menuLinkBackground: "--nx-pb-menu-link-background",
  menuLinkHoverColor: "--nx-pb-menu-link-hover-color",
  menuLinkHoverBackground: "--nx-pb-menu-link-hover-background",
  menuLinkFocusColor: "--nx-pb-menu-link-focus-color",
  menuLinkFocusBackground: "--nx-pb-menu-link-focus-background",
  menuLinkPressedColor: "--nx-pb-menu-link-pressed-color",
  menuLinkPressedBackground: "--nx-pb-menu-link-pressed-background",
  menuFocusRing: "--nx-pb-menu-focus-ring",
  menuCurrentColor: "--nx-pb-menu-current-color",
  menuCurrentBackground: "--nx-pb-menu-current-background",
  menuCurrentWeight: "--nx-pb-menu-current-weight",
  menuAreaColor: "--nx-pb-menu-area-color",
  menuAreaBackground: "--nx-pb-menu-area-background",
  menuAreaWeight: "--nx-pb-menu-area-weight",
  menuDropdownBackground: "--nx-pb-menu-dropdown-background",
  menuDropdownCorners: "--nx-pb-menu-dropdown-radius",
  menuDropdownShadow: "--nx-pb-menu-dropdown-shadow",
  menuDropdownPadding: "--nx-pb-menu-dropdown-padding",
  menuButtonColor: "--nx-pb-menu-button-color",
  menuButtonBackground: "--nx-pb-menu-button-background",
  menuButtonCorners: "--nx-pb-menu-button-radius",
  menuButtonPadding: "--nx-pb-menu-button-padding",
  menuPanelColor: "--nx-pb-menu-panel-color",
  menuPanelBackground: "--nx-pb-menu-panel-background",
  menuPanelPadding: "--nx-pb-menu-panel-padding",
};

/** What one value compiles to, as `property: value` lines. */
function compiled(values: Record<string, unknown>): string[] {
  const { declarations, warnings } = compileStyleValues(values, "styles");
  expect(warnings).toEqual([]);
  return declarations.map(each =>
    `${each.descendant ?? ""}${each.property}: ${each.value}`.trimStart()
  );
}

describe("the menu style group", () => {
  it("is a group of its own, offered only by a block that asks for it", () => {
    expect(STYLE_GROUPS).toContain("menu");
    expect(stylePropertiesInGroup("menu").map(entry => entry.property)).toEqual(
      Object.keys(MENU_PROPERTIES)
    );
    expect(
      stylePropertiesForSupports({ color: true, spacing: true }).some(
        entry => entry.group === "menu"
      )
    ).toBe(false);
    expect(
      stylePropertiesForSupports({ menu: true }).map(entry => entry.property)
    ).toEqual(Object.keys(MENU_PROPERTIES));
  });

  it("writes each value as a custom property on the block's own element", () => {
    for (const [property, custom] of Object.entries(MENU_PROPERTIES)) {
      const entry = getStyleProperty(property);
      expect(entry?.group, property).toBe("menu");
      const sample =
        property === "menuAlign"
          ? "center"
          : property === "menuCurrentWeight" || property === "menuAreaWeight"
            ? 600
            : /Color|Background|Ring/.test(property)
              ? "red"
              : property === "menuDropdownShadow"
                ? "0 4px 12px rgb(0 0 0 / 0.2)"
                : "8px";
      // No descendant: the root carries it, the menu's rules read it.
      expect(compiled({ [property]: sample }), property).toEqual([
        `${custom}: ${sample}`,
      ]);
    }
  });

  it("takes the site's colour variables for its colours, and spacing for its gap and padding", () => {
    for (const property of Object.keys(MENU_PROPERTIES)) {
      if (/Color|Background|Ring/.test(property)) {
        expect(tokenKindsForProperty(property), property).toContain("color");
      }
    }
    for (const property of [
      "menuGap",
      "menuDropdownPadding",
      "menuButtonPadding",
      "menuPanelPadding",
    ]) {
      expect(tokenKindsForProperty(property), property).toContain("dimension");
    }
    expect(tokenKindsForProperty("menuDropdownShadow")).toContain("shadow");
    expect(
      compiled({ menuDropdownBackground: { $token: "color.background" } })
    ).toEqual([
      "--nx-pb-menu-dropdown-background: var(--site-color-background)",
    ]);
  });

  it('aligns its links with "Spread out" as space-between, and never left or right', () => {
    const align = getStyleProperty("menuAlign");
    expect(align?.shape.kind).toBe("keyword");
    const values = align?.shape.kind === "keyword" ? align.shape.values : [];
    expect(values).toEqual(["start", "center", "end", "space-between"]);
    expect(compiled({ menuAlign: "space-between" })).toEqual([
      "--nx-pb-menu-align: space-between",
    ]);
  });

  it("takes two to four lengths for a padding, as the padding shorthand does", () => {
    expect(compiled({ menuPanelPadding: "0.75rem 1rem 1.5rem" })).toEqual([
      "--nx-pb-menu-panel-padding: 0.75rem 1rem 1.5rem",
    ]);
  });
});

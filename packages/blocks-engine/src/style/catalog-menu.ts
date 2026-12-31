/**
 * The `menu` style group: how a Menu's parts look, set in the Menu's own
 * Style.
 *
 * A Menu draws many elements inside its root (each link, the current link,
 * a dropdown, "☰", the phone panel), and a node's styles land on its root
 * alone. So each value here is a custom property on the root, which the
 * Menu's own rules read on the element it is for. A custom property
 * inherits down the DOM, so it reaches a dropdown or a panel drawn in the
 * top layer too.
 *
 * A link's states are properties of their own (Hover color, Pressed
 * background…), not the Style tab's states: a state on the root is the
 * whole menu hovered or pressed, which would restyle every link at once.
 *
 * Offered only by a block that asks for the group (`supports.menu`), and
 * written once here, apart from `catalog.ts`, so the general catalog doesn't
 * carry one block's rows.
 *
 * @module style/catalog-menu
 */
import type {
  ColorLeaf,
  CssValueLeaf,
  DimensionLeaf,
  KeywordLeaf,
  NumberLeaf,
  StyleProperty,
} from "./catalog-types";

/** The prefix every value's custom property carries. */
const PREFIX = "--nx-pb-menu-";

function color(name: string): ColorLeaf {
  return {
    kind: "color",
    cssProperty: `${PREFIX}${name}`,
    tokenKinds: ["color"],
  };
}

/** A length; `maxParts` above 1 takes a padding's two to four lengths. */
function length(name: string, maxParts = 1): DimensionLeaf {
  return {
    kind: "dimension",
    cssProperty: `${PREFIX}${name}`,
    tokenKinds: ["dimension"],
    keywords: [],
    maxParts,
    allowNegative: false,
    allowPercentage: true,
    functions: [],
    allowNumber: false,
  };
}

function entry(
  property: string,
  shape: StyleProperty["shape"],
  summary: string
): StyleProperty {
  return { property, group: "menu", appliesWhen: ["always"], shape, summary };
}

const ALIGN: KeywordLeaf = {
  kind: "keyword",
  cssProperty: `${PREFIX}align`,
  tokenKinds: [],
  // "Spread out" is space-between. Logical words only, as every alignment.
  values: ["start", "center", "end", "space-between"],
  maxParts: 1,
  soloValues: [],
};

const SHADOW: CssValueLeaf = {
  kind: "cssValue",
  cssProperty: `${PREFIX}dropdown-shadow`,
  tokenKinds: ["shadow"],
};

/**
 * How bold a link looks, as a keyword or a number: one shape for each look
 * that has a weight (the current page's link and the current section's), so
 * the two rows offer the same choices.
 */
function weight(name: string): StyleProperty["shape"] {
  return {
    kind: "union",
    of: [
      {
        kind: "keyword",
        cssProperty: `${PREFIX}${name}`,
        tokenKinds: [],
        values: ["normal", "bold"],
        maxParts: 1,
        soloValues: [],
      } satisfies KeywordLeaf,
      {
        kind: "number",
        cssProperty: `${PREFIX}${name}`,
        tokenKinds: ["fontWeight", "number"],
        min: 1,
        max: 1000,
      } satisfies NumberLeaf,
    ],
  };
}

/** The group's rows, in the order an editor lists them. @experimental */
export const MENU_STYLE_PROPERTIES: readonly StyleProperty[] = [
  // Named for a gap, so an editor offers the site's spacing values.
  entry("menuGap", length("gap"), "The space between the menu's links."),
  entry("menuAlign", ALIGN, "Where the menu's links sit along their row."),
  entry("menuLinkColor", color("link-color"), "The links' text color."),
  entry(
    "menuLinkBackground",
    color("link-background"),
    "The links' background."
  ),
  entry(
    "menuLinkHoverColor",
    color("link-hover-color"),
    "A link's text color under the pointer."
  ),
  entry(
    "menuLinkHoverBackground",
    color("link-hover-background"),
    "A link's background under the pointer."
  ),
  entry(
    "menuLinkFocusColor",
    color("link-focus-color"),
    "A link's text color while it has keyboard focus."
  ),
  entry(
    "menuLinkFocusBackground",
    color("link-focus-background"),
    "A link's background while it has keyboard focus."
  ),
  entry(
    "menuLinkPressedColor",
    color("link-pressed-color"),
    "A link's text color while it is pressed."
  ),
  entry(
    "menuLinkPressedBackground",
    color("link-pressed-background"),
    "A link's background while it is pressed."
  ),
  entry(
    "menuFocusRing",
    color("focus-ring"),
    "The ring around a link or a button with keyboard focus."
  ),
  entry(
    "menuCurrentColor",
    color("current-color"),
    "The text color of the link to the page being read."
  ),
  entry(
    "menuCurrentBackground",
    color("current-background"),
    "The background of the link to the page being read."
  ),
  entry(
    "menuCurrentWeight",
    weight("current-weight"),
    "How bold the link to the page being read is."
  ),
  entry(
    "menuAreaColor",
    color("area-color"),
    "The text color of the link to the part of the site the page is in."
  ),
  entry(
    "menuAreaBackground",
    color("area-background"),
    "The background of the link to the part of the site the page is in."
  ),
  // Unset by default: the link keeps the weight it inherits, as before the
  // row existed.
  entry(
    "menuAreaWeight",
    weight("area-weight"),
    "How bold the link to the part of the site the page is in is."
  ),
  entry(
    "menuDropdownBackground",
    color("dropdown-background"),
    "A dropdown's background."
  ),
  entry(
    "menuDropdownCorners",
    length("dropdown-radius"),
    "How rounded a dropdown's corners are."
  ),
  entry("menuDropdownShadow", SHADOW, "The shadow a dropdown casts."),
  entry(
    "menuDropdownPadding",
    length("dropdown-padding", 4),
    "The space inside a dropdown, around its links."
  ),
  entry(
    "menuButtonColor",
    color("button-color"),
    "The color of the ☰ button and its words."
  ),
  entry(
    "menuButtonBackground",
    color("button-background"),
    "The ☰ button's background."
  ),
  entry(
    "menuButtonCorners",
    length("button-radius"),
    "How rounded the ☰ button's corners are."
  ),
  entry(
    "menuButtonPadding",
    length("button-padding", 4),
    "The space inside the ☰ button."
  ),
  entry("menuPanelColor", color("panel-color"), "The phone menu's text color."),
  entry(
    "menuPanelBackground",
    color("panel-background"),
    "The phone menu's background."
  ),
  entry(
    "menuPanelPadding",
    length("panel-padding", 4),
    "The space inside the phone menu, around its links."
  ),
];

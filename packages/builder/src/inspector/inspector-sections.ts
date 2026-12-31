/**
 * Where each style property sits on the Style tab: which section, in what
 * order, and whether it shows at once or is one the author adds from "Add CSS
 * property".
 *
 * **The builder's own arrangement, over the engine's vocabulary.** The engine's
 * groups (`STYLE_GROUP_DEFS`) are also the `supports` keys block and plugin
 * authors declare, so they stay exactly as they are. What an author SEES is
 * arranged here: one order for every block, so a section is always in the
 * same place — Block style, Layout, Inside its parent, Spacing, Size,
 * Position, Text, Background, Border, Effects, Icon, CSS properties — with
 * the colour and list properties inside Text, shadow inside
 * Effects, and the container-query and box-sizing properties added from "Add
 * CSS property" with their sections named beside them. There is no "Advanced"
 * style section: that name belongs to Content alone, so an author never has to
 * guess which one is meant.
 *
 * **Every catalog property is placed exactly once**, and the test says so. A
 * property the engine adds later, before anyone places it, still appears: it
 * falls back to the section its engine group maps to, added from "Add CSS
 * property", so a new capability is reachable on the day it ships rather than
 * invisible until this table catches up.
 *
 * **Common first, the rest from "Add CSS property".** Each property's tier says
 * whether it is one an author reaches for first. A common property shows
 * without being asked for where it also has an effect on the block, which is
 * the engine's answer (`applies`), not this table's: the flex controls on a
 * flex container, the grid ones on a grid, a child's sizing inside a Row or a
 * Grid, an image's fit on a replaced element. Three tiers are the builder's
 * own, because they are about editing rather than CSS: the transition once a
 * state other than Normal is being edited, the outline while Focus is, and an
 * icon's position while an icon is drawn. A property holding a value always
 * shows, whatever its tier: a set value is never hidden.
 *
 * **One standard set per block family.** On top of the tiers, a block's family
 * keeps out of view the rows that make no sense on it ({@link FAMILY_FOLDS}):
 * a line's corner radius and outline, empty space's padding, and on a block
 * that holds no other blocks, its background image behind "+ Image". The
 * family comes from what the block supports (and, for a line, from what it
 * draws), never from its name, so a plugin block gets the same rules from its
 * own `supports`. Nothing is removed: a row kept out of view is still added
 * from "Add CSS property" or revealed in its section, and one holding a value
 * is drawn in its section.
 *
 * @module inspector-sections
 */

import type { StyleGroup, StyleState } from "@nextlyhq/blocks-engine";

import { MENU_WORDS, POSITION_WORDS } from "../glossary/words";

/** The Style tab's sections, by key. */
export type InspectorSectionKey =
  | "block-style"
  | "layout"
  | "inside-parent"
  | "spacing"
  | "size"
  | "position"
  | "typography"
  | "background"
  | "border"
  | "effects"
  | "icon"
  | "menu"
  | "menu-links"
  | "menu-current"
  | "menu-area"
  | "menu-dropdown"
  | "menu-button"
  | "menu-panel"
  | "css-properties";

/**
 * When a property shows without being asked for.
 *
 * - `common`: wherever it has an effect.
 * - `more`: only once the author adds it from "Add CSS property" (or from
 *   "Find a setting"), or once it holds a value; then it is drawn in "CSS
 *   properties", where it can be removed again.
 * - `common-on-media`: common where the block draws a replaced element (an
 *   image, a video, an embed), `more` on every other block. A choice about
 *   what an author reaches for first, not about whether the property works:
 *   an aspect ratio sizes any box, but it is what an image is set by.
 * - `icon-drawn`: while a disclosure draws an icon (any but none), which is
 *   what a position moves.
 * - `icon-chosen`: while the block has an icon of its own to draw (a
 *   Button's), which is what a size and a gap are of.
 * - `normal-state`: only while Normal is being edited, and not added in
 *   another state either: a Menu's part rows, whose own states are rows
 *   of their own, since a state on the Menu is the whole menu hovered.
 * - `state`: while a state other than Normal is being edited.
 * - `focus-state`: while the Focus state is being edited, `more` in every
 *   other state. An outline is mostly a focus ring, so that is where an
 *   author looks for it.
 * - `content`: never in Style, and never added there. A style value chosen in
 *   the Content tab, because what it picks is what the block shows (an
 *   Accordion's icon): one place to set it, so two controls never disagree.
 */
export type PropertyTier =
  | "common"
  | "more"
  | "common-on-media"
  | "icon-drawn"
  | "icon-chosen"
  | "normal-state"
  | "state"
  | "focus-state"
  | "content";

export interface InspectorSectionDef {
  readonly key: InspectorSectionKey;
  readonly label: string;
  /** Catalog keys in the order the section lists them, each with its tier. */
  readonly properties: readonly (readonly [
    property: string,
    tier: PropertyTier,
  ])[];
}

/**
 * The sections, in order, and the properties each holds, in order.
 *
 * Inside a section the property that changes the most comes first and the
 * cosmetic ones last: display, then direction, then alignment; font, then
 * weight, then size.
 */
export const INSPECTOR_SECTIONS: readonly InspectorSectionDef[] = [
  // Each block's style tiles. Their controls are drawn above the sections
  // today, so the section holds no property yet; it is in the order so
  // every block lists its sections the same way.
  { key: "block-style", label: "Block style", properties: [] },
  {
    key: "layout",
    label: "Layout",
    properties: [
      ["display", "common"],
      ["flexDirection", "common"],
      ["justifyContent", "common"],
      ["alignItems", "common"],
      ["gap", "common"],
      ["flexWrap", "common"],
      ["gridTemplateColumns", "common"],
      ["gridTemplateRows", "common"],
      ["alignContent", "more"],
      ["gridAutoFlow", "more"],
      ["justifyItems", "more"],
      ["rowGap", "more"],
      ["columnGap", "more"],
      ["containerType", "more"],
    ],
  },
  // How a block takes its place in its parent: Fill, Fit or Fixed drawn on
  // top, and below it the CSS rows that apply in this parent. Those the
  // choices draw leave while a choice reads them (plain-parent-controls).
  {
    key: "inside-parent",
    label: "Inside its parent",
    properties: [
      ["flexGrow", "common"],
      ["flexShrink", "common"],
      ["flexBasis", "common"],
      ["alignSelf", "common"],
      ["justifySelf", "common"],
      ["order", "common"],
    ],
  },
  {
    key: "spacing",
    label: "Spacing",
    properties: [
      ["padding", "common"],
      ["margin", "common"],
    ],
  },
  {
    key: "size",
    label: "Size",
    // An image's fit and focal point first: how it fills its box is what an
    // author changes first on one. Both have an effect only on a replaced
    // element, so a box never shows them. A child's share of a Row or a Grid
    // is in "Inside its parent", and so is its Width wherever that section
    // draws one (`withoutDrawn` leaves Size's out): placed here for a style
    // edited on its own, which has no parent to draw it under. Height stays
    // here in every parent, with Fill / Fit / Fixed under a Row or a Grid,
    // and the limits of both sizes are up front beside it.
    properties: [
      ["objectFit", "common"],
      ["objectPosition", "common"],
      ["width", "common"],
      ["height", "common"],
      ["minWidth", "common"],
      ["maxWidth", "common"],
      ["minHeight", "common"],
      ["maxHeight", "common"],
      ["aspectRatio", "common-on-media"],
      ["overflow", "more"],
      ["boxSizing", "more"],
    ],
  },
  {
    key: "position",
    label: "Position",
    properties: [["position", "common"]],
  },
  {
    key: "typography",
    label: "Text",
    properties: [
      ["fontFamily", "common"],
      ["fontWeight", "common"],
      ["fontSize", "common"],
      ["lineHeight", "common"],
      ["color", "common"],
      ["textAlign", "common"],
      // Letter spacing and Letter case up front, as in a text style's own
      // editor: an author reaches for them as often as for the weight.
      ["letterSpacing", "common"],
      ["textTransform", "common"],
      // A list's own marker is chosen with "List as"; a custom one is a CSS
      // detail, added from "Add CSS property" and drawn there once set.
      ["listStyleType", "more"],
      ["fontStyle", "more"],
      ["textDecoration", "more"],
      ["linkColor", "more"],
      ["linkColorHover", "more"],
      ["textShadow", "more"],
      ["wordSpacing", "more"],
    ],
  },
  {
    key: "background",
    label: "Background",
    properties: [
      ["backgroundColor", "common"],
      ["background", "common"],
      ["backgroundGradient", "common"],
    ],
  },
  {
    key: "border",
    label: "Border",
    properties: [
      ["border", "common"],
      ["borderRadius", "common"],
      ["outline", "focus-state"],
    ],
  },
  {
    key: "effects",
    label: "Effects",
    properties: [
      ["boxShadow", "common"],
      ["opacity", "common"],
      ["appear", "common"],
      ["transition", "state"],
      ["transform", "more"],
      ["filter", "more"],
      ["mixBlendMode", "more"],
      // The pointer's shape: reached for on a block that acts on a click.
      ["cursor", "more"],
    ],
  },
  // Only a block offering it (an Accordion) shows the section.
  {
    key: "icon",
    label: "Icon",
    properties: [
      // Chosen in the Content tab (`accordion-icon-field.tsx`).
      ["disclosureIcon", "content"],
      ["disclosurePosition", "icon-drawn"],
      // A Button's icon, chosen in its Content tab: its size and the space
      // beside its text.
      ["iconSize", "icon-chosen"],
      ["iconGap", "icon-chosen"],
    ],
  },
  // A Menu's parts, a section each, offered only by a block that draws a
  // menu. A link's states are rows here, not the Style tab's states.
  {
    key: "menu",
    label: "Menu",
    properties: [
      ["menuGap", "normal-state"],
      ["menuAlign", "normal-state"],
    ],
  },
  {
    key: "menu-links",
    label: "Links",
    properties: [
      ["menuLinkColor", "normal-state"],
      ["menuLinkBackground", "normal-state"],
      ["menuLinkHoverColor", "normal-state"],
      ["menuLinkHoverBackground", "normal-state"],
      ["menuLinkFocusColor", "normal-state"],
      ["menuLinkFocusBackground", "normal-state"],
      ["menuLinkPressedColor", "normal-state"],
      ["menuLinkPressedBackground", "normal-state"],
      ["menuFocusRing", "normal-state"],
    ],
  },
  {
    key: "menu-current",
    label: MENU_WORDS.currentPage,
    properties: [
      ["menuCurrentColor", "normal-state"],
      ["menuCurrentBackground", "normal-state"],
      ["menuCurrentWeight", "normal-state"],
    ],
  },
  {
    key: "menu-area",
    label: MENU_WORDS.currentSection,
    properties: [
      ["menuAreaColor", "normal-state"],
      ["menuAreaBackground", "normal-state"],
      // The same Weight row the current page's link has.
      ["menuAreaWeight", "normal-state"],
    ],
  },
  {
    key: "menu-dropdown",
    label: "Dropdown",
    properties: [
      ["menuDropdownBackground", "normal-state"],
      ["menuDropdownCorners", "normal-state"],
      ["menuDropdownShadow", "normal-state"],
      ["menuDropdownPadding", "normal-state"],
    ],
  },
  {
    key: "menu-button",
    label: "☰ button",
    properties: [
      ["menuButtonColor", "normal-state"],
      ["menuButtonBackground", "normal-state"],
      ["menuButtonCorners", "normal-state"],
      ["menuButtonPadding", "normal-state"],
    ],
  },
  {
    key: "menu-panel",
    label: "Phone menu",
    properties: [
      ["menuPanelColor", "normal-state"],
      ["menuPanelBackground", "normal-state"],
      ["menuPanelPadding", "normal-state"],
    ],
  },
  // The properties the author added, each with its own Remove, and "+ Add
  // CSS property". Last, and holding no property of its own: a property
  // added here stays placed in the section above that it belongs to, which
  // the picker names beside it.
  { key: "css-properties", label: "CSS properties", properties: [] },
];

/**
 * Fields of an object property that "Add CSS property" offers as properties
 * of their own, with their plain names. A stacking order is reached for apart
 * from the positioning scheme, and has an effect in more places than the
 * offsets do (on a flex or grid item too), so its section draws the rest of
 * the property and it is added on its own.
 */
export const OWN_ROW_FIELDS: readonly {
  readonly property: string;
  readonly field: string;
  readonly label: string;
}[] = [
  { property: "position", field: "zIndex", label: POSITION_WORDS.overlapOrder },
];

/**
 * Where a property the table does not place falls, by its engine group.
 *
 * A total record, so a group the engine adds fails to compile here rather
 * than leaving its properties nowhere.
 */
const SECTION_OF_GROUP: Readonly<Record<StyleGroup, InspectorSectionKey>> = {
  spacing: "spacing",
  layout: "layout",
  dimensions: "size",
  typography: "typography",
  color: "typography",
  background: "background",
  border: "border",
  shadow: "effects",
  effects: "effects",
  position: "position",
  container: "layout",
  list: "typography",
  disclosure: "icon",
  icon: "icon",
  menu: "menu",
};

/** Where one property is placed. */
export interface PropertyPlacement {
  readonly section: InspectorSectionKey;
  readonly tier: PropertyTier;
  /** Its position in the whole table, for ordering within a section. */
  readonly order: number;
}

const PLACEMENT: ReadonlyMap<string, PropertyPlacement> = new Map(
  INSPECTOR_SECTIONS.flatMap((section, s) =>
    section.properties.map(
      ([property, tier], p) =>
        [property, { section: section.key, tier, order: s * 100 + p }] as const
    )
  )
);

/**
 * Where a catalog property is placed: the table's answer, or added from "Add
 * CSS property" in its engine group's section when the table does not name it.
 */
export function placementOf(
  property: string,
  group: StyleGroup
): PropertyPlacement {
  const placed = PLACEMENT.get(property);
  if (placed !== undefined) return placed;
  const section = SECTION_OF_GROUP[group];
  const index = INSPECTOR_SECTIONS.findIndex(entry => entry.key === section);
  // After every placed property of its section.
  return { section, tier: "more", order: index * 100 + 99 };
}

/**
 * What a tier needs to know about the editing, beyond what the block is: the
 * engine's `applies` judges that.
 */
export interface TierContext {
  /**
   * Whether the block draws a replaced element, `undefined` until the canvas
   * has said what it draws.
   */
  readonly replaced?: boolean | undefined;
  /** The disclosure icon the block draws here, if it is given one. */
  readonly disclosureIcon?: string | undefined;
  /** Whether the block has an icon of its own chosen (a Button's). */
  readonly iconChosen?: boolean | undefined;
  /** The state being edited. */
  readonly state: StyleState;
}

/** The disclosure icon that draws nothing a position could move. */
const UNDRAWN_ICONS: ReadonlySet<string> = new Set(["none"]);

/**
 * Whether a property of this tier shows without being asked for, where it
 * has an effect at all. That second half is the caller's to ask of the engine.
 */
export function tierShows(tier: PropertyTier, context: TierContext): boolean {
  switch (tier) {
    case "common":
      return true;
    case "more":
      return false;
    // Shown where it is not yet known too, as `applies` treats what it
    // cannot read.
    case "common-on-media":
      return context.replaced !== false;
    // Shown where the icon in force is unknown too: the block's default
    // draws one.
    case "icon-drawn":
      return !UNDRAWN_ICONS.has(context.disclosureIcon ?? "");
    // Hidden where it isn't known: a block with no icon has nothing to size.
    case "icon-chosen":
      return context.iconChosen === true;
    case "normal-state":
      return context.state === "base";
    case "state":
      return context.state !== "base";
    case "focus-state":
      return context.state === "focus";
    case "content":
      return false;
  }
}

/**
 * The kind of block a block is, for which rows it shows up front, read from
 * what it supports:
 *
 * - `container`: lays other blocks out (it supports Layout).
 * - `space`: empty space, supporting Spacing and Size and nothing else: it
 *   has a size, and space around it. A block offering Spacing alone has no
 *   size of its own to be space with.
 * - `line`: a line, supporting Border but neither Text nor Background, and
 *   drawing a rule (an `<hr>`), as the canvas reads it. An embed supports the
 *   same groups and draws a frame, or a placeholder while it has no link,
 *   which is what tells the two apart.
 * - `content`: every other block: text, pictures, buttons, icons.
 */
export type BlockFamily = "container" | "content" | "line" | "space";

/** The groups an empty space supports, all of them and nothing else. */
const SPACE_GROUPS: readonly StyleGroup[] = ["spacing", "dimensions"];

/** The groups that give a block something of its own to draw. */
const DRAWN_GROUPS: readonly StyleGroup[] = [
  "typography",
  "color",
  "background",
];

/**
 * A block's family, from the engine groups its `supports` offers and whether
 * it draws a rule (`undefined` until the canvas has said what it draws).
 * `undefined` where it can't be told: a block offering no group, or a
 * line-shaped one whose drawing isn't known yet (before the canvas reads it,
 * or in a block-style editor, which has no canvas), which shows every row as
 * before.
 */
export function blockFamilyOf(
  groups: ReadonlySet<StyleGroup>,
  drawsRule: boolean | undefined
): BlockFamily | undefined {
  if (groups.size === 0) return undefined;
  if (groups.has("layout")) return "container";
  if (
    groups.size === SPACE_GROUPS.length &&
    SPACE_GROUPS.every(group => groups.has(group))
  ) {
    return "space";
  }
  const draws = DRAWN_GROUPS.some(group => groups.has(group));
  if (groups.has("border") && !draws) {
    if (drawsRule === undefined) return undefined;
    return drawsRule ? "line" : "content";
  }
  return "content";
}

/**
 * How a row a family keeps out of view is reached: `add`, from "Add CSS
 * property" and "Find a setting", like a row of the `more` tier; `reveal`, by
 * its own section's button ("+ Image"), where it then shows in place. A row
 * to reveal that would be its section's only one shows up front instead: a
 * section holding nothing but a button would only hide it.
 */
export type FamilyFold = "add" | "reveal";

/**
 * The rows each family keeps out of view until they hold a value. Everything
 * else follows the tiers above, the same for every family.
 */
const FAMILY_FOLDS: Readonly<
  Record<BlockFamily, Readonly<Record<string, FamilyFold>>>
> = {
  // A container's background image is often its look: shown up front.
  container: {},
  // A button's or a heading's background is a color or a gradient; an image
  // is there behind "+ Image".
  content: { background: "reveal" },
  // A line has no box to round, and no focus to ring.
  line: { borderRadius: "add", outline: "add" },
  // Padding inside empty space only makes more of it: its margin is the
  // space around it.
  space: { padding: "add" },
};

/** Whether a block's family keeps a row out of view, and how it's reached. */
export function familyFold(
  family: BlockFamily | undefined,
  property: string
): FamilyFold | undefined {
  return family === undefined ? undefined : FAMILY_FOLDS[family][property];
}

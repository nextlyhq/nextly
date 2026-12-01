/**
 * The standard Style groups of every core block, by the block's family: the
 * groups each block shows, in the panel's order, and in each the rows it puts
 * up front.
 *
 * Held by `standard-style-groups.test.ts` against what the Style tab draws
 * for a newly added block of each type. The families are the six a reader of
 * the settings panel's agreed table knows (containers, text, media, controls,
 * the Divider and the Spacer); the builder itself reads a block's family from
 * what it supports (`inspector-sections`, `blockFamilyOf`), never from its
 * name, so this list is the core blocks' expected answer, not an input.
 *
 * **Rows** are catalog keys, as the placement table names them, that the
 * table puts up front for the block wherever they have an effect: whether a
 * Row's or a Grid's rows have one where the block sits is the engine's
 * `applies`, held by its own tests. A row the block's family keeps behind its
 * group's own button ("+ Image") is listed apart, under `behindButton`. A row
 * kept out of view and added from "Add CSS property" is in neither list;
 * `standard-style-reach.test.ts` holds that every one is still reachable.
 *
 * **Not built yet.** Some of the agreed rows land with later changes. Each is
 * listed once, in {@link NOT_BUILT_YET}, and the test expects the table below
 * without it, so the change that builds one removes its entry here and the
 * test then holds the full table.
 *
 * "Block style" is not a group here: its tiles are drawn above the groups,
 * for the blocks that have block styles.
 *
 * @module standard-style-groups.fixture
 */

/** A family of the agreed table. */
export type StandardFamily =
  | "containers"
  | "text"
  | "media"
  | "controls"
  | "divider"
  | "spacer";

/** Each core block's family, in the order the blocks are registered. */
export const CORE_BLOCK_FAMILIES: Readonly<Record<string, StandardFamily>> = {
  "core/section": "containers",
  "core/box": "containers",
  "core/columns": "containers",
  "core/column": "containers",
  "core/card": "containers",
  "core/accordion": "containers",
  "core/accordion-item": "containers",
  "core/spacer": "spacer",
  "core/heading": "text",
  "core/text": "text",
  "core/rich-text": "text",
  "core/table-of-contents": "text",
  "core/list": "text",
  "core/image": "media",
  "core/button": "controls",
  "core/form": "containers",
  "core/gallery": "containers",
  "core/divider": "divider",
  "core/quote": "text",
  "core/embed": "media",
  "core/icon": "controls",
  "core/collection-loop": "containers",
  "core/entry-content": "containers",
  // Links styled as text: no Layout group of its own, Text, Background and
  // a box with Border and Shadow, as the text family has.
  "core/menu": "text",
};

/** One group as a block shows it. */
export interface ShownGroup {
  readonly group: string;
  /** The rows up front, in the panel's order. */
  readonly rows: readonly string[];
  /** The rows behind the group's own button ("+ Image"). */
  readonly behindButton?: readonly string[];
}

const LAYOUT = [
  "display",
  "flexDirection",
  "justifyContent",
  "alignItems",
  "gap",
  "flexWrap",
  "gridTemplateColumns",
  "gridTemplateRows",
];
// Arrange's Gap draws a row gap and a column gap set apart too. Columns
// draws its own layout, so there they are added like any other row.
const ARRANGE_GAPS = ["rowGap", "columnGap"];
const INSIDE_PARENT = [
  "flexGrow",
  "flexShrink",
  "flexBasis",
  "alignSelf",
  "justifySelf",
  "order",
];
const SIZE = ["width", "height", "minWidth", "maxWidth"];
// Image fit and Focal point first, Aspect ratio after the sizes and their
// limits.
const MEDIA_SIZE = [
  "objectFit",
  "objectPosition",
  ...SIZE,
  "minHeight",
  "maxHeight",
  "aspectRatio",
];
const TEXT = [
  "fontFamily",
  "fontWeight",
  "fontSize",
  "lineHeight",
  "color",
  "textAlign",
  "letterSpacing",
  "textTransform",
];
const BOX = ["border", "borderRadius"];
const EFFECTS = ["boxShadow", "opacity", "appear"];

const inside: ShownGroup = { group: "Inside its parent", rows: INSIDE_PARENT };
const spacing: ShownGroup = { group: "Spacing", rows: ["padding", "margin"] };
const size: ShownGroup = {
  group: "Size",
  rows: [...SIZE, "minHeight", "maxHeight"],
};
const position: ShownGroup = { group: "Position", rows: ["position"] };
const text: ShownGroup = { group: "Text", rows: TEXT };
const border: ShownGroup = { group: "Border", rows: BOX };
const effects: ShownGroup = { group: "Effects", rows: EFFECTS };
/** Color and Gradient up front, the image behind "+ Image". */
const colorBackground: ShownGroup = {
  group: "Background",
  rows: ["backgroundColor", "backgroundGradient"],
  behindButton: ["background"],
};
/** A fold icon's place, on the blocks that draw one (beside the family). */
const icon: ShownGroup = { group: "Icon", rows: ["disclosurePosition"] };

/**
 * A Menu's parts, a group each, after its family's: their own Style values,
 * a link's states among them.
 */
const MENU_GROUPS: readonly ShownGroup[] = [
  { group: "Menu", rows: ["menuGap", "menuAlign"] },
  {
    group: "Links",
    rows: [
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
  },
  {
    group: "Current link",
    rows: ["menuCurrentColor", "menuCurrentBackground", "menuCurrentWeight"],
  },
  { group: "Current area", rows: ["menuAreaColor", "menuAreaBackground"] },
  {
    group: "Dropdown",
    rows: [
      "menuDropdownBackground",
      "menuDropdownCorners",
      "menuDropdownShadow",
      "menuDropdownPadding",
    ],
  },
  {
    group: "☰ button",
    rows: [
      "menuButtonColor",
      "menuButtonBackground",
      "menuButtonCorners",
      "menuButtonPadding",
    ],
  },
  {
    group: "Phone menu",
    rows: ["menuPanelColor", "menuPanelBackground", "menuPanelPadding"],
  },
];

/** The agreed groups of each family, in the panel's order. */
const FAMILY_GROUPS: Readonly<Record<StandardFamily, readonly ShownGroup[]>> = {
  containers: [
    { group: "Layout", rows: [...LAYOUT, ...ARRANGE_GAPS] },
    inside,
    spacing,
    size,
    position,
    text,
    {
      group: "Background",
      rows: ["backgroundColor", "background", "backgroundGradient"],
    },
    border,
    effects,
  ],
  text: [
    inside,
    spacing,
    size,
    position,
    text,
    colorBackground,
    border,
    effects,
  ],
  // An Image's Text is its caption's; an Embed has none (below).
  media: [
    inside,
    spacing,
    { group: "Size", rows: MEDIA_SIZE },
    position,
    text,
    border,
    effects,
  ],
  controls: [
    inside,
    spacing,
    size,
    position,
    text,
    colorBackground,
    border,
    effects,
  ],
  // The line's words, and no corner radius or outline up front; no Shadow.
  // Inside its parent's Width offers Fill and Fixed, Fill by default: a line
  // has no content to fit (`divider-width.test.tsx` draws it).
  divider: [
    inside,
    spacing,
    size,
    position,
    { group: "Border", rows: ["border"] },
    { group: "Effects", rows: ["opacity", "appear"] },
  ],
  // Margin only: padding inside empty space only makes more of it.
  spacer: [inside, { group: "Spacing", rows: ["margin"] }, size],
};

/** The groups the agreed table gives one core block. */
export function standardGroupsOf(block: string): readonly ShownGroup[] {
  const family = CORE_BLOCK_FAMILIES[block];
  if (family === undefined) throw new Error(`${block} has no family here`);
  const groups = FAMILY_GROUPS[family];
  if (block === "core/columns") {
    return groups.map(each =>
      each.group === "Layout" ? { group: "Layout", rows: LAYOUT } : each
    );
  }
  // An Embed shows a page from elsewhere: it has no text of its own.
  if (block === "core/embed") return groups.filter(each => each !== text);
  // The blocks that fold their content open and shut show where the icon
  // sits, last.
  if (block === "core/accordion" || block === "core/table-of-contents") {
    return [...groups, icon];
  }
  if (block === "core/menu") return [...groups, ...MENU_GROUPS];
  return groups;
}

/** A part of the agreed table that a later change builds. */
export interface NotBuiltYet {
  /** What changes, in words. */
  readonly change: string;
  readonly blocks: readonly string[];
  readonly group: string;
  /** Rows not up front yet; the whole group where none is left. */
  readonly rows: readonly string[];
  /** Rows behind the group's button until then, rather than up front. */
  readonly behindButtonUntilThen?: readonly string[];
}

/** Every core block, in registration order. */
const ALL = Object.keys(CORE_BLOCK_FAMILIES);

/** The blocks that have a group in the agreed table. */
function blocksWith(group: string): string[] {
  return ALL.filter(block =>
    standardGroupsOf(block).some(each => each.group === group)
  );
}

/** What isn't built yet, each in one place. */
export const NOT_BUILT_YET: readonly NotBuiltYet[] = [
  {
    change: "Letter case and Letter spacing up front in Text",
    blocks: blocksWith("Text"),
    group: "Text",
    rows: ["letterSpacing", "textTransform"],
  },
];

/** The groups one core block shows today: the agreed ones less what isn't built. */
export function groupsToday(
  block: string,
  pending: readonly NotBuiltYet[] = NOT_BUILT_YET
): ShownGroup[] {
  return standardGroupsOf(block).flatMap(group => {
    const waiting = pending.filter(
      each => each.group === group.group && each.blocks.includes(block)
    );
    if (waiting.length === 0) return [group];
    const gone = new Set(waiting.flatMap(each => each.rows));
    const behind = [
      ...(group.behindButton ?? []),
      ...waiting.flatMap(each => each.behindButtonUntilThen ?? []),
    ];
    const rows = group.rows.filter(row => !gone.has(row));
    if (rows.length === 0 && behind.length === 0) return [];
    return [
      {
        group: group.group,
        rows,
        ...(behind.length === 0 ? {} : { behindButton: behind }),
      },
    ];
  });
}

/**
 * The selected block's settings as entries of the settings index, read from
 * what each tab draws: the block's inspection for Content and Advanced (with
 * the builder's own Visibility and HTML rows), the Style tab's sections for
 * Style.
 *
 * @module settings-entries
 */
import {
  BASE_BREAKPOINT,
  type BlockNode,
  type BreakpointSet,
  type PropSchema,
} from "@nextlyhq/blocks-engine";

import {
  COLUMNS_LAYOUTS,
  COLUMNS_ROW,
  stackOf,
  stackTiers,
} from "../canvas/columns-layout";
import { SEARCH_SNIPPET_WORDS } from "../glossary/words";
import { propLabel } from "../prop-label";
import {
  BUTTON_BLOCK,
  ICON_BLOCK,
  SECTION_BLOCK,
  sizesOffered,
  type ShortcutAt,
} from "../styles/block-shortcuts";
import {
  childAxisRows,
  LAYOUT_CSS_NAMES,
  childPlaceRows,
  offersChildAxis,
  type ChildAxis,
  type ParentArrangement,
  type PlainFlow,
} from "../styles/plain-layout";
import { readStyleValue } from "../styles/style-values";

import { BUILT_IN_WRITES } from "./code-hints";
import {
  ACCORDION_ICON_WORDS,
  ACCORDION_ICONS,
  accordionIconHoldsValue,
  offersFoldIcon,
} from "./content/accordion-icon";
import {
  galleryColumnsHoldValue,
  GALLERY_COLUMNS,
  GALLERY_MOBILE,
} from "./content/gallery-columns";
import { GALLERY_BLOCK } from "./content/gallery-pictures";
import {
  CUSTOM_CSS_KEY,
  CUSTOM_CSS_SECTION,
  CUSTOM_CSS_SETTING,
} from "./custom-css";
import {
  builderContentSectionsOf,
  contentRowsOf,
  type BlockInspection,
  type EditableProp,
} from "./inspector";
import {
  advancedRowsBySection,
  HTML_SECTION,
  VISIBILITY_SECTION,
} from "./inspector-advanced-tab";
import type { BlockFamily } from "./inspector-sections";
import { offersNeverQuote } from "./never-quote";
import {
  sectionEntries,
  type IndexedRow,
  type SettingEntry,
} from "./settings-index";
import {
  FULL_SCREEN_LABEL,
  SHORTCUT_IDS,
  SIZE_LABELS,
} from "./style-inspector/block-shortcuts-field";
import { CONTENT_WIDTH_CHOICES } from "./style-inspector/content-width-control";
import {
  addableRows,
  arrangeCssProperties,
  CSS_PROPERTIES_SECTION,
  offersArrange,
  writtenCss,
  type CssPropertyRow,
} from "./style-inspector/css-properties";
import {
  ARRANGE_WORDS,
  ARRANGED_PROPERTIES,
  arrangesLayout,
  SPACE_PROPERTIES,
} from "./style-inspector/plain-layout-controls";
import {
  ALIGN_WORDS,
  axisChoiceWords,
  CHILD_SIZE_IDS,
  offersHeightChoices,
  widthFieldPlace,
  type WidthPlace,
} from "./style-inspector/plain-parent-controls";
import type { StyleSection } from "./style-inspector/style-inspector";
import {
  drawnChoiceWords,
  keywordLabel,
} from "./style-inspector/style-keyword-labels";

/** What a prop writes into the page, every spelling its schema gives. */
function writesOf(schema: Pick<PropSchema, "code">): readonly string[] {
  const { code } = schema;
  if (code === undefined) return [];
  return typeof code === "string" ? [code] : Object.values(code);
}

/** An option's label, where the schema names one. */
function optionLabelOf(schema: PropSchema, option: string): string {
  const labels = (schema as { optionLabels?: Readonly<Record<string, string>> })
    .optionLabels;
  return labels?.[option] ?? option;
}

/** A drawn prop as an index row; a binding of its own counts as set. */
function propRow(row: EditableProp, bound: ReadonlySet<string>): IndexedRow {
  return {
    id: row.name,
    label: propLabel(row.name, row.schema),
    // As the author reads them: a select's labels, not its stored values.
    options: row.options.map(option => optionLabelOf(row.schema, option)),
    css: writesOf(row.schema),
    set: row.value !== undefined || bound.has(row.name),
  };
}

/** The props a block binds to data, which hold a setting of their own. */
function boundProps(node: BlockNode | undefined): ReadonlySet<string> {
  const bindings = (node as { bindings?: Record<string, unknown> } | undefined)
    ?.bindings;
  return new Set(Object.keys(bindings ?? {}));
}

/** The props a section draws. */
function drawnRows(
  rows: readonly EditableProp[],
  bound: ReadonlySet<string>
): IndexedRow[] {
  return rows.filter(row => row.offered).map(row => propRow(row, bound));
}

/**
 * The controls a Gallery's builder-drawn sections hold: Add images in
 * Pictures, and Columns and On mobile in Layout, the latter only where the
 * site has a mobile tier, as the section draws it.
 */
function galleryRows(
  node: BlockNode,
  section: string,
  breakpoints: BreakpointSet | undefined
): IndexedRow[] {
  if (section === "Pictures") {
    return [{ id: "galleryAddImages", label: "Add images", set: false }];
  }
  const tiers = stackTiers(breakpoints);
  const set = galleryColumnsHoldValue(node, tiers);
  const columns: IndexedRow = {
    id: "galleryColumns",
    label: "Columns",
    options: GALLERY_COLUMNS.map(String),
    css: ["grid-template-columns"],
    set,
  };
  if (tiers.mobile === undefined) return [columns];
  return [
    columns,
    {
      id: "galleryMobile",
      label: "On mobile",
      options: GALLERY_MOBILE.map(String),
      css: ["grid-template-columns"],
      set,
    },
  ];
}

/**
 * The controls a builder-drawn Content section holds: Columns' Layout tiles,
 * Stack on and its Reverse, set as the section's own dot says; a Gallery's,
 * by section.
 */
function builderRows(
  node: BlockNode | undefined,
  breakpoints: BreakpointSet | undefined,
  section: string
): IndexedRow[] {
  if (node?.type === GALLERY_BLOCK) {
    return galleryRows(node, section, breakpoints);
  }
  // A fold icon (an Accordion's, a Table of contents'): the icon its
  // folding titles show, a style value.
  if (node !== undefined && offersFoldIcon(node.type)) {
    return [
      {
        id: "disclosureIcon",
        label: "Icon",
        options: ACCORDION_ICONS.map(each => ACCORDION_ICON_WORDS[each]),
        set: accordionIconHoldsValue(node),
      },
    ];
  }
  if (node === undefined || node.type !== COLUMNS_ROW) return [];
  const tiers = stackTiers(breakpoints);
  const template = readStyleValue(node.styles, {
    state: "base",
    breakpoint: BASE_BREAKPOINT,
    property: "gridTemplateColumns",
    path: [],
  });
  const stacked = stackOf(node, tiers, "base").on !== "never";
  const layout: IndexedRow = {
    id: "columnsLayout",
    label: "Layout",
    // The tiles' own words: "2 equal", "Wide left".
    options: COLUMNS_LAYOUTS.map(each => each.label),
    css: ["grid-template-columns"],
    set: template !== undefined,
  };
  // Stack on is drawn only where the site has a tablet or mobile tier.
  if (tiers.tablet === undefined && tiers.mobile === undefined) return [layout];
  return [
    layout,
    { id: "stackOn", label: "Stack on", css: ["flex-direction"], set: stacked },
    {
      id: "reverseStacked",
      label: "Reverse when stacked",
      css: ["flex-direction"],
      set: stacked,
    },
  ];
}

/** The Content tab's settings: the builder's own section, then the block's. */
export function contentEntries(
  inspection: BlockInspection,
  node: BlockNode | undefined,
  breakpoints?: BreakpointSet
): SettingEntry[] {
  const bound = boundProps(node);
  // The builder's own sections come first, drawn whatever else the tab holds.
  const builder = builderContentSectionsOf(inspection.blockName).flatMap(own =>
    sectionEntries(
      "content",
      { key: own, label: own },
      builderRows(node, breakpoints, own)
    )
  );
  const sections = inspection.sections.content;
  if (sections.length === 0 && builder.length === 0) {
    // A block with no sections draws its Content rows bare.
    return sectionEntries(
      "content",
      { key: "", label: "" },
      drawnRows(contentRowsOf(inspection), bound)
    );
  }
  const own = sections.flatMap(section =>
    sectionEntries(
      "content",
      { key: section.label, label: section.label },
      drawnRows(section.rows, bound)
    )
  );
  // An Accordion's Icon is drawn after its Behaviour, so it is read there.
  return offersFoldIcon(inspection.blockName)
    ? [...own, ...builder]
    : [...builder, ...own];
}

/** Whether a block is hidden on any device. */
function hiddenSomewhere(node: BlockNode | undefined): boolean {
  const devices = node?.visibility?.devices;
  return devices !== undefined && Object.values(devices).some(shown => !shown);
}

/** The Advanced tab's settings: Visibility, HTML, then the block's own. */
export function advancedEntries(
  inspection: BlockInspection,
  node: BlockNode | undefined,
  /**
   * Whether Advanced draws Custom CSS, for a person who may change site
   * code: only then can a search find it or Set here count it.
   */
  offersCustomCss = false
): SettingEntry[] {
  const bound = boundProps(node);
  const { htmlRows, visibilityRows, others } = advancedRowsBySection(
    inspection.sections.advanced
  );
  const conditions = node?.visibility?.conditions;
  const visibility: IndexedRow[] = [
    { id: "hideOn", label: "Hide on", set: hiddenSomewhere(node) },
    {
      id: "showWhen",
      label: "Show when",
      set: Array.isArray(conditions) && conditions.length > 0,
    },
    ...(node !== undefined && offersNeverQuote(node)
      ? [
          {
            id: "neverQuote",
            label: SEARCH_SNIPPET_WORDS.leaveOut,
            css: [BUILT_IN_WRITES.searchPreviews],
            set: node.nosnippet === true,
          },
        ]
      : []),
    ...drawnRows(visibilityRows, bound),
  ];
  const { cssId, attributes } = inspection.html;
  const otherAttributes = Object.keys(attributes ?? {}).filter(
    name => name !== "class"
  );
  const html: IndexedRow[] = [
    ...drawnRows(htmlRows, bound),
    {
      id: "anchor",
      label: "Anchor (ID)",
      css: [BUILT_IN_WRITES.anchor],
      set: cssId !== undefined,
    },
    {
      id: "cssClasses",
      label: "CSS classes",
      css: [BUILT_IN_WRITES.cssClasses],
      set: typeof node?.cssClasses === "string" && node.cssClasses !== "",
    },
    {
      id: "attributes",
      label: "Attributes",
      css: otherAttributes,
      set: otherAttributes.length > 0,
    },
  ];
  return [
    ...sectionEntries(
      "advanced",
      { key: "visibility", label: VISIBILITY_SECTION },
      visibility
    ),
    ...sectionEntries("advanced", { key: "html", label: HTML_SECTION }, html),
    ...others.flatMap(section =>
      sectionEntries(
        "advanced",
        { key: `own:${section.label}`, label: section.label },
        drawnRows(section.rows, bound)
      )
    ),
    // Last, as the tab draws it; set by the one answer its dot reads.
    ...(offersCustomCss
      ? sectionEntries(
          "advanced",
          { key: CUSTOM_CSS_KEY, label: CUSTOM_CSS_SECTION },
          [
            {
              id: CUSTOM_CSS_SETTING,
              label: CUSTOM_CSS_SECTION,
              set: inspection.hasCustomCss,
            },
          ]
        )
      : []),
  ];
}

/**
 * A block setting Style draws with a control of its own, given that
 * control's choices: Content width's Boxed and Full width.
 */
function withDrawnChoices(row: IndexedRow): IndexedRow {
  if (row.id !== CONTAINED_PROP) return row;
  return {
    ...row,
    options: CONTENT_WIDTH_CHOICES.map(choice => choice.label),
  };
}

/** The prop Content width's choice is stored in. */
const CONTAINED_PROP = "contained";

/**
 * The shortcuts the Size section draws: a Section's Full screen (over its
 * Min height), a Button's Size and Full width, by the words they're drawn
 * with, each set where the block stores what it writes at the edited
 * address.
 */
function shortcutRows(
  node: BlockNode | undefined,
  at: ShortcutAt
): IndexedRow[] {
  if (node === undefined) return [];
  const stores = (property: string) =>
    readStyleValue(node.styles, {
      state: at.state,
      breakpoint: at.breakpoint,
      property,
      path: [],
    }) !== undefined;
  if (node.type === SECTION_BLOCK) {
    return [
      {
        id: SHORTCUT_IDS.fullScreen,
        label: FULL_SCREEN_LABEL,
        options: [],
        css: ["min-height"],
        set: stores("minHeight"),
      },
    ];
  }
  if (node.type === ICON_BLOCK) {
    return [
      {
        id: SHORTCUT_IDS.size,
        label: "Size",
        options: Object.values(SIZE_LABELS),
        css: ["font-size"],
        set: stores("fontSize"),
      },
    ];
  }
  if (node.type !== BUTTON_BLOCK) return [];
  return [
    ...(sizesOffered(node)
      ? [
          {
            id: SHORTCUT_IDS.size,
            label: "Size",
            options: Object.values(SIZE_LABELS),
            css: ["padding", "font-size"],
            set: stores("padding") || stores("fontSize"),
          },
        ]
      : []),
    {
      id: SHORTCUT_IDS.fullWidth,
      label: "Full width",
      css: ["width"],
      set: stores("width"),
    },
  ];
}

/**
 * The Fill / Fit / Fixed rows by the words they're drawn with, set where the
 * block holds a share of its own: "Inside its parent"'s Width, and Size's
 * Height under a Row or a Grid, filed by `styleEntries` in the section each
 * is drawn in. Width's entry carries Align's words and what it writes too,
 * as Align is drawn in Width's slot, under it. None where the parent isn't
 * known: nothing draws them.
 */
function childSizeRows(
  parent: ParentArrangement | undefined,
  sections: readonly StyleSection[],
  flow: PlainFlow | undefined,
  /** Whether the tab's sections draw Height's choices (`offersHeightChoices`). */
  heightOffered: boolean,
  /** The block's family, which decides a line's Width choices. */
  family: BlockFamily | undefined
): IndexedRow[] {
  if (parent === undefined) return [];
  // Each axis is set by what it writes, wherever its rows are (a width is
  // Size's): a share's or an order's value says nothing of the other axis.
  const stored = new Set(
    sections
      .flatMap(section => section.properties)
      .filter(property => property.set)
      .map(property => property.property)
  );
  const holds = (properties: readonly string[]) =>
    properties.some(property => stored.has(property));
  const place = childPlaceRows(parent, flow);
  const align =
    place.length === 0
      ? []
      : [ALIGN_WORDS.name, ...Object.values(ALIGN_WORDS.choices)];
  return [
    {
      id: CHILD_SIZE_IDS.width,
      label: "Width",
      options: [...axisChoiceWords("width", family), ...align],
      css: cssNamesOf([...new Set([...written("width"), ...place])]),
      set: holds(written("width")),
    },
    ...(heightOffered && offersChildAxis(parent, "height", flow)
      ? [
          {
            id: CHILD_SIZE_IDS.height,
            label: "Height",
            options: axisChoiceWords("height", family),
            css: cssNamesOf(written("height")),
            set: holds(written("height")),
          },
        ]
      : []),
  ];

  /** What a size's choices write, its own size included. */
  function written(axis: ChildAxis): string[] {
    return [axis, ...childAxisRows(parent as ParentArrangement, axis, flow)];
  }
}

/**
 * The section each Fill / Fit / Fixed row is drawn in: Width's under "Inside
 * its parent", Height's in Size, in every parent.
 */
const CHILD_ROW_SECTIONS: Readonly<Record<string, string>> = {
  [CHILD_SIZE_IDS.width]: "inside-parent",
  [CHILD_SIZE_IDS.height]: "size",
};

/**
 * A Button's Full width as the value it is: Width's Fill under "Inside its
 * parent", so it is changed, and found by the CSS it writes, as Width is.
 * Where no parent is known it sets a width of 100% itself, as listed.
 */
function withFullWidthAsFill(
  shortcuts: readonly IndexedRow[],
  childRows: readonly IndexedRow[]
): IndexedRow[] {
  const width = childRows.find(row => row.id === CHILD_SIZE_IDS.width);
  return shortcuts.map(row =>
    row.id === SHORTCUT_IDS.fullWidth && width !== undefined
      ? { ...row, css: width.css, set: width.set }
      : row
  );
}

/** Layout properties by their CSS names, as a search spells them. */
function cssNamesOf(properties: readonly string[]): string[] {
  return properties.map(property => LAYOUT_CSS_NAMES[property] ?? property);
}

/**
 * A Style property's choices, in the words its controls draw them with
 * (Position's "Sticky", a background's "Tile"), so a choice is found by its
 * name.
 */
function optionsOf(property: StyleSection["properties"][number]): string[] {
  const labels = new Set<string>();
  for (const control of property.controls) {
    const leaf = control.leaf as {
      readonly kind: string;
      readonly cssProperty?: string;
      readonly values?: readonly string[];
    };
    const css = leaf.cssProperty;
    if (css === undefined) continue;
    const words =
      leaf.kind === "keyword"
        ? (leaf.values ?? []).map(keyword => keywordLabel(css, keyword))
        : drawnChoiceWords(css);
    for (const word of words) labels.add(word);
  }
  return [...labels];
}

/**
 * Arrange, at the top of a container's Layout, by the words it is drawn
 * with: its name, its ways, and its Align and Spread rows with Spread's
 * choices. Drawn above the section's rows rather than as one, so without
 * this entry a search for "Arrange" or "Align" hid the Layout it is in.
 *
 * Listed where the Style tab draws it: in the Layout section it draws
 * (`drawn`, as `arrangeCssProperties` places the sections) where that
 * section offers a display, for a selected block whose Layout is Arrange's
 * (`selectedType`: the selected block's own type, whatever is edited, as the
 * tab reads it; a Columns row lays out by its tiles). Set where the block
 * stores a way, an alignment or a spread of its own (`all`, the sections
 * before any row was moved out): its Gap rows are listed, and counted, apart.
 */
export function arrangeEntries(
  drawn: readonly StyleSection[],
  all: readonly StyleSection[],
  selectedType: string | undefined
): SettingEntry[] {
  const layout = drawn.find(offersArrange);
  if (layout === undefined || !arrangesLayout(selectedType)) return [];
  const stored = (all.find(each => each.key === layout.key) ?? layout)
    .properties;
  return sectionEntries("style", layout, [
    {
      id: ARRANGE_ID,
      label: ARRANGE_WORDS.name,
      options: [
        ...Object.values(ARRANGE_WORDS.modes),
        ARRANGE_WORDS.align,
        ARRANGE_WORDS.spread,
        ...Object.values(ARRANGE_WORDS.spreads),
      ],
      // No CSS of its own: the section's raw rows (or CSS properties) are
      // what the index lists as writing those values, so the one-writer
      // rule still reads one row per value; a CSS name finds those.
      css: [],
      set: stored.some(
        property =>
          property.set &&
          ARRANGED_PROPERTIES.has(property.property) &&
          !SPACE_PROPERTIES.has(property.property)
      ),
    },
  ]);
}

/** The id Arrange's entry is listed by. */
const ARRANGE_ID = "arrange";

/**
 * "CSS properties"' settings: those holding a value, drawn as its rows, and
 * those the block can use but doesn't show, which a search offers to add. By
 * their plain names, found by their CSS names too.
 */
function cssPropertyEntries(extras: readonly CssPropertyRow[]): SettingEntry[] {
  const addable = new Set(addableRows(extras, new Set()));
  return sectionEntries(
    "style",
    CSS_PROPERTIES_SECTION,
    extras
      .filter(each => each.row.set || addable.has(each))
      .map(each => ({
        id: each.id,
        label: each.plainName,
        options: optionsOf(each.row),
        css: [each.cssName, ...writtenCss(each.row)],
        set: each.row.set,
        addable: !each.row.set,
      }))
  );
}

/**
 * The Style tab's settings: each section's properties it draws, and the
 * block's own settings it draws there (Content width, a Section's Full screen),
 * under the section that draws them; then "CSS properties".
 */
export function styleEntries(
  sections: readonly StyleSection[],
  inspection: BlockInspection | null,
  shortcuts?: { node: BlockNode | undefined; at: ShortcutAt },
  parent?: ParentArrangement,
  flow?: PlainFlow,
  arranges?: boolean,
  held?: {
    readonly added?: ReadonlySet<string> | undefined;
    readonly kept?: ReadonlySet<string> | undefined;
  },
  widthPlace?: WidthPlace,
  /** The block's family, as the open Style tab reads it. */
  family?: BlockFamily
): SettingEntry[] {
  const props = inspection?.sections.styleProps ?? [];
  // Arranged as the tab draws them, so a search finds a row where it is
  // drawn, and nothing it doesn't draw.
  // The block's own shortcuts are drawn only where it is edited itself.
  const arranged = arrangeCssProperties(sections, {
    blockType: shortcuts?.node?.type,
    arranges,
    added: held?.added,
    kept: held?.kept,
  });
  // Where the Width field is drawn, as the Style tab reports it; before the
  // tab has read Width, where "Inside its parent" draws it unread.
  const place =
    widthPlace ??
    widthFieldPlace(
      undefined,
      parent !== undefined &&
        arranged.sections.some(section => section.key === "inside-parent")
    );
  // Whether Size draws Height's choices, by the sections the tab draws.
  const heightOffered = offersHeightChoices(arranged.sections);
  const widthField = arranged.sections
    .find(section => section.key === "size")
    ?.properties.find(property => property.property === "width");
  return [
    ...arranged.sections.flatMap(section => {
      const own = props.find(each => each.key === section.key)?.rows ?? [];
      return sectionEntries("style", section, [
        ...childSizeRows(parent, sections, flow, heightOffered, family).filter(
          row => CHILD_ROW_SECTIONS[row.id] === section.key
        ),
        ...(section.key === "size" && shortcuts !== undefined
          ? withFullWidthAsFill(
              shortcutRows(shortcuts.node, shortcuts.at),
              childSizeRows(parent, sections, flow, heightOffered, family)
            )
          : []),
        ...drawnRows(own, new Set()).map(withDrawnChoices),
        ...[
          ...section.properties.filter(
            property => property !== widthField || place === "size"
          ),
          ...(section.key === "inside-parent" &&
          place === "inside-parent" &&
          widthField !== undefined
            ? [widthField]
            : []),
        ]
          .filter(property => property.common)
          .map(property => ({
            id: property.property,
            label: property.label,
            options: optionsOf(property),
            css: writtenCss(property),
            set: property.set,
          })),
      ]);
    }),
    ...cssPropertyEntries(arranged.extras),
  ];
}

// @vitest-environment jsdom

/**
 * One control writes each stored value, on every core block: read from the
 * settings index, which lists what each tab draws for the selected block and
 * the CSS each row writes, this collects, for every core block in each kind
 * of parent, the rows that write each CSS property, and fails on a property
 * two rows write, unless one of them is a declared shortcut: a row that
 * reads and writes the very value its owner does, and reads back "Custom"
 * when that value is set another way, so the two can never disagree.
 *
 * The rows are the panel's own: each block is placed in a real parent on the
 * page and its Style tab drawn, and the index is built from what that tab
 * reports it draws (its sections, the parent it read, where it draws Width,
 * whether Arrange reads the layout), as `inspector-panel.tsx` builds it for
 * "Find a setting". So a second row the panel draws for a value it already
 * draws is found here without this file naming it.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  getStyleProperty,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorState } from "../store/editor-state";
import { inspectSelection } from "./inspector";
import {
  advancedEntries,
  contentEntries,
  styleEntries,
} from "./settings-entries";
import {
  SettingsFilterProvider,
  StyleReportContext,
  type ReportedStyle,
} from "./settings-filter";
import type { SettingEntry } from "./settings-index";
import { StyleInspectorPanel } from "./style-inspector/style-inspector-panel";
import type { ParentArrangement } from "../styles/plain-layout";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});
beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A site with a phone tier, so the rows drawn only where one exists are. */
const BREAKPOINTS = {
  viewport: [{ id: "sm", label: "Mobile", maxWidth: 640 }],
  container: [],
} as unknown as BreakpointSet;

/** The parent's own styles that arrange its children each way. */
const ARRANGED: Readonly<Record<ParentArrangement, Record<string, string>>> = {
  flow: { display: "block" },
  column: { display: "flex", flexDirection: "column" },
  row: { display: "flex", flexDirection: "row" },
  grid: { display: "grid" },
};

/** A page holding a Box arranged one way, and in it a new block of a type. */
function pageWith(type: string, parent: ParentArrangement): BlockDocument {
  const block = coreBlocks.find(each => each.name === type);
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "p",
        type: "core/box",
        version: 1,
        props: { as: "div" },
        styles: { base: { [BASE_BREAKPOINT]: ARRANGED[parent] } },
        slots: {
          children: [
            { id: "a", type, version: block?.version ?? 1, props: {} },
          ],
        },
      } as unknown as BlockNode,
    ],
  };
}

/**
 * What the Style tab reports it draws for the block, as the panel hears it,
 * and the catalog rows it really draws, by section (`size:width`): every
 * section opened and its fields read, so a row the report lists but the tab
 * leaves out (one Fill / Fit / Fixed draws for it) is not taken as drawn.
 */
function reportedStyle(document: BlockDocument): {
  reported: ReportedStyle;
  drawn: ReadonlySet<string>;
} {
  let reported: ReportedStyle | undefined;
  const editor = {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document),
    apply: vi.fn(() => document),
    select: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  render(
    // Filtered, as the panel is while it builds its index.
    <SettingsFilterProvider initial={{ query: "a" }}>
      <StyleReportContext.Provider
        value={each => {
          if (each !== undefined) reported = each;
        }}
      >
        <StyleInspectorPanel editor={editor} breakpoints={BREAKPOINTS} />
      </StyleReportContext.Provider>
    </SettingsFilterProvider>
  );
  for (const header of window.document.querySelectorAll<HTMLElement>(
    '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  )) {
    fireEvent.click(header);
  }
  const drawn = new Set<string>();
  for (const section of window.document.querySelectorAll<HTMLElement>(
    "[data-section]"
  )) {
    for (const field of section.querySelectorAll("[data-property]")) {
      drawn.add(
        `${section.dataset.section ?? ""}:${field.getAttribute("data-property") ?? ""}`
      );
    }
  }
  cleanup();
  if (reported === undefined) throw new Error("the Style tab reported nothing");
  return { reported, drawn };
}

/** The CSS properties a catalog value's controls write, each once. */
function writtenBy(shape: unknown): string[] {
  if (typeof shape !== "object" || shape === null) return [];
  const node = shape as Record<string, unknown>;
  if (typeof node.cssProperty === "string") return [node.cssProperty];
  const children = [node.sides, node.corners, node.fields]
    .filter(each => typeof each === "object" && each !== null)
    .flatMap(each => Object.values(each as Record<string, unknown>));
  const arms = Array.isArray(node.of) ? (node.of as unknown[]) : [];
  return [...new Set([...children, ...arms].flatMap(writtenBy))];
}

/** A catalog row the tab draws in a section, as the index would list it. */
function drawnRow(section: string, id: string): SettingEntry {
  return {
    tab: "style",
    section,
    sectionLabel: section,
    id,
    label: id,
    options: [],
    css: writtenBy(getStyleProperty(id)?.shape),
    set: false,
  };
}

/** Every row a block's tabs draw, in a parent of one kind. */
function drawnRows(
  type: string,
  parent: ParentArrangement
): {
  rows: SettingEntry[];
  reported: ReportedStyle;
  drawn: ReadonlySet<string>;
} {
  const document = pageWith(type, parent);
  const node = findNode(document.nodes, "a");
  const inspection = inspectSelection(document, "a");
  if (inspection === null) throw new Error(`${type} is not inspectable`);
  const { reported, drawn } = reportedStyle(document);
  const rows = [
    ...contentEntries(inspection, node, BREAKPOINTS),
    ...styleEntries(
      reported.sections,
      inspection,
      reported.shared
        ? undefined
        : { node, at: { state: "base", breakpoint: BASE_BREAKPOINT } },
      reported.parent,
      undefined,
      reported.arranges,
      { added: reported.added, kept: reported.kept },
      reported.widthPlace
    ),
    ...advancedEntries(inspection, node),
  ]
    // A row "Add CSS property" offers is not drawn until it is added.
    .filter(entry => entry.addable !== true)
    // A catalog row only where the tab draws it.
    .filter(
      entry =>
        entry.tab !== "style" ||
        getStyleProperty(entry.id) === undefined ||
        drawn.has(`${entry.section}:${entry.id}`)
    );
  // And every catalog row the tab draws, listed or not: the tab, not the
  // index, says what is on screen.
  const listed = new Set(rows.map(row => `${row.section}:${row.id}`));
  const unlisted = [...drawn]
    .filter(place => !listed.has(place))
    .map(place => {
      const [section = "", id = ""] = place.split(":");
      return drawnRow(section, id);
    });
  return { rows: [...rows, ...unlisted], reported, drawn };
}

/**
 * The shortcuts, each by its row's id and the CSS it shares with the rows
 * that own those values. Each reads and writes that same stored value and
 * reads back "Custom" (or none of its choices) when it is set another way;
 * the test named beside each holds that read-back. `"*"`: every CSS it
 * writes, for a shortcut that is another row's own choice.
 */
const SHORTCUTS: Readonly<Record<string, readonly string[]>> = {
  // Full width is Width's Fill, writing what Fill writes in the parent
  // (block-shortcuts-field.test.tsx, one-width.test.tsx).
  "shortcut:fullWidth": ["*"],
  // A Button's Size over its padding and text size; an Icon's over its text
  // size (block-shortcuts-field.test.tsx, "reads Custom").
  "shortcut:size": [
    "padding-block-start",
    "padding-block-end",
    "padding-inline-start",
    "padding-inline-end",
    "font-size",
  ],
  // A Section's Full screen over its Min height (block-shortcuts-field.test.tsx).
  "shortcut:fullScreen": ["min-height"],
  // A Section's Padding presets over its padding, read by name on the
  // Padding rows, where Reset takes the preset off (spacing-box-fields.test.tsx).
  paddingPreset: [
    "padding-block-start",
    "padding-block-end",
    "padding-inline-start",
    "padding-inline-end",
  ],
  // A Columns row's Layout tiles and a Gallery's Columns and On mobile over
  // the grid's column template, which Style › Layout's Column sizes owns;
  // none chosen when it is set another way (columns-layout-field.test.tsx,
  // gallery-columns.test.ts).
  columnsLayout: ["grid-template-columns"],
  galleryColumns: ["grid-template-columns"],
  galleryMobile: ["grid-template-columns"],
  // A Columns row's Stack on and Reverse when stacked, over the direction it
  // stacks in (columns-layout-field.test.tsx).
  stackOn: ["flex-direction"],
  reverseStacked: ["flex-direction"],
  // "Inside its parent"'s Width, Fill / Fit / Fixed and Align, and Size's
  // Height choices write the share (Grow, Shrink, Basis, drawn as their own
  // rows under a Row), the min size and the inline margins their own rows
  // own, through the one mapping table, and read back "Custom" when those
  // are set another way (plain-parent-controls.test.tsx, one-width.test.tsx,
  // one-height.test.tsx).
  "child:width": [
    "flex-grow",
    "flex-shrink",
    "flex-basis",
    "min-width",
    "margin-inline-start",
    "margin-inline-end",
  ],
  "child:height": ["flex-grow", "flex-shrink", "flex-basis", "min-height"],
};

/**
 * The number a size's choices show under them for Fixed: the catalog's
 * Width or Height, drawn in the choices' own row and so one control with
 * them, where it is drawn in the same section.
 */
const AXIS_FIELDS: Readonly<Record<string, string>> = {
  width: "child:width",
  height: "child:height",
};

/**
 * The CSS properties one of a row's writes names, as the rows of the
 * catalog name theirs: a declaration's property (a preset's `padding: …`),
 * and a shorthand the catalog stores as four sides (`padding`) as those
 * four sides. A write that names no CSS property (an attribute, a class)
 * names none.
 */
function cssNamesOf(write: string): readonly string[] {
  const name = (write.split(":")[0] ?? "").trim();
  if (!/^-?-?[a-z][a-z-]*$/.test(name)) return [];
  const shape = getStyleProperty(
    name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
  )?.shape;
  if (shape !== undefined && "kind" in shape && shape.kind === "logicalSides") {
    return Object.values(shape.sides).map(leaf => leaf.cssProperty);
  }
  return [name];
}

/**
 * Catalog values the page layers into one CSS property, each its own stored
 * value: a background's image and its gradient, both `background-image`.
 */
const LAYERED: readonly (readonly string[])[] = [
  ["background", "backgroundGradient"],
];

/** Whether catalog values meeting in one CSS property are layered ones. */
function layered(ids: ReadonlySet<string>): boolean {
  return LAYERED.some(group => [...ids].every(id => group.includes(id)));
}

/**
 * The control a row is part of, by where it is drawn: its own, or the size
 * choices it sits under.
 */
function controlOf(row: SettingEntry, rows: readonly SettingEntry[]): string {
  const choices = AXIS_FIELDS[row.id];
  const under =
    choices !== undefined &&
    rows.some(each => each.id === choices && each.section === row.section);
  return `${row.tab}:${row.section}:${under ? choices : row.id}`;
}

/** Whether a row is a catalog value's own row, drawn as itself. */
function ownsValue(row: SettingEntry, control: string): boolean {
  return (
    row.tab === "style" &&
    getStyleProperty(row.id) !== undefined &&
    control === `${row.tab}:${row.section}:${row.id}`
  );
}

/** One CSS property's writers: catalog values by id, and other controls. */
interface Writers {
  readonly values: Set<string>;
  readonly controls: Set<string>;
}

/**
 * The CSS that two controls write, by property, with the controls. A
 * catalog property's own row owns its stored value, and one value drawn in
 * two places is two controls. Two values meeting in one CSS property are
 * two writers unless the page layers them ({@link LAYERED}). Any other row
 * (a choice, a preset, a shortcut) writing a CSS property another row
 * writes is a second writer, unless it is declared a shortcut above.
 */
function sharedWrites(
  rows: readonly SettingEntry[]
): Map<string, readonly string[]> {
  const byCss = new Map<string, Writers>();
  const places = new Map<string, Set<string>>();
  for (const row of rows) {
    const control = controlOf(row, rows);
    const owns = ownsValue(row, control);
    if (owns)
      places.set(row.id, (places.get(row.id) ?? new Set()).add(control));
    const declared = SHORTCUTS[row.id] ?? [];
    for (const css of new Set(row.css.flatMap(cssNamesOf))) {
      if (declared.includes(css) || declared.includes("*")) continue;
      const writers = byCss.get(css) ?? {
        values: new Set(),
        controls: new Set(),
      };
      (owns ? writers.values : writers.controls).add(owns ? row.id : control);
      byCss.set(css, writers);
    }
  }
  const shared = new Map<string, readonly string[]>();
  for (const [css, { values, controls }] of byCss) {
    const owners =
      values.size > 1 && !layered(values)
        ? values.size
        : Math.min(values.size, 1);
    const drawnTwice = [...values].filter(
      id => (places.get(id)?.size ?? 0) > 1
    );
    if (owners + controls.size > 1 || drawnTwice.length > 0) {
      shared.set(css, [...values, ...controls]);
    }
  }
  return shared;
}

const PARENTS: readonly ParentArrangement[] = ["flow", "column", "row", "grid"];

describe("how two writers are told from one", () => {
  const row = (
    id: string,
    section: string,
    css: readonly string[]
  ): SettingEntry => ({
    tab: "style",
    section,
    sectionLabel: section,
    id,
    label: id,
    options: [],
    css,
    set: false,
  });

  it("finds a Width drawn in Size beside Inside its parent's Width", () => {
    const shared = sharedWrites([
      row("child:width", "inside-parent", ["width", "flex-grow"]),
      row("width", "size", ["width"]),
    ]);
    expect([...shared.keys()]).toEqual(["width"]);
  });

  it("takes Fixed's number under the Width choices as part of them", () => {
    const shared = sharedWrites([
      row("child:width", "inside-parent", ["width", "flex-grow"]),
      row("width", "inside-parent", ["width"]),
    ]);
    expect(shared.size).toBe(0);
  });

  it("finds a preset over padding that is not declared a shortcut", () => {
    const shared = sharedWrites([
      row("padding", "spacing", ["padding-block-start"]),
      row("someOtherPreset", "spacing", ["padding: 1rem"]),
    ]);
    expect([...shared.keys()]).toEqual(["padding-block-start"]);
  });

  it("finds one value drawn in two sections", () => {
    const shared = sharedWrites([
      row("gridTemplateColumns", "layout", ["grid-template-columns"]),
      row("gridTemplateColumns", "size", ["grid-template-columns"]),
    ]);
    expect([...shared.keys()]).toEqual(["grid-template-columns"]);
  });

  it("finds two catalog values that are not layered meeting in one CSS property", () => {
    const shared = sharedWrites([
      row("width", "size", ["width"]),
      row("inlineSize", "size", ["width"]),
    ]);
    expect([...shared.keys()]).toEqual(["width"]);
  });

  it("takes two catalog values layered into one CSS property as two values", () => {
    const shared = sharedWrites([
      row("background", "background", ["background-image"]),
      row("backgroundGradient", "background", ["background-image"]),
    ]);
    expect(shared.size).toBe(0);
  });
});

describe("one control per stored value", () => {
  it("covers every core block", () => {
    expect(coreBlocks.length).toBeGreaterThanOrEqual(23);
  });

  // One case per block and parent, not one per block: drawing a block's
  // inspector in all four parents took up to 33 s on a loaded CI runner,
  // past the package's 30 s budget, while one parent takes a quarter of that.
  // A failure also names the parent it was found in.
  for (const block of coreBlocks) {
    for (const parent of PARENTS) {
      it(`${block.name} in a ${parent} parent: no value has two independent controls`, () => {
        const { rows, reported, drawn } = drawnRows(block.name, parent);
        // The tab read the parent it sits in, so its rows are that parent's,
        // and its fields were read (every block draws its Advanced-free
        // Style rows somewhere).
        expect(reported.parent).toBe(parent);
        expect(drawn.size).toBeGreaterThan(0);
        expect(Object.fromEntries(sharedWrites(rows))).toEqual({});
      });
    }
  }
});

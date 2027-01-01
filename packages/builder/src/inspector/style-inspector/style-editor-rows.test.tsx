// @vitest-environment jsdom

/**
 * The rows a style editor shows, with the real panel and the core blocks: a
 * block style shows the settings that fit its block type, a shared style the
 * settings that fit any block wearing it (every setting while none does),
 * and neither draws "Inside its parent", whose settings stay one click away
 * under "+ Add CSS property".
 *
 * @module style-editor-rows.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  MAX_CLASSES_PER_NODE,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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

import { useEditorState, type EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

import { StyleInspectorPanel } from "./style-inspector-panel";
import { wearerTypes, type SharedStylesHost } from "./style-target";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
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

function versionOf(type: string): number {
  return coreBlocks.find(each => each.name === type)?.version ?? 1;
}

/** The props a block is placed with. */
const PROPS: Readonly<Record<string, Record<string, unknown>>> = {
  "core/button": { label: "Go", type: "button" },
  "core/image": {},
};

function nodeOf(id: string, type: string, classes?: string[]): BlockNode {
  return {
    id,
    type,
    version: versionOf(type),
    props: PROPS[type] ?? {},
    ...(classes === undefined ? {} : { classes }),
  } as BlockNode;
}

function pageOf(nodes: BlockNode[]): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
  } as BlockDocument;
}

/** A shared style, worn by blocks of any type. */
const CARD: NamedClass = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 0,
  styles: {},
};

/** A block style of each type: what Design › Styles edits on its own. */
const lookOf = (
  blockType: string,
  values: Record<string, unknown> = {}
): NamedClass => ({
  id: `look:${blockType}:primary`,
  slug: `${blockType.slice(5)}-primary`,
  label: "Primary",
  orderIndex: 1,
  blockType,
  styles: { base: { [BASE_BREAKPOINT]: values } } as NodeStyles,
});

const host = (): SharedStylesHost => ({
  mayChange: true,
  writeStyles: vi.fn(async () => undefined),
});

/** Opens a Style section by its key, if it is drawn and closed. */
function openSection(key: string): void {
  const header = document.querySelector<HTMLElement>(
    `[data-section="${key}"] [data-slot="accordion-trigger"]`
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The rows a section draws, by property, opened first. */
function rowsOf(key: string): string[] {
  openSection(key);
  const section = document.querySelector(`[data-section="${key}"]`);
  return [...(section?.querySelectorAll("[data-property]") ?? [])].map(
    row => row.getAttribute("data-property") ?? ""
  );
}

/** What "+ Add CSS property" offers, by property id. */
function addable(): string[] {
  const css = screen.getByRole("button", { name: /^CSS properties/ });
  if (css.getAttribute("aria-expanded") !== "true") fireEvent.click(css);
  const add = screen.getByRole("button", { name: "+ Add CSS property" });
  if (add.getAttribute("aria-expanded") !== "true") fireEvent.click(add);
  return screen
    .queryAllByRole("option")
    .map(option => option.getAttribute("data-css-id") ?? "");
}

const insideItsParent = () =>
  document.querySelector('[data-section="inside-parent"]');

/** A block style of a type, edited on its own from Design › Styles. */
function editBlockStyle(
  blockType: string,
  values: Record<string, unknown> = {},
  tokens?: SiteTokenSet
): void {
  const look = lookOf(blockType, values);
  const page = pageOf([nodeOf("other", "core/button")]);
  const editor = {
    document: page,
    selectedId: null,
    selection: { ids: [], primary: null },
    applyAll: vi.fn(() => page),
    apply: vi.fn(() => page),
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
    <InspectorPanel
      editor={editor}
      classLibrary={[look]}
      sharedStyles={host()}
      {...(tokens === undefined ? {} : { tokens })}
      lookEditing={{
        look: { id: look.id, blockType },
        onExit: () => {},
      }}
    />
  );
}

describe("a block style, edited on its own", () => {
  it("of a Button shows no Fit and no Focal point, and Width in Size", () => {
    editBlockStyle("core/button");
    const size = rowsOf("size");
    expect(size).toContain("width");
    expect(size).not.toContain("objectFit");
    expect(size).not.toContain("objectPosition");
  });

  it("of a Button holding a Fit shows it, to be seen and cleared", () => {
    editBlockStyle("core/button", { objectFit: "cover" });
    const size = rowsOf("size");
    expect(size).toContain("objectFit");
    expect(size).not.toContain("objectPosition");
  });

  it("of an Image shows Fit and Focal point", () => {
    editBlockStyle("core/image");
    const size = rowsOf("size");
    expect(size).toContain("objectFit");
    expect(size).toContain("objectPosition");
  });

  it("shows Aspect ratio up front for an Image, and not for a Button", () => {
    editBlockStyle("core/image");
    expect(rowsOf("size")).toContain("aspectRatio");
    cleanup();
    editBlockStyle("core/button");
    expect(rowsOf("size")).not.toContain("aspectRatio");
    expect(addable()).toContain("aspectRatio");
  });

  it("of a Button holding a Grow shows it under CSS properties, with no Inside its parent", () => {
    editBlockStyle("core/button", { flexGrow: 1 });
    expect(insideItsParent()).toBeNull();
    openSection("css-properties");
    expect(
      document.querySelector('[data-css-property="flexGrow"]')
    ).not.toBeNull();
  });

  it("of a Button draws no Inside its parent, and offers its settings from + Add CSS property", () => {
    editBlockStyle("core/button");
    expect(insideItsParent()).toBeNull();
    expect(addable()).toEqual(
      expect.arrayContaining([
        "flexGrow",
        "flexShrink",
        "flexBasis",
        "alignSelf",
        "order",
      ])
    );
  });
});

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoint={BASE_BREAKPOINT}
      classLibrary={[CARD]}
      sharedStyles={host()}
    />
  );
}

/** A page's block selected, and the shared style Card it wears made the target. */
function editSharedStyle(page: BlockDocument, selected: string): void {
  render(<Host page={page} />);
  act(() => editor().select(selected));
  fireEvent.mouseDown(screen.getByRole("tab", { name: /^Style/ }));
  const bar = screen.getByRole("region", { name: "What you're editing" });
  fireEvent.pointerDown(
    within(bar).getByRole("button", { name: /^Editing: / }),
    { button: 0, ctrlKey: false }
  );
  fireEvent.click(
    within(screen.getByRole("menu")).getByRole("menuitemradio", {
      name: /^Edit Card style/,
    })
  );
}

describe("a shared style, edited from a block wearing it", () => {
  it("worn by two Buttons shows what a Button style does", () => {
    editSharedStyle(
      pageOf([
        nodeOf("b1", "core/button", ["c-card"]),
        nodeOf("b2", "core/button", ["c-card"]),
      ]),
      "b1"
    );
    const size = rowsOf("size");
    expect(size).toContain("width");
    expect(size).not.toContain("objectFit");
    expect(size).not.toContain("objectPosition");
    expect(insideItsParent()).toBeNull();
  });

  it("worn by a Button and an Image shows Fit and Focal point, from the Button", () => {
    editSharedStyle(
      pageOf([
        nodeOf("b1", "core/button", ["c-card"]),
        nodeOf("i1", "core/image", ["c-card"]),
      ]),
      "b1"
    );
    const size = rowsOf("size");
    expect(size).toContain("objectFit");
    expect(size).toContain("objectPosition");
    expect(insideItsParent()).toBeNull();
  });

  it("worn by Rows keeps their layout rows, though a Box is in flow by default", () => {
    const row = (id: string): BlockNode =>
      ({
        ...nodeOf(id, "core/box", ["c-card"]),
        props: { as: "div" },
        styles: { base: { [BASE_BREAKPOINT]: { display: "flex" } } },
        slots: { children: [] },
      }) as BlockNode;
    editSharedStyle(pageOf([row("r1"), row("r2")]), "r1");
    // Drawn under Layout, or offered from "+ Add CSS property": never gone.
    const layout = rowsOf("layout");
    const offered = [...layout, ...addable()];
    expect(layout).toContain("gap");
    expect(offered).toEqual(
      expect.arrayContaining(["gap", "gridAutoFlow", "justifyItems"])
    );
  });

  it("while nothing wears it shows every row", () => {
    const page = pageOf([nodeOf("s", "core/button")]);
    const stand = {
      document: page,
      selectedId: "s",
      selection: { ids: ["s"], primary: "s" },
      applyAll: vi.fn(() => page),
      apply: vi.fn(() => page),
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
      <StyleInspectorPanel
        editor={stand}
        target={{
          kind: "shared",
          worn: [],
          style: { id: "c-card", name: "Card", styles: {} } as never,
          wornBy: [],
          readOnly: undefined,
          write: async () => undefined,
        }}
      />
    );
    const size = rowsOf("size");
    expect(size).toContain("objectFit");
    expect(size).toContain("objectPosition");
    expect(insideItsParent()).toBeNull();
  });
});

describe("a block on the canvas, edited as itself", () => {
  it("keeps Inside its parent in a Row, and its Fit and Focal point while the canvas hasn't said what it draws", () => {
    render(
      <Host
        page={pageOf([
          {
            ...nodeOf("row", "core/box"),
            props: { as: "div" },
            styles: { base: { [BASE_BREAKPOINT]: { display: "flex" } } },
            slots: { children: [nodeOf("b1", "core/button", ["c-card"])] },
          } as BlockNode,
        ])}
      />
    );
    act(() => editor().select("b1"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Style/ }));
    expect(insideItsParent()).not.toBeNull();
    const size = rowsOf("size");
    expect(size).toContain("objectFit");
    expect(size).toContain("objectPosition");
  });
});

describe("the block types wearing a shared style", () => {
  it("are those of the blocks whose classes the page renders it from", () => {
    const filler = Array.from(
      { length: MAX_CLASSES_PER_NODE },
      (_, index) => `c-${index}`
    );
    const page = pageOf([
      nodeOf("b1", "core/button", ["c-card"]),
      nodeOf("b2", "core/button", ["c-card"]),
      // Listed past the classes a page renders: it styles nothing.
      nodeOf("i1", "core/image", [...filler, "c-card"]),
      nodeOf("i2", "core/image"),
    ]);
    expect(wearerTypes(page, [CARD], "c-card")).toEqual(["core/button"]);
    expect(wearerTypes(page, [CARD], "c-other")).toEqual([]);
  });
});

/**
 * Letter case's four choices, as the Text section draws them: each named in
 * the text style editor's words, drawn as the letters it makes.
 */
function letterCase(): { name: string; drawn: string }[] {
  const section = document.querySelector('[data-section="typography"]');
  const group = within(section as HTMLElement).getByRole("radiogroup", {
    name: /^Letter case/,
  });
  return within(group)
    .getAllByRole("radio")
    .map(radio => ({
      name: radio.getAttribute("aria-label") ?? "",
      drawn: radio.textContent ?? "",
    }));
}

const CASES = [
  { name: "As typed", drawn: "Aa" },
  { name: "Uppercase", drawn: "AA" },
  { name: "Lowercase", drawn: "aa" },
  { name: "Capitalize", drawn: "Aa Bb" },
];

describe("Letter case and Letter spacing, up front in Text", () => {
  it("in a Button's block style editor", () => {
    editBlockStyle("core/button");
    const text = rowsOf("typography");
    expect(text).toContain("letterSpacing");
    expect(text).toContain("textTransform");
    expect(letterCase()).toEqual(CASES);
  });

  it("in a Heading's block style editor", () => {
    editBlockStyle("core/heading");
    const text = rowsOf("typography");
    expect(text).toContain("letterSpacing");
    expect(text).toContain("textTransform");
  });

  it("in a shared style's editor", () => {
    editSharedStyle(pageOf([nodeOf("b1", "core/button", ["c-card"])]), "b1");
    const text = rowsOf("typography");
    expect(text).toContain("letterSpacing");
    expect(text).toContain("textTransform");
    expect(letterCase()).toEqual(CASES);
  });
});

describe("Letter spacing in a block style editor", () => {
  /** A site with type sizes and spacing saved, which other fields offer. */
  const SAVED: SiteTokenSet = {
    tokens: [
      { name: "font-size.lead", kind: "dimension", values: { light: "20px" } },
      { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    ],
  };
  const rowOf = (property: string) =>
    within(
      document.querySelector(
        `[data-section="typography"] [data-property="${property}"]`
      ) as HTMLElement
    );
  const savedButton = /^Saved .+: \d+$/;

  it("offers no saved values, where Font size offers its type sizes", () => {
    editBlockStyle("core/heading", {}, SAVED);
    rowsOf("typography");
    // The control: the site's type sizes reach Font size's ◇.
    expect(
      rowOf("fontSize").getAllByRole("button", { name: savedButton })
    ).not.toHaveLength(0);
    expect(
      rowOf("letterSpacing").queryAllByRole("button", { name: savedButton })
    ).toHaveLength(0);
  });

  it("starts in em", () => {
    editBlockStyle("core/heading", {}, SAVED);
    rowsOf("typography");
    expect(
      rowOf("letterSpacing").getByRole("combobox", {
        name: "Unit for Letter spacing",
      }).textContent
    ).toBe("em");
  });
});

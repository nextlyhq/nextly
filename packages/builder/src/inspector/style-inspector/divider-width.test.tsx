// @vitest-environment jsdom

/**
 * A Divider's Width, under "Inside its parent", in the real Style panel over
 * the cascade the canvas compiles from the core blocks: a line with no width
 * of its own fills its parent, which its block defaults draw, so Width reads
 * Fill; Fixed sets a shorter one; and Fit isn't offered, since a line has no
 * content to fit. Its line color shows the site's border color it inherits,
 * tagged with where it comes from.
 *
 * What the Divider is drawn at in each parent is measured in a browser:
 * `e2e/tests/builder-divider-fills.spec.ts`.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
  resolveSiteTokens,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";
import { CssNamesContext } from "../css-names-context";

import { plainInherited } from "./inherited-value";
import { StyleInspectorPanel } from "./style-inspector-panel";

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
  cssNamesShown = false;
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
  container: [],
} as BreakpointSet;

const BLOCKS = createBlockResolver(coreBlocks as never);
/** The site's variables as a new site has them, its border color among them. */
const TOKENS = resolveSiteTokens();
const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;

/** The parents a Divider sits in, centered and not, by their own styles. */
const PARENTS = {
  "a Stack in flow": {},
  "a Stack": { display: "flex", flexDirection: "column" },
  "a centered Stack": {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  },
  "a Row": { display: "flex" },
  "a Grid": { display: "grid", gridTemplateColumns: "1fr 1fr" },
  "a centered Grid": {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    justifyItems: "center",
  },
} as const;

type Parent = keyof typeof PARENTS;

function versionOf(type: string): number {
  return coreBlocks.find(each => each.name === type)?.version ?? 1;
}

/** A Box arranged as given, holding one Divider with these base values. */
function pageOf(parent: Parent, own?: Record<string, unknown>): BlockDocument {
  const line = {
    id: "line",
    type: "core/divider",
    version: versionOf("core/divider"),
    props: {},
    ...(own === undefined ? {} : { styles: { base: { base: own } } }),
  } as BlockNode;
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "box",
        type: "core/box",
        version: versionOf("core/box"),
        props: { as: "div" },
        styles: { base: { base: PARENTS[parent] } },
        slots: { children: [line] },
      } as BlockNode,
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
/** Whether "Show CSS names" is on for the next mount; off, as by default. */
let cssNamesShown = false;
const editor = (): EditorState => editorRef!;

/** The Style panel on the page as it stands, the line drawn as an `<hr>`. */
function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  const cascade = React.useMemo(
    () =>
      pageStyleTrace({
        document: state.document,
        styleContext: { breakpoints: BREAKPOINTS },
        site: undefined,
        blocks: BLOCKS,
      }),
    [state.document]
  );
  const cssNames = React.useMemo(
    () => ({ shown: cssNamesShown, set: () => {} }),
    []
  );
  return (
    <CssNamesContext.Provider value={cssNames}>
      <StyleInspectorPanel
        editor={state}
        breakpoints={BREAKPOINTS}
        sideOrientation={LTR}
        renderedTag="hr"
        cascade={cascade}
        tokens={TOKENS}
      />
    </CssNamesContext.Provider>
  );
}

/** Opens a Style section by its key, if it is drawn and closed. */
function openSection(key: string): void {
  const header = document.querySelector<HTMLElement>(
    `[data-section="${key}"] [data-slot="accordion-trigger"]`
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

function mount(page: BlockDocument): void {
  render(<Host page={page} />);
  act(() => editor().select("line"));
  openSection("inside-parent");
  openSection("size");
}

function width(): HTMLElement {
  const fields = document.querySelector<HTMLElement>(
    '[data-control="inside-parent"]'
  );
  if (fields === null) throw new Error("no Inside its parent");
  return within(fields).getByRole("radiogroup", { name: "Width" });
}

/** Width's choices, by their words: each is an icon, named by them. */
function choices(): string[] {
  return within(width())
    .getAllByRole("radio")
    .map(radio => radio.getAttribute("aria-label")?.trim() ?? "");
}

function chosen(): string | undefined {
  return within(width())
    .getAllByRole("radio")
    .find(radio => radio.getAttribute("aria-checked") === "true")
    ?.getAttribute("aria-label")
    ?.trim();
}

function choose(choice: string): void {
  fireEvent.click(within(width()).getByRole("radio", { name: choice }));
}

function stored(): Record<string, unknown> {
  const node = findNode(editor().document.nodes, "line");
  const styles = node?.styles as
    | Record<string, Record<string, Record<string, unknown>>>
    | undefined;
  return styles?.base?.base ?? {};
}

describe("a Divider's Width, under Inside its parent", () => {
  for (const parent of Object.keys(PARENTS) as Parent[]) {
    it(`reads Fill in ${parent} where it sets no width, with Fill and Fixed and no Fit`, () => {
      mount(pageOf(parent));
      expect(choices()).toEqual(["Fill", "Fixed"]);
      expect(chosen()).toBe("Fill");
      // Fill's choice is the width: no field for it, here or in Size.
      expect(document.querySelector('[data-property="width"]')).toBeNull();
    });
  }

  it("sets a shorter line with Fixed, and fills again with Fill", () => {
    mount(pageOf("a centered Stack"));
    choose("Fixed");
    expect(chosen()).toBe("Fixed");
    const field = document.querySelector<HTMLElement>(
      '[data-control="inside-parent"] [data-property="width"]'
    );
    expect(field).not.toBeNull();
    const number = field!.querySelector<HTMLInputElement>("input")!;
    fireEvent.change(number, { target: { value: "200" } });
    fireEvent.blur(number);
    expect(stored().width).toBe("200px");
    expect(chosen()).toBe("Fixed");
    // Fill takes the width back off, and spells out no automatic one over
    // the defaults' full width: one stored would draw the line at nothing
    // once the parent no longer stretched it.
    choose("Fill");
    expect(stored()).not.toHaveProperty("width");
    expect(chosen()).toBe("Fill");
  });

  it("fills again in a Row with Fill, after a Fixed width", () => {
    mount(pageOf("a Row", { width: "200px", flexShrink: 0 }));
    expect(chosen()).toBe("Fixed");
    choose("Fill");
    expect(stored()).not.toHaveProperty("width");
    expect(String(stored().flexGrow)).toBe("1");
    expect(chosen()).toBe("Fill");
  });

  it("reads Custom in a Row where a shrink of 0 holds its full width", () => {
    // Fixed's shrink of 0 left behind once its width is cleared: the full
    // width would push the neighbours out, which is no Fill.
    mount(pageOf("a Row", { flexShrink: 0 }));
    expect(chosen()).toBeUndefined();
  });

  it("reads a width of its own as Fixed, and one no choice writes as Custom", () => {
    mount(pageOf("a centered Grid", { width: "40%" }));
    expect(chosen()).toBe("Fixed");
    cleanup();
    mount(pageOf("a Row", { flexBasis: "120px" }));
    expect(chosen()).toBeUndefined();
  });
});

describe("another block's Width", () => {
  it("still offers Fit", () => {
    const page = pageOf("a Row");
    const box = page.nodes[0] as BlockNode;
    const words = {
      id: "words",
      type: "core/text",
      version: versionOf("core/text"),
      props: { text: "Hello" },
    } as BlockNode;
    render(
      <Host
        page={{ ...page, nodes: [{ ...box, slots: { children: [words] } }] }}
      />
    );
    act(() => editor().select("words"));
    openSection("inside-parent");
    expect(choices()).toEqual(["Fill", "Fit", "Fixed"]);
  });
});

describe("a Divider's line color", () => {
  it("shows the site's border color it inherits, named in the field and tagged with its tier", () => {
    mount(pageOf("a Stack"));
    openSection("border");
    const row = document.querySelector<HTMLElement>(
      '[data-section="border"] [data-property="border"]'
    );
    expect(row).not.toBeNull();
    const tag = within(row!)
      .getAllByRole("note")
      .find(note => note.hasAttribute("data-source-tag"));
    // The variable is named once, in the field ("Border", grayed); the tag
    // says where the value comes from, the site's part in its tooltip.
    expect(tag?.textContent).toBe("Block defaults");
    expect(tag?.getAttribute("aria-label")).toMatch(
      /, as the Border variable$/
    );
    expect(
      within(row!)
        .getAllByRole("textbox")
        .map(box => box.getAttribute("placeholder"))
    ).toContain("Border");
    // The swatch painted in the site's border color, not left empty.
    const swatch = within(row!).getByRole("button", {
      name: /^Color for .*line color$/i,
    });
    expect(swatch.getAttribute("style")).toContain("#e5e7eb");
  });
});

describe("a shrink that gives way first", () => {
  /** The Shrink field under Inside its parent, in a Row. */
  function shrink(): HTMLElement {
    const row = document.querySelector<HTMLElement>(
      '[data-section="inside-parent"] [data-property="flexShrink"]'
    );
    if (row === null) throw new Error("no Shrink row");
    return row;
  }

  it("reads in plain words, never as its number", () => {
    mount(pageOf("a Row"));
    const field = shrink().querySelector<HTMLInputElement>("input");
    expect(field?.placeholder).toBe("Gives way first");
    expect(shrink().outerHTML).not.toContain("1000000");
  });

  it("names its number with the CSS names", () => {
    cssNamesShown = true;
    mount(pageOf("a Row"));
    expect(shrink().querySelector(".nx-css-names")?.textContent).toBe(
      "flex-shrink: 1000000"
    );
  });

  it("is a rule for any shrink at or past giving way first, and no other value", () => {
    expect(plainInherited("flex-shrink", "1000000")).toEqual({
      shown: "Gives way first",
      written: "flex-shrink: 1000000",
    });
    expect(plainInherited("flex-shrink", "1000")?.shown).toBe(
      "Gives way first"
    );
    expect(plainInherited("flex-shrink", "3")).toEqual({ shown: "3" });
    expect(plainInherited("flex-grow", "1000000")).toEqual({
      shown: "1000000",
    });
    expect(plainInherited("flex-shrink", undefined)).toBeUndefined();
  });
});

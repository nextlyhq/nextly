// @vitest-environment jsdom

/**
 * What the Style tab marks as set on the block, and how it shows a value
 * from elsewhere: a dot before the label of each value set at the device and
 * state being edited, a reset on its row that removes it, a label whose click
 * changes nothing, and a value from elsewhere shown with where it comes from
 * ("from Desktop"). With the editor's own store and the compiler's own
 * cascade (`pageStyleTrace`), so a reset is the document's and a mark is what
 * the page draws.
 *
 * How the marks look (always shown, the label's colour kept, the value from
 * elsewhere at full strength) is the sheet's, held by
 * `styles/set-here-marks-styles.test.ts`; its contrast by
 * `styles/destructive-text-colour.test.ts`.
 *
 * @module set-here-marks.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  PREVIEW_VIEWPORT_CONTAINER,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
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
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";

import { StyleInspectorPanel } from "./style-inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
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

const TABLET = "md";
const BREAKPOINTS: BreakpointSet = {
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: TABLET, label: "Tablet", maxWidth: 1024 },
  ],
  container: [],
} as BreakpointSet;

function nodeOf(id: string, type: string, extra: Partial<BlockNode> = {}) {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return { id, type, version: block.version, props: {}, ...extra } as BlockNode;
}

/**
 * A Heading with its size and weight set on Desktop and its colour set on
 * Tablet, one with all three set on Desktop, and a Section holding a blend
 * mode, a setting the Section's Effects does not draw unasked.
 */
const PAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    nodeOf("heading", "core/heading", {
      props: { text: "Hello", level: "h2" },
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontSize: "18px", fontWeight: 700 },
          [TABLET]: { color: "#1d4ed8" },
        },
      },
    }),
    nodeOf("desktop", "core/heading", {
      props: { text: "Hello", level: "h2" },
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            fontSize: "18px",
            fontWeight: 700,
            color: "#1d4ed8",
          },
        },
      },
    }),
    nodeOf("section", "core/section", {
      props: { as: "section" },
      styles: { base: { [BASE_BREAKPOINT]: { mixBlendMode: "multiply" } } },
      slots: { children: [] },
    }),
    nodeOf("plain", "core/section", {
      props: { as: "section" },
      slots: { children: [] },
    }),
  ],
} as BlockDocument;

let editorRef: EditorState | null = null;
const editor = (): EditorState => {
  if (editorRef === null) throw new Error("not mounted");
  return editorRef;
};

/** The panel over the editor's own store, at `breakpoint`. */
function Host({ breakpoint }: { breakpoint: string }): React.JSX.Element {
  const state = useEditorState({ initialDocument: PAGE });
  editorRef = state;
  return (
    <StyleInspectorPanel
      editor={state}
      tokens={{ tokens: defaultSiteTokens() }}
      breakpoints={BREAKPOINTS}
      breakpoint={breakpoint}
      // Previewed at that device, as the builder's canvas is, and what it
      // shows there: the device's own tier over Desktop's.
      previewContainer={PREVIEW_VIEWPORT_CONTAINER}
      liveBreakpoints={
        breakpoint === BASE_BREAKPOINT
          ? [BASE_BREAKPOINT]
          : [BASE_BREAKPOINT, breakpoint]
      }
      // The compiler's cascade for the document as it is now, as the canvas
      // hands the panel one, so a reset is answered by what the page draws.
      cascade={pageStyleTrace({
        document: state.document,
        styleContext: {
          breakpoints: BREAKPOINTS,
          previewContainer: PREVIEW_VIEWPORT_CONTAINER,
        },
        site: undefined,
        blocks: createBlockResolver(coreBlocks as never),
      })}
    />
  );
}

function mount(id: string, breakpoint: string = BASE_BREAKPOINT): void {
  render(<Host breakpoint={breakpoint} />);
  act(() => editor().select(id));
}

/** A property's row, its section opened by the author if it is closed. */
function row(property: string): HTMLElement {
  const find = () =>
    document.querySelector<HTMLElement>(`[data-property="${property}"]`);
  for (const header of document.querySelectorAll<HTMLElement>(
    '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  )) {
    if (find() !== null) break;
    fireEvent.click(header);
  }
  const found = find();
  if (found === null) throw new Error(`no ${property} row`);
  return found;
}

/** The "Set here" dot in a row, if it has one. */
function setDot(part: HTMLElement): Element | null {
  return part.querySelector('[data-provenance="authored"]');
}

/** A Heading's stored styles, by device. */
function headingStyles(): Record<string, Record<string, unknown>> | undefined {
  const node = editor().document.nodes.find(each => each.id === "heading") as
    | { styles?: { base?: Record<string, Record<string, unknown>> } }
    | undefined;
  return node?.styles?.base;
}

describe("a value set on this block", () => {
  it("has a dot beside its label, named Set here; a value set nowhere here has none", () => {
    mount("heading");
    const size = row("fontSize");
    const dot = setDot(size);
    expect(dot?.getAttribute("role")).toBe("img");
    expect(dot?.getAttribute("aria-label")).toBe("Set here");
    // Inside the label, beside its words.
    expect(dot?.closest("label")).toBe(size.querySelector("label"));
    // CONTROL: the colour is set on Tablet, not on Desktop, where it is
    // edited here.
    expect(setDot(row("color"))).toBeNull();
  });

  it("follows the device being edited", () => {
    mount("heading", TABLET);
    // On Tablet the colour is set here, and the size is Desktop's.
    expect(setDot(row("color"))).not.toBeNull();
    expect(setDot(row("fontSize"))).toBeNull();
  });

  it("has a reset on its row that removes the value, and its dot with it", () => {
    mount("heading");
    const reset = row("fontSize").querySelector<HTMLButtonElement>(
      '[data-action="reset"]'
    );
    if (reset === null) throw new Error("no reset on a set row");
    expect(reset.getAttribute("aria-label")).toMatch(/^Reset .* at Desktop/);
    fireEvent.click(reset);
    expect(headingStyles()?.[BASE_BREAKPOINT]?.fontSize).toBeUndefined();
    // Only that value: the colour set on Tablet stays.
    expect(headingStyles()?.[TABLET]?.color).toBe("#1d4ed8");
    expect(setDot(row("fontSize"))).toBeNull();
    expect(row("fontSize").querySelector('[data-action="reset"]')).toBeNull();
  });

  it("changes nothing when its label is clicked, and keeps its mark", () => {
    mount("heading");
    const before = editor().document;
    const label = row("fontSize").querySelector("label");
    if (label === null) throw new Error("no label");
    fireEvent.pointerDown(label, { button: 0, pointerId: 1, clientX: 10 });
    fireEvent.pointerUp(label, { button: 0, pointerId: 1, clientX: 10 });
    fireEvent.click(label);
    // The same document: no edit was made, not even one that changes back.
    expect(editor().document).toBe(before);
    expect(headingStyles()?.[BASE_BREAKPOINT]?.fontSize).toBe("18px");
    expect(setDot(row("fontSize"))).not.toBeNull();
    // CONTROL: the label is the field's own, so a click on it puts the author
    // in the field (jsdom moves no focus for one).
    expect(label.control).toBe(row("fontSize").querySelector("input"));
  });
});

describe("a value from elsewhere", () => {
  it("shows its value with where it comes from: from Desktop", () => {
    mount("heading", TABLET);
    const size = row("fontSize");
    // The value in force, in the field, and no mark of a value set here.
    expect(size.querySelector("input")?.placeholder).toBe("18");
    expect(setDot(size)).toBeNull();
    const tag = size.querySelector("[data-source-tag]");
    expect(tag?.textContent).toBe("from Desktop");
  });

  it("names where it comes from inside the field's box, after the value", () => {
    mount("heading", TABLET);
    // A list: the tag after the value it marks, inside the list's button.
    const weight = row("fontWeight");
    const pair = weight.querySelector(
      '[data-slot="select-trigger"] .nx-style-inspector__with-source'
    );
    expect(pair?.firstElementChild?.getAttribute("data-slot")).toBe(
      "select-value"
    );
    expect(pair?.querySelector("[data-source-tag]")?.textContent).toBe(
      "from Desktop"
    );
    // CONTROL: the label's own tag is still there for the field's name.
    expect(weight.querySelector("label [data-source-tag]")?.textContent).toBe(
      "from Desktop"
    );
  });
});

describe("pointing at where a value comes from", () => {
  /** Longer than a tooltip waits, with room for one to close another. */
  const ALL_WOULD_HAVE_OPENED = 600;

  /** What the tooltips showing say, once each has had its time to open. */
  async function shownAfterPointingAt(element: Element): Promise<string[]> {
    fireEvent.pointerMove(element);
    await act(
      () => new Promise(resolve => setTimeout(resolve, ALL_WOULD_HAVE_OPENED))
    );
    return screen.queryAllByRole("tooltip").map(tip => tip.textContent ?? "");
  }

  // The source where each field shows it: under the label of a size with its
  // unit and of a color beside its swatch, in the box of a list.
  describe.each([
    ["a size", "fontSize", "label", "textbox", "font-size"],
    ["a color", "color", "label", "textbox", "color"],
    [
      "a list",
      "fontWeight",
      ".nx-style-inspector__in-field-tag",
      "combobox",
      "font-weight",
    ],
  ] as const)("in %s", (_kind, property, place, role, writes) => {
    /** The row's field, the source it shows and that source in full. */
    function parts() {
      mount("desktop", TABLET);
      const field = row(property).querySelector<HTMLElement>(
        ".nx-inspector__field"
      );
      const tag = field?.querySelector(`${place} [data-source-tag]`);
      const full = tag?.getAttribute("aria-label");
      if (!field || !tag || !full) throw new Error(`no source on ${property}`);
      return { field, tag, full };
    }

    it("opens the whole source alone", async () => {
      const { tag, full } = parts();
      expect(await shownAfterPointingAt(tag)).toEqual([full]);
    });

    it("leaves the rest of the field to say what it writes", async () => {
      const { field, full } = parts();
      const shown = await shownAfterPointingAt(field);
      expect(shown).toHaveLength(1);
      // What the setting does, then the property it writes: no value after it,
      // since the block holds none of its own.
      expect(shown[0]).toMatch(new RegExp(`^.+\\.${writes}$`));
      expect(shown[0]).not.toContain(full);
    });

    it("keeps the whole source in the field's name, for the keyboard", () => {
      const { field, full } = parts();
      const control = within(field).getByRole(role, {
        name: name => name.includes(full),
      });
      act(() => control.focus());
      expect(document.activeElement).toBe(control);
    });
  });
});

describe("a value from elsewhere with a unit in its box", () => {
  it("names where it comes from with the label, never hidden in a full box", () => {
    mount("heading", TABLET);
    const size = row("fontSize");
    // CONTROL: the unit is drawn in the box, beside the value in force.
    expect(size.querySelector(".nx-style-inspector__unit")).not.toBeNull();
    expect(size.querySelector("label [data-source-tag]")?.textContent).toBe(
      "from Desktop"
    );
    // The label's tag is seen only while the box holds none.
    expect(size.querySelector(".nx-style-inspector__in-field-tag")).toBeNull();
  });
});

describe("a Section's Style tab", () => {
  it("draws its everyday settings, and offers the rest from + Add CSS property", () => {
    mount("plain");
    expect(row("opacity")).toBeDefined();
    expect(document.querySelector('[data-property="mixBlendMode"]')).toBeNull();
    const css = screen.getByRole("button", { name: /^CSS properties/ });
    if (css.getAttribute("aria-expanded") === "false") fireEvent.click(css);
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    fireEvent.click(screen.getByRole("option", { name: /^mix-blend-mode / }));
    expect(
      document.querySelector('[data-property="mixBlendMode"]')
    ).not.toBeNull();
  });

  it("always draws a setting that holds a value", () => {
    mount("section");
    expect(row("mixBlendMode")).toBeDefined();
    expect(setDot(row("mixBlendMode"))).not.toBeNull();
  });
});

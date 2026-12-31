// @vitest-environment jsdom

/**
 * Padding and Margin in Style › Spacing: two linked rows, "Top & bottom" and
 * "Sides", split by "Set each side" and linked again by "Link sides"; each
 * row picking one of the site's named steps or "Custom…"; and what a row
 * shows while nothing is set on it: the value in force, greyed, with where
 * it comes from. The editor is the real one and the cascade the one the
 * canvas compiles, from the core blocks.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
  type StyleState,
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
import { CssNamesContext } from "../css-names-context";
import { InspectorPanel } from "../inspector-panel";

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
  editedState = "base";
  library = [];
  siteTokens = TOKENS;
});

/** Whether "Show CSS names" is on for the next mount; off, as by default. */
let cssNamesShown = false;

function nodeOf(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id,
    type,
    version: block.version,
    props: { ...(block.defaultProps as object) },
    slots: { children: [] },
    ...extra,
  } as BlockNode;
}

function pageOf(...nodes: BlockNode[]): BlockDocument {
  return { formatVersion: DOCUMENT_FORMAT_VERSION, kind: "page", nodes };
}

/** Styles at the base state and breakpoint. */
function at(values: Record<string, unknown>): NodeStyles {
  return { base: { [BASE_BREAKPOINT]: values } } as NodeStyles;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

const BLOCKS = createBlockResolver(coreBlocks as never);
const TOKENS: SiteTokenSet = { tokens: defaultSiteTokens() };

/** The variables the next mount's site has: the defaults, as by default. */
let siteTokens: SiteTokenSet = TOKENS;

/** The state the next mount edits: Normal, as by default. */
let editedState: StyleState = "base";

/** The shared styles the next mount's site has: none, as by default. */
let library: NamedClass[] = [];

/** The panel, over the cascade the canvas compiles for the page as it stands. */
function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  const cascade = React.useMemo(
    () =>
      pageStyleTrace({
        document: state.document,
        styleContext: {
          breakpoints: {
            viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
            container: [],
          },
          namedClasses: library,
        },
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
      <InspectorPanel
        editor={state}
        breakpoint={BASE_BREAKPOINT}
        cascade={cascade}
        tokens={siteTokens}
        classLibrary={library}
        styleState={{ state: editedState, onChange: () => {} }}
      />
    </CssNamesContext.Provider>
  );
}

/** The panel on a block's Style tab, with Spacing open. */
function mount(page: BlockDocument, id = "s"): void {
  render(<Host page={page} />);
  act(() => editor().select(id));
  fireEvent.mouseDown(screen.getByRole("tab", { name: /^Style/ }));
  const spacing = screen.getByRole("button", { name: /^Spacing/ });
  if (spacing.getAttribute("aria-expanded") !== "true")
    fireEvent.click(spacing);
}

/** A property's rows, by its name: "Padding". */
function group(name: string): HTMLElement {
  return screen.getByRole("group", { name });
}

/** The names of a property's rows, in order. */
function rowNames(name: string): string[] {
  return [...group(name).querySelectorAll(".nx-spacing-row__label")].map(
    each => each.textContent ?? ""
  );
}

/** A row's picker, by the row's name: "Top & bottom". */
function picker(groupName: string, row: string): HTMLElement {
  const label = [
    ...group(groupName).querySelectorAll(".nx-spacing-row__label"),
  ].find(each => each.textContent === row);
  const found =
    label?.parentElement?.querySelector<HTMLElement>('[role="combobox"]');
  if (found === null || found === undefined) {
    throw new Error(`no ${row} row in ${groupName}`);
  }
  return found;
}

/** The row around a picker. */
function rowOf(groupName: string, row: string): HTMLElement {
  return picker(groupName, row).closest<HTMLElement>(".nx-spacing-row")!;
}

/** What a row's picker shows. */
function shown(groupName: string, row: string): string {
  return (
    picker(groupName, row).querySelector(".nx-spacing-row__value")
      ?.textContent ?? ""
  );
}

/** Whether a row's picker shows its value greyed, as the value in force. */
function inForce(groupName: string, row: string): boolean {
  return (
    picker(groupName, row)
      .querySelector(".nx-spacing-row__value")
      ?.hasAttribute("data-in-force") === true
  );
}

/** Whether a row is marked as set on the block, with its dot. */
function dotted(groupName: string, row: string): boolean {
  return (
    within(picker(groupName, row)).queryByRole("img", {
      name: "Set on this block",
    }) !== null
  );
}

/** The options of the open list, by name. */
function listed(): string[] {
  return screen.getAllByRole("option").map(option => {
    // The name, without the size said beside it.
    const copy = option.cloneNode(true) as HTMLElement;
    copy.querySelector(".nx-spacing-row__size")?.remove();
    return copy.textContent?.trim() ?? "";
  });
}

/** The options a row's list offers, by name. */
function options(groupName: string, row: string): string[] {
  fireEvent.click(picker(groupName, row));
  const names = listed();
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  return names;
}

/** Choose an option from a row's list. */
function choose(groupName: string, row: string, option: RegExp): void {
  fireEvent.click(picker(groupName, row));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

/** What the block stores at base for a property. */
function stored(property: string, id = "s"): unknown {
  const node = findNode(editor().document.nodes, id);
  const styles = node?.styles as
    | Record<string, Record<string, Record<string, unknown>>>
    | undefined;
  return styles?.base?.[BASE_BREAKPOINT]?.[property];
}

const SECTION = () => pageOf(nodeOf("s", "core/section"));

describe("Padding and Margin as rows", () => {
  it("shows each as two linked rows, Top & bottom and Sides, with no box", () => {
    mount(SECTION());
    expect(rowNames("Padding")).toEqual(["Top & bottom", "Sides"]);
    expect(rowNames("Margin")).toEqual(["Top & bottom", "Sides"]);
    expect(document.querySelector(".nx-spacing-box")).toBeNull();
    expect(document.querySelector(".nx-spacing-side")).toBeNull();
  });

  it("splits into Top, Right, Bottom and Left with Set each side, each with its value", () => {
    mount(SECTION());
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    );
    expect(rowNames("Padding")).toEqual(["Top", "Right", "Bottom", "Left"]);
    expect(shown("Padding", "Top")).toBe("Normal · site default");
    expect(shown("Padding", "Right")).toBe("Normal · site default");
    // Margin stays linked: the choice is the property's own.
    expect(rowNames("Margin")).toEqual(["Top & bottom", "Sides"]);
  });

  it("links again with Link sides, keeping the top and left values", () => {
    mount(
      pageOf(
        nodeOf("s", "core/section", {
          styles: at({
            padding: {
              blockStart: "40px",
              blockEnd: "8px",
              inlineStart: "24px",
              inlineEnd: "12px",
            },
          }),
        })
      )
    );
    expect(shown("Padding", "Top & bottom")).toBe("Mixed");
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    );
    expect(shown("Padding", "Right")).toBe("Custom · 12 px");
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Link sides/ })
    );
    expect(rowNames("Padding")).toEqual(["Top & bottom", "Sides"]);
    expect(stored("padding")).toEqual({
      blockStart: "40px",
      blockEnd: "40px",
      inlineStart: "24px",
      inlineEnd: "24px",
    });
    expect(shown("Padding", "Top & bottom")).toBe("Custom · 40 px");
    expect(shown("Padding", "Sides")).toBe("Custom · 24 px");
    // One edit: one undo takes the linking back.
    act(() => editor().undo());
    expect(stored("padding")).toEqual({
      blockStart: "40px",
      blockEnd: "8px",
      inlineStart: "24px",
      inlineEnd: "12px",
    });
  });

  it("opens linked again on the next block", () => {
    mount(pageOf(nodeOf("s", "core/section"), nodeOf("t", "core/section")));
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    );
    act(() => editor().select("t"));
    expect(rowNames("Padding")).toEqual(["Top & bottom", "Sides"]);
  });
});

describe("two blocks edited in a row", () => {
  it("holds a choice for the block it was made on: the next block's edit reaches only it", () => {
    mount(pageOf(nodeOf("s", "core/section"), nodeOf("t", "core/section")));
    // The first block: its sides split, and its Top alone changed.
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    );
    choose("Padding", "Top", /^Roomy/);
    expect(stored("padding", "s")).toEqual({
      blockStart: { $token: "space.section-y-roomy" },
    });

    // The next block opens on its own sides, linked as they are equal, and
    // nothing of the first block's choice is in force on it.
    act(() => editor().select("t"));
    expect(rowNames("Padding")).toEqual(["Top & bottom", "Sides"]);
    expect(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    ).toBeDefined();
    expect(shown("Padding", "Top & bottom")).toBe("Normal · site default");

    // Its edit goes to the row picked, on this block alone: both of its top
    // and bottom, not one side and not four.
    choose("Padding", "Top & bottom", /^Compact/);
    expect(stored("padding", "t")).toEqual({
      blockStart: { $token: "space.section-y-compact" },
      blockEnd: { $token: "space.section-y-compact" },
    });
    // The first block keeps what it had.
    expect(stored("padding", "s")).toEqual({
      blockStart: { $token: "space.section-y-roomy" },
    });
  });
});

describe("a row's steps", () => {
  it("offers a Section's None, Compact, Normal and Roomy, the site's other values after them, and Custom…", () => {
    mount(SECTION());
    const offered = options("Padding", "Top & bottom");
    expect(offered.slice(0, 4)).toEqual(["None", "Compact", "Normal", "Roomy"]);
    expect(offered.at(-1)).toBe("Custom…");
    expect(offered).toContain("Card padding");
    // Each of the Section's variables on this axis is offered once, as its
    // step; the rest of the site's spacing is offered as before.
    expect(offered).not.toContain("Section padding (top and bottom)");
    expect(offered).toContain("Section padding (sides)");
  });

  it("keeps Custom… at the list's foot, in view however many steps it offers", () => {
    mount(SECTION());
    fireEvent.click(picker("Padding", "Top & bottom"));
    const custom = screen.getByRole("option", { name: /^Custom…/ });
    // In the list's footer, which stays at its foot while the steps scroll,
    // rather than last in a list a person scrolls to reach it.
    expect(custom.closest('[data-slot="select-footer"]')).not.toBeNull();
    expect(screen.getAllByRole("option").at(-1)).toBe(custom);
  });

  it("writes a picked step to both sides of the row, as the site's variable", () => {
    mount(SECTION());
    choose("Padding", "Top & bottom", /^Roomy/);
    expect(stored("padding")).toEqual({
      blockStart: { $token: "space.section-y-roomy" },
      blockEnd: { $token: "space.section-y-roomy" },
    });
    expect(shown("Padding", "Top & bottom")).toBe("Roomy");
    expect(dotted("Padding", "Top & bottom")).toBe(true);
    expect(inForce("Padding", "Top & bottom")).toBe(false);
  });

  it("says how a step grows with the screen, under the rows", () => {
    mount(SECTION());
    choose("Padding", "Top & bottom", /^Roomy/);
    expect(group("Padding").textContent).toContain(
      "Roomy grows with the screen: 72 px on phones to 120 px on desktop. Now"
    );
  });

  it("offers a Box the site's spacing values, with no Section steps", () => {
    mount(pageOf(nodeOf("s", "core/box")));
    const offered = options("Padding", "Top & bottom");
    expect(offered[0]).toBe("None");
    expect(offered).not.toContain("Roomy");
    expect(offered).toContain("Card padding");
    expect(offered.at(-1)).toBe("Custom…");
  });

  it('reads a custom number as "Custom · 24 px", typed after Custom…', () => {
    mount(SECTION());
    choose("Padding", "Sides", /^Custom…/);
    const input = within(rowOf("Padding", "Sides")).getByRole("textbox", {
      name: "Sides",
    });
    fireEvent.change(input, { target: { value: "24" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stored("padding")).toEqual({
      inlineStart: "24px",
      inlineEnd: "24px",
    });
    expect(shown("Padding", "Sides")).toBe("Custom · 24 px");
    expect(dotted("Padding", "Sides")).toBe(true);
  });

  it("shows units only for a custom value", () => {
    mount(SECTION());
    choose("Padding", "Top & bottom", /^Compact/);
    expect(shown("Padding", "Top & bottom")).toBe("Compact");
    expect(shown("Padding", "Sides")).toBe("Normal · site default");
    for (const row of ["Top & bottom", "Sides"]) {
      expect(shown("Padding", row)).not.toMatch(/px|rem/);
    }
  });
});

describe("a row's values, by what each is for", () => {
  const BOX = () => pageOf(nodeOf("s", "core/box"));
  const SHOW_ALL = "Show all spacing values…";

  /** The defaults, each spacing value saying the use given for it. */
  const saying = (
    useOf: (name: string) => "padding" | "margin" | "gap" | "any" | undefined
  ): SiteTokenSet => ({
    tokens: defaultSiteTokens().map(token => {
      const purpose = token.name.startsWith("space.")
        ? useOf(token.name)
        : undefined;
      return purpose === undefined ? token : { ...token, purpose };
    }),
  });

  it("offers a padding the paddings and the values for any, then the way to the rest", () => {
    mount(BOX());
    const offered = options("Padding", "Top & bottom");
    expect(offered).toContain("Card padding");
    expect(offered).toContain("Space between paragraphs");
    expect(offered).not.toContain("Default gap");
    expect(offered).not.toContain("Gap between columns");
    expect(offered.slice(-2)).toEqual([SHOW_ALL, "Custom…"]);
    // A padding's own come before those for any.
    expect(offered.indexOf("Card padding")).toBeLessThan(
      offered.indexOf("Space between paragraphs")
    );
  });

  it("offers a margin the values for any alone, none being made for it", () => {
    mount(BOX());
    const offered = options("Margin", "Top & bottom");
    expect(offered[0]).toBe("None");
    expect(offered).toContain("Space between paragraphs");
    expect(offered).not.toContain("Card padding");
    expect(offered).not.toContain("Default gap");
    expect(offered.slice(-2)).toEqual([SHOW_ALL, "Custom…"]);
  });

  it("follows what a value says over what its name does", () => {
    siteTokens = saying(name => (name === "space.card" ? "margin" : undefined));
    mount(BOX());
    expect(options("Margin", "Top & bottom")).toContain("Card padding");
    expect(options("Padding", "Top & bottom")).not.toContain("Card padding");
  });

  it("adds the rest to the open list, the keyboard going on from the first of them", () => {
    mount(BOX());
    fireEvent.click(picker("Padding", "Top & bottom"));
    const before = listed();
    fireEvent.click(screen.getByRole("option", { name: SHOW_ALL }));
    const after = listed();
    expect(after).not.toContain(SHOW_ALL);
    expect(after).toEqual(
      expect.arrayContaining(["Default gap", "Gap between columns"])
    );
    // What was listed stays where it was, the rest after it.
    const kept = before.slice(0, -2);
    expect(after.slice(0, kept.length)).toEqual(kept);
    expect(after.at(-1)).toBe("Custom…");
    expect(document.activeElement).toBe(
      screen.getAllByRole("option")[kept.length]
    );
    // Asking for more sets nothing.
    expect(stored("padding")).toBeUndefined();
    fireEvent.click(screen.getByRole("option", { name: /^Default gap/ }));
    expect(stored("padding")).toEqual({
      blockStart: { $token: "space.stack" },
      blockEnd: { $token: "space.stack" },
    });
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("starts short each time it opens", () => {
    mount(BOX());
    fireEvent.click(picker("Margin", "Sides"));
    fireEvent.click(screen.getByRole("option", { name: SHOW_ALL }));
    expect(listed()).toContain("Card padding");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.queryByRole("option")).toBeNull();
    const again = options("Margin", "Sides");
    expect(again).not.toContain("Card padding");
    expect(again).toContain(SHOW_ALL);
  });

  it("keeps the value a row holds in its list, marked, whatever it is for", () => {
    const gap = { $token: "space.stack" };
    mount(
      pageOf(
        nodeOf("s", "core/box", {
          styles: at({ padding: { blockStart: gap, blockEnd: gap } }),
        })
      )
    );
    expect(shown("Padding", "Top & bottom")).toBe("Default gap");
    fireEvent.click(picker("Padding", "Top & bottom"));
    expect(
      screen
        .getByRole("option", { name: /^Default gap/ })
        .getAttribute("data-state")
    ).toBe("checked");
    // Only the one held: another gap still waits to be asked for.
    expect(listed()).not.toContain("Gap between columns");
    expect(listed()).toContain(SHOW_ALL);
  });

  it("has no way to the rest where nothing is left out", () => {
    siteTokens = saying(() => "any");
    mount(BOX());
    for (const name of ["Padding", "Margin"]) {
      const offered = options(name, "Top & bottom");
      expect(offered, name).not.toContain(SHOW_ALL);
      expect(offered, name).toContain("Default gap");
      expect(offered, name).toContain("Card padding");
    }
  });

  it("keeps a Section's steps first, each listed whatever its value is for", () => {
    siteTokens = saying(() => "gap");
    mount(SECTION());
    const offered = options("Padding", "Top & bottom");
    expect(offered).toEqual([
      "None",
      "Compact",
      "Normal",
      "Roomy",
      SHOW_ALL,
      "Custom…",
    ]);
  });
});

describe("a row with no value of its own", () => {
  it("shows the value in force, greyed, with where it comes from, never a blank or a dash", () => {
    mount(SECTION());
    expect(shown("Padding", "Top & bottom")).toBe("Normal · site default");
    expect(shown("Padding", "Sides")).toBe("Normal · site default");
    expect(shown("Margin", "Top & bottom")).toBe("None · site default");
    for (const name of ["Padding", "Margin"]) {
      for (const row of ["Top & bottom", "Sides"]) {
        expect(inForce(name, row)).toBe(true);
        expect(dotted(name, row)).toBe(false);
        expect(shown(name, row)).not.toMatch(/^\s*$|^–$/);
      }
    }
    expect(group("Padding").textContent).not.toContain("var(");
    // Nothing set, nothing to reset.
    expect(
      within(group("Padding")).queryByRole("button", { name: /^Reset/ })
    ).toBeNull();
  });

  it("shows a Section's stored step as set on it, and Reset releases it from both rows in one undo", () => {
    mount(
      pageOf(nodeOf("s", "core/section", { props: { paddingPreset: "roomy" } }))
    );
    expect(shown("Padding", "Top & bottom")).toBe("Roomy");
    expect(dotted("Padding", "Top & bottom")).toBe(true);
    fireEvent.click(
      within(rowOf("Padding", "Top & bottom")).getByRole("button", {
        name: "Reset Top & bottom padding",
      })
    );
    const node = findNode(editor().document.nodes, "s");
    expect(node?.props.paddingPreset).toBeUndefined();
    // Nothing of the block's own is written in its place: a style or a
    // device the block's sides follow keeps applying as before.
    expect(stored("padding")).toBeUndefined();
    expect(shown("Padding", "Top & bottom")).toBe("Normal · site default");
    expect(shown("Padding", "Sides")).toBe("Normal · site default");
    act(() => editor().undo());
    expect(findNode(editor().document.nodes, "s")?.props.paddingPreset).toBe(
      "roomy"
    );
    expect(shown("Padding", "Sides")).toBe("Roomy");
  });
});

describe("Reset beside a row", () => {
  it("takes the row's value off both its sides in one edit, back to the site's value", () => {
    mount(
      pageOf(
        nodeOf("s", "core/section", {
          styles: at({
            padding: {
              blockStart: "40px",
              blockEnd: "40px",
              inlineStart: "24px",
              inlineEnd: "24px",
            },
          }),
        })
      )
    );
    const reset = within(rowOf("Padding", "Top & bottom")).getByRole("button", {
      name: "Reset Top & bottom padding",
    });
    fireEvent.click(reset);
    expect(stored("padding")).toEqual({
      inlineStart: "24px",
      inlineEnd: "24px",
    });
    expect(shown("Padding", "Top & bottom")).toBe("Normal · site default");
    act(() => editor().undo());
    expect(shown("Padding", "Top & bottom")).toBe("Custom · 40 px");
  });
});

describe("a row's tooltip", () => {
  /** The lines of the tooltip a row shows on hover. */
  async function tipOf(groupName: string, row: string): Promise<string[]> {
    fireEvent.pointerMove(rowOf(groupName, row));
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    return [...tip.querySelectorAll(".nx-css-hint > *")].map(
      line => line.textContent ?? ""
    );
  }

  it("leads with what the setting does, then where the value comes from, with no CSS", async () => {
    mount(SECTION());
    const lines = await tipOf("Padding", "Top & bottom");
    expect(lines[0]).toBe("Space inside the block's edges.");
    expect(lines).toContain("Comes from Site default: Section spacing");
    expect(lines.join(" ")).not.toMatch(/padding-/);
  });

  it("ends with the CSS it writes while Show CSS names is on", async () => {
    cssNamesShown = true;
    mount(SECTION());
    const lines = await tipOf("Padding", "Top & bottom");
    expect(lines.at(-1)).toBe("padding-block-start, padding-block-end");
  });
});

describe("CSS names on the rows", () => {
  it("are not shown while Show CSS names is off", () => {
    mount(SECTION());
    expect(group("Padding").textContent).not.toMatch(/padding-(block|inline)/);
  });

  it("are shown under each row while Show CSS names is on", () => {
    cssNamesShown = true;
    mount(SECTION());
    expect(
      rowOf("Padding", "Top & bottom").querySelector(".nx-css-names")
        ?.textContent
    ).toBe("padding-block-start, padding-block-end");
  });
});

describe("the gap's value in force", () => {
  /** A Box's Layout open, its Gap field's row. */
  function gapRow(styles?: NodeStyles): HTMLElement {
    render(
      <Host
        page={pageOf(
          nodeOf("s", "core/box", styles === undefined ? {} : { styles })
        )}
      />
    );
    act(() => editor().select("s"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Style/ }));
    const layout = screen.getByRole("button", { name: /^Layout/ });
    if (layout.getAttribute("aria-expanded") !== "true")
      fireEvent.click(layout);
    const label = [
      ...document.querySelectorAll(".nx-style-inspector__field-label-text"),
    ].find(each => each.textContent === "Gap");
    const row = label?.closest<HTMLElement>(".nx-inspector__field");
    if (row === null || row === undefined) throw new Error("no Gap");
    return row;
  }

  /** What the gap's empty box shows of the value in force. */
  function hint(row: HTMLElement): string {
    return row.querySelector("input")?.getAttribute("placeholder") ?? "";
  }

  it("shows the space between blocks in normal block flow, greyed, with where it comes from", () => {
    const row = gapRow();
    expect(hint(row)).toBe("16 → 20 px");
    const tag = row.querySelector("[data-source-tag]");
    expect(tag?.textContent).toBe("from site");
    expect(tag?.getAttribute("aria-label")).toBe(
      "Comes from this block's defaults, as the Default gap variable"
    );
    expect(row.textContent).not.toContain("clamp(");
  });

  it("shows the same once the blocks are laid out flex", () => {
    const row = gapRow(at({ display: "flex", flexDirection: "column" }));
    expect(hint(row)).toBe("16 → 20 px");
    expect(row.querySelector("[data-source-tag]")?.textContent).toBe(
      "from site"
    );
  });

  it("shows a gap set on the block as its own, with no source", () => {
    const row = gapRow(
      at({ display: "flex", flexDirection: "column", gap: "12px" })
    );
    expect(row.querySelector("input")?.value).toBe("12");
    expect(row.querySelector("[data-source-tag]")).toBeNull();
  });
});

describe("Custom…'s number", () => {
  /** Open Custom… on a row, its number focused. */
  function custom(row: string): HTMLInputElement {
    choose("Padding", row, /^Custom…/);
    return within(rowOf("Padding", row)).getByRole("textbox", {
      name: row,
    }) as HTMLInputElement;
  }

  it("writes as it is typed, and the edit is one undo", () => {
    mount(SECTION());
    const input = custom("Sides");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "8" } });
    // On the page before Enter: the canvas follows the typing.
    expect(stored("padding")).toEqual({ inlineStart: "8px", inlineEnd: "8px" });
    fireEvent.change(input, { target: { value: "80" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stored("padding")).toEqual({
      inlineStart: "80px",
      inlineEnd: "80px",
    });
    act(() => editor().undo());
    expect(stored("padding")).toBeUndefined();
  });

  it("puts back what was typed on Escape, still open, and closes on the next", () => {
    mount(SECTION());
    const input = custom("Sides");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "80" } });
    expect(stored("padding")).toEqual({
      inlineStart: "80px",
      inlineEnd: "80px",
    });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(stored("padding")).toBeUndefined();
    expect(input.isConnected).toBe(true);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.isConnected).toBe(false);
    expect(document.activeElement).toBe(picker("Padding", "Sides"));
  });

  it("leaves Enter on its unit menu to the menu", () => {
    mount(SECTION());
    const input = custom("Sides");
    fireEvent.change(input, { target: { value: "24" } });
    const unit = within(rowOf("Padding", "Sides")).getByRole("combobox", {
      name: /^Unit for/,
    });
    fireEvent.keyDown(unit, { key: "Enter" });
    expect(input.isConnected).toBe(true);
  });

  it("gives focus back to the picker on Enter", () => {
    mount(SECTION());
    const input = custom("Top & bottom");
    fireEvent.change(input, { target: { value: "24" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(document.activeElement).toBe(picker("Padding", "Top & bottom"));
  });
});

describe("a Section's stored step away from its Normal state", () => {
  it("is in force from the block, with no dot and no Reset, as Hover is edited", () => {
    editedState = "hover";
    mount(
      pageOf(nodeOf("s", "core/section", { props: { paddingPreset: "roomy" } }))
    );
    expect(shown("Padding", "Top & bottom")).toBe("Roomy · this block");
    expect(dotted("Padding", "Top & bottom")).toBe(false);
    expect(
      within(rowOf("Padding", "Top & bottom")).queryByRole("button", {
        name: /^Reset/,
      })
    ).toBeNull();
  });
});

describe("Reset beside a row, for the keyboard", () => {
  it("gives focus back to the row's picker", () => {
    mount(
      pageOf(
        nodeOf("s", "core/section", {
          styles: at({ padding: { inlineStart: "24px", inlineEnd: "24px" } }),
        })
      )
    );
    fireEvent.click(
      within(rowOf("Padding", "Sides")).getByRole("button", {
        name: "Reset Sides padding",
      })
    );
    expect(document.activeElement).toBe(picker("Padding", "Sides"));
  });
});

describe("the dot, as a screen reader hears the row", () => {
  it("is part of the picker's name while the value is set here", () => {
    mount(SECTION());
    choose("Padding", "Top & bottom", /^Roomy/);
    const named = picker("Padding", "Top & bottom")
      .getAttribute("aria-labelledby")
      ?.split(" ")
      .map(
        id =>
          document.getElementById(id)?.getAttribute("aria-label") ??
          document.getElementById(id)?.textContent
      )
      .join(" ");
    expect(named).toBe("Top & bottom Roomy Set on this block");
  });
});

describe("Link sides over a value the top only shows", () => {
  it("gives the bottom the top's value in force, not what lies under the bottom's own", () => {
    // A shared style pads the top 8px and the bottom 16px; the block's own
    // bottom is 32px.
    library = [
      {
        id: "cls-roomy",
        slug: "roomy",
        label: "Roomy card",
        orderIndex: 0,
        styles: at({ padding: { blockStart: "8px", blockEnd: "16px" } }),
      } as NamedClass,
    ];
    mount(
      pageOf(
        nodeOf("s", "core/box", {
          classes: ["cls-roomy"],
          styles: at({ padding: { blockEnd: "32px" } }),
        })
      )
    );
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    );
    expect(shown("Padding", "Top")).toBe("8 px · Roomy card");
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Link sides/ })
    );
    expect(stored("padding")).toEqual({ blockEnd: "8px" });
    expect(shown("Padding", "Top & bottom")).not.toBe("Mixed");
  });

  it("takes the bottom's own value off where what lies under it already matches", () => {
    mount(
      pageOf(
        nodeOf("s", "core/section", {
          styles: at({ padding: { blockEnd: "32px" } }),
        })
      )
    );
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Set each side/ })
    );
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: /Link sides/ })
    );
    expect(stored("padding")).toBeUndefined();
    expect(shown("Padding", "Top & bottom")).toBe("Normal · site default");
  });
});

describe("the gap's value in force, with a gap set", () => {
  it("is the gap set, not the type's default, once rows and columns are set apart", () => {
    render(
      <Host
        page={pageOf(
          nodeOf("s", "core/box", {
            styles: at({ display: "grid", gap: "40px" }),
          })
        )}
      />
    );
    act(() => editor().select("s"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Style/ }));
    const layout = screen.getByRole("button", { name: /^Layout/ });
    if (layout.getAttribute("aria-expanded") !== "true")
      fireEvent.click(layout);
    fireEvent.click(
      screen.getByRole("button", { name: "Set rows and columns apart" })
    );
    for (const name of ["Row gap", "Column gap"]) {
      const row = [
        ...document.querySelectorAll(".nx-style-inspector__field-label-text"),
      ]
        .find(each => each.textContent === name)
        ?.closest(".nx-inspector__field");
      expect(row, name).toBeDefined();
      expect(row?.textContent).not.toContain("Default gap");
    }
  });
});

describe("a refused custom number", () => {
  it("keeps the number open on Enter, with why, to be corrected", () => {
    mount(SECTION());
    choose("Padding", "Sides", /^Custom…/);
    const input = within(rowOf("Padding", "Sides")).getByRole("textbox", {
      name: "Sides",
    });
    fireEvent.change(input, { target: { value: "-24" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.isConnected).toBe(true);
    expect(within(group("Padding")).getByRole("alert").textContent).not.toBe(
      ""
    );
    expect(stored("padding")).toBeUndefined();
  });

  it("marks the number invalid as it is typed, described by why", () => {
    mount(SECTION());
    choose("Padding", "Sides", /^Custom…/);
    const input = within(rowOf("Padding", "Sides")).getByRole("textbox", {
      name: "Sides",
    });
    // A unit on its way in, as a person types "24px".
    fireEvent.change(input, { target: { value: "24p" } });
    // The field itself says it holds a value that was refused, and a screen
    // reader hears why from the line under the rows.
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const why = within(group("Padding")).getByRole("alert");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(
      why.id
    );
    // The unit typed whole: a value the rows take clears the mark.
    fireEvent.change(input, { target: { value: "24px" } });
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("a side holding the variable the other side is in force from", () => {
  it("reads as one value, set here, not Mixed", () => {
    mount(
      pageOf(
        nodeOf("s", "core/section", {
          styles: at({ padding: { blockEnd: { $token: "space.section-y" } } }),
        })
      )
    );
    expect(shown("Padding", "Top & bottom")).toBe("Normal");
    expect(dotted("Padding", "Top & bottom")).toBe(true);
  });
});

describe("a row whose value in force is a site variable no step names", () => {
  it("names the variable, never the CSS that reads it", () => {
    // A Button's padding is its own site variables, which no padding list
    // offers: "Button padding (top and bottom)", not var(--site-…).
    mount(pageOf(nodeOf("b", "core/button")), "b");
    expect(shown("Padding", "Top & bottom")).toMatch(
      /^Button padding \(top and bottom\) · /
    );
    expect(shown("Padding", "Sides")).toMatch(/^Button padding \(sides\) · /);
    expect(group("Padding").textContent).not.toContain("var(");
  });

  it("says a keyword as written, and CSS no name reads in words", () => {
    // A centred block's sides: "auto" is a value a person reads, kept.
    mount(
      pageOf(
        nodeOf("s", "core/section", {
          styles: at({
            margin: { inlineStart: "auto", inlineEnd: "auto" },
            padding: {
              blockStart: "calc(1rem + 2px)",
              blockEnd: "calc(1rem + 2px)",
            },
          }),
        })
      )
    );
    expect(shown("Margin", "Sides")).toBe("Custom · auto");
    expect(shown("Padding", "Top & bottom")).toBe("Custom · CSS value");
  });
});

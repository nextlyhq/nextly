// @vitest-environment jsdom

/**
 * A container's Arrange in Style › Layout: Stack, Row or Grid in plain words,
 * the rows each offers in order, what each writes, and the values a change
 * leaves unused. The editor is the real one, so what Arrange writes is what
 * it reads back, and undo is the store's own.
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
  type StyleState,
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
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: "md", label: "Tablet", maxWidth: 1024 },
    { id: "sm", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
} as BreakpointSet;

function nodeOf(
  styles?: BlockNode["styles"],
  type: string = "core/box"
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id: "box",
    type,
    version: block.version,
    props: {},
    ...(styles === undefined ? {} : { styles }),
  } as BlockNode;
}

function pageOf(styles?: BlockNode["styles"], type?: string): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [nodeOf(styles, type)],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

/** Whether "Show CSS names" is on for the next mount; off, as by default. */
let cssNamesShown = false;
afterEach(() => {
  cssNamesShown = false;
});

function Host({
  page,
  device,
}: {
  page: BlockDocument;
  device: string;
}): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  const cssNames = React.useMemo(
    () => ({ shown: cssNamesShown, set: () => {} }),
    []
  );
  // The State menu, as the shell lends it.
  const [styleState, setStyleState] = React.useState<StyleState>("base");
  return (
    <CssNamesContext.Provider value={cssNames}>
      <InspectorPanel
        editor={state}
        breakpoints={BREAKPOINTS}
        breakpoint={device}
        styleState={{ state: styleState, onChange: setStyleState }}
      />
    </CssNamesContext.Provider>
  );
}

/** The Box selected, its Style tab open on Layout, at a device. */
function mount(
  styles?: BlockNode["styles"],
  device: string = BASE_BREAKPOINT,
  type?: string
): { at: (device: string) => void } {
  const page = pageOf(styles, type);
  const { rerender } = render(<Host page={page} device={device} />);
  act(() => editor().select("box"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  openLayout();
  return {
    at: next => {
      rerender(<Host page={page} device={next} />);
      openLayout();
    },
  };
}

function openLayout(): void {
  const header = document.querySelector<HTMLElement>(
    '[role="tabpanel"]:not([hidden]) [data-section="layout"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** What the Box stores at a device, base state. */
function stored(device: string = BASE_BREAKPOINT): Record<string, unknown> {
  const node = findNode(editor().document.nodes, "box");
  const styles = node?.styles as
    | Record<string, Record<string, Record<string, unknown>>>
    | undefined;
  return styles?.base?.[device] ?? {};
}

function arrange(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[data-control="arrange"]');
  if (found === null) throw new Error("no Arrange");
  return found;
}

function group(name: string): HTMLElement {
  return within(arrange()).getByRole("radiogroup", { name });
}

function choose(name: string, option: string): void {
  fireEvent.click(within(group(name)).getByRole("radio", { name: option }));
}

function marked(name: string, option: string): string | null {
  return within(group(name))
    .getByRole("radio", { name: option })
    .getAttribute("aria-checked");
}

/** The names of Arrange's rows, in order. */
/** Each row's name: a style field's label words, or the row's label. */
function rowNames(): string[] {
  return [
    ...arrange().querySelectorAll<HTMLElement>(
      ":scope .nx-inspector__field > :is(label, .nx-inspector__field-name)"
    ),
  ].map(
    each =>
      (
        each.querySelector(".nx-style-inspector__field-label-text") ?? each
      ).textContent?.trim() ?? ""
  );
}

function cssLine(): string | null | undefined {
  return arrange().querySelector(".nx-arrange__css")?.textContent;
}

describe("Arrange on a new Box", () => {
  it("marks Stack, with what it writes under it", () => {
    cssNamesShown = true;
    mount();
    expect(marked("Arrange", "Stack")).toBe("true");
    expect(cssLine()).toBe("display: block");
  });

  it("writes no CSS line under it while Show CSS names is off", async () => {
    mount();
    choose("Arrange", "Row");
    expect(arrange().querySelector(".nx-arrange__css")).toBeNull();
    expect(arrange().textContent).not.toContain("display: flex");
    // Hover still says what a choice writes.
    const row = within(group("Arrange")).getByRole("radio", { name: "Row" });
    fireEvent.pointerMove(row);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain("display: flex");
  });

  it("writes the CSS line under it while Show CSS names is on", () => {
    cssNamesShown = true;
    mount();
    choose("Arrange", "Row");
    expect(cssLine()).toBe("display: flex · flex-direction: row");
  });

  it("takes Display, Direction and Justify out of the raw rows", () => {
    mount();
    const section = document.querySelector<HTMLElement>(
      '[data-section="layout"]'
    )!;
    const raw = [
      ...section.querySelectorAll(".nx-style-inspector__field-label-text"),
    ]
      .filter(label => label.closest('[data-control="arrange"]') === null)
      .map(label => label.textContent);
    expect(raw).not.toContain("Display");
    expect(raw).not.toContain("Flex direction");
    expect(raw).not.toContain("Justify");
  });
});

describe("Arrange's explanation", () => {
  const line = (): string | null | undefined =>
    arrange().querySelector("[data-choice-line]")?.textContent;

  it("shows under Arrange only once the author chooses a way", () => {
    mount();
    expect(line()).toBeUndefined();
    choose("Arrange", "Row");
    expect(line()).toBe("Blocks side by side.");
    choose("Arrange", "Grid");
    expect(line()).toBe("Blocks in columns and rows.");
    choose("Arrange", "Stack");
    expect(line()).toBe("Blocks one under another.");
  });

  it("is each way's tooltip, above what it writes", async () => {
    mount();
    const grid = within(group("Arrange")).getByRole("radio", { name: "Grid" });
    fireEvent.pointerMove(grid);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain("Blocks in columns and rows.");
    expect(tip.textContent).toContain("display: grid");
  });
});

describe("Row", () => {
  it("writes a flex row and shows its rows in order", () => {
    cssNamesShown = true;
    mount();
    choose("Arrange", "Row");
    expect(stored()).toMatchObject({ display: "flex" });
    expect(cssLine()).toBe("display: flex · flex-direction: row");
    expect(rowNames()).toEqual([
      "Arrange",
      "Stack on",
      "Align",
      "Spread",
      "Gap",
      "Wrap onto new lines",
      "Reverse order",
    ]);
  });

  it("writes Spread, Wrap and Reverse order", () => {
    mount({ base: { base: { display: "flex" } } });
    choose("Spread", "Spread out");
    expect(stored().justifyContent).toBe("space-between");
    fireEvent.click(
      within(arrange()).getByRole("switch", { name: "Wrap onto new lines" })
    );
    expect(stored().flexWrap).toBe("wrap");
    fireEvent.click(
      within(arrange()).getByRole("switch", { name: "Reverse order" })
    );
    expect(stored().flexDirection).toBe("row-reverse");
  });

  it("stacks on a device, and still reads as Row there, without Wrap", () => {
    const panel = mount({ base: { base: { display: "flex" } } });
    fireEvent.change(within(arrange()).getByLabelText("Stack on"), {
      target: { value: "sm" },
    });
    expect(stored("sm").flexDirection).toBe("column");
    panel.at("sm");
    expect(marked("Arrange", "Row")).toBe("true");
    expect(rowNames()).not.toContain("Wrap onto new lines");
    // Top right at the stacked device goes by the column there.
    choose("Align", "Top right");
    expect(stored("sm")).toMatchObject({
      alignItems: "end",
      justifyContent: "start",
    });
  });
});

describe("Stack", () => {
  it("offers Align, Gap and Reverse order", () => {
    mount();
    expect(rowNames()).toEqual(["Arrange", "Align", "Gap", "Reverse order"]);
  });

  it("becomes a flex column for its Align, and still reads as Stack", () => {
    cssNamesShown = true;
    mount();
    choose("Align", "Center");
    expect(stored()).toMatchObject({
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
    });
    expect(marked("Arrange", "Stack")).toBe("true");
    expect(cssLine()).toBe("display: flex · flex-direction: column");
  });

  it("names the nine points and moves between them with the arrows", () => {
    mount();
    const points = within(group("Align")).getAllByRole("radio");
    expect(points.map(point => point.getAttribute("aria-label"))).toEqual([
      "Top left",
      "Top center",
      "Top right",
      "Middle left",
      "Center",
      "Middle right",
      "Bottom left",
      "Bottom center",
      "Bottom right",
    ]);
    expect(arrange().textContent).toContain("Fills the width");
    fireEvent.keyDown(points[0]!, { key: "ArrowDown" });
    expect(stored()).toMatchObject({
      alignItems: "start",
      justifyContent: "center",
    });
  });
});

describe("Grid", () => {
  it("shows no made-up width in an empty Minimum width: emptied, it is Auto", () => {
    mount();
    choose("Arrange", "Grid");
    expect(
      (within(arrange()).getByLabelText("How many") as HTMLInputElement)
        .placeholder
    ).toBe("Auto");
    choose("Columns", "As many as fit");
    expect(
      (within(arrange()).getByLabelText("Minimum width") as HTMLInputElement)
        .placeholder
    ).toBe("Auto");
  });

  it("offers columns by number or as many as fit, and rows apart", () => {
    mount();
    choose("Arrange", "Grid");
    expect(stored().display).toBe("grid");
    expect(rowNames().slice(0, 3)).toEqual(["Arrange", "Columns", "How many"]);
    const count = within(arrange()).getByLabelText("How many");
    fireEvent.change(count, { target: { value: "3" } });
    fireEvent.blur(count);
    expect(stored().gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    choose("Columns", "As many as fit");
    expect(stored().gridTemplateColumns).toBe(
      "repeat(auto-fill, minmax(12rem, 1fr))"
    );
    expect(
      (within(arrange()).getByLabelText("Minimum width") as HTMLInputElement)
        .value
    ).toBe("12rem");
    fireEvent.click(
      within(arrange()).getByRole("button", {
        name: "Set rows and columns apart",
      })
    );
    expect(rowNames()).toContain("Row gap");
    expect(rowNames()).toContain("Column gap");
    expect(rowNames()).not.toContain("Gap");
  });
});

describe("the space between a container's blocks", () => {
  /** The hint a row's label shows on hover. */
  async function hintOf(name: string): Promise<string> {
    const label = [
      ...arrange().querySelectorAll<HTMLElement>(
        ".nx-style-inspector__field-label-text"
      ),
    ].find(each => each.textContent?.trim() === name);
    const field = label?.closest<HTMLElement>(".nx-inspector__field");
    if (field === null || field === undefined) throw new Error(`no ${name}`);
    fireEvent.pointerMove(field);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    const text = tip.textContent ?? "";
    fireEvent.pointerLeave(field);
    fireEvent.keyDown(document.body, { key: "Escape" });
    return text;
  }

  /** The Gap field's number box. */
  function gapInput(): HTMLInputElement {
    const label = [
      ...arrange().querySelectorAll<HTMLElement>(
        ".nx-style-inspector__field-label-text"
      ),
    ].find(each => each.textContent?.trim() === "Gap");
    const input = label
      ?.closest<HTMLElement>(".nx-inspector__field")
      ?.querySelector<HTMLInputElement>("input");
    if (input === null || input === undefined) throw new Error("no Gap box");
    return input;
  }

  it("writes a Stack's gap alone, at every device, and it stays a Stack", () => {
    cssNamesShown = true;
    for (const device of [BASE_BREAKPOINT, "md", "sm"]) {
      mount(undefined, device);
      const input = gapInput();
      act(() => input.focus());
      fireEvent.change(input, { target: { value: "48" } });
      fireEvent.keyDown(input, { key: "Enter" });
      // The gap and nothing else: no display, no direction, at this device
      // or any other.
      expect(stored(device), device).toEqual({ gap: "48px" });
      const node = findNode(editor().document.nodes, "box");
      expect(JSON.stringify(node?.styles), device).not.toMatch(
        /display|flexDirection/
      );
      expect(marked("Arrange", "Stack"), device).toBe("true");
      expect(cssLine(), device).toBe("display: block");
      // Nothing says the gap is unused: in block flow it spaces the blocks.
      expect(arrange().querySelector(".nx-arrange__unused"), device).toBeNull();
      cleanup();
    }
  });

  it("still lays out a Stack that spaces nothing in flow as a flex column for its gap", () => {
    // An Accordion is a grid by default and has no gap of its own in block
    // flow, so a gap set on it as a Stack would reach no block.
    mount(
      { base: { base: { display: "block" } } },
      BASE_BREAKPOINT,
      "core/accordion"
    );
    const input = gapInput();
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "24" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stored()).toEqual({
      display: "flex",
      flexDirection: "column",
      gap: "24px",
    });
  });

  it("is called Gap on a Stack, a Row and a Grid, with its hint", async () => {
    for (const mode of ["Stack", "Row", "Grid"]) {
      mount();
      if (mode !== "Stack") choose("Arrange", mode);
      expect(rowNames()).toContain("Gap");
      expect(rowNames()).not.toContain("Space between");
      expect(await hintOf("Gap")).toContain("Space between the blocks inside");
      cleanup();
    }
  });

  it("is called Row gap and Column gap when a Grid sets them apart, with the hint", async () => {
    mount({ base: { base: { display: "grid" } } });
    fireEvent.click(
      within(arrange()).getByRole("button", {
        name: "Set rows and columns apart",
      })
    );
    expect(rowNames()).toContain("Row gap");
    expect(rowNames()).toContain("Column gap");
    expect(await hintOf("Row gap")).toContain(
      "Space between the blocks inside"
    );
    expect(await hintOf("Column gap")).toContain(
      "Space between the blocks inside"
    );
  });
});

describe("Align while Spread is on", () => {
  const SPREAD_NOTE =
    "Spread is on, so blocks are spread along the row. Choose Packed to place them left, center or right.";
  const points = () => within(group("Align")).getAllByRole("radio");
  /** The words a control is described by. */
  const describedAs = (element: HTMLElement) =>
    (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter(Boolean)
      .map(id => document.getElementById(id)?.textContent ?? "")
      .join(" ");

  it("marks its points not in use along the row, and says to choose Packed", () => {
    mount({
      base: { base: { display: "flex", justifyContent: "space-between" } },
    });
    expect(points()).toHaveLength(9);
    for (const point of points()) {
      expect(point.getAttribute("data-not-in-use")).toBe("x");
    }
    expect(describedAs(group("Align"))).toBe(SPREAD_NOTE);
  });

  it("keeps them marked, and the note, whichever point is pressed", () => {
    mount({
      base: { base: { display: "flex", justifyContent: "space-between" } },
    });
    for (let at = 0; at < 9; at += 1) {
      fireEvent.click(points()[at]!);
      expect(stored().justifyContent).toBe("space-between");
      for (const point of points()) {
        expect(point.getAttribute("data-not-in-use")).toBe("x");
      }
      expect(describedAs(group("Align"))).toContain(SPREAD_NOTE);
    }
  });

  it("marks the top-to-bottom places where a stacked Row spreads down the column", () => {
    const panel = mount({
      base: { base: { display: "flex", justifyContent: "space-between" } },
    });
    fireEvent.change(within(arrange()).getByLabelText("Stack on"), {
      target: { value: "sm" },
    });
    panel.at("sm");
    for (const point of points()) {
      expect(point.getAttribute("data-not-in-use")).toBe("y");
    }
    expect(describedAs(group("Align"))).toBe(
      "Spread is on, so blocks are spread from top to bottom. Choose Packed to place them top, middle or bottom."
    );
  });

  it("says why a press moves nothing, and stores only the place CSS can hold", () => {
    const NOTHING_MOVES =
      "Nothing moves: Spread is on. Choose Packed, then pick left, center or right.";
    mount({
      base: { base: { display: "flex", justifyContent: "space-between" } },
    });
    const press = (name: string) =>
      fireEvent.click(within(group("Align")).getByRole("radio", { name }));
    // Middle left moves the blocks to the middle: no line.
    press("Middle left");
    expect(stored()).toMatchObject({
      justifyContent: "space-between",
      alignItems: "center",
    });
    expect(arrange().textContent).not.toContain(NOTHING_MOVES);
    // Middle right differs only where Spread holds: nothing moves, and
    // nothing new is stored, so the panel says why.
    const before = { ...stored() };
    press("Middle right");
    expect(stored()).toEqual(before);
    expect(within(arrange()).getByRole("status").textContent).toBe(
      NOTHING_MOVES
    );
    // Top right moves them to the top: the line goes.
    press("Top right");
    expect(stored().alignItems).toBe("start");
    expect(arrange().textContent).not.toContain(NOTHING_MOVES);
  });

  it("says why a press moves nothing where a stacked Row spreads down the column", () => {
    const panel = mount({
      base: { base: { display: "flex", justifyContent: "space-between" } },
    });
    fireEvent.change(within(arrange()).getByLabelText("Stack on"), {
      target: { value: "sm" },
    });
    panel.at("sm");
    const press = (name: string) =>
      fireEvent.click(within(group("Align")).getByRole("radio", { name }));
    press("Top right");
    expect(within(arrange()).queryByRole("status")).toBeNull();
    // Bottom right differs only from top to bottom, which Spread holds here.
    press("Bottom right");
    expect(within(arrange()).getByRole("status").textContent).toBe(
      "Nothing moves: Spread is on. Choose Packed, then pick top, middle or bottom."
    );
  });

  it("clears the line once Spread is Packed, and doesn't bring it back with Spread", () => {
    mount({
      base: {
        base: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        },
      },
    });
    fireEvent.click(
      within(group("Align")).getByRole("radio", { name: "Middle right" })
    );
    expect(within(arrange()).getByRole("status")).toBeDefined();
    choose("Spread", "Packed");
    expect(within(arrange()).queryByRole("status")).toBeNull();
    choose("Spread", "Spread out");
    expect(within(arrange()).queryByRole("status")).toBeNull();
  });

  it("clears the line on another device", () => {
    const panel = mount({
      base: {
        base: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        },
      },
    });
    fireEvent.click(
      within(group("Align")).getByRole("radio", { name: "Middle right" })
    );
    expect(within(arrange()).getByRole("status")).toBeDefined();
    panel.at("md");
    expect(within(arrange()).queryByRole("status")).toBeNull();
  });

  it("says why an arrow key moves nothing, but not at the grid's edge", () => {
    mount({
      base: {
        base: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "start",
        },
      },
    });
    // Spread reads the row's start: Top left is the point in force.
    const chosen = within(group("Align")).getByRole("radio", {
      name: "Top left",
    });
    expect(chosen.getAttribute("aria-checked")).toBe("true");
    // ArrowLeft and ArrowUp at the first point stay on it: no change tried.
    fireEvent.keyDown(chosen, { key: "ArrowLeft" });
    fireEvent.keyDown(chosen, { key: "ArrowUp" });
    expect(within(arrange()).queryByRole("status")).toBeNull();
    // ArrowRight tries Top center, which differs only where Spread holds.
    fireEvent.keyDown(chosen, { key: "ArrowRight" });
    expect(within(arrange()).getByRole("status").textContent).toContain(
      "Nothing moves"
    );
  });

  it("writes nothing for a press that moves nothing, so an inherited Align keeps cascading", () => {
    const panel = mount({
      base: {
        base: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        },
      },
    });
    panel.at("sm");
    fireEvent.click(
      within(group("Align")).getByRole("radio", { name: "Middle right" })
    );
    expect(within(arrange()).getByRole("status")).toBeDefined();
    // Mobile still takes Desktop's values: no override was written there.
    expect(stored("sm")).toEqual({});
  });

  it("clears the line in another state", () => {
    mount({
      base: {
        base: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        },
      },
    });
    fireEvent.click(
      within(group("Align")).getByRole("radio", { name: "Middle right" })
    );
    expect(within(arrange()).getByRole("status")).toBeDefined();
    fireEvent.pointerDown(screen.getByRole("button", { name: /^State/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Hover/ }));
    openLayout();
    expect(within(arrange()).queryByRole("status")).toBeNull();
  });

  it("still writes a press that ends the stretch: Top right from stretched blocks moves them", () => {
    for (const alignItems of ["stretch", undefined]) {
      mount({
        base: {
          base: {
            display: "flex",
            justifyContent: "space-between",
            ...(alignItems === undefined ? {} : { alignItems }),
          },
        },
      });
      fireEvent.click(
        within(group("Align")).getByRole("radio", { name: "Top right" })
      );
      expect(stored().alignItems).toBe("start");
      expect(within(arrange()).queryByRole("status")).toBeNull();
      cleanup();
    }
  });

  it("clears the line when another Spread choice is chosen", () => {
    mount({
      base: {
        base: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        },
      },
    });
    fireEvent.click(
      within(group("Align")).getByRole("radio", { name: "Middle right" })
    );
    expect(within(arrange()).getByRole("status")).toBeDefined();
    choose("Spread", "Space around");
    expect(within(arrange()).queryByRole("status")).toBeNull();
  });

  it("marks nothing while Spread is Packed", () => {
    mount({ base: { base: { display: "flex" } } });
    for (const point of points()) {
      expect(point.hasAttribute("data-not-in-use")).toBe(false);
    }
    expect(arrange().textContent).not.toContain("Spread is on");
  });
});

describe("settings a change leaves unused", () => {
  it("are kept and said, and Clear removes them in one undoable step", () => {
    mount({ base: { base: { display: "flex", flexWrap: "wrap" } } });
    choose("Arrange", "Grid");
    expect(
      arrange().querySelector(".nx-arrange__unused")?.textContent
    ).toContain("1 setting from Row isn't used");
    // Kept, and not listed as if it applied.
    expect(stored().flexWrap).toBe("wrap");
    expect(rowNames()).not.toContain("Wrap onto new lines");
    fireEvent.click(within(arrange()).getByRole("button", { name: "Clear" }));
    expect(stored().flexWrap).toBeUndefined();
    expect(arrange().querySelector(".nx-arrange__unused")).toBeNull();
    act(() => editor().undo());
    expect(stored().flexWrap).toBe("wrap");
    expect(arrange().querySelector(".nx-arrange__unused")).not.toBeNull();
  });
});

describe("a combination with no plain words", () => {
  it("reads as Custom with its raw rows, and Use plain controls rewrites it", () => {
    mount({ base: { base: { display: "inline-flex" } } });
    for (const radio of within(group("Arrange")).getAllByRole("radio")) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
    }
    expect(arrange().textContent).toContain("Arrange: Custom");
    // Custom's line is words, not code: it stays with Show CSS names off.
    expect(cssLine()).toBe("Set in CSS: the rows below hold it.");
    const section = document.querySelector<HTMLElement>(
      '[data-section="layout"]'
    )!;
    expect(section.textContent).toContain("Display");
    fireEvent.click(
      within(arrange()).getByRole("button", { name: "Use plain controls" })
    );
    expect(stored().display).toBe("flex");
    expect(marked("Arrange", "Row")).toBe("true");
  });
});

describe("a block whose layout isn't offered", () => {
  it("keeps a stored Display as its clear-only raw row, with no Arrange", () => {
    // A Heading has no layout of its own; a Display stored on it still shows,
    // to be cleared.
    mount(
      { base: { base: { display: "flex" } } },
      BASE_BREAKPOINT,
      "core/heading"
    );
    expect(document.querySelector('[data-control="arrange"]')).toBeNull();
    expect(document.querySelector('[data-property="display"]')).not.toBeNull();
  });
});

describe("rows and columns set apart", () => {
  it("stay drawn in a Row, where they still apply", () => {
    mount({
      base: {
        base: { display: "flex", rowGap: "8px", columnGap: "4px" },
      },
    });
    expect(marked("Arrange", "Row")).toBe("true");
    expect(rowNames()).toContain("Row gap");
    expect(rowNames()).toContain("Column gap");
  });
});

describe("a Grid's content spread", () => {
  it("keeps its raw row, which Grid's plain controls don't draw", () => {
    mount({ base: { base: { display: "grid", justifyContent: "center" } } });
    expect(marked("Arrange", "Grid")).toBe("true");
    expect(
      document.querySelector(
        '[data-section="layout"] [data-property="justifyContent"]'
      )
    ).not.toBeNull();
  });
});

describe("rows and columns set apart with a variable", () => {
  it("stay drawn in a Row, as they do with a length", () => {
    mount({
      base: {
        base: {
          display: "flex",
          rowGap: { $token: "space.large" },
        },
      },
    } as never);
    expect(rowNames()).toContain("Row gap");
  });
});

describe("a Row's Wrap and Spread, as drawn", () => {
  const ROW = { base: { base: { display: "flex" } } };
  const switchNamed = (name: string) =>
    within(arrange()).getByRole("switch", { name });
  /** A switch's state and look: what its styles are drawn by. */
  const looks = (element: HTMLElement) => ({
    state: element.getAttribute("data-state"),
    checked: element.getAttribute("aria-checked"),
    className: element.getAttribute("class"),
  });
  /** The words a control's hint shows on hover. */
  async function hintOn(element: HTMLElement): Promise<string> {
    fireEvent.pointerMove(element);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    const text = tip.textContent ?? "";
    fireEvent.pointerLeave(element);
    fireEvent.keyDown(document.body, { key: "Escape" });
    return text;
  }

  it("draws Wrap on and off as Reverse order is drawn, its hint kept", async () => {
    mount(ROW);
    const wrap = switchNamed("Wrap onto new lines");
    const reverse = switchNamed("Reverse order");
    expect(looks(wrap)).toEqual({ ...looks(reverse), state: "unchecked" });
    fireEvent.click(wrap);
    fireEvent.click(reverse);
    expect(looks(switchNamed("Wrap onto new lines"))).toEqual({
      ...looks(switchNamed("Reverse order")),
      state: "checked",
    });
    expect(await hintOn(switchNamed("Wrap onto new lines"))).toBe(
      "flex-wrap: wrap"
    );
  });

  it("shows Spread as four icons, each named and hinted by the CSS it writes", async () => {
    mount(ROW);
    const radios = within(group("Spread")).getAllByRole("radio");
    expect(radios.map(radio => radio.getAttribute("aria-label"))).toEqual([
      "Packed",
      "Spread out",
      "Space around",
      "Even",
    ]);
    // Icons, not words: nothing to squeeze the row's label.
    for (const radio of radios) {
      expect(radio.textContent).toBe("");
      expect(radio.querySelector("svg")).not.toBeNull();
    }
    expect(await hintOn(radios[1]!)).toContain("Spread out");
    expect(await hintOn(radios[1]!)).toContain(
      "justify-content: space-between"
    );
    expect(await hintOn(radios[3]!)).toContain("justify-content: space-evenly");
  });

  it("calls the choice Spread out, and the gap Gap", () => {
    mount(ROW);
    choose("Spread", "Spread out");
    expect(marked("Spread", "Spread out")).toBe("true");
    expect(arrange().textContent).toContain(
      "Spread is on, so blocks are spread along the row. Choose Packed to place them left, center or right."
    );
    expect(
      within(group("Spread")).queryByRole("radio", { name: "Space between" })
    ).toBeNull();
    // The gap is named Gap, so "Space between" names nothing here.
    expect(rowNames()).toContain("Gap");
    expect(rowNames()).not.toContain("Space between");
  });

  it("points Packed where the blocks pack: at Align's place, or the row's own start", () => {
    const packedIcon = () =>
      within(group("Spread"))
        .getByRole("radio", { name: "Packed" })
        .getAttribute("data-icon");
    mount(ROW);
    expect(packedIcon()).toBe("AlignHorizontalJustifyStart");
    choose("Align", "Top center");
    expect(packedIcon()).toBe("AlignHorizontalJustifyCenter");
    cleanup();
    // Reversed, the row starts at its right edge, where Packed puts them.
    mount({
      base: { base: { display: "flex", flexDirection: "row-reverse" } },
    });
    expect(packedIcon()).toBe("AlignHorizontalJustifyEnd");
  });

  it("moves and chooses with the arrow keys, marking the chosen one", () => {
    mount(ROW);
    const packed = within(group("Spread")).getByRole("radio", {
      name: "Packed",
    });
    fireEvent.keyDown(packed, { key: "ArrowRight" });
    expect(stored().justifyContent).toBe("space-between");
    expect(marked("Spread", "Spread out")).toBe("true");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Spread out"
    );
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(marked("Spread", "Packed")).toBe("true");
  });
});

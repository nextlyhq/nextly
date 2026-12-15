// @vitest-environment jsdom

/**
 * A border's width as one value with "Same on all sides", drawn in the real
 * Style panel against a real editor's document: one field writes all four
 * sides, turning the toggle off lists Top, Right, Bottom and Left, sides
 * that differ open with it off, and what is stored, and so drawn on the
 * page, is the four sides it always was.
 *
 * @module one-border-width.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  compileStyleValues,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import { applyOp, type BuilderOp } from "../../ops";

import { StyleInspectorPanel } from "./style-inspector-panel";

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

afterEach(() => {
  cleanup();
  clearBlocks();
});

const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;
const RTL = { writingMode: "horizontal-tb", direction: "rtl" } as const;

function documentOf(type: string, styles?: NodeStyles): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type,
        version: 1,
        props: {},
        ...(styles === undefined ? {} : { styles }),
      },
    ] as BlockNode[],
  } as BlockDocument;
}

function editorFor(
  document: BlockDocument
): EditorState & { applyAll: ReturnType<typeof vi.fn> } {
  return {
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
  } as unknown as EditorState & { applyAll: ReturnType<typeof vi.fn> };
}

/** A box offering a border, drawn with its border's width stored as given. */
function mount(
  width?: Record<string, string>,
  orientation: typeof LTR | typeof RTL | undefined = LTR
) {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: { label: "Box" },
        props: {},
        supports: { border: true },
        render: () => null,
      },
    ] as never,
    { source: "one-border-width-test" }
  );
  const editor = editorFor(
    documentOf(
      "acme/box",
      width === undefined
        ? undefined
        : ({ base: { [BASE_BREAKPOINT]: { border: { width } } } } as NodeStyles)
    )
  );
  render(
    <StyleInspectorPanel
      editor={editor}
      {...(orientation === undefined ? {} : { sideOrientation: orientation })}
    />
  );
  return editor;
}

/** The border's row, its section opened. */
function border() {
  const row = () =>
    document.querySelector<HTMLElement>('[data-property="border"]');
  if (row() === null) {
    fireEvent.click(screen.getByRole("button", { name: /^Border/ }));
  }
  const found = row();
  if (found === null) throw new Error("no border row");
  return within(found);
}

const toggle = () =>
  border().getByRole("button", { name: "Same on all sides" });

/** The visible names of the border's fields, in the order drawn. */
const labels = () =>
  Array.from(
    document.querySelectorAll(
      '[data-property="border"] .nx-style-inspector__field-label-text'
    )
  ).map(label => label.textContent);

/** The border width the panel's one write leaves stored. */
function widthWritten(
  editor: EditorState & { applyAll: ReturnType<typeof vi.fn> }
): unknown {
  expect(editor.applyAll).toHaveBeenCalledTimes(1);
  const ops = editor.applyAll.mock.calls[0]?.[0] as BuilderOp[];
  let document = editor.document;
  for (const op of ops) document = applyOp(document, op).document;
  const styles = (document.nodes[0] as BlockNode).styles as
    | Record<string, Record<string, { border?: { width?: unknown } }>>
    | undefined;
  return styles?.base?.[BASE_BREAKPOINT]?.border?.width;
}

const EVERY_SIDE = (value: string) => ({
  blockStart: value,
  blockEnd: value,
  inlineStart: value,
  inlineEnd: value,
});

describe("one border width", () => {
  it("is one Width field with Same on all sides pressed, by default", () => {
    mount();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(labels()).toEqual(["Width", "Style", "Color"]);
  });

  it("writes all four sides from the one value, in one edit", () => {
    const editor = mount();
    const field = border().getByLabelText("Width");
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.blur(field);
    expect(widthWritten(editor)).toEqual(EVERY_SIDE("2px"));
  });

  it("shows four equal sides as their one value", () => {
    mount(EVERY_SIDE("3px"));
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect((border().getByLabelText("Width") as HTMLInputElement).value).toBe(
      "3"
    );
  });

  it("clears all four sides at once from the one value's Reset", () => {
    const editor = mount(EVERY_SIDE("3px"));
    fireEvent.click(
      border().getByRole("button", { name: /^Reset Border width/ })
    );
    expect(widthWritten(editor)).toBeUndefined();
  });
});

describe("Same on all sides turned off", () => {
  it("lists Top, Right, Bottom and Left, in that order", () => {
    const editor = mount();
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(labels()).toEqual([
      "Top",
      "Right",
      "Bottom",
      "Left",
      "Style",
      "Color",
    ]);
    // Turning it off writes nothing: the sides are stored one by one already.
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("lists them in the same order on a right-to-left element", () => {
    mount(undefined, RTL);
    fireEvent.click(toggle());
    expect(labels().slice(0, 4)).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("changes only the side edited", () => {
    const editor = mount(EVERY_SIDE("2px"));
    fireEvent.click(toggle());
    const top = border().getByLabelText("Top");
    fireEvent.change(top, { target: { value: "4" } });
    fireEvent.blur(top);
    expect(widthWritten(editor)).toEqual({
      ...EVERY_SIDE("2px"),
      blockStart: "4px",
    });
  });
});

describe("sides that differ", () => {
  const differing = { ...EVERY_SIDE("2px"), blockStart: "4px" };

  it("open with the toggle off, saying so", () => {
    mount(differing);
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(border().getByText("Sides differ")).toBeDefined();
    expect(labels().slice(0, 4)).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("turn the toggle off when they come to differ while it is drawn", () => {
    // An undo, or an edit from elsewhere, leaves the selection as it was.
    registerBlocks(
      [
        {
          name: "acme/box",
          version: 1,
          description: "A box.",
          example: { props: {} },
          editor: { label: "Box" },
          props: {},
          supports: { border: true },
          render: () => null,
        },
      ] as never,
      { source: "one-border-width-test" }
    );
    const styled = (width: Record<string, string>) =>
      editorFor(
        documentOf("acme/box", {
          base: { [BASE_BREAKPOINT]: { border: { width } } },
        } as NodeStyles)
      );
    const view = render(
      <StyleInspectorPanel
        editor={styled(EVERY_SIDE("2px"))}
        sideOrientation={LTR}
      />
    );
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    view.rerender(
      <StyleInspectorPanel editor={styled(differing)} sideOrientation={LTR} />
    );
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(labels().slice(0, 4)).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("open with the toggle off where only one side is set", () => {
    mount({ blockEnd: "1px" });
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  it("take Top's value on every side when linked again, in one edit", () => {
    const editor = mount(differing);
    fireEvent.click(toggle());
    expect(widthWritten(editor)).toEqual(EVERY_SIDE("4px"));
  });
});

/** A box offering a border, drawn with its radius stored as given. */
function mountRadius(
  radius?: string | Record<string, string | Record<string, string>>
) {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: { label: "Box" },
        props: {},
        supports: { border: true },
        render: () => null,
      },
    ] as never,
    { source: "one-border-width-test" }
  );
  const editor = editorFor(
    documentOf(
      "acme/box",
      radius === undefined
        ? undefined
        : ({
            base: { [BASE_BREAKPOINT]: { borderRadius: radius } },
          } as NodeStyles)
    )
  );
  render(<StyleInspectorPanel editor={editor} sideOrientation={LTR} />);
  if (document.querySelector('[data-property="borderRadius"]') === null) {
    fireEvent.click(screen.getByRole("button", { name: /^Border/ }));
  }
  return editor;
}

const radiusRow = () => {
  const row = document.querySelector<HTMLElement>(
    '[data-property="borderRadius"]'
  );
  if (row === null) throw new Error("no radius row");
  return row;
};
const form = () =>
  within(radiusRow()).getByRole("radiogroup", { name: /radius/i });
const formChecked = () =>
  within(form())
    .getAllByRole("radio")
    .filter(radio => radio.getAttribute("aria-checked") === "true")
    // Each form is an icon, named by its word.
    .map(radio => radio.getAttribute("aria-label"));
const radiusInputs = () =>
  Array.from(
    radiusRow().querySelectorAll<HTMLInputElement>(
      ".nx-inspector__field:not([data-form-choice]) input"
    )
  );

/** The radius the panel's one write leaves stored. */
function radiusWritten(
  editor: EditorState & { applyAll: ReturnType<typeof vi.fn> }
): unknown {
  expect(editor.applyAll).toHaveBeenCalledTimes(1);
  const ops = editor.applyAll.mock.calls[0]?.[0] as BuilderOp[];
  let next = editor.document;
  for (const op of ops) next = applyOp(next, op).document;
  const styles = (next.nodes[0] as BlockNode).styles as
    | Record<string, Record<string, { borderRadius?: unknown }>>
    | undefined;
  return styles?.base?.[BASE_BREAKPOINT]?.borderRadius;
}

const EVERY_CORNER = (value: string) => ({
  startStart: value,
  startEnd: value,
  endStart: value,
  endEnd: value,
});

describe("a radius's All | Corners, working as the border's toggle does", () => {
  it("keeps its words, All and Corners, as its icons' names", () => {
    mountRadius();
    expect(
      within(form())
        .getAllByRole("radio")
        .map(radio => radio.getAttribute("aria-label"))
    ).toEqual(["All", "Corners"]);
    expect(formChecked()).toEqual(["All"]);
  });

  it("opens four equal corners as All, showing their one value", () => {
    mountRadius(EVERY_CORNER("6px"));
    expect(formChecked()).toEqual(["All"]);
    expect(radiusInputs().map(input => input.value)).toEqual(["6"]);
  });

  it("writes the one value over equal corners to all four, keeping them corners", () => {
    const editor = mountRadius(EVERY_CORNER("6px"));
    const [one] = radiusInputs();
    if (one === undefined) throw new Error("no radius field");
    fireEvent.change(one, { target: { value: "8" } });
    fireEvent.blur(one);
    expect(radiusWritten(editor)).toEqual(EVERY_CORNER("8px"));
  });

  it("opens corners that differ as Corners", () => {
    mountRadius({ ...EVERY_CORNER("6px"), startStart: "12px" });
    expect(formChecked()).toEqual(["Corners"]);
    expect(radiusInputs()).toHaveLength(4);
  });

  it("gives every corner the top left one's value when All is chosen again, in one edit", () => {
    const editor = mountRadius({ ...EVERY_CORNER("6px"), startStart: "12px" });
    fireEvent.click(within(form()).getByRole("radio", { name: "All" }));
    expect(radiusWritten(editor)).toEqual(EVERY_CORNER("12px"));
  });

  it("turned to Corners over equal corners, lists the four and writes nothing", () => {
    const editor = mountRadius(EVERY_CORNER("6px"));
    fireEvent.click(within(form()).getByRole("radio", { name: "Corners" }));
    expect(formChecked()).toEqual(["Corners"]);
    expect(radiusInputs().map(input => input.value)).toEqual([
      "6",
      "6",
      "6",
      "6",
    ]);
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("takes a variable as one radius, and keeps it on every corner", () => {
    // A variable is stored as a record too; it is still one radius.
    const token = { $token: "radius.card" };
    const editor = mountRadius(token);
    expect(formChecked()).toEqual(["All"]);
    fireEvent.click(within(form()).getByRole("radio", { name: "Corners" }));
    expect(radiusWritten(editor)).toEqual({
      startStart: token,
      startEnd: token,
      endStart: token,
      endEnd: token,
    });
  });

  it("says beside All | Corners when the switch could not be written", () => {
    // The page refuses the edit (at its size limit): the form stays, and
    // the reason is said where the author pressed.
    const editor = mountRadius("4px");
    editor.applyAll.mockImplementation(() => null);
    fireEvent.click(within(form()).getByRole("radio", { name: "Corners" }));
    expect(within(radiusRow()).getByRole("alert").textContent).toBe(
      "This edit could not be applied to the document."
    );
  });

  it("draws one radius and four equal corners the same on the page", () => {
    const drawn = (radius: unknown) =>
      compileStyleValues({ borderRadius: radius }, "").declarations;
    const one = drawn("6px");
    const four = drawn(EVERY_CORNER("6px"));
    // Each corner's radius is the one radius, whichever form holds it.
    expect(one).toEqual([{ property: "border-radius", value: "6px" }]);
    expect(four.map(each => each.value)).toEqual(["6px", "6px", "6px", "6px"]);
  });
});

describe("a Divider's one line", () => {
  it("keeps its Thickness alone, with no toggle", () => {
    registerBlocks(
      [
        {
          name: "core/divider",
          version: 1,
          description: "A line.",
          example: { props: {} },
          editor: { label: "Divider" },
          props: {},
          supports: { border: true },
          render: () => null,
        },
      ] as never,
      { source: "one-border-width-test" }
    );
    render(
      <StyleInspectorPanel
        editor={editorFor(documentOf("core/divider"))}
        sideOrientation={LTR}
      />
    );
    expect(
      border().queryByRole("button", { name: "Same on all sides" })
    ).toBeNull();
    expect(border().getByLabelText("Thickness")).toBeDefined();
  });
});

describe("what the page draws", () => {
  /** The declarations a stored border compiles to. */
  const drawn = (width: Record<string, string>) =>
    compileStyleValues({ border: { width, style: "solid" } }, "").declarations;

  it("draws four sides written as one exactly as four sides written one by one", () => {
    const editor = mount();
    const field = border().getByLabelText("Width");
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.blur(field);
    const written = widthWritten(editor) as Record<string, string>;
    expect(drawn(written)).toEqual(drawn(EVERY_SIDE("2px")));
    expect(
      drawn(written)
        .map(each => each.property)
        .sort()
    ).toEqual([
      "border-block-end-width",
      "border-block-start-width",
      "border-inline-end-width",
      "border-inline-start-width",
      "border-style",
    ]);
  });

  it("draws a stored border whose sides differ as before, untouched by opening it", () => {
    const differing = { ...EVERY_SIDE("2px"), blockStart: "4px" };
    const editor = mount(differing);
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(drawn(differing)).toContainEqual({
      property: "border-block-start-width",
      value: "4px",
    });
  });
});

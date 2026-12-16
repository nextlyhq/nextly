// @vitest-environment jsdom

/**
 * "Inside its parent" in the Style tab, with the real editor: Width in plain
 * words, the line under each choice, and what each writes. Height is Size's,
 * in every parent (`one-height.test.tsx`).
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
import { findSettingField } from "../find-a-setting.fixture";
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
  ],
  container: [],
} as BreakpointSet;

function versionOf(type: string): number {
  return coreBlocks.find(each => each.name === type)?.version ?? 1;
}

/** A Box (or another container) arranged as given, holding one Button. */
function pageOf(
  parentStyles: Record<string, string>,
  parentType = "core/box"
): BlockDocument {
  const example = coreBlocks.find(each => each.name === parentType)?.example;
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "box",
        type: parentType,
        version: versionOf(parentType),
        props:
          parentType === "core/box" ? { as: "div" } : (example?.props ?? {}),
        styles: { base: { base: parentStyles } },
        slots: {
          children: [
            {
              id: "button",
              type: "core/button",
              version: versionOf("core/button"),
              props: { label: "Go", type: "button" },
            } as BlockNode,
          ],
        },
      } as BlockNode,
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host({
  page,
  canvasRoot,
}: {
  page: BlockDocument;
  canvasRoot?: HTMLElement;
}): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoints={BREAKPOINTS}
      breakpoint={BASE_BREAKPOINT}
      canvasRoot={canvasRoot}
    />
  );
}

/** The Button selected under a parent so arranged, Inside its parent open. */
function mount(
  parentStyles: Record<string, string>,
  parentType?: string
): void {
  mountPage(pageOf(parentStyles, parentType));
}

/** The Button of a page selected, Inside its parent open. */
function mountPage(page: BlockDocument, canvasRoot?: HTMLElement): void {
  render(<Host page={page} canvasRoot={canvasRoot} />);
  act(() => editor().select("button"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  const header = document.querySelector<HTMLElement>(
    '[data-section="inside-parent"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

function fields(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    '[data-control="inside-parent"]'
  );
  if (found === null) throw new Error("no Inside its parent");
  return found;
}

function choose(axis: string, choice: string): void {
  fireEvent.click(
    within(within(fields()).getByRole("radiogroup", { name: axis })).getByRole(
      "radio",
      { name: choice }
    )
  );
}

function stored(): Record<string, unknown> {
  const node = findNode(editor().document.nodes, "button");
  const styles = node?.styles as
    | Record<string, Record<string, Record<string, unknown>>>
    | undefined;
  return styles?.base?.base ?? {};
}

describe("Inside its parent", () => {
  it("says what a Width choice does only once the author makes it", () => {
    mount({ display: "flex" });
    // Selected, the choice in force is not explained under the row.
    expect(fields().textContent).not.toContain("As wide as its content.");
    choose("Width", "Fit");
    expect(fields().textContent).toContain("As wide as its content.");
    choose("Width", "Fill");
    expect(fields().textContent).toContain("Takes the space it's given.");
    expect(fields().textContent).not.toContain("As wide as its content.");
    choose("Width", "Fixed");
    expect(fields().textContent).toContain("A width you set.");
  });

  it("drops the line when another block is selected, and keeps it off on return", () => {
    mount({ display: "flex" });
    choose("Width", "Fit");
    expect(fields().textContent).toContain("As wide as its content.");
    act(() => editor().select("box"));
    act(() => editor().select("button"));
    expect(fields().textContent).not.toContain("As wide as its content.");
  });

  it("keeps each choice's words in its tooltip", async () => {
    mount({ display: "flex" });
    const fit = within(
      within(fields()).getByRole("radiogroup", { name: "Width" })
    ).getByRole("radio", { name: "Fit" });
    fireEvent.pointerMove(fit);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain("As wide as its content.");
  });

  it("holds Width only, Height being Size's in a Row, a Grid and a Stack", () => {
    const parents: readonly Record<string, string>[] = [
      { display: "flex" },
      { display: "grid" },
      {},
    ];
    for (const parent of parents) {
      mount(parent);
      expect(
        within(fields()).queryByRole("radiogroup", { name: "Width" })
      ).not.toBeNull();
      expect(
        within(fields()).queryByRole("radiogroup", { name: "Height" })
      ).toBeNull();
      cleanup();
    }
  });

  it("writes Fill in a Row as a share of the rest of the row", () => {
    mount({ display: "flex" });
    choose("Width", "Fill");
    // Grow and shrink are stored as the numbers the catalog holds.
    expect(stored()).toMatchObject({
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: "0",
      minWidth: "0",
    });
  });

  it("shows a width field for Fixed, and writes what is typed", () => {
    mount({});
    choose("Width", "Fixed");
    // Size's own Width field, drawn under Width.
    const field = fields().querySelector<HTMLInputElement>(
      '[data-property="width"] input'
    )!;
    fireEvent.change(field, { target: { value: "18rem" } });
    fireEvent.blur(field);
    expect(stored().width).toBe("18rem");
  });

  it("reads values no choice writes as Custom", () => {
    mount({ display: "flex" });
    choose("Width", "Fill");
    act(() => {
      const node = findNode(editor().document.nodes, "button")!;
      editor().apply({
        kind: "update",
        id: "button",
        patch: {
          styles: {
            ...(node.styles ?? {}),
            base: { base: { flexGrow: "3" } },
          },
        },
      } as never);
    });
    const group = within(fields()).getByRole("radiogroup", { name: "Width" });
    for (const radio of within(group).getAllByRole("radio")) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
    }
    expect(fields().textContent).toContain("Custom");
  });
});

describe("Inside its parent, by the settings search", () => {
  it("finds Height by its name in Size, leaving Width out", () => {
    mount({ display: "flex" });
    fireEvent.change(findSettingField(), {
      target: { value: "height" },
    });
    const height = screen
      .getAllByRole("radiogroup", { name: "Height", hidden: true })
      .map(group =>
        group.closest("[data-section]")?.getAttribute("data-section")
      );
    expect(height).toEqual(["size"]);
    expect(
      screen
        .getByRole("radiogroup", { name: "Height", hidden: true })
        .closest("[hidden]")
    ).toBeNull();
    // Nothing of Inside its parent is kept: its Width is hidden, or the
    // section with it.
    const width = document.querySelector(
      '[data-control="inside-parent"] [role="radiogroup"]'
    );
    expect(width === null || width.closest("[hidden]") !== null).toBe(true);
  });
});

describe("a block taken out of the flow", () => {
  it("gets no Fill, Fit or Fixed, its parent not laying it out", () => {
    render(
      <Host
        page={
          {
            ...pageOf({ display: "flex" }),
            nodes: [
              {
                ...pageOf({ display: "flex" }).nodes[0]!,
                slots: {
                  children: [
                    {
                      id: "button",
                      type: "core/button",
                      version: versionOf("core/button"),
                      props: { label: "Go", type: "button" },
                      styles: {
                        base: { base: { position: { type: "absolute" } } },
                      },
                    } as BlockNode,
                  ],
                },
              } as BlockNode,
            ],
          } as BlockDocument
        }
      />
    );
    act(() => editor().select("button"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    expect(document.querySelector('[data-control="inside-parent"]')).toBeNull();
  });
});

/** Closes an open tooltip, so the next hover opens its own. */
function cleanupTooltip(): void {
  fireEvent.keyDown(document.body, { key: "Escape" });
}

describe("Align, for a Fit or Fixed block", () => {
  const CENTRED_COLUMN = {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  };
  const align = () =>
    within(fields()).queryByRole("radiogroup", { name: "Align" });
  const choices = () =>
    within(align()!)
      .getAllByRole("radio")
      .map(radio => ({
        name: radio.textContent,
        on: radio.getAttribute("aria-checked") === "true",
      }));

  it("offers the parent's place, chosen, then Left, Center and Right", () => {
    mount(CENTRED_COLUMN);
    choose("Width", "Fit");
    expect(choices()).toEqual([
      { name: "Box's", on: true },
      { name: "Left", on: false },
      { name: "Center", on: false },
      { name: "Right", on: false },
    ]);
    // The parent keeps the block centred: no place of its own is written.
    expect(stored()).toEqual({ width: "fit-content" });
  });

  it("names the first choice after the parent", () => {
    for (const [type, name] of [
      ["core/section", "Section's"],
      ["core/column", "Column's"],
      ["core/card", "Card's"],
    ] as const) {
      mount(CENTRED_COLUMN, type);
      choose("Width", "Fixed");
      expect(choices()[0]?.name).toBe(name);
      cleanup();
    }
    mount({ display: "grid" }, "core/box");
    choose("Width", "Fit");
    expect(choices()[0]).toEqual({ name: "Box's", on: true });
  });

  it("names the block that lays it out, past a Box that draws no box of its own", () => {
    // The Box is `display: contents`, so the Section places the Button.
    const page = pageOf(CENTRED_COLUMN, "core/section");
    const section = page.nodes[0]!;
    const button = section.slots!.children![0]!;
    const wrapper = {
      id: "wrapper",
      type: "core/box",
      version: versionOf("core/box"),
      props: { as: "div" },
      styles: { base: { base: { display: "contents" } } },
      slots: { children: [button] },
    } as BlockNode;
    mountPage({
      ...page,
      nodes: [{ ...section, slots: { children: [wrapper] } } as BlockNode],
    });
    choose("Width", "Fit");
    expect(choices()[0]).toEqual({ name: "Section's", on: true });
  });

  it("places this block only with Left, Center or Right, and gives it back with the first", () => {
    mount(CENTRED_COLUMN);
    choose("Width", "Fit");
    choose("Align", "Left");
    expect(stored()).toEqual({ width: "fit-content", alignSelf: "flex-start" });
    expect(choices()[1]).toEqual({ name: "Left", on: true });
    choose("Align", "Right");
    expect(stored().alignSelf).toBe("flex-end");
    choose("Align", "Box's");
    expect(stored()).toEqual({ width: "fit-content" });
  });

  it("resolves Left and Right by the direction of the box that lays the block out, measured on the canvas", () => {
    // A right-to-left Button in a left-to-right Box: its align-self names the
    // Box's sides. jsdom computes no direction, so the canvas's elements are
    // given theirs.
    const canvasRoot = document.createElement("div");
    canvasRoot.innerHTML =
      '<div data-nx-node="box"><span style="display: contents">' +
      '<button data-nx-node="button">Go</button></span></div>';
    document.body.append(canvasRoot);
    const box = canvasRoot.querySelector('[data-nx-node="box"]');
    const button = canvasRoot.querySelector('[data-nx-node="button"]');
    const wrapper = box?.firstElementChild;
    let boxDirection: string | undefined = "ltr";
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(((
      element: Element,
      pseudo?: string | null
    ) => {
      if (element === button) {
        return {
          writingMode: "horizontal-tb",
          direction: "rtl",
          display: "inline-block",
        } as unknown as CSSStyleDeclaration;
      }
      if (element === wrapper) {
        return { display: "contents" } as unknown as CSSStyleDeclaration;
      }
      if (element === box && boxDirection !== undefined) {
        return {
          writingMode: "horizontal-tb",
          direction: boxDirection,
          display: "flex",
          flexDirection: "column",
        } as unknown as CSSStyleDeclaration;
      }
      return real(element, pseudo);
    }) as typeof window.getComputedStyle);
    try {
      mountPage(pageOf(CENTRED_COLUMN), canvasRoot);
      choose("Width", "Fit");
      choose("Align", "Left");
      expect(stored()).toEqual({
        width: "fit-content",
        alignSelf: "flex-start",
      });
      expect(choices()[1]).toEqual({ name: "Left", on: true });
      cleanup();
      // Where the Box's direction can't be read, the Button's own stands in.
      boxDirection = undefined;
      mountPage(pageOf(CENTRED_COLUMN), canvasRoot);
      choose("Width", "Fit");
      choose("Align", "Left");
      expect(stored().alignSelf).toBe("flex-end");
    } finally {
      vi.restoreAllMocks();
      canvasRoot.remove();
    }
  });

  it("shows the CSS each choice writes on hover, the parent's as the clear it is", async () => {
    mount(CENTRED_COLUMN);
    choose("Width", "Fit");
    const hintOf = async (name: string): Promise<string> => {
      fireEvent.pointerMove(within(align()!).getByRole("radio", { name }));
      const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
      const text = tip.textContent ?? "";
      fireEvent.pointerLeave(within(align()!).getByRole("radio", { name }));
      cleanupTooltip();
      return text;
    };
    expect(await hintOf("Box's")).toBe("align-self: auto");
    expect(await hintOf("Left")).toBe("align-self: flex-start");
    expect(await hintOf("Center")).toBe("align-self: center");
    expect(await hintOf("Right")).toBe("align-self: flex-end");
  });

  it("isn't offered while the width is Fill, nor under a Row", () => {
    mount(CENTRED_COLUMN);
    choose("Width", "Fill");
    expect(align()).toBeNull();
    cleanup();
    mount({ display: "flex" });
    choose("Width", "Fit");
    expect(align()).toBeNull();
  });

  it("reads a block stored with the old left pin as Align: Left", () => {
    mount(CENTRED_COLUMN);
    act(() => {
      const node = findNode(editor().document.nodes, "button")!;
      editor().apply({
        kind: "update",
        id: "button",
        patch: {
          styles: {
            ...(node.styles ?? {}),
            base: { base: { alignSelf: "flex-start" } },
          },
        },
      } as never);
    });
    expect(
      within(within(fields()).getByRole("radiogroup", { name: "Width" }))
        .getByRole("radio", { name: "Fit" })
        .getAttribute("aria-checked")
    ).toBe("true");
    expect(choices()[1]).toEqual({ name: "Left", on: true });
  });
});

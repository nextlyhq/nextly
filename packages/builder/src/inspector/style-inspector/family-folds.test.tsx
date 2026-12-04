// @vitest-environment jsdom

/**
 * What a block's family keeps out of view, in the real Style panel with the
 * cascade the canvas compiles from the core blocks: a Divider's corner
 * radius, drawn in Border once it holds one; a Button's background image
 * behind "+ Image", and a Section's up front; the border style menu's rarer
 * styles under "More".
 *
 * @module family-folds.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type NodeStyles,
  type StyleValues,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

import type { EditorState } from "../../store/editor-state";
import { StyleInspectorPanel } from "./style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});
beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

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

const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;

/** One block of a type, holding these base values, selected. */
function mount(
  type: string,
  renderedTag: string,
  base?: StyleValues,
  props: Record<string, unknown> = {}
): (base?: StyleValues, other?: Selected) => void {
  const view = render(panelFor(type, renderedTag, base, props));
  // The same block once its values change, as an edit leaves it, or another
  // block selected in its place.
  return (next, other) =>
    view.rerender(
      other === undefined
        ? panelFor(type, renderedTag, next, props)
        : panelFor(other.type, other.renderedTag, next, {}, other.id)
    );
}

/** Another block, selected in the panel in place of the first. */
interface Selected {
  readonly type: string;
  readonly renderedTag: string;
  readonly id: string;
}

/** The Style panel over one block of a type holding these base values. */
function panelFor(
  type: string,
  renderedTag: string,
  base: StyleValues | undefined,
  props: Record<string, unknown>,
  id = "a"
): React.JSX.Element {
  const styles: NodeStyles | undefined =
    base === undefined ? undefined : { base: { [BASE_BREAKPOINT]: base } };
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id,
        type,
        version: 1,
        props,
        ...(styles === undefined ? {} : { styles }),
      },
    ],
  } as unknown as BlockDocument;
  const cascade = pageStyleTrace({
    document,
    styleContext: {
      breakpoints: {
        viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
        container: [],
      },
    },
    site: undefined,
    blocks: createBlockResolver(coreBlocks as never),
  });
  const editor = {
    document,
    selectedId: id,
    selection: { ids: [id], primary: id },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  return (
    <StyleInspectorPanel
      editor={editor}
      sideOrientation={LTR}
      renderedTag={renderedTag}
      cascade={cascade}
    />
  );
}

/** Open a section by its heading, and give back its body. */
function open(label: string): HTMLElement {
  const heading = screen
    .getAllByRole("button", { name: new RegExp(`^${label}`) })
    .find(button => button.hasAttribute("aria-expanded"));
  if (heading === undefined) throw new Error(`no ${label} section`);
  if (heading.getAttribute("aria-expanded") !== "true")
    fireEvent.click(heading);
  const item = heading.closest<HTMLElement>("[data-section]");
  if (item === null) throw new Error(`${label} is not a section`);
  return item;
}

/** Whether a section draws a property's row. */
function draws(section: HTMLElement, property: string): boolean {
  return section.querySelector(`[data-property="${property}"]`) !== null;
}

describe("a Divider's corner radius", () => {
  it("is not up front in Border", () => {
    mount("core/divider", "hr");
    expect(draws(open("Border"), "borderRadius")).toBe(false);
  });

  it("is drawn in Border with its value once the page holds one", () => {
    mount("core/divider", "hr", { borderRadius: "8px" });
    const border = open("Border");
    expect(draws(border, "borderRadius")).toBe(true);
    const row = border.querySelector('[data-property="borderRadius"]');
    expect(
      [...(row?.querySelectorAll("input") ?? [])].map(input => input.value)
    ).toContain("8");
  });
});

describe("a row kept out of view, once cleared", () => {
  it("stays drawn in its group while the block stays selected", () => {
    const edit = mount("core/divider", "hr", { borderRadius: "8px" });
    expect(draws(open("Border"), "borderRadius")).toBe(true);
    edit(undefined);
    expect(draws(open("Border"), "borderRadius")).toBe(true);
  });

  it("is out of view again once another block was selected in between", () => {
    const edit = mount("core/divider", "hr", { borderRadius: "8px" });
    expect(draws(open("Border"), "borderRadius")).toBe(true);
    edit(undefined);
    edit(undefined, { type: "core/spacer", renderedTag: "div", id: "b" });
    edit(undefined);
    expect(draws(open("Border"), "borderRadius")).toBe(false);
  });

  it("folds a Button's image rows again once another block was selected", () => {
    const edit = mount("core/button", "a", undefined, { label: "Go" });
    open("Background");
    fireEvent.click(screen.getByRole("button", { name: "+ Image" }));
    edit(undefined, { type: "core/spacer", renderedTag: "div", id: "b" });
    edit(undefined);
    expect(draws(open("Background"), "background")).toBe(false);
    expect(screen.getByRole("button", { name: "+ Image" })).toBeDefined();
  });

  it("leaves CSS properties for its group once another block was selected", () => {
    // Added from "Add CSS property" and set there, it stays there while the
    // Divider stays selected; selected again later, it is in Border.
    const edit = mount("core/divider", "hr");
    open("CSS properties");
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    fireEvent.click(screen.getByRole("option", { name: /^border-radius / }));
    edit({ borderRadius: "8px" });
    const added = () =>
      window.document.querySelector('[data-css-property="borderRadius"]');
    expect(added()).not.toBeNull();
    edit(undefined, { type: "core/spacer", renderedTag: "div", id: "b" });
    edit({ borderRadius: "8px" });
    expect(added()).toBeNull();
    expect(draws(open("Border"), "borderRadius")).toBe(true);
  });

  it("is out of view again once added, set and removed in CSS properties", () => {
    const edit = mount("core/divider", "hr");
    open("CSS properties");
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    fireEvent.click(screen.getByRole("option", { name: /^border-radius / }));
    edit({ borderRadius: "8px" });
    // Remove clears the value and the row in one go: the cleared value
    // first here, as this panel's editor stores nothing itself.
    edit(undefined);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove border-radius" })
    );
    expect(draws(open("Border"), "borderRadius")).toBe(false);
    // And offered to add again.
    open("CSS properties");
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    expect(
      screen.getByRole("option", { name: /^border-radius / })
    ).toBeDefined();
  });

  it("keeps a Button's image rows when its image is removed", () => {
    const edit = mount(
      "core/button",
      "a",
      { background: { url: "https://example.com/a.png" } },
      { label: "Go" }
    );
    expect(draws(open("Background"), "background")).toBe(true);
    edit(undefined);
    expect(draws(open("Background"), "background")).toBe(true);
    expect(screen.queryByRole("button", { name: "+ Image" })).toBeNull();
  });
});

describe("an Embed with no link yet", () => {
  it("keeps its corner radius: its placeholder is no line", () => {
    mount("core/embed", "div");
    expect(draws(open("Border"), "borderRadius")).toBe(true);
  });
});

describe("a Button's Background", () => {
  it('shows Color and Gradient, with the image behind "+ Image"', () => {
    mount("core/button", "a", undefined, { label: "Go" });
    const background = open("Background");
    expect(draws(background, "backgroundColor")).toBe(true);
    expect(draws(background, "backgroundGradient")).toBe(true);
    expect(draws(background, "background")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "+ Image" }));
    expect(draws(background, "background")).toBe(true);
    expect(screen.queryByRole("button", { name: "+ Image" })).toBeNull();
    // Focus goes to the image's rows, which took the button's place.
    expect(
      background
        .querySelector('[data-property="background"]')
        ?.contains(window.document.activeElement)
    ).toBe(true);
  });

  it('shows the image\'s rows without "+ Image" while an image is set', () => {
    mount(
      "core/button",
      "a",
      { background: { url: "https://example.com/a.png" } },
      { label: "Go" }
    );
    const background = open("Background");
    expect(draws(background, "background")).toBe(true);
    expect(screen.queryByRole("button", { name: "+ Image" })).toBeNull();
  });
});

describe("a Section's Background", () => {
  it("shows the image up front, as a container's", () => {
    mount("core/section", "section");
    const background = open("Background");
    expect(draws(background, "background")).toBe(true);
    expect(screen.queryByRole("button", { name: "+ Image" })).toBeNull();
  });
});

describe("the border style menu", () => {
  it("lists Solid, Dashed, Dotted, Double and None, then the rest under More", () => {
    mount("core/section", "section");
    const border = open("Border");
    const style = [
      ...border.querySelectorAll<HTMLElement>(
        '[data-property="border"] [role="combobox"]'
      ),
    ].find(each => each.closest(".nx-style-inspector__select") !== null);
    if (style === undefined) throw new Error("no border style menu");
    fireEvent.click(style);
    const listbox = screen.getByRole("listbox");
    const options = [...listbox.querySelectorAll('[role="option"]')];
    expect(options.map(option => option.textContent)).toEqual([
      "Solid",
      "Dashed",
      "Dotted",
      "Double",
      "None",
      "Groove",
      "Ridge",
      "Inset",
      "Outset",
      "Hidden",
    ]);
    const more = screen.getByRole("group", { name: "More" });
    expect(
      [...more.querySelectorAll('[role="option"]')].map(o => o.textContent)
    ).toEqual(["Groove", "Ridge", "Inset", "Outset", "Hidden"]);
  });
});

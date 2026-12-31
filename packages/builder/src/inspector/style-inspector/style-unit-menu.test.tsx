// @vitest-environment jsdom

/**
 * A size field's unit menu, driven through the Style tab: units and their
 * keywords only, the ones an author reaches for first (px, %, Auto and, on
 * a width, Fit content), and the rest under "More", where a value stored in
 * one of them is still shown as chosen.
 *
 * @module style-unit-menu.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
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
import { StyleInspectorPanel } from "./style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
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

/** The Style tab over one box with these supports and values. */
function mount(
  supports: Record<string, boolean | Record<string, boolean>>,
  values: Record<string, unknown> = {}
): void {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: { label: "Box" },
        props: { text: { type: "text" } },
        supports,
        render: () => null,
      },
    ] as never,
    { source: "style-unit-menu-test" }
  );
  const page = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "acme/box",
        version: 1,
        props: {},
        styles: { base: { [BASE_BREAKPOINT]: values } } as NodeStyles,
      },
    ] as BlockNode[],
  } as BlockDocument;
  const editor = {
    document: page,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => page),
    select: vi.fn(),
    apply: vi.fn(() => page),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  render(<StyleInspectorPanel editor={editor} />);
  // Every section open: only the tab's first opens by itself.
  for (const header of document.querySelectorAll<HTMLElement>(
    '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  )) {
    fireEvent.click(header);
  }
}

const fieldsOf = (property: string) =>
  within(
    document.querySelector(`[data-property="${property}"]`) as HTMLElement
  );

/**
 * Open a field's unit menu and read its choices in order, from its own
 * listbox. The open menu leaves the rest of the panel reachable, so another
 * field's native select (the layout's "Stack on") has options on the page too.
 */
function openUnits(property: string, label: string): string[] {
  fireEvent.click(
    fieldsOf(property).getByRole("combobox", { name: `Unit for ${label}` })
  );
  return within(screen.getByRole("listbox"))
    .getAllByRole("option")
    .map(option => option.textContent);
}

/** The choices under the menu's "More" heading, in order. */
function underMore(): string[] {
  return within(screen.getByRole("group", { name: "More" }))
    .getAllByRole("option")
    .map(option => option.textContent);
}

/**
 * What each field needs to be drawn: a gap a box that lays its children
 * out, a width and a height a size of their own (Fixed), as Size draws them.
 */
const VALUES: Readonly<Record<string, Record<string, unknown>>> = {
  width: { width: "120px" },
  height: { height: "100px" },
  fontSize: {},
  gap: { display: "flex" },
};

describe("a size field's unit menu", () => {
  it.each([
    [
      "a width",
      { dimensions: true },
      "width",
      "Width",
      ["px", "%", "Auto", "Fit content"],
      ["rem", "em", "vw", "vh"],
    ],
    [
      "a height",
      { dimensions: true },
      "height",
      "Height",
      ["px", "%", "Auto"],
      ["rem", "em", "vw", "vh", "svh", "dvh", "lvh"],
    ],
    [
      "a font size",
      { typography: true },
      "fontSize",
      "Font size",
      ["px", "%"],
      ["rem", "em", "vw", "vh"],
    ],
    [
      "a gap",
      { layout: true },
      "gap",
      "Gap",
      ["px", "%"],
      ["rem", "em", "vw", "vh"],
    ],
  ] as const)(
    "lists %s's common choices first and the other units under More",
    (_, supports, property, label, first, more) => {
      mount(supports, VALUES[property]);
      const options = openUnits(property, label);
      expect(options.slice(0, first.length)).toEqual(first);
      // "More" follows the common choices at once, holding the other units.
      expect(underMore()).toEqual(more);
      expect(options.slice(first.length, first.length + more.length)).toEqual(
        more
      );
    }
  );

  it("keeps Fit content off a height's first choices, still in its menu", () => {
    mount({ dimensions: true }, VALUES.height);
    const options = openUnits("height", "Height");
    expect(options.slice(0, 3)).not.toContain("Fit content");
    expect(options).toContain("Fit content");
  });

  it("shows a value stored in rem as rem, chosen under More", () => {
    mount({ typography: true }, { fontSize: "2.25rem" });
    const trigger = fieldsOf("fontSize").getByRole("combobox", {
      name: "Unit for Font size",
    });
    expect(trigger.textContent).toBe("rem");
    fireEvent.click(trigger);
    const rem = within(screen.getByRole("group", { name: "More" })).getByRole(
      "option",
      { name: "rem" }
    );
    expect(rem.getAttribute("data-state")).toBe("checked");
  });

  it.each([
    ["2.25rem", "2.25", "rem", "· 36 px"],
    ["1.5em", "1.5", "em", "· 24 px"],
  ] as const)(
    "reads %s out in px beside its unit",
    (stored, number, unit, reading) => {
      mount({ typography: true }, { fontSize: stored });
      const field = fieldsOf("fontSize");
      expect(
        (
          field.getByLabelText(/^Font size/, {
            selector: "input",
          }) as HTMLInputElement
        ).value
      ).toBe(number);
      expect(
        field.getByRole("combobox", { name: "Unit for Font size" }).textContent
      ).toBe(unit);
      expect(field.getByText(reading)).toBeDefined();
    }
  );

  it("reads a px value out once, with no px reading beside it", () => {
    mount({ typography: true }, { fontSize: "18px" });
    expect(fieldsOf("fontSize").queryByText(/· .* px/)).toBeNull();
  });
});

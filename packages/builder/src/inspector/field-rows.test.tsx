// @vitest-environment jsdom

/**
 * Every setting on the Content and Advanced tabs of every core block is drawn
 * in one of the panel's three row types: label beside its control, label
 * above it, or side by side. A row drawn any other way carries no row type,
 * and is named here by its block, tab and label.
 *
 * @module field-rows.test
 */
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

import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import type { EditorState } from "../store/editor-state";
import { FieldRow, SideBySideRow } from "./field-row";
import { InspectorPanel } from "./inspector-panel";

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

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A page holding one `type` block, selected, with `styles` on it. */
function editorFor(type: string, styles?: unknown): EditorState {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  const node = {
    id: "one",
    type,
    version: block.version,
    props: {},
    ...(styles === undefined ? {} : { styles }),
    ...(block.slots === undefined ? {} : { slots: { children: [] } }),
  } as unknown as BlockNode;
  const document = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [node],
  } as BlockDocument;
  return {
    document,
    selectedId: "one",
    selection: { ids: ["one"], primary: "one" },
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
}

const ROW_TYPES = new Set(["beside", "above"]);

/**
 * The rows of the tab shown that are not one of the row types, each named
 * by its label's words.
 */
function untypedRows(tab: string): string[] {
  const panel = screen.getByRole("tabpanel", { name: tab });
  return [...panel.querySelectorAll<HTMLElement>(".nx-inspector__field")]
    .filter(row => !ROW_TYPES.has(row.dataset.row ?? ""))
    .map(row => {
      const name = row.querySelector(
        ":scope > label, :scope > .nx-inspector__field-name"
      );
      return (name?.textContent ?? row.textContent ?? "").trim().slice(0, 40);
    });
}

const BLOCKS = coreBlocks.map(block => block.name);

describe("each core block's Content and Advanced rows", () => {
  it.each(BLOCKS)("are drawn in the row types for %s", type => {
    render(<InspectorPanel editor={editorFor(type)} />);
    const tabs = screen.getAllByRole("tab").map(tab => tab.textContent ?? "");
    const untyped: string[] = [];
    for (const tab of ["Content", "Advanced"]) {
      if (!tabs.includes(tab)) continue;
      fireEvent.mouseDown(screen.getByRole("tab", { name: tab }));
      untyped.push(...untypedRows(tab).map(row => `${tab}: ${row}`));
    }
    expect(untyped).toEqual([]);
  });
});

/** Open every folded group of the tab shown, by its header. */
function openGroups(tab: string): void {
  const panel = screen.getByRole("tabpanel", { name: tab });
  for (let pass = 0; pass < 40; pass++) {
    const closed = panel.querySelector<HTMLElement>(
      '[data-slot="accordion-trigger"][aria-expanded="false"]'
    );
    if (closed === null) return;
    fireEvent.click(closed);
  }
}

describe("each core block's Style rows", () => {
  it.each(BLOCKS)("are drawn in the row types for %s", type => {
    render(<InspectorPanel editor={editorFor(type)} />);
    const tabs = screen.getAllByRole("tab").map(tab => tab.textContent ?? "");
    if (!tabs.includes("Style")) return;
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    openGroups("Style");
    const rows = screen
      .getByRole("tabpanel", { name: "Style" })
      .querySelectorAll(".nx-inspector__field");
    // The tab draws rows at all: an empty tab has no untyped row either.
    expect(rows.length).toBeGreaterThan(0);
    expect(untypedRows("Style")).toEqual([]);
  });
});

/** The Style tab's rows, every group open, by group and label words. */
function styleRows(editor: EditorState): Map<string, HTMLElement> {
  render(<InspectorPanel editor={editor} />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  openGroups("Style");
  const rows = new Map<string, HTMLElement>();
  const panel = screen.getByRole("tabpanel", { name: "Style" });
  for (const row of panel.querySelectorAll<HTMLElement>(
    ".nx-inspector__field"
  )) {
    // The section's name: the label's own words, not its "has changes".
    const group = row
      .closest("[data-slot=accordion-item]")
      ?.querySelector(".nx-style-inspector__section-label")
      ?.firstChild?.textContent?.trim();
    const label = row.querySelector(
      ":scope > label .nx-style-inspector__field-label-text, :scope > label, :scope > .nx-inspector__field-name"
    );
    rows.set(`${group ?? ""} › ${(label?.textContent ?? "").trim()}`, row);
  }
  return rows;
}

describe("a row from each Style group", () => {
  const SECTION_STYLES = {
    base: {
      base: { boxShadow: "0 1px 2px black", minWidth: "10rem" },
    },
  };

  it.each([
    // Short settings beside their labels.
    ["Layout › Arrange", "beside"],
    ["Layout › Content width", "beside"],
    ["Inside its parent › Width", "beside"],
    ["Size › Height", "beside"],
    ["Position › Type", "beside"],
    ["Text › Font size", "beside"],
    ["Background › Color", "beside"],
    ["Border › Width", "beside"],
    ["Effects › Opacity", "beside"],
    // A minimum and a maximum side by side, each labelled above.
    ["Size › Min width", "above"],
    ["Size › Max width", "above"],
    // Wide values under their labels.
    ["Background › Image", "above"],
    ["Effects › Box shadow", "above"],
  ])("draws a Section's %s row %s its control", (key, type) => {
    const rows = styleRows(editorFor("core/section", SECTION_STYLES));
    expect(rows.has(key), [...rows.keys()].join(" | ")).toBe(true);
    expect(rows.get(key)?.dataset.row).toBe(type);
  });

  it("draws a Button's Size choices under their label", () => {
    const rows = styleRows(editorFor("core/button"));
    expect(rows.get("Size › Size")?.dataset.row).toBe("above");
  });

  it("draws a minimum and a maximum as cells, their reset on the label's line", () => {
    const rows = styleRows(editorFor("core/section", SECTION_STYLES));
    for (const key of ["Size › Min width", "Size › Max width"]) {
      expect(rows.get(key)?.hasAttribute("data-cell"), key).toBe(true);
    }
    // A row beside its label is no cell.
    expect(rows.get("Size › Height")?.hasAttribute("data-cell")).toBe(false);
  });

  it("puts a set value's reset in the row's end slot, beside or above", () => {
    const rows = styleRows(editorFor("core/section", SECTION_STYLES));
    for (const key of ["Size › Min width", "Effects › Box shadow"]) {
      const row = rows.get(key);
      const reset = row?.querySelector('[data-action="reset"]');
      expect(reset, key).not.toBeNull();
      expect(reset?.parentElement?.className, key).toBe(
        "nx-inspector__field-end"
      );
      expect(reset?.parentElement?.parentElement, key).toBe(row);
    }
  });

  it("draws a shadow shown only to be cleared beside its label, as one line", () => {
    // A block that doesn't offer effects, holding a shadow from elsewhere:
    // its value is shown to be cleared, not built, so it needs no width.
    registerBlocks(
      [
        {
          name: "acme/flat",
          version: 1,
          description: "acme/flat",
          example: { props: {} },
          editor: { label: "Flat" },
          props: {},
          supports: { dimensions: true },
          render: () => null,
        },
      ] as never,
      { source: "field-rows-test" }
    );
    const document = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "one",
          type: "acme/flat",
          version: 1,
          props: {},
          styles: { base: { base: { boxShadow: "0 1px 2px black" } } },
        },
      ],
    } as BlockDocument;
    const editor = {
      ...editorFor("core/section"),
      document,
    } as EditorState;
    const shadow = [...styleRows(editor)].find(([key]) =>
      key.endsWith("› Box shadow")
    );
    expect(shadow, "a Box shadow row").toBeDefined();
    expect(shadow?.[1].dataset.row).toBe("beside");
  });

  it("names a Style row by a label with its words, wrapping rather than cut", () => {
    const rows = styleRows(editorFor("core/section", SECTION_STYLES));
    const label = rows.get("Text › Font size")?.querySelector(":scope > label");
    expect(label?.tagName).toBe("LABEL");
    expect(
      label?.querySelector(".nx-style-inspector__field-label-text")?.textContent
    ).toBe("Font size");
  });
});

describe("a row", () => {
  it("puts its label, control, help line and end slot in that order", () => {
    const { container } = render(
      <FieldRow
        label="Width"
        htmlFor="w"
        mark={<span data-testid="mark" />}
        hint="How wide it is."
        hintId="w-hint"
        end={<button type="button">Reset</button>}
      >
        <input id="w" aria-describedby="w-hint" />
      </FieldRow>
    );
    const row = container.firstElementChild as HTMLElement;
    expect(row.dataset.row).toBe("beside");
    expect([...row.children].map(child => child.tagName)).toEqual([
      "LABEL",
      "INPUT",
      "P",
      "SPAN",
    ]);
    // The mark sits with the label's words, so it reads as part of the name.
    expect(screen.getByText("Width").contains(screen.getByTestId("mark"))).toBe(
      true
    );
    expect(screen.getByRole("textbox", { name: "Width" })).toBeTruthy();
    expect(screen.getByRole("textbox").getAttribute("aria-describedby")).toBe(
      "w-hint"
    );
    expect(row.querySelector(".nx-inspector__field-end")?.textContent).toBe(
      "Reset"
    );
  });

  it("names a group of controls by its label's id when no one control has it", () => {
    render(
      <FieldRow type="above" label="Links" labelId="links-label">
        <div role="group" aria-labelledby="links-label" />
      </FieldRow>
    );
    expect(screen.getByRole("group", { name: "Links" })).toBeTruthy();
    expect(
      screen.getByRole("group").closest("[data-row]")?.getAttribute("data-row")
    ).toBe("above");
  });

  it("draws no help line or end slot it was not given", () => {
    const { container } = render(
      <FieldRow label="Name" htmlFor="n" hint="">
        <input id="n" />
      </FieldRow>
    );
    expect(container.querySelector(".nx-inspector__note")).toBeNull();
    expect(container.querySelector(".nx-inspector__field-end")).toBeNull();
  });

  it("sets related values side by side, each labelled above", () => {
    const { container } = render(
      <SideBySideRow>
        <FieldRow type="above" label="Min width" htmlFor="a">
          <input id="a" />
        </FieldRow>
        <FieldRow type="above" label="Max width" htmlFor="b">
          <input id="b" />
        </FieldRow>
      </SideBySideRow>
    );
    const pair = container.firstElementChild as HTMLElement;
    expect(pair.dataset.row).toBe("pair");
    expect(
      [...pair.children].map(cell => (cell as HTMLElement).dataset.row)
    ).toEqual(["above", "above"]);
    expect(
      [...pair.children].every(cell => cell.hasAttribute("data-cell"))
    ).toBe(true);
  });

  it("makes a row with no type in a pair a cell labelled above, and a row inside its control none", () => {
    const { container } = render(
      <SideBySideRow>
        <FieldRow label="Top" htmlFor="t">
          <FieldRow label="Inner" htmlFor="i">
            <input id="i" />
          </FieldRow>
        </FieldRow>
      </SideBySideRow>
    );
    const cell = container.querySelector<HTMLElement>(
      ".nx-field-pair > .nx-inspector__field"
    );
    expect(cell?.dataset.row).toBe("above");
    expect(cell?.hasAttribute("data-cell")).toBe(true);
    const inner = cell?.querySelector<HTMLElement>(".nx-inspector__field");
    expect(inner?.dataset.row).toBe("beside");
    expect(inner?.hasAttribute("data-cell")).toBe(false);
  });
});

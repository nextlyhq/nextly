// @vitest-environment jsdom

/**
 * The Style tab's choices drawn as icons: Arrange, Width inside the parent,
 * Overflow, Border style, Corners, Background size, Text decoration, Letter
 * case and Text align. Each option is an icon, named by its words for
 * assistive technology and in a tooltip on hover and on keyboard focus; its
 * row keeps its word label; "Find a setting" finds the row by those words;
 * and a choice's line saying what it does is still drawn under it.
 *
 * The editor and the panel are the real ones, so each choice is found where
 * an author finds it.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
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
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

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
  viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
  container: [],
} as BreakpointSet;

function versionOf(type: string): number {
  return coreBlocks.find(each => each.name === type)?.version ?? 1;
}

/** A block of a type, styled as given, holding the children given. */
function blockOf(
  id: string,
  type: string,
  styles: Record<string, unknown>,
  children?: BlockNode[]
): BlockNode {
  const example = coreBlocks.find(each => each.name === type)?.example;
  return {
    id,
    type,
    version: versionOf(type),
    props: type === "core/box" ? { as: "div" } : (example?.props ?? {}),
    styles: { base: { [BASE_BREAKPOINT]: styles } },
    ...(children === undefined ? {} : { slots: { children } }),
  } as BlockNode;
}

function pageOf(nodes: BlockNode[]): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoints={BREAKPOINTS}
      breakpoint={BASE_BREAKPOINT}
    />
  );
}

/** A block of the page selected, its Style tab open on a section. */
function mount(page: BlockDocument, select: string, section: string): void {
  render(<Host page={page} />);
  act(() => editor().select(select));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  openSection(section);
}

function openSection(section: string): void {
  const header = document.querySelector<HTMLElement>(
    `[role="tabpanel"]:not([hidden]) [data-section="${section}"] [data-slot="accordion-trigger"]`
  );
  if (header === null) throw new Error(`no ${section} section`);
  if (header.getAttribute("aria-expanded") !== "true") fireEvent.click(header);
}

/** A section's element in the open tab. */
function sectionOf(section: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[role="tabpanel"]:not([hidden]) [data-section="${section}"]`
  );
  if (found === null) throw new Error(`no ${section} section`);
  return found;
}

/** One choice of the panel, where it is drawn and what it offers. */
interface Case {
  /** The row's word label, which also names its group of icons. */
  readonly row: string;
  /** Its options' names, in order. */
  readonly names: readonly string[];
  readonly page: () => BlockDocument;
  readonly select: string;
  readonly section: string;
}

const CASES: readonly Case[] = [
  {
    row: "Arrange",
    names: ["Stack", "Row", "Grid"],
    page: () => pageOf([blockOf("box", "core/box", {})]),
    select: "box",
    section: "layout",
  },
  {
    row: "Width",
    names: ["Fill", "Fit", "Fixed"],
    page: () =>
      pageOf([
        blockOf("box", "core/box", { display: "flex" }, [
          blockOf("button", "core/button", {}),
        ]),
      ]),
    select: "button",
    section: "inside-parent",
  },
  {
    // Height's choices, drawn in Size under a Row, are Width's down the page.
    row: "Height",
    names: ["Fill", "Fit", "Fixed"],
    page: () =>
      pageOf([
        blockOf("box", "core/box", { display: "flex" }, [
          blockOf("button", "core/button", {}),
        ]),
      ]),
    select: "button",
    section: "size",
  },
  {
    // Added from "+ Add CSS property", so drawn there, under its CSS name.
    row: "overflow",
    names: ["Visible", "Cut off", "Scroll", "Scroll when needed"],
    page: () => pageOf([blockOf("box", "core/box", { overflow: "visible" })]),
    select: "box",
    section: "css-properties",
  },
  {
    row: "Style",
    names: ["Solid", "Dashed", "Dotted", "Double", "None"],
    page: () => pageOf([blockOf("box", "core/box", {})]),
    select: "box",
    section: "border",
  },
  {
    row: "Border radius",
    names: ["All", "Corners"],
    page: () => pageOf([blockOf("box", "core/box", {})]),
    select: "box",
    section: "border",
  },
  {
    row: "Size",
    names: ["Cover", "Fit", "Tile"],
    page: () =>
      pageOf([
        blockOf("section", "core/section", {
          background: { url: "/hero.jpg" },
        }),
      ]),
    select: "section",
    section: "background",
  },
  {
    // Added from "+ Add CSS property", as Overflow is.
    row: "text-decoration",
    names: ["None", "Underline", "Strikethrough", "Overline"],
    page: () =>
      pageOf([blockOf("text", "core/text", { textDecoration: "underline" })]),
    select: "text",
    section: "css-properties",
  },
  {
    row: "Letter case",
    names: ["As typed", "Uppercase", "Lowercase", "Capitalize"],
    page: () => pageOf([blockOf("text", "core/text", {})]),
    select: "text",
    section: "typography",
  },
  {
    row: "Text align",
    names: ["Start", "Center", "End", "Justify"],
    page: () => pageOf([blockOf("text", "core/text", {})]),
    select: "text",
    section: "typography",
  },
];

/** The choice's group of icons, named by its row's word label. */
function groupOf(spec: Case): HTMLElement {
  return within(sectionOf(spec.section)).getByRole("radiogroup", {
    name: spec.row,
  });
}

/** The words drawn in an option, past any letters that picture it. */
function drawnWords(option: HTMLElement): string {
  const clone = option.cloneNode(true) as HTMLElement;
  for (const glyph of clone.querySelectorAll("[aria-hidden='true']")) {
    glyph.remove();
  }
  return clone.textContent?.trim() ?? "";
}

describe.each(CASES)("$row's choices", spec => {
  it("are icons, each named by its words, under the row's word label", () => {
    mount(spec.page(), spec.select, spec.section);
    const group = groupOf(spec);
    const options = within(group).getAllByRole("radio");
    expect(options.map(option => option.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining([...spec.names])
    );
    for (const name of spec.names) {
      const option = within(group).getByRole("radio", { name });
      // Drawn as a picture, not in words: the words are its name.
      expect(option.querySelector("[aria-hidden='true']")).not.toBeNull();
      expect(drawnWords(option)).toBe("");
    }
    // The row keeps its word label, which names the group.
    const label = document.getElementById(
      group.getAttribute("aria-labelledby") ?? ""
    );
    expect(label?.textContent?.trim()).toContain(spec.row);
  });

  it("names each icon in a tooltip on keyboard focus", async () => {
    mount(spec.page(), spec.select, spec.section);
    for (const name of spec.names) {
      const option = within(groupOf(spec)).getByRole("radio", { name });
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => option.focus());
      const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
      expect(tip.textContent).toContain(name);
      act(() => option.blur());
      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    }
  });

  it("names an icon in a tooltip on hover", async () => {
    mount(spec.page(), spec.select, spec.section);
    const name = spec.names[spec.names.length - 1]!;
    const option = within(groupOf(spec)).getByRole("radio", { name });
    fireEvent.pointerMove(option);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain(name);
  });

  it('is found by "Find a setting" by its options\' words', () => {
    mount(spec.page(), spec.select, spec.section);
    const search = findSettingField();
    // Control: a word the row does not hold hides it, so the search reaches it.
    fireEvent.change(search, { target: { value: "Opacity" } });
    expect(shownGroup(spec)).toBeUndefined();
    fireEvent.change(search, { target: { value: spec.names[1] } });
    openSection(spec.section);
    expect(shownGroup(spec)).toBeDefined();
  });
});

/** The choice's group where the search shows it, else nothing. */
function shownGroup(spec: Case): HTMLElement | undefined {
  const panel = document.querySelector<HTMLElement>(
    '[role="tabpanel"]:not([hidden])'
  );
  const groups =
    panel === null
      ? []
      : within(panel).queryAllByRole("radiogroup", { name: spec.row });
  return groups.find(group => group.closest("[hidden]") === null);
}

describe("the line that explains a choice", () => {
  it("is still drawn under Width once a choice is made", () => {
    const width = CASES[1]!;
    mount(width.page(), width.select, width.section);
    fireEvent.click(within(groupOf(width)).getByRole("radio", { name: "Fit" }));
    fireEvent.click(
      within(groupOf(width)).getByRole("radio", { name: "Fill" })
    );
    expect(
      sectionOf(width.section).querySelector("[data-choice-line]")?.textContent
    ).toBe("Takes the space it's given.");
  });

  it("is still drawn under Arrange once a way is chosen", () => {
    const arrange = CASES[0]!;
    mount(arrange.page(), arrange.select, arrange.section);
    fireEvent.click(
      within(groupOf(arrange)).getByRole("radio", { name: "Row" })
    );
    fireEvent.click(
      within(groupOf(arrange)).getByRole("radio", { name: "Stack" })
    );
    expect(
      sectionOf(arrange.section).querySelector("[data-choice-line]")
        ?.textContent
    ).toBe("Blocks one under another.");
  });

  it("is said under the icon's name in its tooltip", async () => {
    const width = CASES[1]!;
    mount(width.page(), width.select, width.section);
    const fill = within(groupOf(width)).getByRole("radio", { name: "Fill" });
    fireEvent.pointerMove(fill);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toMatch(/^Fill.*Takes the space it's given\./);
  });
});

describe("a row of icons and the field around it", () => {
  it("still hears its icons' focus, so a quietened source line comes back", () => {
    const align = CASES.find(each => each.row === "Text align")!;
    mount(align.page(), align.select, align.section);
    const field = (): HTMLElement =>
      groupOf(align).closest<HTMLElement>(".nx-inspector__field")!;
    const center = within(groupOf(align)).getByRole("radio", {
      name: "Center",
    });
    // Choosing quietens the row's line about where its value comes from.
    act(() => center.focus());
    fireEvent.click(center);
    expect(field().hasAttribute("data-provenance-quiet")).toBe(true);
    // Leaving the row, then coming back to it, brings the line back.
    act(() => center.blur());
    act(() => center.focus());
    expect(field().hasAttribute("data-provenance-quiet")).toBe(false);
  });
});

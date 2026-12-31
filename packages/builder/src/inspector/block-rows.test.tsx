// @vitest-environment jsdom

/**
 * The rows of the blocks whose settings read differently from the rest: a
 * Form's picker, "Send to" and "Button text"; an Embed's parts; a Menu's
 * phone-menu words and Direction's help; a Heading's Level help; and the
 * edges a Button's and Advanced's fields end at.
 *
 * @module block-rows.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import type { ContentServices, FormSource } from "./content/content-services";
import { InspectorPanel } from "./inspector-panel";

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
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

/** The panel on a page holding one `type` block with `props`. */
function mount(
  type: string,
  props: Record<string, unknown> = {},
  services?: ContentServices
): void {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  const document = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [{ id: "one", type, version: block.version, props } as BlockNode],
  } as BlockDocument;
  const editor = {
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
  render(
    <InspectorPanel
      editor={editor}
      {...(services === undefined ? {} : { contentServices: services })}
    />
  );
}

/** The row a control or group sits in, and the row type it carries. */
function rowOf(control: HTMLElement): HTMLElement {
  const row = control.closest<HTMLElement>(".nx-inspector__field");
  if (row === null) throw new Error("the control is in no row");
  return row;
}

const rowType = (control: HTMLElement): string | undefined =>
  rowOf(control).dataset.row;

/** The words a control is described by, through `aria-describedby`. */
function description(control: HTMLElement): string {
  return (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map(id => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

const FORMS: FormSource = {
  id: "forms",
  label: "Forms",
  forms: [{ ref: "1", title: "Request a quote", state: "published" }],
};

describe("a Form's settings", () => {
  it("draw the form picker beside its label, Send to above and Button text beside", async () => {
    const form = coreBlocks.find(block => block.name === "core/form");
    mount(
      "core/form",
      form?.defaultProps as Record<string, unknown>,
      {
        listForms: async () => [FORMS],
      } as ContentServices
    );
    const picker = await screen.findByRole("combobox", { name: "Form" });
    const sendTo = screen.getByRole("textbox", { name: "Send to" });
    const button = screen.getByRole("textbox", { name: "Button text" });
    expect([rowType(picker), rowType(sendTo), rowType(button)]).toEqual([
      "beside",
      "above",
      "beside",
    ]);
    // One stack, so the three are a row apart: the picker's part and the
    // fields' part are parts of the same section body, nothing between.
    const body = picker.closest(".nx-panel-section__body");
    expect(body).not.toBeNull();
    expect(sendTo.closest(".nx-panel-section__body")).toBe(body);
    expect(button.closest(".nx-panel-section__body")).toBe(body);
  });
});

describe("an Embed's settings", () => {
  it("draw its Link above and its short settings beside, as parts of one section stack", () => {
    mount("core/embed", { src: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" });
    const link = screen.getByRole("textbox", { name: "Link" });
    const label = screen.getByRole("textbox", { name: "Screen reader label" });
    expect([rowType(link), rowType(label)]).toEqual(["above", "beside"]);
    const body = link.closest(".nx-panel-section__body");
    expect(label.closest(".nx-panel-section__body")).toBe(body);
    // The status line is one of the stack's parts, not a row's.
    const status = body?.querySelector(":scope > .nx-embed-note");
    expect(status?.getAttribute("role")).toBe("status");
  });
});

describe("a Menu's phone-menu settings", () => {
  it('read "Collapse at", "Show \'Menu\' label" and "Opens", each beside its control', () => {
    mount("core/menu");
    const collapse = screen.getByLabelText("Collapse at");
    const word = screen.getByRole("switch", {
      name: "Show 'Menu' label",
      hidden: true,
    });
    const opens = screen.getByLabelText("Opens");
    expect([rowType(collapse), rowType(word), rowType(opens)]).toEqual([
      "beside",
      "beside",
      "beside",
    ]);
  });

  it("shows Direction's help under its choices, read as their description", () => {
    mount("core/menu");
    const direction = screen.getByRole("radiogroup", {
      name: "Direction",
      // In a section that starts folded: drawn, but hidden.
      hidden: true,
    });
    expect(description(direction)).toBe("Down suits a footer or a side menu.");
    expect(rowOf(direction).textContent).toContain(
      "Down suits a footer or a side menu."
    );
  });
});

describe("a Heading's Level", () => {
  it("shows its help under the menu, read as its description", () => {
    mount("core/heading", { text: "Hello" });
    const level = screen.getByRole("combobox", { name: "Level" });
    expect(description(level)).toBe("Use Heading 1 once per page.");
    expect(rowOf(level).textContent).toContain("Use Heading 1 once per page.");
  });
});

describe("the end slot every row keeps", () => {
  it("is where a Button's connectable fields put their bind button, and its others leave empty", () => {
    mount("core/button", { label: "Go", href: "https://example.com" }, {
      listBindingFields: async () => [],
    } as unknown as ContentServices);
    const label = screen.getByRole("textbox", { name: "Label" });
    const bind = label
      .closest(".nx-binding-row")
      ?.querySelector(":scope > .nx-binding-row__bind");
    // Connectable: its row sits in a binding row whose second column is the
    // button; the row itself keeps no slot of its own beside it.
    expect(bind).not.toBeNull();
    const tab = screen.getByRole("switch", {
      name: "Open in a new tab",
      hidden: true,
    });
    // Not connectable: no binding row, so the row's own end slot is the
    // column the button takes above.
    expect(tab.closest(".nx-binding-row")).toBeNull();
    expect(rowType(label)).toBe("beside");
    expect(rowType(tab)).toBe("beside");
  });

  it("is kept by Advanced's HTML tag, Anchor (ID) and CSS classes alike", () => {
    mount("core/section");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Advanced" }));
    const rows = ["HTML tag", "Anchor (ID)", "CSS classes"].map(name =>
      rowOf(screen.getByLabelText(name))
    );
    expect(rows.map(row => row.dataset.row)).toEqual([
      "beside",
      "beside",
      "beside",
    ]);
    // None of the three sits in a binding row, whose button would take the
    // end slot from one and not the others.
    expect(rows.map(row => row.closest(".nx-binding-row"))).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("the panel's ⋯ menu", () => {
  it("starts every item, the card's and the panel's, at one text edge", async () => {
    mount("core/heading", { text: "Hello" });
    const options = screen.getByRole("button", { name: /^Actions for / });
    fireEvent.keyDown(options, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const items = [
      ...menu.querySelectorAll<HTMLElement>(
        '[role="menuitem"], [role="menuitemcheckbox"]'
      ),
    ];
    const names = items.map(item => item.textContent);
    // The card's own items come first; the panel's three close the menu.
    expect(names.slice(-3)).toEqual([
      "Expand all",
      "Collapse all",
      "Show CSS names",
    ]);
    expect(names.length).toBeGreaterThan(3);
    // The check item keeps a column for its mark; every plain item is inset
    // by the same column, so all the words start at one edge.
    const insets = items.map(item =>
      item.className.split(/\s+/).filter(name => /^pl-/.test(name))
    );
    expect(insets).toEqual(items.map(() => ["pl-8"]));
  });
});

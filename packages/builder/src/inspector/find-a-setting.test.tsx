// @vitest-environment jsdom

/**
 * "Find a setting" and "Set here" at the top of the block panel, with
 * the real editor: what each tab shows while the panel is filtered, what it
 * says when nothing matches, and that clearing gives back the panel as the
 * author left it.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
  type NamedClass,
  type NodeStyles,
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
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";
import { findSettingField } from "./find-a-setting.fixture";
import { InspectorPanel } from "./inspector-panel";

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
  vi.useRealTimers();
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: "md", label: "Tablet", maxWidth: 1024 },
  ],
  container: [],
} as BreakpointSet;

function nodeOf(id: string, type: string, extra: Partial<BlockNode> = {}) {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return { id, type, version: block.version, props: {}, ...extra } as BlockNode;
}

/** A Button with a label, a link, a background at Desktop and a colour at Hover. */
const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    nodeOf("button", "core/button", {
      props: { label: "Buy", href: "/buy", type: "button" },
      styles: {
        base: { base: { backgroundColor: "#123456" } },
        hover: { base: { color: "#ffffff" } },
      },
    }),
    nodeOf("spacer", "core/spacer"),
    nodeOf("section", "core/section", {
      props: { as: "section" },
      styles: { base: { base: { minHeight: "100svh" } } },
      slots: { children: [] },
    }),
    nodeOf("columns", "core/columns", {
      props: { as: "div" },
      styles: { base: { base: { gridTemplateColumns: "1fr 2fr" } } },
      slots: { children: [] },
    }),
    nodeOf("box", "core/box", {
      props: { as: "div" },
      slots: { children: [] },
    }),
    nodeOf("heading", "core/heading", { props: { text: "Hi" } }),
  ],
} as BlockDocument;

/** The site's class library: one text style, for the Text style picker. */
const TEXT_STYLES: readonly NamedClass[] = [
  {
    id: "t-eyebrow",
    slug: "eyebrow",
    label: "Eyebrow",
    orderIndex: 0,
    role: "text",
    styles: {
      base: { [BASE_BREAKPOINT]: { fontSize: "12px" } },
    } as unknown as NodeStyles,
  },
];

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;
const onState = vi.fn<(state: StyleState) => void>();

function Host({
  classLibrary,
}: {
  classLibrary?: readonly NamedClass[];
}): React.JSX.Element {
  const state = useEditorState({ initialDocument: PAGE });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoints={BREAKPOINTS}
      breakpoint={BASE_BREAKPOINT}
      styleState={{ state: "base", onChange: onState }}
      {...(classLibrary === undefined ? {} : { classLibrary })}
    />
  );
}

function mount(id = "button", classLibrary?: readonly NamedClass[]): void {
  render(<Host {...(classLibrary === undefined ? {} : { classLibrary })} />);
  act(() => editor().select(id));
}

function tab(name: string): HTMLElement {
  return screen.getByRole("tab", { name: new RegExp(`^${name}`) });
}

function openTab(name: string): void {
  fireEvent.mouseDown(tab(name));
}

/** The header's search button, which opens the search row. */
function searchButton(): HTMLElement {
  return screen.getByRole("button", { name: "Find a setting" });
}

/** The search field, its row opened from the header first where it is closed. */
const search = findSettingField;

function type(text: string): void {
  fireEvent.change(search(), { target: { value: text } });
}

function shownPanel(): HTMLElement {
  return screen.getByRole("tabpanel");
}

/** The Style properties drawn and not hidden. */
function shownProperties(): string[] {
  return [...shownPanel().querySelectorAll<HTMLElement>("[data-property]")]
    .filter(each => each.closest("[hidden]") === null)
    .map(each => each.getAttribute("data-property") ?? "");
}

describe("Find a setting", () => {
  it("is a button in the block's header, beside its menu, on every tab", () => {
    mount();
    const head = document.querySelector("[data-block-card]") as HTMLElement;
    for (const name of ["Content", "Style", "Advanced"]) {
      openTab(name);
      expect(
        within(head).getByRole("button", { name: "Find a setting" })
      ).toBeTruthy();
    }
    // The row itself waits to be asked for.
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("opens its row under the header with the field focused, and closes it again", () => {
    mount();
    fireEvent.click(searchButton());
    const field = screen.getByRole("searchbox", { name: "Find a setting" });
    expect(document.activeElement).toBe(field);
    expect(searchButton().getAttribute("aria-expanded")).toBe("true");
    // Above the tabs: the header, the row, then the tab list.
    const tablist = screen.getByRole("tablist");
    expect(
      field.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(searchButton());
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it('opens from "/" anywhere in the panel but a field, and Escape on an empty field closes it', () => {
    mount();
    const panel = document.querySelector(".nx-inspector") as HTMLElement;
    fireEvent.keyDown(panel, { key: "/" });
    const field = screen.getByRole("searchbox", { name: "Find a setting" });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    // The button it was opened from takes the focus back.
    expect(document.activeElement).toBe(searchButton());
  });

  it("stays open while it holds a query, so a filter in force is seen", () => {
    mount();
    type("colour");
    fireEvent.click(searchButton());
    expect(screen.getByRole("searchbox", { name: "Find a setting" })).toBe(
      document.activeElement
    );
  });

  it("shows only what matches in Style, opened, and counts the other tabs", () => {
    mount();
    openTab("Style");
    type("colour");
    const shown = shownProperties();
    expect(shown).toContain("backgroundColor");
    expect(shown).not.toContain("padding");
    // The panel stays on Style, and every tab says how many it holds.
    expect(tab("Style").getAttribute("data-state")).toBe("active");
    for (const name of ["Content", "Style", "Advanced"]) {
      const count = tab(name).querySelector(".nx-inspector__tab-count");
      expect(count).not.toBeNull();
      // Placed from the tab's own words, so it sits beside them.
      expect(count?.parentElement?.className).toBe("nx-inspector__tab-label");
      expect(count?.parentElement?.textContent).toMatch(new RegExp(`^${name}`));
    }
  });

  it("says where the matches are when this tab has none, and goes there", () => {
    mount();
    openTab("Style");
    type("nofollow");
    expect(shownPanel().textContent).toContain("No setting matches here.");
    // A Button's Tell search engines is an HTML detail, in Advanced.
    fireEvent.click(
      within(shownPanel()).getByRole("button", { name: "1 in Advanced" })
    );
    expect(tab("Advanced").getAttribute("data-state")).toBe("active");
    expect(shownPanel().textContent).not.toContain("No setting matches");
    // The match shows; the rest of Advanced doesn't.
    const kept = [...shownPanel().querySelectorAll(".nx-setting")].filter(
      slot => !slot.hasAttribute("hidden") && slot.childElementCount > 0
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]?.textContent).toContain("Tell search engines");
  });

  it("says when no tab has a match", () => {
    mount();
    type("qqqq");
    expect(shownPanel().textContent).toContain(
      "No setting matches. Try another word."
    );
  });

  it("clears on Escape and gives back the sections as they were", () => {
    mount();
    openTab("Style");
    const openBefore = openSections();
    type("colour");
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    expect(openSections()).toEqual(openBefore);
  });

  it("opens a search's matches afresh when it is typed again", () => {
    mount();
    openTab("Style");
    type("colour");
    const opened = openSections();
    expect(opened.length).toBeGreaterThan(0);
    // Folded during the search, then the search cleared and typed again.
    const first = shownPanel().querySelector<HTMLElement>(
      `[data-section="${opened[0]}"] [data-slot="accordion-trigger"]`
    );
    fireEvent.click(first!);
    expect(openSections()).not.toContain(opened[0]);
    type("");
    type("colour");
    expect(openSections()).toContain(opened[0]);
  });

  it("takes no focus when the panel is drawn again for a block selected later", () => {
    mount();
    fireEvent.click(searchButton());
    // The author goes back to the canvas, leaves the block and picks another.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    act(() => editor().select(null));
    act(() => editor().select("spacer"));
    expect(screen.getByRole("searchbox", { name: "Find a setting" })).not.toBe(
      document.activeElement
    );
  });

  it("stays while another block is selected", () => {
    mount();
    type("colour");
    act(() => editor().select("spacer"));
    expect(search().value).toBe("colour");
  });

  it("is reached with / from the panel, outside a text field", () => {
    mount();
    const panel = document.querySelector<HTMLElement>(".nx-inspector")!;
    fireEvent.keyDown(tab("Content"), { key: "/" });
    expect(document.activeElement).toBe(search());
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("announces what it found once typing pauses", () => {
    vi.useFakeTimers();
    mount();
    type("colour");
    act(() => {
      vi.advanceTimersByTime(700);
    });
    const region = document.querySelector(
      '.nx-settings-search [aria-live="polite"]'
    );
    expect(region?.textContent).toMatch(/^\d+ settings? found: /);
  });
});

describe("Set here", () => {
  function toggle(): HTMLElement {
    search();
    return screen.getByRole("button", { name: "Set here" });
  }

  function showAll(): HTMLElement | null {
    return screen.queryByRole("button", { name: "Show all settings" });
  }

  it("is a pressed button", () => {
    mount();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("offers Show all settings while it is on, which turns it off", () => {
    mount();
    openTab("Style");
    // A section the author has open, which the filter narrows.
    fireEvent.click(screen.getByRole("button", { name: /^Background/ }));
    const all = shownProperties();
    expect(all.length).toBeGreaterThan(1);
    // Off: every setting is shown, so there is nothing to offer.
    expect(showAll()).toBeNull();
    fireEvent.click(toggle());
    expect(shownProperties()).toEqual(["backgroundColor"]);
    const back = showAll();
    if (back === null) throw new Error("no Show all settings");
    fireEvent.click(back);
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    // The rest of the open section's settings are back.
    expect(shownProperties()).toEqual(all);
    expect(showAll()).toBeNull();
    // The line goes with the filter, so focus goes to the toggle.
    expect(document.activeElement).toBe(toggle());
  });

  // Escape on the empty field closes the row in name, but Set here keeps it
  // in view; turning the filter off then must leave the focused control
  // drawn, never hand focus to the page.
  function closedWhileSetHere(): void {
    fireEvent.click(toggle());
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(showAll()).not.toBeNull();
  }
  const focusedToggle = (): boolean =>
    document.activeElement?.matches(".nx-settings-search__toggle") === true &&
    document.activeElement.isConnected;

  it("keeps the row and the focus in the field when Escape meets an empty field", () => {
    mount();
    fireEvent.click(toggle());
    const field = search();
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    // The row stays for the filter in force, so the field keeps the focus
    // rather than handing it to the header's button.
    expect(screen.getByRole("searchbox", { name: "Find a setting" })).toBe(
      field
    );
    expect(showAll()).not.toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("keeps focus on a drawn control when Show all settings turns the last filter off", () => {
    mount();
    closedWhileSetHere();
    fireEvent.click(showAll() as HTMLElement);
    expect(focusedToggle()).toBe(true);
  });

  it("keeps focus on a drawn control when Set here itself turns the last filter off", () => {
    mount();
    closedWhileSetHere();
    const on = document.querySelector<HTMLElement>(
      ".nx-settings-search__toggle"
    );
    if (on === null) throw new Error("no Set here");
    on.focus();
    fireEvent.click(on);
    expect(on.getAttribute("aria-pressed")).toBe("false");
    expect(focusedToggle()).toBe(true);
  });

  it("offers Show all settings on every tab, and leaves a typed search", () => {
    mount();
    fireEvent.click(toggle());
    type("label");
    for (const name of ["Content", "Style", "Advanced"]) {
      openTab(name);
      expect(showAll()).not.toBeNull();
    }
    fireEvent.click(showAll() as HTMLElement);
    expect(search().value).toBe("label");
  });

  it("keeps in Style what is set here, and says where else, with links", () => {
    mount();
    openTab("Style");
    fireEvent.click(toggle());
    expect(shownProperties()).toEqual(["backgroundColor"]);
    const line = screen.getByText(/^Also set on/);
    expect(line.textContent).toBe("Also set on Hover (1)");
    fireEvent.click(within(line).getByRole("button", { name: "Hover (1)" }));
    expect(onState).toHaveBeenCalledWith("hover");
  });

  it("keeps in Content the settings the block holds", () => {
    mount();
    openTab("Content");
    fireEvent.click(toggle());
    expect(screen.getByLabelText("Label")).toBeDefined();
    expect(
      screen.queryByLabelText("Screen reader label")?.closest("[hidden]")
    ).not.toBeNull();
  });

  it("says when a block holds nothing", () => {
    mount("spacer");
    fireEvent.click(toggle());
    expect(shownPanel().textContent).toContain("Nothing set here yet.");
  });
});

/** The Style tab's open sections, by key. */
function openSections(): string[] {
  return [
    ...shownPanel().querySelectorAll<HTMLElement>(
      '[data-section] > [data-state="open"], [data-section][data-state="open"]'
    ),
  ].map(
    each =>
      (each.closest("[data-section]") as HTMLElement).dataset.section ?? ""
  );
}

describe("the controls the builder draws itself", () => {
  it("finds a Button's Full width, a Size shortcut", () => {
    mount();
    openTab("Style");
    type("full width");
    const fullWidth = screen.getByRole("switch", { name: "Full width" });
    expect(fullWidth.closest("[hidden]")).toBeNull();
    expect(tab("Style").textContent).toMatch(/\d/);
  });

  it("keeps a Columns row's Layout and hides Stack on, by the word typed", () => {
    mount("columns");
    openTab("Content");
    type("layout");
    expect(
      screen.getByRole("radiogroup", { name: "Layout" }).closest("[hidden]")
    ).toBeNull();
    expect(
      screen
        .getByRole("switch", { name: "Reverse when stacked", hidden: true })
        .closest("[hidden]")
    ).not.toBeNull();
  });
});

describe("the layout and text controls drawn above a section's rows", () => {
  /** Whether a control is drawn and not hidden by the filter. */
  const shown = (element: HTMLElement): boolean =>
    element.closest("[hidden]") === null;

  it("finds a container's Arrange by its name and its choices", () => {
    mount("box");
    openTab("Style");
    // "gap" is the positive control: Gap is drawn inside Arrange, and
    // found today; Arrange's own name and choices must find it too.
    for (const word of ["gap", "arrange", "row"]) {
      type(word);
      expect(
        shown(
          screen.getByRole("radiogroup", { name: "Arrange", hidden: true })
        ),
        word
      ).toBe(true);
    }
  });

  it("finds Arrange's Align, and hides Arrange for a word it doesn't say", () => {
    mount("box");
    openTab("Style");
    type("align");
    expect(
      shown(screen.getByRole("radiogroup", { name: "Align", hidden: true }))
    ).toBe(true);
    // A word Arrange doesn't say hides it with its section.
    type("opacity");
    const arrange = screen.queryByRole("radiogroup", {
      name: "Arrange",
      hidden: true,
    });
    expect(arrange === null || !shown(arrange)).toBe(true);
  });

  it("finds a text block's Text style by its name and by a style's name", () => {
    mount("heading", TEXT_STYLES);
    openTab("Style");
    for (const word of ["text style", "eyebrow"]) {
      type(word);
      const picker = shownPanel().querySelector<HTMLElement>(
        '[data-control="text-style"]'
      );
      expect(picker, word).not.toBeNull();
      expect(shown(picker!), word).toBe(true);
    }
  });
});

describe("the panel's menu while filtered", () => {
  it("folds what the filter shows, and leaves the author's folds for after", () => {
    mount();
    openTab("Style");
    const before = openSections();
    type("colour");
    expect(openSections().length).toBeGreaterThan(0);
    fireEvent.keyDown(screen.getByRole("button", { name: /^Actions for / }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Collapse all" }));
    expect(openSections()).toEqual([]);
    type("");
    expect(openSections()).toEqual(before);
  });
});

describe("Style while filtered", () => {
  it("finds a keyword choice by its words", () => {
    mount();
    openTab("Style");
    type("sticky");
    expect(shownProperties()).toContain("position");
  });

  it("keeps a refused value a field holds through a search and its clearing", () => {
    mount();
    openTab("Style");
    const size = shownPanel().querySelector<HTMLElement>(
      '[data-section="size"] [data-slot="accordion-trigger"]'
    )!;
    if (size.getAttribute("aria-expanded") !== "true") fireEvent.click(size);
    const width = () =>
      shownPanel().querySelector<HTMLInputElement>(
        '[data-property="maxWidth"] input'
      )!;
    fireEvent.change(width(), { target: { value: "wide" } });
    fireEvent.blur(width());
    type("height");
    type("");
    expect(width().value).toBe("wide");
  });
});

describe("a Section's Full screen over its min height", () => {
  it("stays shown for a search that finds it", () => {
    mount("section");
    openTab("Style");
    type("full screen");
    const preset = screen.getByRole("button", { name: "Full screen" });
    expect(preset.closest("[hidden]")).toBeNull();
  });
});

describe("Content width by its choices", () => {
  it("is found by Boxed", () => {
    mount("section");
    openTab("Style");
    type("boxed");
    const control = screen.getByRole("radiogroup", { name: "Content width" });
    expect(control.closest("[hidden]")).toBeNull();
  });
});

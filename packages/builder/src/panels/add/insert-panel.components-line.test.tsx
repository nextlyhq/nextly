// @vitest-environment jsdom

/**
 * The Add panel's two tabs, and the components it no longer lists.
 *
 * - Add has the tabs "Blocks" and "Sections", the Sections tab naming how
 *   many saved sections the site has: a tab with no count, or one counting
 *   something else (the blocks, every entry), fails here.
 * - Blocks lists no component, at its end or anywhere: the Components panel
 *   lists them, and a panel still adding a "Your components" group fails.
 * - A search that matches components says how many on one line, and its link
 *   opens Components on that search: a line counting blocks too, a link
 *   handing over no search, or a line shown for a search matching none
 *   fails.
 *
 * @module insert-panel.components-line.test
 */
import {
  clearBlocks,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EMPTY_SELECTION } from "../../canvas/selection";
import type { EditorState } from "../../store/editor-state";

import { InsertPanel } from "./insert-panel";

beforeAll(() => {
  // The command list sizes itself with a ResizeObserver and scrolls its
  // active row into view; jsdom has neither.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

const base = {
  version: 1,
  description: "A block.",
  example: { props: {} },
  render: () => null,
};

function registerText(): void {
  registerBlocks(
    [
      { ...base, name: "acme/text", editor: { label: "Text" } },
      { ...base, name: "acme/heading", editor: { label: "Heading" } },
    ] as never,
    { source: "acme" }
  );
}

function editor(): EditorState {
  return {
    document: { formatVersion: 1, kind: "page", nodes: [] } as BlockDocument,
    limits: DEFAULT_LIMITS,
    selectedId: null,
    selection: EMPTY_SELECTION,
    select: vi.fn(),
    apply: vi.fn(),
    applyAll: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState;
}

/** A component of one Text block, made for `area` where one is given. */
function component(id: string, title: string, area?: "header" | "footer") {
  return {
    id,
    title,
    ...(area === undefined ? {} : { area }),
    document: {
      formatVersion: 1,
      kind: "component",
      nodes: [{ id: `${id}-root`, type: "acme/text", version: 1, props: {} }],
    } as unknown as ComponentDocument,
  };
}

/** A saved section of one Text block. */
function section(id: string, title: string) {
  return {
    id,
    title,
    category: "Sections",
    document: {
      formatVersion: 1,
      kind: "pattern",
      nodes: [{ id: `${id}-a`, type: "acme/text", version: 1, props: {} }],
    } as unknown as BlockDocument,
  };
}

const HEADER = component("site-header", "Site header", "header");
const SLIM = component("slim-header", "Slim header", "header");
const PROMO = component("promo", "Promo card");
const COMPONENTS = [HEADER, SLIM, PROMO];
const LOOKUP = new Map(COMPONENTS.map(row => [row.id, row.document]));
const SECTIONS = [
  section("hero", "Hero"),
  section("pricing", "Pricing table"),
  section("faq", "Questions"),
];

function search(): HTMLElement {
  return screen.getByRole("combobox", { name: "Insert a block" });
}

/** The line a search matching components shows, as its words. */
function componentsLine(): string {
  return (
    document
      .querySelector("[data-components-line]")
      ?.textContent?.replace(/\s+/g, " ")
      .trim() ?? ""
  );
}

describe("the Add panel's tabs", () => {
  it("has the tabs Blocks and Sections, Sections naming how many sections the site has", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
      />
    );

    const tabs = screen.getAllByRole("tab");
    expect(
      tabs.map(tab => tab.getAttribute("aria-label") ?? tab.textContent)
    ).toEqual(["Blocks", "Sections, 3"]);
    // The count is drawn on the tab, beside its name.
    const sections = screen.getByRole("tab", { name: "Sections, 3" });
    expect(sections.textContent?.replace(/\s+/g, " ").trim()).toBe(
      "Sections 3"
    );
  });

  it("counts no sections while they are still being read, or could not be", () => {
    registerText();
    const { rerender } = render(
      <InsertPanel
        editor={editor()}
        patterns={[]}
        library={{ patternsReading: true }}
      />
    );
    expect(screen.getByRole("tab", { name: "Sections" }).textContent).toBe(
      "Sections"
    );

    rerender(
      <InsertPanel
        editor={editor()}
        patterns={[]}
        library={{ patterns: "unavailable" }}
      />
    );
    expect(screen.getByRole("tab", { name: "Sections" }).textContent).toBe(
      "Sections"
    );

    // Read, and none saved: the tab says so.
    rerender(<InsertPanel editor={editor()} patterns={[]} />);
    expect(screen.getByRole("tab", { name: "Sections, 0" })).toBeTruthy();
  });

  it("lists no component in Blocks, at its end or anywhere", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
      />
    );

    const listbox = screen.getByRole("listbox");
    const options = within(listbox)
      .getAllByRole("option")
      .map(option => option.getAttribute("aria-label"));
    expect(options).toEqual(["Heading", "Text"]);
    expect(listbox.querySelector('[data-kind="component"]')).toBeNull();
    expect(within(listbox).queryByText("Your components")).toBeNull();
    // And says it searches blocks, not components.
    expect(search().getAttribute("placeholder")).toBe("Search blocks");
  });
});

describe("a search in Add that matches components", () => {
  it("says how many match on one line, and its link opens Components on that search", () => {
    registerText();
    const onOpenComponents = vi.fn();
    render(
      <InsertPanel
        editor={editor()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    expect(componentsLine()).toBe("");

    fireEvent.change(search(), { target: { value: " header " } });

    expect(componentsLine()).toBe("2 components match · Open Components");
    // Still no component tile: the line is the only mention.
    expect(
      document.querySelector('[cmdk-item][data-kind="component"]')
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Components" }));
    expect(onOpenComponents).toHaveBeenCalledWith("header", undefined);
  });

  it("says one component in the singular", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={() => {}}
      />
    );
    fireEvent.change(search(), { target: { value: "promo" } });
    expect(componentsLine()).toBe("1 component matches · Open Components");
  });

  it("shows no line for a search matching blocks and no component", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={() => {}}
      />
    );
    fireEvent.change(search(), { target: { value: "text" } });
    expect(componentsLine()).toBe("");
    expect(
      screen.queryByRole("button", { name: "Open Components" })
    ).toBeNull();
  });

  it("opens Components from the keyboard, Enter on the link taking no tile", () => {
    registerText();
    const onOpenComponents = vi.fn();
    const ed = editor();
    render(
      <InsertPanel
        editor={ed}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    fireEvent.change(search(), { target: { value: "head" } });
    // "head" matches the Heading block too, which Enter in the palette adds.
    const link = screen.getByRole("button", { name: "Open Components" });
    link.focus();
    fireEvent.keyDown(link, { key: "Enter" });

    expect(onOpenComponents).toHaveBeenCalledWith("head", undefined);
    expect(ed.apply).not.toHaveBeenCalled();
  });

  it("opens Components on Enter in the search when only components match", () => {
    // Add once placed a component on Enter; with no tile to take, Enter now
    // goes where the component is.
    registerText();
    const onOpenComponents = vi.fn();
    const ed = editor();
    render(
      <InsertPanel
        editor={ed}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    fireEvent.change(search(), { target: { value: "promo" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onOpenComponents).toHaveBeenCalledWith("promo", undefined);
    expect(ed.apply).not.toHaveBeenCalled();
  });

  it("adds the first tile on Enter while a block matches, components or not", () => {
    registerText();
    const onOpenComponents = vi.fn();
    const ed = editor();
    render(
      <InsertPanel
        editor={ed}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    // "head" matches the Heading block and two header components.
    fireEvent.change(search(), { target: { value: "head" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onOpenComponents).not.toHaveBeenCalled();
    expect(ed.apply).toHaveBeenCalledTimes(1);
  });

  it("counts without a link where the host offers no Components panel", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
      />
    );
    fireEvent.change(search(), { target: { value: "header" } });
    expect(componentsLine()).toBe("2 components match");
  });
});

describe("the place the Add panel's switch chose", () => {
  /** A page of one Section, Hero, holding a heading, with Hero selected. */
  function heroSelected(): EditorState {
    registerBlocks(
      [
        {
          ...base,
          name: "acme/section",
          editor: { label: "Section", category: "layout" },
          slots: { children: {} },
        },
        { ...base, name: "acme/text", editor: { label: "Text" } },
      ] as never,
      { source: "acme" }
    );
    const page = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "hero",
          type: "acme/section",
          version: 1,
          props: {},
          name: "Hero",
          slots: {
            children: [{ id: "t", type: "acme/text", version: 1, props: {} }],
          },
        },
      ],
    } as BlockDocument;
    return {
      ...editor(),
      document: page,
      selectedId: "hero",
      selection: { ids: ["hero"], primary: "hero" },
    } as unknown as EditorState;
  }

  function flipTo(name: string | RegExp): void {
    const group = screen.getByRole("group", {
      name: "Where the next block goes",
    });
    fireEvent.click(within(group).getByRole("button", { name }));
  }

  it("goes with the search to Components, so a component lands where Add would have put it", () => {
    const onOpenComponents = vi.fn();
    render(
      <InsertPanel
        editor={heroSelected()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    flipTo("After it");
    fireEvent.change(search(), { target: { value: "promo" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Components" }));
    expect(onOpenComponents).toHaveBeenCalledWith("promo", { after: "hero" });

    flipTo(/^Inside/);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onOpenComponents).toHaveBeenLastCalledWith("promo", {
      inside: "hero",
    });
  });

  it("hands no place when the switch was left as it was", () => {
    const onOpenComponents = vi.fn();
    render(
      <InsertPanel
        editor={heroSelected()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    fireEvent.change(search(), { target: { value: "promo" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Components" }));
    expect(onOpenComponents).toHaveBeenCalledWith("promo", undefined);
  });

  it("does not open Components on the Enter an input method composes with", () => {
    const onOpenComponents = vi.fn();
    render(
      <InsertPanel
        editor={editor()}
        components={COMPONENTS}
        componentDefinitions={LOOKUP}
        onOpenComponents={onOpenComponents}
      />
    );
    fireEvent.change(search(), { target: { value: "promo" } });
    fireEvent.keyDown(search(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(search(), { key: "Enter", keyCode: 229 });
    expect(onOpenComponents).not.toHaveBeenCalled();
  });
});

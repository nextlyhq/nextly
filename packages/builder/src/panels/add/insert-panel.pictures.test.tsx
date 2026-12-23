// @vitest-environment jsdom

/**
 * The Sections tab draws a picture of each saved section, through the
 * host's `renderPicture`, with the real picture part behind it.
 *
 * Each case names the broken version it rules out:
 *
 * - Every saved section's tile carries its picture in place of the tier's
 *   mark. A panel that dropped the host's picture, or kept the mark beside it,
 *   fails the first case.
 * - The tab the panel opens on (Blocks) draws no picture and never asks the
 *   host for one: a panel that built every picture up front would hold its
 *   opening up for sections nobody looked at.
 * - A picture on an open tab draws nothing until its tile is on screen, so
 *   the tab opens at once and a long list draws only what is scrolled to.
 * - The tiles sit two to a row, with pictures or without.
 *
 * @module insert-panel.pictures.test
 */
import {
  clearBlocks,
  registerBlocks,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import { EMPTY_SELECTION } from "../../canvas/selection";
import {
  DocumentMiniature,
  type MiniatureRender,
} from "../../shared/document-miniature";
import { createMiniatureSession } from "../../shared/miniature-surface";

import { InsertPanel } from "./insert-panel";
import type { PatternInsertEntry } from "./inserter";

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
  vi.unstubAllGlobals();
});

const TEXT = {
  name: "acme/text",
  version: 1,
  description: "Text.",
  example: { props: {} },
  editor: { label: "Text" },
  render: ({ props }: { props: { text?: string } }) =>
    createElement("p", { "data-testid": "drawn" }, props.text ?? ""),
} as unknown as AnyBlockDefinition;

const RENDER: MiniatureRender = {
  blocks: { get: type => (type === TEXT.name ? TEXT : undefined) },
  siteStyles: false,
};

function editor(): EditorState {
  return {
    document: { formatVersion: 1, kind: "page", nodes: [] } as BlockDocument,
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

function section(id: string, title: string) {
  return {
    id,
    title,
    category: "Sections",
    document: {
      formatVersion: 1,
      kind: "pattern",
      nodes: [
        {
          id: `00000000-0000-4000-8000-0000000000${id}`,
          type: TEXT.name,
          version: 1,
          props: { text: `${title} text` },
        },
      ],
    } as unknown as BlockDocument,
  };
}

const SECTIONS = [section("a1", "Hero"), section("a2", "Pricing")];

/** An observer the test shows on screen when it says so. */
function stubObserver(): { show: () => void } {
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        callbacks.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    }
  );
  return {
    show: () => {
      for (const callback of callbacks) {
        callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      }
    },
  };
}

/** The host's `renderPicture`: the real part, as the plugin hands it. */
function pictures() {
  const session = createMiniatureSession();
  return vi.fn(
    (entry: PatternInsertEntry): ReactNode => (
      <DocumentMiniature
        documents={[entry.document]}
        render={RENDER}
        icon="section"
        session={session}
      />
    )
  );
}

function openTab(name: "Blocks" | "Sections"): void {
  // By the name it starts with: the Sections tab is named with its count.
  fireEvent.mouseDown(
    screen.getByRole("tab", { name: new RegExp(`^${name}`) }),
    { button: 0 }
  );
}

/** A saved section's tile, named by its title and the Copy mark it draws. */
function tile(title: string): HTMLElement {
  return screen.getByRole("option", { name: `${title}, Copy` });
}

/** The columns the open tab's grid is laid out in. */
function columns(): string | undefined {
  return document
    .querySelector<HTMLElement>("[style*='--nx-insert-columns']")
    ?.style.getPropertyValue("--nx-insert-columns");
}

describe("the Sections tab's pictures", () => {
  it("puts each saved section's picture in its tile, in place of the mark", () => {
    registerBlocks([TEXT], { source: "acme" });
    const { show } = stubObserver();
    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        renderPicture={pictures()}
      />
    );

    openTab("Sections");
    act(() => show());

    for (const title of ["Hero", "Pricing"]) {
      const row = tile(title);
      const picture = row.querySelector(".nx-picture");
      expect(picture, title).not.toBeNull();
      expect(picture?.getAttribute("data-state")).toBe("drawn");
      // Its own section, drawn by the renderer (its scoped sheet aside).
      expect(
        [...(picture?.querySelectorAll(".nx-picture__document *") ?? [])]
          .filter(
            node => node.tagName !== "STYLE" && node.children.length === 0
          )
          .map(node => node.textContent)
          .join("")
      ).toBe(`${title} text`);
      // The picture stands in for the mark rather than beside it.
      expect(row.querySelector(".nx-block-icon")).toBeNull();
    }
    expect(columns()).toBe("2");
  });

  it("draws no picture on the Blocks tab it opens on, and asks for none", () => {
    registerBlocks([TEXT], { source: "acme" });
    stubObserver();
    const renderPicture = pictures();
    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        renderPicture={renderPicture}
      />
    );

    expect(screen.getByRole("option", { name: "Text" })).toBeTruthy();
    expect(document.querySelector(".nx-picture")).toBeNull();
    expect(renderPicture).not.toHaveBeenCalled();
    expect(columns()).toBe("2");
  });

  it("draws nothing in a picture until its tile is on screen", () => {
    registerBlocks([TEXT], { source: "acme" });
    const { show } = stubObserver();
    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        renderPicture={pictures()}
      />
    );

    openTab("Sections");
    // The tab is open with every tile and its picture's frame, and no page
    // drawn in any of them yet.
    expect(tile("Hero").querySelector(".nx-picture")).not.toBeNull();
    expect(screen.queryAllByTestId("drawn")).toHaveLength(0);

    act(() => show());
    expect(screen.queryAllByTestId("drawn")).toHaveLength(2);
  });

  it("keeps the mark, two to a row as every tile is, for a host with no pictures", () => {
    registerBlocks([TEXT], { source: "acme" });
    render(<InsertPanel editor={editor()} patterns={SECTIONS} />);

    openTab("Sections");
    expect(tile("Hero").querySelector(".nx-picture")).toBeNull();
    expect(tile("Hero").querySelector(".nx-block-icon")).not.toBeNull();
    expect(columns()).toBe("2");
  });

  it("marks a tile drawn with a picture as one, which the stylesheet lays out as a card", () => {
    // The card layout follows the tiles that have a picture, not the tab: a
    // host that draws none keeps the mark tiles as every tab lays them out.
    registerBlocks([TEXT], { source: "acme" });
    const view = render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        renderPicture={pictures()}
      />
    );
    openTab("Sections");
    expect(tile("Hero").getAttribute("data-insert-tile")).toBe("picture");
    view.unmount();

    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        renderPicture={() => false}
      />
    );
    openTab("Sections");
    expect(tile("Hero").hasAttribute("data-insert-tile")).toBe(false);
  });

  it("keeps the mark for a section the host draws no picture for, whatever it returns", () => {
    registerBlocks([TEXT], { source: "acme" });
    render(
      <InsertPanel
        editor={editor()}
        patterns={SECTIONS}
        // A host writing `has(entry) && <Picture />` returns false for none.
        renderPicture={() => false}
      />
    );

    openTab("Sections");
    expect(tile("Hero").querySelector(".nx-picture")).toBeNull();
    expect(tile("Hero").querySelector(".nx-block-icon")).not.toBeNull();
  });

  it("draws one group of saved sections under no heading, and two under theirs", () => {
    registerBlocks([TEXT], { source: "acme" });
    const headings = () =>
      [...document.querySelectorAll("[cmdk-group-heading]")].map(
        heading => heading.textContent
      );
    const view = render(<InsertPanel editor={editor()} patterns={SECTIONS} />);
    openTab("Sections");
    // One group: a heading over the only list says nothing.
    expect(headings()).toEqual([]);
    expect(tile("Hero")).toBeTruthy();
    view.unmount();

    render(
      <InsertPanel
        editor={editor()}
        patterns={[
          ...SECTIONS,
          { ...section("a3", "Footer band"), category: "Footers" },
        ]}
      />
    );
    openTab("Sections");
    expect(headings().length).toBe(2);
  });

  it("keeps the saved sections' headings while a search leaves one group", () => {
    // "One group" is the library's, not what a search happens to leave.
    registerBlocks([TEXT], { source: "acme" });
    render(
      <InsertPanel
        editor={editor()}
        patterns={[
          ...SECTIONS,
          { ...section("a3", "Footer band"), category: "Footers" },
        ]}
      />
    );
    openTab("Sections");
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "Footer" },
    });
    // Each heading's own words, beside the Copy mark every one carries.
    expect(
      [...document.querySelectorAll("[cmdk-group-heading]")].map(heading => [
        heading.querySelector(".nx-insert-panel__heading-text")?.textContent,
        heading.querySelector(".nx-reuse-mark")?.textContent,
      ])
    ).toEqual([["Footers", "Copy"]]);
  });
});

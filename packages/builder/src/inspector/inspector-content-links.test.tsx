// @vitest-environment jsdom

/**
 * How the Content tab says linking is done, on the real core blocks.
 *
 * - Box, Card and Column each have a Link, with one line under it saying a
 *   visitor can click anywhere on the block, and an optional "Screen reader
 *   label" whose empty field shows the name the link is read aloud by
 *   without one: the first heading inside, else the address. Section has no
 *   Link.
 * - A Text says how to link some of its words, with the Link key as the
 *   keyboard spells it: ⌘K on a Mac, Ctrl+K on Windows and Linux.
 *
 * The editor is the real one (`useEditorState`), so what the panel writes is
 * what the page holds.
 *
 * @module inspector-content-links.test
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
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
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { useEditorState, type EditorState } from "../editor-state";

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
  vi.restoreAllMocks();
});

function nodeOf(
  id: string,
  type: string,
  props: Record<string, unknown> = {},
  children: BlockNode[] = []
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id,
    type,
    version: block.version,
    props,
    ...(children.length === 0 ? {} : { slots: { children } }),
  } as BlockNode;
}

const heading = (id: string, text: string): BlockNode =>
  nodeOf(id, "core/heading", { text, level: "h3" });

const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    nodeOf("hero", "core/section", { as: "section" }),
    // The first heading inside names the link, however deep it sits.
    nodeOf("box", "core/box", { as: "div", link: "/plans" }, [
      nodeOf("inner", "core/box", { as: "div" }, [
        heading("box-title", "Pricing plans"),
      ]),
      heading("box-second", "Not this one"),
    ]),
    // No heading inside: the address names it.
    nodeOf("card", "core/card", {
      as: "article",
      link: "https://example.com/tour",
      target: "_blank",
    }),
    // Linked to an entry, with no heading inside: the entry's title names it.
    nodeOf("promo", "core/card", {
      as: "div",
      entryCollection: "pages",
      entryId: "p-1",
    }),
    nodeOf("row", "core/columns", {}, [
      nodeOf("col", "core/column", { as: "div" }, [
        heading("col-title", "Our harbour"),
      ]),
    ]),
    nodeOf("words", "core/text", { text: "Hello" }),
  ],
} as BlockDocument;

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host(): React.JSX.Element {
  const state = useEditorState({ initialDocument: PAGE });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      contentServices={{
        // The host's search, as the Link's own chip asks it.
        findLinkTargets: async () => [
          { id: "p-1", collection: "pages", group: "Pages", title: "Promo" },
        ],
      }}
    />
  );
}

/** The panel on `id`'s Content tab. */
function contentOf(id: string): HTMLElement {
  render(<Host />);
  act(() => editor().select(id));
  return screen.getByRole("tabpanel", { name: "Content" });
}

/** The Content tab's Link section on `id`, opened. */
function linkOf(id: string): HTMLElement {
  const content = contentOf(id);
  const header = within(content)
    .getAllByRole("button")
    .find(button => /^Link/.test(button.textContent ?? ""));
  if (header === undefined) throw new Error(`no Link section on ${id}`);
  if (header.getAttribute("aria-expanded") !== "true") fireEvent.click(header);
  return within(content).getByRole("region", { name: /^Link/ });
}

const stored = (id: string): BlockNode | undefined =>
  findNode(editor().document.nodes, id);

/** Tell the panel which keyboard it is on, as a browser's `navigator` does. */
function onPlatform(platform: string): void {
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
}

describe("a container's Link", () => {
  it.each([
    ["box", "Visitors can click anywhere on the box.", "Pricing plans"],
    [
      "card",
      "Visitors can click anywhere on the card.",
      "https://example.com/tour",
    ],
    // A column stores its link and does not draw it yet, and says so.
    [
      "col",
      "Saved now. Visitors can click the column once columns draw their links.",
      "Our harbour",
    ],
  ])(
    "on the %s says what a visitor can click, with a label showing today's name",
    (id, line, name) => {
      const link = linkOf(id);
      expect(within(link).getByText(line)).toBeTruthy();
      // The label's note: stored, not read aloud yet.
      expect(
        within(link).getByText(
          "Saved now. Screen readers use it once linked blocks name their links with it."
        )
      ).toBeTruthy();
      const label = within(link).getByRole("textbox", {
        name: "Screen reader label",
      });
      expect(label.getAttribute("placeholder")).toBe(name);
      expect((label as HTMLInputElement).value).toBe("");
    }
  );

  it("shows the linked entry's title where nothing inside is a heading", async () => {
    const label = within(linkOf("promo")).getByRole("textbox", {
      name: "Screen reader label",
    });
    await waitFor(() =>
      expect(label.getAttribute("placeholder")).toBe("Promo")
    );
  });

  it("stores what is typed as the link's label, beside the link as it was", () => {
    const label = within(linkOf("card")).getByRole("textbox", {
      name: "Screen reader label",
    });
    fireEvent.change(label, { target: { value: "Take the tour" } });
    fireEvent.blur(label);
    expect(stored("card")?.props).toEqual({
      as: "article",
      link: "https://example.com/tour",
      target: "_blank",
      linkLabel: "Take the tour",
    });
  });

  it("is not on a Section, whose panel has no Content to hold one", () => {
    const { container: panel } = render(<Host />);
    act(() => editor().select("hero"));
    // The Section's panel is drawn: its Style tab is there.
    expect(within(panel).getByRole("tab", { name: "Style" })).toBeTruthy();
    expect(within(panel).queryByRole("tabpanel", { name: "Content" })).toBe(
      null
    );
    expect(within(panel).queryByText(/Visitors can click anywhere/)).toBe(null);
    expect(
      within(panel).queryByRole("textbox", { name: "Screen reader label" })
    ).toBe(null);
    // And the block declares none, so no tab could draw one.
    const section = coreBlocks.find(each => each.name === "core/section");
    expect(Object.keys(section?.props ?? {})).not.toContain("link");
    expect(Object.keys(section?.props ?? {})).not.toContain("linkLabel");
  });
});

describe("a Text's Content tab", () => {
  it("says to press ⌘K on a Mac", () => {
    onPlatform("MacIntel");
    expect(
      within(contentOf("words")).getByText(
        "To link words, select them on the page and press Link (⌘K)."
      )
    ).toBeTruthy();
  });

  it.each(["Win32", "Linux x86_64"])("says to press Ctrl+K on %s", platform => {
    onPlatform(platform);
    const content = contentOf("words");
    expect(
      within(content).getByText(
        "To link words, select them on the page and press Link (Ctrl+K)."
      )
    ).toBeTruthy();
    expect(within(content).queryByText(/⌘/)).toBe(null);
  });

  it("is said on a Text only", () => {
    onPlatform("MacIntel");
    expect(within(contentOf("card")).queryByText(/To link words/)).toBe(null);
  });
});

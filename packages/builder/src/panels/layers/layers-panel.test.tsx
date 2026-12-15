// @vitest-environment jsdom

/**
 * The layers panel, driven through a host that renders it against a real editor.
 *
 * What is only true HERE is the part `layers.ts` cannot decide: which branches
 * are open, and who is allowed to close them. The tree, its labels and its
 * filter are asserted there, without a DOM.
 *
 * The expansion rules are the reason this file exists. Each of the three things
 * that open a branch — the author, a selection, a search — is correct alone and
 * wrong when they share one derived set, and the failure is not visible from
 * either module's own tests.
 *
 * @module layers-panel.test
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { renderToStaticMarkup } from "react-dom/server";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";

import { PreviewedEntryProvider } from "../../canvas/previewed-entry";
import {
  clearBlocks,
  hasBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";

import { labelNotInName } from "../../shared/label-in-name.fixture";
import { LAYERS_DEPTH_PX } from "./layers-drop";
import { LayersPanel } from "./layers-panel";
import { componentTitles } from "./layers";
import { useEditorState, type EditorState } from "../../store/editor-state";

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  // The tree virtualizes, so it measures its scroll container and observes
  // resizes. jsdom provides neither, and without them the render throws before
  // any assertion runs.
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
  // Every element reports zero size in jsdom, and a virtualizer told its
  // viewport is zero pixels tall renders no rows at all — so the panel would
  // be empty for a reason that has nothing to do with the panel.
  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    value: 800,
  });
});

const base = {
  version: 1,
  description: "A block.",
  example: { props: {} },
  render: () => null,
};

function register() {
  if (hasBlock("core/heading")) return;
  registerBlocks(
    [
      {
        ...base,
        name: "core/heading",
        editor: { label: "Heading", icon: "heading" },
      },
      {
        ...base,
        name: "core/box",
        editor: { label: "Box", icon: "container" },
        slots: { children: {} },
      },
    ] as never,
    { source: "layers-panel-test" }
  );
}

function node(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  return { id, type, version: 1, props: {}, ...extra } as BlockNode;
}

/** A box holding a heading, plus a sibling heading at the top level. */
function nestedDocument(): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      node("box", "core/box", {
        name: "Hero",
        slots: { children: [node("inner", "core/heading", { name: "Title" })] },
      }),
      node("loose", "core/heading", { name: "Footnote" }),
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;

function Host({
  document,
  keys = "bound",
  regions,
  componentTitle,
}: {
  document: BlockDocument;
  keys?: "bound" | "disabled" | "absent";
  regions?: React.ComponentProps<typeof LayersPanel>["regions"];
  componentTitle?: React.ComponentProps<typeof LayersPanel>["componentTitle"];
}): React.JSX.Element {
  const editor = useEditorState({ initialDocument: document });
  editorRef = editor;
  /*
   * No shortcut provider around it, deliberately.
   *
   * This component is exported and a host may mount it on its own, so it must
   * render without one. A harness that always supplied a provider could not
   * tell that apart from a panel that requires one.
   */
  return (
    <LayersPanel
      editor={editor}
      moveHints={keys === "bound"}
      regions={regions}
      componentTitle={componentTitle}
    />
  );
}

function renderPanel(
  document: BlockDocument = nestedDocument(),
  keys: "bound" | "disabled" | "absent" = "bound"
) {
  register();
  return render(<Host document={document} keys={keys} />);
}

/**
 * What a screen reader reads of an element: its text, less what is hidden
 * from it, such as the two drawn parts of a name cut in the middle.
 */
function readName(element: Element | null): string | undefined {
  if (element === null) return undefined;
  const read = element.cloneNode(true) as Element;
  for (const hidden of read.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return read.textContent ?? "";
}

/** The rows currently on screen, by their accessible name. */
function rows(): string[] {
  return screen
    .queryAllByRole("treeitem")
    .map(element => readName(element) ?? "");
}

describe("LayersPanel", () => {
  it("names a component placement by its component's title, and finds it by it", () => {
    register();
    render(
      <Host
        document={
          {
            formatVersion: 1,
            kind: "page",
            nodes: [
              node("hero", "nextly/component-instance", {
                props: { componentId: "cmp-hero" },
              }),
              node("other", "nextly/component-instance", {
                props: { componentId: "cmp-gone" },
              }),
            ],
          } as BlockDocument
        }
        componentTitle={id => (id === "cmp-hero" ? "Hero banner" : undefined)}
      />
    );

    // Named, and marked as a component in words as well as by its mark, so the
    // title is not mistaken for a block's own name. The fallback is already
    // the word, so it carries no second one.
    const label = (id: string) =>
      readName(window.document.querySelector(`[data-nx-layer="${id}"]`));
    const tags = () =>
      [...window.document.querySelectorAll(".nx-layer-row__tag")].map(
        tag => tag.textContent
      );
    expect(label("hero")).toBe("Hero banner");
    expect(label("other")).toBe("Component");
    expect(tags()).toEqual(["component"]);
    expect(
      window.document.querySelectorAll(".nx-layer-row[data-component]")
    ).toHaveLength(2);

    React.act(() => {
      fireEvent.change(screen.getByLabelText("Search layers"), {
        target: { value: "hero" },
      });
    });
    expect(screen.getAllByRole("treeitem")).toHaveLength(1);
    expect(label("hero")).toBe("Hero banner");
  });

  it("is titled Layers, as every panel on the rail is", () => {
    renderPanel();
    expect(
      screen.getByRole("heading", { level: 2, name: "Layers" })
    ).toBeTruthy();
  });

  it("draws no lines of keys under the tree; each key is named at its action", () => {
    /*
     * The four move lines are gone even where the host binds the moves: the
     * moves' keys are named in the row menu and in Help. Bound, so a panel
     * that still drew the legend for bound keys fails here.
     */
    renderPanel(nestedDocument(), "bound");
    const panel = screen.getByRole("tree").closest(".nx-layers-panel");
    expect(panel?.querySelector("ul, kbd")).toBeNull();
    expect(panel?.textContent).not.toContain("Move up");
    expect(
      screen.getByRole("tree").getAttribute("aria-describedby")
    ).toBeNull();
  });

  it("emits no keystroke at all in a SERVER render", () => {
    /*
     * The hydration case, and the only place it is observable.
     *
     * `detectApplePlatform` reads `navigator`, which a server does not have, so
     * it answers false there — a server would emit `Alt` and the first browser
     * render `⌥`, React would find markup it did not produce, and it would
     * throw the subtree away.
     *
     * No test in this file can see that: jsdom always HAS a `navigator`, so
     * resolving the platform during render gives the same answer as resolving
     * it after mounting, and every case above passes either way. Rendering to
     * a string is what removes the browser from the question — effects do not
     * run there, which is exactly the condition the server is in.
     */
    register();
    const html = renderToStaticMarkup(<Host document={nestedDocument()} />);

    expect(html).not.toContain("Move up");
    expect(html).not.toContain("Alt");
    expect(html).not.toContain("\u2325");
  });

  it("shows the top level, and hides what is inside a collapsed block", () => {
    // The precondition for everything below. An assertion that a nested row is
    // ABSENT is satisfied by a panel that renders nothing at all, so the rows
    // that must be present are asserted first.
    renderPanel();

    expect(rows().some(text => text.includes("Hero"))).toBe(true);
    expect(rows().some(text => text.includes("Footnote"))).toBe(true);
    expect(rows().some(text => text.includes("Title"))).toBe(false);
  });

  it("draws each row the mark ITS OWN block declares", () => {
    /*
     * A layer node carries the block's type and nothing about its definition,
     * so the panel resolves the mark through the registry. The property that
     * separates a working resolution from a broken one is that two rows of
     * DIFFERENT types draw DIFFERENT marks — every row drawing the fallback
     * satisfies any count of marks, and a count is what a first draft of this
     * test asserted.
     *
     * Population first: both rows are on screen before either mark is judged.
     */
    renderPanel();
    const hero = screen
      .queryAllByRole("treeitem")
      .find(row => (row.textContent ?? "").includes("Hero"));
    const footnote = screen
      .queryAllByRole("treeitem")
      .find(row => (row.textContent ?? "").includes("Footnote"));
    expect(hero).toBeDefined();
    expect(footnote).toBeDefined();

    const markOf = (row: Element | undefined): string =>
      row?.querySelector(".nx-block-icon svg")?.getAttribute("class") ?? "";

    // `core/box` names "container" and `core/heading` names "heading", so the
    // two rows cannot be drawing the same glyph unless the lookup failed.
    expect(markOf(hero)).not.toBe("");
    expect(markOf(footnote)).not.toBe("");
    expect(markOf(hero)).not.toBe(markOf(footnote));

    // And neither is the fallback, which is what a lookup that found nothing
    // would draw for BOTH — indistinguishable from the above if the two blocks
    // had happened to name one concept.
    expect(markOf(hero)).not.toContain("lucide-blocks");
    expect(markOf(footnote)).not.toContain("lucide-blocks");
  });

  it("opens a selection's ancestors so a canvas click is visible here", () => {
    // A block selected on the canvas inside a collapsed container would
    // otherwise be highlighted in a tree showing none of it, which reads as the
    // panel ignoring the click.
    renderPanel();

    React.act(() => {
      editorRef?.select("inner");
    });

    expect(rows().some(text => text.includes("Title"))).toBe(true);
  });

  it("lets the author close a branch the SELECTION opened", () => {
    // THE case. Merging the selection's ancestors into the expanded set at
    // render makes this impossible: the author collapses the branch, the next
    // render puts it straight back, and an ancestor of the selected block can
    // never be closed.
    renderPanel();
    React.act(() => {
      editorRef?.select("inner");
    });
    expect(rows().some(text => text.includes("Title"))).toBe(true);

    // Two presses, which is what a keyboard user does. The tab stop follows the
    // SELECTION, so the first Left climbs from the selected child to its parent
    // — the APG move for a row with no children — and the second collapses it.
    // One press would leave the branch open and the test would be asserting
    // that the wrong row did nothing.
    const tree = screen.getByRole("tree");
    React.act(() => {
      fireEvent.keyDown(tree, { key: "ArrowLeft" });
    });
    React.act(() => {
      fireEvent.keyDown(tree, { key: "ArrowLeft" });
    });

    expect(rows().some(text => text.includes("Title"))).toBe(false);
  });

  it("selects the editor's node when a row is chosen", () => {
    renderPanel();

    const footnote = screen
      .getAllByRole("treeitem")
      .find(element => (element.textContent ?? "").includes("Footnote"));
    if (footnote === undefined) throw new Error("the Footnote row is missing");
    React.act(() => {
      fireEvent.click(footnote);
    });

    expect(editorRef?.selectedId).toBe("loose");
  });

  it("reveals a buried match while searching, and hides it again after", () => {
    // Search is a way of LOOKING. Storing the branches it opens would leave the
    // tree rearranged by a query the author has already cleared.
    renderPanel();
    const search = screen.getByLabelText("Search layers");

    React.act(() => {
      fireEvent.change(search, { target: { value: "Title" } });
    });
    expect(rows().some(text => text.includes("Title"))).toBe(true);

    React.act(() => {
      fireEvent.change(search, { target: { value: "" } });
    });
    expect(rows().some(text => text.includes("Title"))).toBe(false);
  });

  it("does not bake a search's branches into what the author has open", () => {
    // The case the test above CANNOT reach. The temporary branches are dropped
    // when the tree reports a new expanded set, and it only reports one when the
    // author toggles something — so a search followed by no interaction never
    // exercises the filter at all. Here the author collapses an unrelated branch
    // during the search, which is what makes the tree report, and the assertion
    // is that clearing the query still closes what only the search had opened.
    renderPanel();
    const search = screen.getByLabelText("Search layers");

    React.act(() => {
      fireEvent.change(search, { target: { value: "Title" } });
    });
    expect(rows().some(text => text.includes("Title"))).toBe(true);

    // Any author-driven expansion change while the query stands.
    const tree = screen.getByRole("tree");
    React.act(() => {
      fireEvent.keyDown(tree, { key: "*" });
    });

    React.act(() => {
      fireEvent.change(search, { target: { value: "" } });
    });

    expect(rows().some(text => text.includes("Title"))).toBe(false);
  });

  it("shows the whole tree again, with the rows open before, once a search that matched nothing is cleared", async () => {
    renderPanel();
    // The author opens the Hero box: its Title row shows.
    const hero = screen
      .getAllByRole("treeitem")
      .find(element => (element.textContent ?? "").includes("Hero"));
    if (hero === undefined) throw new Error("the Hero row is missing");
    React.act(() => {
      fireEvent.keyDown(hero, { key: "ArrowRight" });
    });
    expect(rows()).toHaveLength(3);
    const search = screen.getByLabelText("Search layers");

    React.act(() => {
      fireEvent.change(search, { target: { value: "zzz" } });
    });
    expect(rows()).toEqual([]);

    React.act(() => {
      fireEvent.change(search, { target: { value: "" } });
    });

    // Every row again, Hero still open, without reopening the panel.
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().some(text => text.includes("Title"))).toBe(true);
  });

  it("says so when nothing matches, rather than showing an empty tree", () => {
    renderPanel();

    React.act(() => {
      fireEvent.change(screen.getByLabelText("Search layers"), {
        target: { value: "zzzz" },
      });
    });

    // `getByText` throws when absent, so reaching the assertion is the
    // evidence; the assertion pins that it is the panel note rather than a row.
    expect(screen.getByText(/no blocks match/i).className).toContain(
      "nx-layers-panel__note"
    );
  });

  it("names a locked block as locked, in text rather than by an icon alone", () => {
    // An icon with no accessible name announces as an image called nothing, so
    // the badge ships the word and clips it visually.
    render(
      <Host
        document={
          {
            formatVersion: 1,
            kind: "page",
            nodes: [node("a", "core/heading", { locked: true })],
          } as BlockDocument
        }
      />
    );
    register();

    expect(screen.getAllByRole("treeitem")[0]?.textContent ?? "").toMatch(
      /locked/i
    );
  });

  it("names a block marked never to be quoted as not quoted in search, to a screen reader too", () => {
    render(
      <Host
        document={
          {
            formatVersion: 1,
            kind: "page",
            nodes: [
              node("a", "core/section", {
                name: "Pricing table",
                nosnippet: true,
              }),
              node("b", "core/section", { name: "Questions" }),
            ],
          } as BlockDocument
        }
      />
    );
    register();

    expect(
      screen.getByRole("treeitem", {
        name: /Pricing table.*not quoted in search/i,
      })
    ).toBeTruthy();
    expect(
      screen.getByRole("treeitem", { name: /Questions/ }).textContent
    ).not.toMatch(/quoted/i);
  });

  it("names a row inside a locked block as locked BY that block, quieter than its own", () => {
    // A lock covers everything inside the block: each row inside says so in
    // words, naming the block to unlock, and only the locked block's own row
    // carries the stronger badge.
    render(
      <Host
        document={
          {
            formatVersion: 1,
            kind: "page",
            nodes: [
              node("hero", "core/heading", {
                locked: true,
                name: "Hero",
                slots: {
                  children: [
                    node("inner", "core/heading", {
                      slots: { children: [node("deep", "core/heading")] },
                    }),
                  ],
                },
              }),
            ],
          } as BlockDocument
        }
      />
    );
    register();
    fireEvent.keyDown(screen.getAllByRole("treeitem")[0]!, { key: "*" });

    const [hero, inner] = screen.getAllByRole("treeitem");
    expect(hero?.querySelector('[data-lock="own"]')?.textContent).toBe(
      "Locked"
    );
    expect(inner?.textContent).toContain("Locked by Hero");
    expect(inner?.querySelector('[data-lock="own"]')).toBeNull();
    expect(inner?.querySelector('[data-lock="inherited"]')?.textContent).toBe(
      "Locked by Hero"
    );
  });

  it("offers to open only the rows that hold something", () => {
    // A row that opens onto nothing would show a twisty that does nothing,
    // and announce itself as a closed branch to a screen reader.
    renderPanel();
    const row = (name: string) =>
      screen
        .getAllByRole("treeitem")
        .find(element => element.textContent?.includes(name));
    expect(row("Hero")?.getAttribute("aria-expanded")).toBe("false");
    expect(row("Footnote")?.hasAttribute("aria-expanded")).toBe(false);
  });

  it("indents a level by exactly the distance a drag moves to nest one level", () => {
    // The drop line is drawn at a depth by the tree's indent, and the pointer
    // reaches that depth by the drag's step: two different numbers would put
    // the line a level away from where the hand is.
    renderPanel();
    // Selecting the inner block opens the box, so both rows are drawn.
    act(() => editorRef?.select("inner"));
    const padding = (name: string): number => {
      const row = screen
        .getAllByRole("treeitem")
        .find(element => element.textContent?.includes(name));
      return Number.parseFloat(row?.style.paddingLeft ?? "NaN");
    };
    expect(padding("Title") - padding("Hero")).toBe(LAYERS_DEPTH_PX);
  });

  it("teaches an empty page its first block, with a button that opens Add", () => {
    register();
    const onAddBlock = vi.fn();
    function Empty(): React.JSX.Element {
      const editor = useEditorState({
        initialDocument: {
          formatVersion: 1,
          kind: "page",
          nodes: [],
        } as BlockDocument,
      });
      return <LayersPanel editor={editor} onAddBlock={onAddBlock} />;
    }
    render(<Empty />);

    const empty = document.querySelector('[data-empty="layers"]');
    expect(empty?.textContent).toContain("This page has no blocks yet.");
    fireEvent.click(screen.getByRole("button", { name: "Add a block" }));
    expect(onAddBlock).toHaveBeenCalledTimes(1);
  });

  it("names the region edited in place when it has no blocks, and offers no button where the host gives none", () => {
    register();
    function Empty(): React.JSX.Element {
      const editor = useEditorState({
        initialDocument: {
          formatVersion: 1,
          kind: "page",
          nodes: [],
        } as BlockDocument,
      });
      return (
        <LayersPanel editor={editor} editedRegion={{ label: "Site header" }} />
      );
    }
    render(<Empty />);

    expect(screen.getByText("Site header has no blocks yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a block" })).toBeNull();
  });

  it("keeps its explanation behind the ⓘ beside its title, opened by a click", async () => {
    renderPanel();

    expect(screen.queryByText(/Every block on the page, in order/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About Layers" }));
    expect(
      await screen.findByText(/Every block on the page, in order/)
    ).toBeTruthy();
  });
});

describe("a long name in a Layers row", () => {
  // A component with one text property, so a copy is named by its text.
  const chip = {
    formatVersion: 1,
    kind: "component",
    nodes: [
      { id: "t", type: "core/heading", version: 1, props: { text: "Default" } },
    ],
    exposed: [
      {
        id: "label",
        label: "Label",
        nodeId: "t",
        propPath: "text",
        type: "text",
      },
    ],
  } as unknown as ComponentDocument;

  function renderCopies(title: string, nodes: BlockNode[]) {
    register();
    render(
      <Host
        document={{ formatVersion: 1, kind: "page", nodes } as BlockDocument}
        componentTitle={componentTitles([
          { id: "cmp-chip", title, document: chip },
        ])}
      />
    );
  }

  const copy = (id: string, label: string) =>
    node(id, "nextly/component-instance", {
      props: { componentId: "cmp-chip", overrides: { label } },
    });

  function labelOf(id: string): HTMLElement {
    const label = window.document.querySelector<HTMLElement>(
      `.nx-layer-row__label[data-nx-layer="${id}"]`
    );
    if (label === null) throw new Error(`no row label for ${id}`);
    return label;
  }

  it("cuts a copy's name where its own text starts, with the whole name on hover", () => {
    // The title holds the joint too: the cut is at the copy's text, not at
    // the first " · " in the name.
    const title = "Marketing · seasonal promotions";
    renderCopies(title, [copy("a", "Excavators")]);
    const label = labelOf("a");
    const whole = `${title} · Excavators`;
    expect(label.getAttribute("title")).toBe(whole);
    expect(readName(label)).toBe(whole);
    // The copy's text in the part that never shrinks, so it stays.
    expect(label.querySelector(".nx-layer-row__label-end")?.textContent).toBe(
      " · Excavators"
    );
    expect(label.querySelector(".nx-layer-row__label-start")?.textContent).toBe(
      title
    );
  });

  it("keeps an author's words in their own writing direction inside the row's name", () => {
    renderCopies("Category chip", [copy("a", "ہمارے بارے میں")]);
    const label = labelOf("a");
    // The name takes its direction from its own first letters, and the
    // copy's words are set apart, so Urdu reads right to left after an
    // English title without reordering the punctuation around it.
    expect(label.getAttribute("dir")).toBe("auto");
    const words = label.querySelector(".nx-layer-row__label-end [dir]");
    expect(words?.getAttribute("dir")).toBe("auto");
    expect(words?.textContent).toBe("ہمارے بارے میں");
  });

  it("cuts a short copy's name at its text too", () => {
    renderCopies("Category chip", [copy("a", "Wheels")]);
    const label = labelOf("a");
    expect(label.querySelector(".nx-layer-row__label-end")?.textContent).toBe(
      " · Wheels"
    );
    expect(label.querySelector(".nx-layer-row__label-start")?.textContent).toBe(
      "Category chip"
    );
  });

  it("names a copy by its heading's words when they are formatted", () => {
    // The copy's text set with bold on some of its words, as a heading's
    // text now holds them: one paragraph, named by its words.
    renderCopies("Category chip", [
      node("a", "nextly/component-instance", {
        props: {
          componentId: "cmp-chip",
          overrides: {
            label: {
              root: {
                type: "root",
                children: [
                  {
                    type: "paragraph",
                    children: [
                      { type: "text", text: "Business", format: 1 },
                      { type: "text", text: " Growth", format: 0 },
                    ],
                  },
                ],
              },
            },
          },
        },
      }),
    ]);
    expect(
      labelOf("a").querySelector(".nx-layer-row__label-end")?.textContent
    ).toBe(" · Business Growth");
  });

  it("keeps a long typed name's last characters, wherever a dot falls in it", () => {
    // A name an author typed is not a copy's: no text was appended to it.
    const long = "Testimonials carousel · with quotes and photos";
    renderPanel({
      formatVersion: 1,
      kind: "page",
      nodes: [node("a", "core/heading", { name: long })],
    } as BlockDocument);
    const label = labelOf("a");
    expect(label.getAttribute("title")).toBe(long);
    expect(label.querySelector(".nx-layer-row__label-end")?.textContent).toBe(
      long.slice(-10)
    );
    expect(label.querySelector(".nx-layer-row__label-start")?.textContent).toBe(
      long.slice(0, -10)
    );
  });

  it("splits a short name too, since a narrow row can still hide its end", () => {
    // 18 characters: short by count, yet a deep or narrow row can cut it, so
    // its end is kept in its own part whatever the count.
    const name = "Testimonials strip";
    renderPanel({
      formatVersion: 1,
      kind: "page",
      nodes: [node("a", "core/heading", { name })],
    } as BlockDocument);
    const label = labelOf("a");
    expect(label.querySelector(".nx-layer-row__label-end")?.textContent).toBe(
      name.slice(-10)
    );
    expect(readName(label)).toBe(name);
    // Read whole, and the two drawn parts not at all: a screen reader reads
    // the parts, flex items, as two words.
    expect(label.querySelector(".nx-sr-only")?.textContent).toBe(name);
    for (const part of label.querySelectorAll(
      ".nx-layer-row__label-start, .nx-layer-row__label-end"
    )) {
      expect(part.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("keeps a name no longer than its kept end whole, in one piece", () => {
    renderPanel({
      formatVersion: 1,
      kind: "page",
      nodes: [node("a", "core/heading", { name: "Page title" })],
    } as BlockDocument);
    const label = labelOf("a");
    expect(label.querySelector(".nx-layer-row__label-end")).toBeNull();
    expect(label.textContent).toBe("Page title");
    expect(label.getAttribute("title")).toBe("Page title");
  });
});

describe("the regions of the page's Layout in Layers", () => {
  function renderWithRegions(selected?: "header" | "footer") {
    register();
    const header = vi.fn();
    const footer = vi.fn();
    render(
      <Host
        document={nestedDocument()}
        regions={[
          {
            area: "footer",
            name: "Site footer",
            origin: "Main header & footer",
            selected: selected === "footer",
            onActivate: footer,
          },
          {
            area: "header",
            name: "Site header",
            origin: "Main header & footer",
            selected: selected === "header",
            onActivate: header,
          },
        ]}
      />
    );
    return { header, footer };
  }

  it("shows the header above the page's blocks and the footer below them", () => {
    renderWithRegions();
    const header = screen.getByRole("button", {
      name: "Site header, Main header & footer",
    });
    const footer = screen.getByRole("button", {
      name: "Site footer, Main header & footer",
    });
    const tree = screen.getByRole("tree");
    expect(
      header.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      footer.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
  });

  it("keeps them out of the tree: not rows that select, drag or lock", () => {
    renderWithRegions();
    expect(rows().some(row => row.includes("header & footer"))).toBe(false);
    const header = screen.getByRole("button", { name: /^Site header/ });
    expect(header.closest("[role=tree]")).toBeNull();
    expect(header.getAttribute("draggable")).not.toBe("true");
  });

  it("selects the region when activated", () => {
    const { header } = renderWithRegions();
    fireEvent.click(screen.getByRole("button", { name: /^Site header/ }));
    expect(header).toHaveBeenCalledTimes(1);
  });

  it("shows the selected region's row as pressed, and only that one", () => {
    renderWithRegions("header");
    const header = screen.getByRole("button", { name: /^Site header/ });
    const footer = screen.getByRole("button", { name: /^Site footer/ });
    expect(header.getAttribute("aria-pressed")).toBe("true");
    expect(footer.getAttribute("aria-pressed")).toBe("false");
  });

  it("is named by the words its row draws, in order", () => {
    renderWithRegions();
    // The name and its origin drawn flush would read as "headerMain", a
    // word the row's name lacks, and a speech-input user could not say it.
    for (const name of [/^Site header/, /^Site footer/]) {
      expect(labelNotInName(screen.getByRole("button", { name }))).toBeNull();
    }
  });
});

describe("a collection list's regions in Layers", () => {
  function listDocument(): BlockDocument {
    return {
      formatVersion: 1,
      kind: "page",
      nodes: [
        node("list", "core/collection-loop", {
          slots: {
            children: [node("card", "core/heading", { name: "Post card" })],
            empty: [],
          },
        }),
      ],
    } as BlockDocument;
  }

  function registerList(): void {
    register();
    if (hasBlock("core/collection-loop")) return;
    registerBlocks(
      [
        {
          ...base,
          name: "core/collection-loop",
          editor: { label: "Collection list", icon: "loop" },
          slots: { children: {}, empty: {} },
        },
      ] as never,
      { source: "layers-panel-test-list" }
    );
  }

  it("draws Each entry and When empty between the list and its blocks", async () => {
    registerList();
    render(<Host document={listDocument()} />);
    fireEvent.click(screen.getByRole("treeitem", { name: /Collection list/ }));
    fireEvent.keyDown(
      screen.getByRole("treeitem", { name: /Collection list/ }),
      {
        key: "ArrowRight",
      }
    );
    await waitFor(() =>
      expect(rows()).toEqual([
        "Collection list 1",
        "Each entry1 block",
        "When emptyempty",
      ])
    );
  });

  it("selects the list and shows its empty state when When empty is chosen", async () => {
    registerList();
    render(<Host document={listDocument()} />);
    const list = screen.getByRole("treeitem", { name: /Collection list/ });
    fireEvent.click(list);
    fireEvent.keyDown(list, { key: "ArrowRight" });
    const empty = await screen.findByRole("treeitem", { name: /When empty/ });
    fireEvent.click(empty);
    await waitFor(() => {
      expect(editorRef?.selectedId).toBe("list");
      expect([...(editorRef?.listsShowingEmpty ?? [])]).toEqual(["list"]);
    });
    fireEvent.click(screen.getByRole("treeitem", { name: /Each entry/ }));
    await waitFor(() => expect(editorRef?.listsShowingEmpty?.size).toBe(0));
  });

  it("opens the region a selection made elsewhere sits in", async () => {
    registerList();
    render(<Host document={listDocument()} />);
    act(() => editorRef?.select("card"));
    expect(
      await screen.findByRole("treeitem", { name: /Post card/ })
    ).toBeDefined();
  });

  it("shows a child's region on the canvas when the child is chosen in Layers", async () => {
    registerList();
    const document = listDocument();
    const list = document.nodes[0];
    if (list?.slots !== undefined) {
      list.slots.empty = [node("none", "core/heading", { name: "No posts" })];
    }
    render(<Host document={document} />);
    // Both regions opened, as a selection made elsewhere opens them.
    act(() => editorRef?.select("none"));
    act(() => editorRef?.select("card"));
    fireEvent.click(await screen.findByRole("treeitem", { name: /No posts/ }));
    await waitFor(() => {
      expect(editorRef?.selectedId).toBe("none");
      expect([...(editorRef?.listsShowingEmpty ?? [])]).toEqual(["list"]);
    });
    fireEvent.click(screen.getByRole("treeitem", { name: /Post card/ }));
    await waitFor(() => {
      expect(editorRef?.selectedId).toBe("card");
      expect(editorRef?.listsShowingEmpty?.size).toBe(0);
    });
  });

  it("selects a block whose id reads like a region row, not the list", async () => {
    registerList();
    // Any non-empty string is a valid id in a stored document, this one too.
    const tricky = "nx-slot:empty:list";
    const document = listDocument();
    const list = document.nodes[0];
    if (list?.slots !== undefined) {
      list.slots.empty = [node(tricky, "core/heading", { name: "Tricky" })];
    }
    render(<Host document={document} />);
    act(() => editorRef?.select(tricky));
    act(() => editorRef?.select("card"));
    fireEvent.click(await screen.findByRole("treeitem", { name: /Tricky/ }));
    await waitFor(() => expect(editorRef?.selectedId).toBe(tricky));
    // The region row is its own row still, and still selects the list.
    fireEvent.click(screen.getByRole("treeitem", { name: /When empty/ }));
    await waitFor(() => expect(editorRef?.selectedId).toBe("list"));
  });
});

describe("an Entry content block's row", () => {
  const collection = (fields: readonly { name: string; label: string }[]) => ({
    slug: "posts",
    singular: "post",
    plural: "Posts",
    blocksFields: fields,
    fieldLabel: (name: string) =>
      fields.find(each => each.name === name)?.label ?? `Words for ${name}`,
    entryHref: (id: string) => `/admin/collections/posts/${id}`,
  });

  function template(): BlockDocument {
    return {
      formatVersion: 1,
      kind: "template",
      nodes: [
        node("ec", "core/entry-content", { props: { field: "body" } }),
        node("loose", "core/heading", { name: "Footnote" }),
      ],
    } as BlockDocument;
  }

  it("names the field it draws, and no problem while the collection has it", () => {
    register();
    render(
      <PreviewedEntryProvider
        value={{ kind: "none", reason: "empty" }}
        collection={collection([{ name: "body", label: "Body" }])}
      >
        <Host document={template()} />
      </PreviewedEntryProvider>
    );
    const row = window.document.querySelector(
      '[data-nx-layer="ec"]'
    )?.parentElement;
    expect(row?.querySelector(".nx-layer-row__tag")?.textContent).toBe("Body");
    expect(row?.querySelector("[data-problem]")).toBeNull();
    // The control: the heading's row names no field.
    const other = window.document.querySelector(
      '[data-nx-layer="loose"]'
    )?.parentElement;
    expect(other?.querySelector(".nx-layer-row__tag")).toBeNull();
  });

  it("marks a problem, in words, where the collection no longer has the field", () => {
    register();
    render(
      <PreviewedEntryProvider
        value={{ kind: "none", reason: "empty" }}
        collection={collection([{ name: "sidebar", label: "Sidebar" }])}
      >
        <Host document={template()} />
      </PreviewedEntryProvider>
    );
    const row = window.document.querySelector(
      '[data-nx-layer="ec"]'
    )?.parentElement;
    const problem = row?.querySelector("[data-problem]");
    expect(problem?.textContent).toBe(
      "Words for body no longer exists in this collection"
    );
    expect(row?.querySelector(".nx-layer-row__tag")).toBeNull();
  });
});

describe("a Menu's row in Layers", () => {
  /** A link to a page, as a Menu stores it. */
  const link = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    label: "",
    entryCollection: "pages",
    entryId: id,
    ...extra,
  });

  function menuDocument(links: unknown[], name?: string): BlockDocument {
    return {
      formatVersion: 1,
      kind: "page",
      nodes: [
        node("nav", "core/menu", {
          props: { links },
          ...(name === undefined ? {} : { name }),
        }),
      ],
    } as BlockDocument;
  }

  function registerMenu() {
    register();
    if (hasBlock("core/menu")) return;
    registerBlocks(
      [
        { ...base, name: "core/menu", editor: { label: "Menu", icon: "link" } },
      ] as never,
      { source: "layers-panel-test-menu" }
    );
  }

  const label = (id: string) =>
    readName(window.document.querySelector(`[data-nx-layer="${id}"]`));

  it('is one row, "Menu · 5 links", whatever its links hold', () => {
    registerMenu();
    render(
      <Host
        document={menuDocument([
          link("home"),
          link("about"),
          // A link with sub-links is still one link of the menu's row, and
          // its sub-links are no rows of their own.
          link("services", {
            children: [link("repairs"), link("parts")],
          }),
          link("blog"),
          { id: "contact", label: "Contact", href: "/contact" },
        ])}
      />
    );
    expect(screen.getAllByRole("treeitem")).toHaveLength(1);
    expect(label("nav")).toBe("Menu · 5 links");
    // Nothing to open under it: the links are the menu's, not blocks.
    expect(
      screen.getByRole("treeitem").getAttribute("aria-expanded")
    ).toBeNull();
  });

  it("counts one link as one, and says a menu with none has none", () => {
    registerMenu();
    const { unmount } = render(
      <Host document={menuDocument([link("home")])} />
    );
    expect(label("nav")).toBe("Menu · 1 link");
    unmount();
    render(<Host document={menuDocument([])} />);
    expect(label("nav")).toBe("Menu · No links");
  });

  it("keeps a name the author gave it, with its count after", () => {
    registerMenu();
    render(
      <Host
        document={menuDocument([link("home"), link("about")], "Main nav")}
      />
    );
    expect(label("nav")).toBe("Main nav · 2 links");
    // Cut where the count starts, so a narrow row keeps the count in view.
    expect(
      window.document.querySelector(
        '[data-nx-layer="nav"] .nx-layer-row__label-end'
      )?.textContent
    ).toBe(" · 2 links");
  });
});

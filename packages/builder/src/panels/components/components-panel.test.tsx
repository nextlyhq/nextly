// @vitest-environment jsdom

/**
 * The Components panel: that it lists the site's components by name with a
 * search, says plainly when there are none, and places one through the Add
 * panel's own path, by click, by keyboard and by drag, offering "Edit" only
 * where the host does.
 *
 * Where a component may go is not re-asserted here: `inserter.test.ts` holds
 * the placement rule. What is asserted is that this panel reaches the same
 * answer and the same op as Add's tile for the same component.
 *
 * @module components-panel.test
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  COMPONENT_INSTANCE_TYPE,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";

import { ComponentsPanel } from "./components-panel";
import { labelNotInName } from "../../shared/label-in-name.fixture";
import { EditorRail } from "../../shell/editor-rail";
import type { EditorState } from "../../store/editor-state";
import { InsertPanel } from "../add/insert-panel";
import { EMPTY_SELECTION } from "../../canvas/selection";
import type {
  ToolbarAction,
  ToolbarActionId,
} from "../../canvas/toolbar-actions";
import type { SharedBlockVerbs } from "../../shell/keyboard-actions-options";
import type { LeftPanel } from "../../shell-state";

beforeAll(() => {
  // The command primitives Add is drawn with observe their list, and jsdom
  // has no ResizeObserver; the same gap for the scroll into view.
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
      { ...base, name: "acme/columns", slots: { children: {} } },
      { ...base, name: "acme/column", parent: ["acme/columns"] },
    ] as never,
    { source: "acme" }
  );
}

function node(id: string, type: string): BlockNode {
  return { id, type, version: 1, props: {} };
}

function documentOf(nodes: BlockNode[] = []): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes } as BlockDocument;
}

/** A component whose one root is a block of `rootType`. */
function component(
  id: string,
  title: string,
  rootType = "acme/text",
  description?: string
) {
  return {
    id,
    title,
    ...(description === undefined ? {} : { description }),
    document: {
      formatVersion: 1,
      kind: "component",
      nodes: [{ id: `${id}-root`, type: rootType, version: 1, props: {} }],
    } as unknown as ComponentDocument,
  };
}

function lookupFor(
  ...rows: { id: string; document: ComponentDocument }[]
): Map<string, ComponentDocument> {
  return new Map(rows.map(row => [row.id, row.document]));
}

/** An editor whose `apply` is observed, selecting `selectedId`. */
function editorSpy(
  document: BlockDocument,
  selectedId: string | null = null
): EditorState & {
  apply: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
} {
  return {
    document,
    limits: DEFAULT_LIMITS,
    selectedId,
    selection:
      selectedId === null
        ? EMPTY_SELECTION
        : { ids: [selectedId], primary: selectedId },
    select: vi.fn(),
    apply: vi.fn(() => document),
    applyAll: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState & {
    apply: ReturnType<typeof vi.fn>;
    select: ReturnType<typeof vi.fn>;
  };
}

/**
 * The shared block verbs, offering each named one as enabled or not, with
 * `run` observed: what the toolbar and Layers' menu are handed.
 */
function verbsOffering(
  offered: readonly (readonly [ToolbarActionId, boolean])[],
  run: (id: ToolbarActionId) => void
): SharedBlockVerbs {
  const actions: ToolbarAction[] = offered.map(([id, enabled]) => ({
    id,
    label: id === "turn-into-component" ? "Turn into component…" : id,
    enabled,
  }));
  return { actions, withLocks: () => actions, run };
}

const PROMO = component("promo", "Promo card", "acme/text", "A card.");
const BAND = component("band", "CTA band");

/** The button that places a component, by its exact name. */
function placeButton(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

/**
 * An element's accessible name, as a screen reader hears it: read through the
 * role query, which computes the name the same way for every button it finds.
 */
function nameOf(element: Element): string | undefined {
  let heard: string | undefined;
  screen.queryAllByRole("button", {
    name: (name, each) => {
      if (each === element) heard = name;
      return false;
    },
  });
  return heard;
}

/** The names of the rows drawn, in order. */
function rowNames(): (string | undefined)[] {
  return [...document.querySelectorAll("[data-component-row-place]")].map(
    nameOf
  );
}

function described(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(id => id !== "")
    .map(id => document.getElementById(id)?.textContent ?? "")
    .join(" | ");
}

function renderPanel(
  props: Partial<React.ComponentProps<typeof ComponentsPanel>> & {
    editor: EditorState;
  }
) {
  return render(
    <ComponentsPanel
      components={[PROMO, BAND]}
      componentDefinitions={lookupFor(PROMO, BAND)}
      {...props}
    />
  );
}

describe("the Components panel's list", () => {
  it("lists the site's components by name, in the order Add offers them", () => {
    registerText();
    renderPanel({ editor: editorSpy(documentOf()) });

    expect(rowNames()).toEqual(["Promo card", "CTA band"]);
    expect(described(placeButton("Promo card"))).toBe("A card. | Linked");
  });

  it("names each row by the name it draws, with what else it draws said after", () => {
    registerText();
    renderPanel({ editor: editorSpy(documentOf()) });
    const promo = placeButton("Promo card");
    // A label over the row would have to hold its drawn description too, so
    // the row is named by the name it draws, and the rest describes it.
    expect(promo.getAttribute("aria-label")).toBeNull();
    expect(labelNotInName(promo)).toBeNull();
    expect(described(promo)).toBe("A card. | Linked");
  });

  it("says the family once under its heading, and Linked on every row", () => {
    registerText();
    const used = {
      ...PROMO,
      usedOn: 1,
      document: {
        ...PROMO.document,
        exposed: [
          {
            id: "f1",
            label: "Title",
            nodeId: "promo-root",
            type: "text",
            propPath: "text",
          },
        ],
      } as unknown as ComponentDocument,
    };
    renderPanel({
      editor: editorSpy(documentOf()),
      components: [used, BAND],
      componentDefinitions: lookupFor(used, BAND),
    });

    const heading = screen.getByRole("heading", { name: "Components" });
    expect(heading.querySelector(".nx-reuse-mark")?.textContent).toBe("Linked");
    // One short line under it, and the rest behind its ⓘ.
    expect(screen.getByText("Change one, every page follows.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "About Components" })
    ).toBeTruthy();
    const rows = [...document.querySelectorAll("[data-component-row-place]")];
    expect(
      rows.map(row => row.querySelector(".nx-reuse-mark")?.textContent)
    ).toEqual(["Linked", "Linked"]);
    // The mark describes the row; its name stays the component's.
    expect(rowNames()).toEqual(["Promo card", "CTA band"]);
    // Where the library counted its pages, and its properties, said after.
    expect(described(placeButton("Promo card"))).toBe(
      "A card. | Used on 1 page · 1 property | Linked"
    );
    expect(described(placeButton("CTA band"))).toBe("Linked");
  });

  it("narrows the list by the search, and says when nothing matches", () => {
    registerText();
    renderPanel({ editor: editorSpy(documentOf()) });
    const search = screen.getByRole("searchbox", { name: "Search components" });

    fireEvent.change(search, { target: { value: "promo" } });
    expect(rowNames()).toEqual(["Promo card"]);

    fireEvent.change(search, { target: { value: "footer" } });
    expect(rowNames()).toEqual([]);
    expect(screen.getByText("No components match “footer”.")).toBeTruthy();
  });

  it("says plainly that the site has none, and how to make one", () => {
    registerText();
    renderPanel({
      editor: editorSpy(documentOf()),
      components: [],
      componentDefinitions: new Map(),
      mayCreate: true,
    });

    expect(screen.getByText("No components yet.")).toBeTruthy();
    expect(
      screen.getByText("Select a block, then ⋯ › Turn into component.")
    ).toBeTruthy();
    expect(rowNames()).toEqual([]);
  });

  it("turns the selection into a component from the empty panel, while the selection may be", () => {
    registerText();
    const run = vi.fn();
    const openLayers = vi.fn();
    renderPanel({
      editor: editorSpy(documentOf([node("a", "acme/text")]), "a"),
      components: [],
      componentDefinitions: new Map(),
      mayCreate: true,
      firstStep: {
        verbs: verbsOffering([["turn-into-component", true]], run),
        openLayers,
      },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Turn into component…" })
    );
    expect(run).toHaveBeenCalledWith("turn-into-component");
    expect(openLayers).not.toHaveBeenCalled();
  });

  it("opens Layers from the empty panel while no block that may be one is selected", () => {
    registerText();
    const run = vi.fn();
    const openLayers = vi.fn();
    renderPanel({
      editor: editorSpy(documentOf([node("a", "acme/text")])),
      components: [],
      componentDefinitions: new Map(),
      mayCreate: true,
      firstStep: {
        verbs: verbsOffering([["turn-into-component", false]], run),
        openLayers,
      },
    });

    expect(
      screen.queryByRole("button", { name: "Turn into component…" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Layers" }));
    expect(openLayers).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("does not tell an author who may not make one how to", () => {
    registerText();
    renderPanel({
      editor: editorSpy(documentOf()),
      components: [],
      componentDefinitions: new Map(),
      firstStep: { openLayers: vi.fn() },
    });

    expect(screen.getByText("No components yet.")).toBeTruthy();
    expect(screen.queryByText(/Turn into component/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Layers" })).toBeNull();
  });

  it("says none can go inside the component being edited, not that the site has none", () => {
    registerText();
    renderPanel({
      editor: editorSpy(documentOf()),
      components: [],
      componentDefinitions: new Map(),
      withheld: 1,
    });

    expect(
      screen.getByText("No other component can be placed inside this one.")
    ).toBeTruthy();
    expect(screen.queryByText("No components yet.")).toBeNull();
  });

  it("draws placeholders while the read is on its way, and claims nothing", () => {
    registerText();
    const { container } = renderPanel({
      editor: editorSpy(documentOf()),
      components: [],
      componentDefinitions: new Map(),
      loading: true,
    });

    expect(screen.getByRole("status").textContent).toBe("Loading components…");
    expect(
      container.querySelectorAll(".nx-components-panel__placeholder")
    ).toHaveLength(3);
    expect(screen.queryByText("No components yet.")).toBeNull();
  });

  it("says a read that failed could not be loaded, with the retry, and not that there are none", () => {
    registerText();
    const retry = vi.fn();
    renderPanel({
      editor: editorSpy(documentOf()),
      components: [],
      componentDefinitions: new Map(),
      library: { components: "unavailable", retry },
    });

    expect(
      screen.getByText(/The site’s components could not be loaded/)
    ).toBeTruthy();
    expect(screen.queryByText("No components yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("the component read's notices, which Add no longer gives", () => {
  it("says a cut read left some out, and what a left-out one looks like on the page", () => {
    // An instance of a component the read left out draws as could-not-be-
    // loaded, which without this reads as a component somebody deleted.
    registerText();
    renderPanel({
      editor: editorSpy(documentOf()),
      library: { components: "cut" },
    });
    const notice = screen.getByText(/some components are not offered/);
    expect(notice.textContent).toContain("could not be loaded");
  });

  it("says a read that could not be refreshed may be out of date, with the retry", () => {
    registerText();
    const retry = vi.fn();
    renderPanel({
      editor: editorSpy(documentOf()),
      library: { components: "stale", retry },
    });
    const notice = screen.getByText(
      /components could not be reloaded, so those offered may be out of date/
    );
    expect(notice.textContent).toContain("draws as it was");
    // Its rows stay: they are the last answer the host holds.
    expect(rowNames()).toEqual(["Promo card", "CTA band"]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("placing a component from the panel", () => {
  it("names the place first, and places ONE instance after the selected block", () => {
    registerText();
    const editor = editorSpy(
      documentOf([node("h", "acme/heading"), node("t", "acme/text")]),
      "h"
    );
    renderPanel({ editor });

    expect(
      document.querySelector(".nx-insert-panel__placement")?.textContent
    ).toBe("Adding after Heading");
    fireEvent.click(placeButton("Promo card"));

    expect(editor.apply).toHaveBeenCalledTimes(1);
    const op = editor.apply.mock.calls[0][0] as {
      kind: string;
      node: BlockNode;
      at: unknown;
    };
    expect(op.kind).toBe("insert");
    expect(op.node.type).toBe(COMPONENT_INSTANCE_TYPE);
    expect(op.node.props).toEqual({ componentId: "promo" });
    expect(op.at).toEqual({ index: 1 });
    // Selected, so a second placement lands after this one.
    expect(editor.select).toHaveBeenCalledWith(op.node.id);
  });

  it("places at the end of an empty page", () => {
    registerText();
    const editor = editorSpy(documentOf());
    renderPanel({ editor });

    expect(screen.getByText(/Adding at/).textContent).toBe(
      "Adding at the end of the page"
    );
    fireEvent.click(placeButton("CTA band"));
    expect(editor.apply.mock.calls[0][0].at).toEqual({ index: 0 });
  });

  it("places where Add places a block at the same selection", () => {
    // The one placement path: the same place, from either panel. A second
    // path that computed its own place would pass the cases above and
    // disagree here once the two rules drifted. Add lists no component, so
    // its Text tile stands in: both go after the selected heading.
    registerText();
    const doc = documentOf([node("h", "acme/heading"), node("t", "acme/text")]);
    const fromPanel = editorSpy(doc, "h");
    renderPanel({ editor: fromPanel });
    fireEvent.click(placeButton("Promo card"));
    cleanup();

    const fromAdd = editorSpy(doc, "h");
    render(<InsertPanel editor={fromAdd} />);
    fireEvent.click(screen.getByRole("option", { name: "Text" }));

    const opOf = (editor: typeof fromAdd) => {
      const op = editor.apply.mock.calls[0][0] as { kind: string; at: unknown };
      return { kind: op.kind, at: op.at };
    };
    expect(opOf(fromPanel)).toEqual(opOf(fromAdd));
  });

  it("names the place its components take, where none goes inside the selected Box", () => {
    registerText();
    registerBlocks(
      [
        {
          ...base,
          name: "acme/box",
          editor: { label: "Box", category: "layout" },
          slots: { children: {} },
        },
      ] as never,
      { source: "acme-layout" }
    );
    const filled: BlockNode = {
      ...node("box", "acme/box"),
      slots: { children: [node("h", "acme/heading")] },
    };
    const card = component("card", "Pricing card", "acme/box");
    const line = () =>
      document.querySelector(".nx-insert-panel__placement")?.textContent;

    // A card's own block is a Box, which goes after a Box that holds blocks.
    const editor = editorSpy(documentOf([filled]), "box");
    renderPanel({
      editor,
      components: [card],
      componentDefinitions: lookupFor(card),
    });
    expect(line()).toBe("Adding after Box");
    fireEvent.click(placeButton("Pricing card"));
    expect(editor.apply.mock.calls[0][0].at).toEqual({ index: 1 });
    cleanup();

    // The control: beside a component that goes inside, the line keeps
    // naming where that one goes, and the card's row says its own place.
    renderPanel({
      editor: editorSpy(documentOf([filled]), "box"),
      components: [PROMO, card],
      componentDefinitions: lookupFor(PROMO, card),
    });
    expect(line()).toBe("Adding inside Box, at the end");
    expect(described(placeButton("Pricing card"))).toContain("Goes after Box");
  });

  it("refuses a component the place cannot hold, saying why, and places nothing", () => {
    registerText();
    const column = component("col", "Column card", "acme/column");
    const editor = editorSpy(documentOf());
    renderPanel({
      editor,
      components: [column],
      componentDefinitions: lookupFor(column),
    });

    const row = placeButton("Column card");
    expect(row.closest("li")?.getAttribute("data-refused")).toBe("true");
    expect(described(row)).not.toBe("");
    fireEvent.click(row);
    expect(editor.apply).not.toHaveBeenCalled();
  });
});

describe("a component whose root is another component", () => {
  it("is judged by what the canvas's lookup draws for that root", () => {
    // Its root is an instance of PROMO: placeable once the lookup the canvas
    // resolves against holds PROMO, and nothing to place without it.
    registerText();
    const wrapper = {
      id: "wrapper",
      title: "Wrapped promo",
      document: {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "w1",
            type: COMPONENT_INSTANCE_TYPE,
            version: 1,
            props: { componentId: "promo" },
          },
        ],
      } as unknown as ComponentDocument,
    };
    const editor = editorSpy(documentOf());
    const { unmount } = renderPanel({
      editor,
      components: [wrapper],
      componentDefinitions: lookupFor(wrapper),
    });
    expect(described(placeButton("Wrapped promo"))).toContain(
      "Nothing in it can be placed yet."
    );
    unmount();

    renderPanel({
      editor,
      components: [wrapper],
      componentDefinitions: lookupFor(PROMO, wrapper),
    });
    expect(described(placeButton("Wrapped promo"))).not.toContain(
      "Nothing in it can be placed yet."
    );
    fireEvent.click(placeButton("Wrapped promo"));
    const op = editor.apply.mock.calls[0]?.[0] as { node: BlockNode };
    expect(op.node.props).toEqual({ componentId: "wrapper" });
  });
});

describe("a component with nothing in it to place", () => {
  /** A published row saved without content, as the route may hand one. */
  const EMPTY = { id: "empty", title: "Empty card", document: null };

  it("is listed, says why it cannot be placed, and places nothing", () => {
    registerText();
    const editor = editorSpy(documentOf());
    renderPanel({
      editor,
      components: [EMPTY],
      componentDefinitions: new Map(),
    });

    const row = placeButton("Empty card");
    expect(row.closest("li")?.getAttribute("data-refused")).toBe("true");
    expect(described(row)).toBe("Nothing in it can be placed yet. | Linked");
    expect(screen.queryByText("No components yet.")).toBeNull();
    fireEvent.click(row);
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("can still be opened, to be filled", async () => {
    registerText();
    const onEditComponent = vi.fn();
    renderPanel({
      editor: editorSpy(documentOf()),
      components: [EMPTY, PROMO],
      componentDefinitions: lookupFor(PROMO),
      onEditComponent,
    });

    fireEvent.click(
      within(await openMenu("Empty card")).getByRole("menuitem", {
        name: "Edit",
      })
    );
    expect(onEditComponent).toHaveBeenCalledWith("empty");
    expect(rowNames()).toEqual(["Empty card", "Promo card"]);
  });
});

describe("placing by keyboard", () => {
  it("moves from the search into the rows and between them with the arrows", () => {
    registerText();
    renderPanel({ editor: editorSpy(documentOf()) });
    const search = screen.getByRole("searchbox", { name: "Search components" });

    search.focus();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(placeButton("Promo card"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(placeButton("CTA band"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(search);
  });

  it("places the first match when Enter is pressed in the search, as Add does", () => {
    registerText();
    const editor = editorSpy(documentOf());
    renderPanel({ editor });
    const search = screen.getByRole("searchbox", { name: "Search components" });

    fireEvent.change(search, { target: { value: "promo" } });
    fireEvent.keyDown(search, { key: "Enter" });

    expect(editor.apply).toHaveBeenCalledTimes(1);
    expect(editor.apply.mock.calls[0][0].node.props).toEqual({
      componentId: "promo",
    });
  });

  it("places nothing on Enter in an empty search", () => {
    registerText();
    const editor = editorSpy(documentOf());
    renderPanel({ editor });
    fireEvent.keyDown(
      screen.getByRole("searchbox", { name: "Search components" }),
      { key: "Enter" }
    );
    expect(editor.apply).not.toHaveBeenCalled();
  });
});

describe("dragging a component onto the canvas", () => {
  it("starts the drag with the instance it places", () => {
    registerText();
    const editor = editorSpy(documentOf());
    const beginInsertDrag = vi.fn();
    renderPanel({ editor, beginInsertDrag });

    fireEvent.pointerDown(placeButton("Promo card"), {
      button: 0,
      pointerId: 1,
    });

    expect(beginInsertDrag).toHaveBeenCalledTimes(1);
    const entry = beginInsertDrag.mock.calls[0][1];
    expect(entry.blockName).toBe(COMPONENT_INSTANCE_TYPE);
    const made = entry.makeNode();
    expect(made.type).toBe(COMPONENT_INSTANCE_TYPE);
    expect(made.props).toEqual({ componentId: "promo" });
    expect(editor.apply).not.toHaveBeenCalled();
  });
});

/** Open a row's ⋯ menu, as a keyboard does, and answer the menu. */
async function openMenu(title: string): Promise<HTMLElement> {
  fireEvent.keyDown(
    screen.getByRole("button", { name: `More actions for ${title}` }),
    { key: "Enter" }
  );
  return screen.findByRole("menu");
}

/** Choose an item from a row's ⋯ menu, and wait for the menu to close. */
async function choose(title: string, item: string | RegExp): Promise<void> {
  const menu = await openMenu(title);
  fireEvent.click(within(menu).getByRole("menuitem", { name: item }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

/** The words of each item in the open menu, in order. */
function itemsOf(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map(item => item.textContent ?? "");
}

describe("the ⋯ menu on each row", () => {
  const actions = () => ({
    onRename: vi.fn(),
    onDuplicate: vi.fn(),
    onWhereUsed: vi.fn(),
    onDelete: vi.fn(),
  });

  it("holds Edit, Rename, Duplicate, Where it's used and Delete, each calling the host for its row", async () => {
    registerText();
    const onEditComponent = vi.fn();
    const componentActions = actions();
    const editor = editorSpy(documentOf());
    renderPanel({ editor, onEditComponent, componentActions });

    const menu = await openMenu("Promo card");

    expect(itemsOf(menu)).toEqual([
      "Edit",
      "Rename",
      "Duplicate",
      "Where it's used",
      "Delete",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    expect(componentActions.onRename).toHaveBeenCalledWith("promo");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await choose("Promo card", "Edit");
    expect(onEditComponent).toHaveBeenCalledWith("promo");
    await choose("CTA band", "Duplicate");
    expect(componentActions.onDuplicate).toHaveBeenCalledWith("band");
    // Opening a menu and choosing from it is not placing.
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("says on how many pages a used component is used, and its Delete opens that list and deletes nothing", async () => {
    registerText();
    const componentActions = {
      ...actions(),
      pagesUsing: (id: string) =>
        id === "promo" ? { count: 2, complete: true } : undefined,
    };
    renderPanel({ editor: editorSpy(documentOf()), componentActions });

    const menu = await openMenu("Promo card");

    expect(itemsOf(menu)).toEqual([
      "Rename",
      "Duplicate",
      "Where it's used (2 pages)",
      "Delete · used on 2 pages",
    ]);
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: /^Delete · used on 2 pages/ })
    );
    expect(componentActions.onWhereUsed).toHaveBeenCalledWith("promo");
    expect(componentActions.onDelete).not.toHaveBeenCalled();
    // The row says it too, as the component lists do.
    expect(described(placeButton("Promo card"))).toContain("Used on 2 pages");
  });

  it("deletes a component known to be unused", async () => {
    registerText();
    const componentActions = {
      ...actions(),
      pagesUsing: () => ({ count: 0, complete: true }),
    };
    renderPanel({ editor: editorSpy(documentOf()), componentActions });

    const menu = await openMenu("CTA band");
    // Where it's used says there is nothing to show, as the list's column does.
    expect(itemsOf(menu)).toEqual([
      "Rename",
      "Duplicate",
      "Not used",
      "Delete",
    ]);
    // And so does the row, rather than "Used on 0 pages".
    expect(described(placeButton("CTA band"))).toContain("Not used");
    expect(described(placeButton("CTA band"))).not.toContain("Used on 0");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete" }));

    expect(componentActions.onDelete).toHaveBeenCalledWith("band");
    expect(componentActions.onWhereUsed).not.toHaveBeenCalled();
  });

  it("says at least how many where the count is a floor", async () => {
    registerText();
    const componentActions = {
      ...actions(),
      pagesUsing: () => ({ count: 500, complete: false }),
    };
    renderPanel({ editor: editorSpy(documentOf()), componentActions });

    const menu = await openMenu("Promo card");

    expect(itemsOf(menu)).toContain("Delete · used on at least 500 pages");
    expect(itemsOf(menu)).toContain("Where it's used (at least 500 pages)");
  });

  it("offers only what the host gives, and no menu where it gives nothing", async () => {
    registerText();
    const onEditComponent = vi.fn();
    renderPanel({ editor: editorSpy(documentOf()), onEditComponent });

    expect(itemsOf(await openMenu("Promo card"))).toEqual(["Edit"]);
    cleanup();
    renderPanel({ editor: editorSpy(documentOf()) });
    expect(
      screen.queryByRole("button", { name: /^More actions for / })
    ).toBeNull();
    // Placing is still offered.
    expect(placeButton("Promo card")).toBeTruthy();
  });
});

describe("the rail's Components item", () => {
  function railWith(available: readonly LeftPanel[]): void {
    // Inside the shortcut owner, as the shell draws the rail: its items
    // register their panels' keys.
    render(
      <ShortcutProvider>
        <EditorRail
          openPanel={null}
          isAvailable={panel => available.includes(panel)}
          onSelect={() => {}}
          onHelp={() => {}}
          railRef={() => {}}
        />
      </ShortcutProvider>
    );
  }

  it("is on the rail when the host offers the panel", () => {
    railWith(["add", "layers", "components", "design"]);
    expect(screen.getByRole("button", { name: "Components" })).toBeTruthy();
  });

  it("is not on the rail when the host does not", () => {
    railWith(["add", "layers", "design"]);
    expect(screen.queryByRole("button", { name: "Components" })).toBeNull();
  });
});

describe("the Components panel's tabs", () => {
  /** One component made for `area`, of one Text block. */
  function madeFor(id: string, title: string, area?: "header" | "footer") {
    return { ...component(id, title), ...(area === undefined ? {} : { area }) };
  }
  const SITE_HEADER = madeFor("site-header", "Site header", "header");
  const SLIM_HEADER = madeFor("slim-header", "Slim header", "header");
  const SITE_FOOTER = madeFor("site-footer", "Site footer", "footer");
  const SITE = [SITE_HEADER, PROMO, SLIM_HEADER, SITE_FOOTER, BAND];

  function renderSite(
    props: Partial<React.ComponentProps<typeof ComponentsPanel>> = {}
  ) {
    renderPanel({
      editor: editorSpy(documentOf()),
      components: SITE,
      componentDefinitions: lookupFor(...SITE),
      ...props,
    });
  }

  /** Switch tabs, as a pointer does: the tab primitive acts on mouse down. */
  function openTab(name: RegExp): void {
    fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
  }

  it("has the tabs All, Headers, Footers and Other, each with its count", () => {
    registerText();
    renderSite();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(tab => tab.getAttribute("aria-label"))).toEqual([
      "All, 5",
      "Headers, 2",
      "Footers, 1",
      "Other, 2",
    ]);
    expect(
      tabs.map(tab => tab.textContent?.replace(/\s+/g, " ").trim())
    ).toEqual(["All 5", "Headers 2", "Footers 1", "Other 2"]);
    expect(screen.getByRole("tablist").getAttribute("aria-label")).toBe(
      "Components by use"
    );
    // All is open first, listing every component in the library's order.
    expect(
      screen.getByRole("tab", { name: /^All/ }).getAttribute("aria-selected")
    ).toBe("true");
    expect(rowNames()).toEqual([
      "Site header",
      "Promo card",
      "Slim header",
      "Site footer",
      "CTA band",
    ]);
  });

  it("lists in each tab the components made for that part, by their Use as", () => {
    registerText();
    renderSite();

    openTab(/^Headers/);
    expect(rowNames()).toEqual(["Site header", "Slim header"]);
    openTab(/^Footers/);
    expect(rowNames()).toEqual(["Site footer"]);
    // Other is every component made for no part: All is the three's sum.
    openTab(/^Other/);
    expect(rowNames()).toEqual(["Promo card", "CTA band"]);
  });

  it("searches within the open tab, and keeps each tab's count its own total", () => {
    registerText();
    renderSite();
    openTab(/^Headers/);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search components" }),
      { target: { value: "slim" } }
    );
    expect(rowNames()).toEqual(["Slim header"]);
    expect(
      screen.getAllByRole("tab").map(tab => tab.getAttribute("aria-label"))
    ).toEqual(["All, 5", "Headers, 2", "Footers, 1", "Other, 2"]);
  });

  it("says a tab holds none, rather than that a search matched nothing", () => {
    registerText();
    renderSite({
      components: [PROMO],
      componentDefinitions: lookupFor(PROMO),
    });
    openTab(/^Footers/);
    expect(rowNames()).toEqual([]);
    expect(screen.getByText("No footers yet.")).toBeTruthy();
  });

  it("counts nothing while the read is on its way", () => {
    registerText();
    renderSite({ components: [], loading: true });
    expect(
      screen.getAllByRole("tab").map(tab => tab.getAttribute("aria-label"))
    ).toEqual(["All", "Headers", "Footers", "Other"]);
  });

  it("opens on the search Add's link hands it, with the search focused, and says so once", () => {
    registerText();
    const taken = vi.fn();
    renderSite({ initialQuery: "header", onInitialQueryTaken: taken });
    const search = screen.getByRole("searchbox", { name: "Search components" });
    expect((search as HTMLInputElement).value).toBe("header");
    expect(document.activeElement).toBe(search);
    expect(rowNames()).toEqual(["Site header", "Slim header"]);
    expect(taken).toHaveBeenCalledTimes(1);
  });
});

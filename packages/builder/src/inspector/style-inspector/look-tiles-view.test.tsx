// @vitest-environment jsdom

/**
 * The Style tab's block style cards, drawn for core blocks with the looks
 * they ship: one row under the editing bar naming the worn style, whose
 * "Change" opens one picture tile per style, the block's own style marked as
 * the default, the worn one chosen, and the line under the tiles that says
 * what a block style is and opens Design's Block styles at the block's type.
 *
 * @module look-tiles-view.test
 */
import {
  blockLooks,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  MAX_CLASSES_PER_NODE,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type PageEditKind,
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

import { selectionDuplication } from "../../canvas/selection-ops";
import { useEditorState, type EditorState } from "../../store/editor-state";
import { CHOICE_WORDS, ROLE_RIGHT_WORDS } from "../../glossary/words";
import { EditorAllowedEditsContext } from "../../rights/editor-rights";
import { findSettingField, setHereButton } from "../find-a-setting.fixture";
import { InspectorPanel } from "../inspector-panel";
import {
  BuilderNoticeRegion,
  NoticeSinkProvider,
  useNoticeQueue,
} from "../../shell/builder-notices";

import {
  blockStyleCards,
  blockStyleTiles,
  changeAppliedStyle,
} from "./applied-style.fixture";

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

/** The looks the core blocks ship, as a site's library holds them. */
const LIBRARY: readonly NamedClass[] = blockLooks(coreBlocks as never);

/** A core block's look id by its name: `look:core/section:hero`. */
function lookId(type: string, name: string): string {
  const found = LIBRARY.find(
    entry => entry.blockType === type && entry.id.endsWith(`:${name}`)
  );
  if (found === undefined) throw new Error(`${type} has no ${name} look`);
  return found.id;
}

/** A block as a page holds it, at the version its definition is at. */
function nodeOf(
  type: string,
  classes?: string[],
  styles?: Record<string, unknown>
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id: "a",
    type,
    version: block.version,
    props: type === "core/button" ? { label: "Get a quote" } : {},
    ...(classes === undefined ? {} : { classes }),
    ...(styles === undefined ? {} : { styles }),
  } as BlockNode;
}

/** An editor with the one block selected. */
function editorFor(node: BlockNode): EditorState {
  const document = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [node],
  } as BlockDocument;
  return {
    document,
    selectedId: node.id,
    selection: { ids: [node.id], primary: node.id },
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

/** The panel on the Style tab, with the block selected. */
function mountStyle(
  node: BlockNode,
  onEditBlockStyles?: (blockType: string) => void,
  raise: (message: string) => void = () => {}
): HTMLElement {
  render(
    <NoticeSinkProvider raise={raise}>
      <InspectorPanel
        editor={editorFor(node)}
        classLibrary={LIBRARY}
        {...(onEditBlockStyles === undefined ? {} : { onEditBlockStyles })}
      />
    </NoticeSinkProvider>
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  return screen.getByRole("tabpanel", { name: "Style" });
}

/** The "Applied style" row of the Style tab, or null where none is drawn. */
const appliedRow = (tab: HTMLElement): HTMLElement | null =>
  tab.querySelector<HTMLElement>("[data-applied-style]");

/** Each tile's name and tag, as the tile reads them. */
const tileNames = (): string[] =>
  within(blockStyleTiles())
    .getAllByRole("radio")
    .map(
      radio => radio.querySelector(".nx-look-tile__name")?.textContent ?? ""
    );

/** The section headings of the Style tab, in the page's order. */
const headings = (tab: HTMLElement): string[] =>
  [...tab.querySelectorAll(".nx-style-inspector__section-label")].map(
    label => label.firstChild?.textContent ?? ""
  );

describe("a block style no longer offered", () => {
  it("says Not offered on the tile of the block still wearing it", () => {
    const worn = lookId("core/section", "hero");
    render(
      <NoticeSinkProvider raise={() => {}}>
        <InspectorPanel
          editor={editorFor(nodeOf("core/section", [worn]))}
          classLibrary={LIBRARY.map(entry =>
            entry.id === worn ? { ...entry, hidden: true } : entry
          )}
        />
      </NoticeSinkProvider>
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    const chosen = within(blockStyleTiles()).getByRole("radio", {
      checked: true,
    });
    expect(chosen.querySelector(".nx-look-tile__tag")?.textContent).toBe(
      "Not offered"
    );
  });
});

describe("the Block style section", () => {
  it("names the worn style in one row under the editing bar, whose Change opens Plain, marked the default, Hero and Dark", () => {
    const tab = mountStyle(nodeOf("core/section"));
    const row = appliedRow(tab);
    if (row === null) throw new Error("no Applied style row");
    // Wearing no style is wearing the default, which the row names.
    expect(row.textContent).toBe("Applied stylePlainChange");
    // Under the bar, which applies to everything below it, and above every
    // section; it is a row, not a section of its own.
    const bar = within(tab).getByRole("region", {
      name: "What you're editing",
    });
    expect(
      (bar.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
    ).toBe(true);
    const firstSection = tab.querySelector("[data-section]");
    expect(
      firstSection !== null &&
        (row.compareDocumentPosition(firstSection) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
    ).toBe(true);
    expect(headings(tab)).not.toContain("Block style");
    // The cards wait for Change.
    expect(
      screen.queryByRole("radiogroup", { name: "Block style" })
    ).toBeNull();
    // "Change" is named with the row's label and the style worn, its word
    // first, and opens the cards as a dialog named for the row.
    expect(
      screen.getByRole("button", { name: "Change applied style: Plain" })
    ).toBe(changeAppliedStyle());
    expect(changeAppliedStyle().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(changeAppliedStyle());
    expect(changeAppliedStyle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Applied style" })).toBe(
      blockStyleCards()
    );
    // A Section's looks: its own Plain, the Hero band, and the Dark band in
    // the site's own colors.
    expect(tileNames()).toEqual(["PlainDefault", "Hero", "Dark"]);
    expect(
      within(blockStyleTiles()).getByRole("radio", { checked: true })
        .textContent
    ).toContain("Plain");
  });

  it("draws a swatch of the worn style's ground before its name", () => {
    const swatchOf = (classes?: string[]): string => {
      const tab = mountStyle(nodeOf("core/section", classes));
      const swatch = appliedRow(tab)?.querySelector<HTMLElement>(
        ".nx-applied-style__swatch"
      );
      if (swatch === null || swatch === undefined) throw new Error("no swatch");
      // A mark beside the words, not a word to read; before the name.
      expect(swatch.getAttribute("aria-hidden")).toBe("true");
      expect(swatch.nextElementSibling?.textContent).toBe(
        classes === undefined ? "Plain" : "Dark"
      );
      const ground = swatch.style.backgroundColor;
      cleanup();
      return ground;
    };
    const plain = swatchOf();
    const dark = swatchOf([lookId("core/section", "dark")]);
    // Plain sets no ground of its own: the page's. Dark's is the site's text.
    expect(plain).not.toBe("");
    expect(dark).not.toBe("");
    expect(dark).not.toBe(plain);
  });

  it("closes the cards on a click on a tile, and keeps them open for the keyboard", () => {
    mountStyle(nodeOf("core/section"));
    fireEvent.click(
      within(blockStyleTiles()).getByRole("radio", { name: /^Hero/ }),
      {
        detail: 1,
      }
    );
    expect(screen.queryByRole("dialog", { name: "Applied style" })).toBeNull();
    // An arrow key steps through the styles with the cards still open, so
    // each can be seen on the canvas before the next.
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(
      screen.queryByRole("dialog", { name: "Applied style" })
    ).not.toBeNull();
  });

  it("closes the cards on a click on the tile already chosen, and keeps them for its key", () => {
    mountStyle(nodeOf("core/section"));
    const plain = () =>
      within(blockStyleTiles()).getByRole("radio", { name: /^Plain/ });
    // Space on the worn tile changes nothing and keeps the cards open.
    fireEvent.click(plain(), { detail: 0 });
    expect(
      screen.queryByRole("dialog", { name: "Applied style" })
    ).not.toBeNull();
    // A click on it confirms the style, and the cards close as on any tile.
    fireEvent.click(plain(), { detail: 1 });
    expect(screen.queryByRole("dialog", { name: "Applied style" })).toBeNull();
  });

  it("chooses the style a Section wears", () => {
    const tab = mountStyle(
      nodeOf("core/section", [lookId("core/section", "hero")])
    );
    expect(appliedRow(tab)?.textContent).toBe("Applied styleHeroChange");
    expect(changeAppliedStyle().getAttribute("aria-label")).toBe(
      "Change applied style: Hero"
    );
    const chosen = within(blockStyleTiles()).getByRole("radio", {
      checked: true,
    });
    expect(chosen.querySelector(".nx-look-tile__name")?.textContent).toBe(
      "Hero"
    );
    expect(chosen.querySelector(".nx-look-tile__check")).not.toBeNull();
  });

  it("draws one tile for each of a Button's four styles, its own first", () => {
    mountStyle(nodeOf("core/button", [lookId("core/button", "outline")]));
    expect(tileNames()).toEqual([
      "PrimaryDefault",
      "Secondary",
      "Outline",
      "Link style",
    ]);
    expect(
      within(blockStyleTiles())
        .getByRole("radio", { checked: true })
        .querySelector(".nx-look-tile__name")?.textContent
    ).toBe("Outline");
  });

  it("says what a block style is, under the tiles, by the block's own name", () => {
    mountStyle(nodeOf("core/section"), () => {});
    const line = blockStyleCards().querySelector(".nx-block-style__line");
    expect(line?.textContent).toBe(
      "A block style for every Section. Edit block styles"
    );
    // After the tiles, in the same section.
    expect(
      (blockStyleTiles().compareDocumentPosition(line as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
    ).toBe(true);
  });

  it("opens the block's type in Design's Block styles from Edit block styles", () => {
    const onEdit = vi.fn();
    mountStyle(nodeOf("core/button"), onEdit);
    fireEvent.click(
      within(blockStyleCards()).getByRole("button", {
        name: "Edit block styles",
      })
    );
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith("core/button");
  });

  it("offers no way to edit block styles where the host has none", () => {
    mountStyle(nodeOf("core/section"));
    expect(
      within(blockStyleCards()).queryByRole("button", {
        name: "Edit block styles",
      })
    ).toBeNull();
    expect(
      blockStyleCards().querySelector(".nx-block-style__line")?.textContent
    ).toBe("A block style for every Section.");
  });

  it("draws no row for a block whose type has no block styles", () => {
    const tab = mountStyle(nodeOf("core/spacer"));
    expect(appliedRow(tab)).toBeNull();
    expect(
      screen.queryByRole("radiogroup", { name: "Block style" })
    ).toBeNull();
  });
});

/** Whether the Style tab's section headed `label` is open. */
function sectionOpen(tab: HTMLElement, label: string): boolean {
  const heading = [
    ...tab.querySelectorAll(".nx-style-inspector__section-label"),
  ].find(each => each.firstChild?.textContent === label);
  const section = heading?.closest("[data-section]");
  if (section === null || section === undefined) {
    throw new Error(`no ${label} section`);
  }
  return section.getAttribute("data-state") === "open";
}

describe("the cards and the selection", () => {
  // Two Sections and a Spacer between them, which wears no block style, so
  // its Style tab draws no row; one selected at a time, as a click on the
  // canvas selects it, which the cards (outside the canvas's frame) never
  // hear as a press outside them.
  const twoSections = (selectedId: string, firstHero = false): EditorState => {
    const of = (id: string, type: string, classes?: string[]): BlockNode => ({
      ...nodeOf(type, classes),
      id,
    });
    const editor = editorFor(of("first", "core/section"));
    const nodes = [
      of(
        "first",
        "core/section",
        firstHero ? [lookId("core/section", "hero")] : undefined
      ),
      of("between", "core/spacer"),
      of("second", "core/section"),
    ];
    const document = { ...editor.document, nodes } as BlockDocument;
    return {
      ...editor,
      document,
      selectedId,
      selection: { ids: [selectedId], primary: selectedId },
      applyAll: vi.fn(() => document),
    } as unknown as EditorState;
  };
  const panel = (selectedId: string, firstHero = false): React.JSX.Element => (
    <NoticeSinkProvider raise={() => {}}>
      <InspectorPanel
        editor={twoSections(selectedId, firstHero)}
        classLibrary={LIBRARY}
      />
    </NoticeSinkProvider>
  );
  // A frame standing for the canvas, with a control in it.
  const canvasFrame = (): {
    frame: HTMLIFrameElement;
    canvas: HTMLButtonElement;
  } => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const canvas = frame.contentDocument?.createElement("button");
    if (canvas === undefined) throw new Error("no frame");
    frame.contentDocument?.body.append(canvas);
    return { frame, canvas };
  };
  const cardsOpen = (): boolean =>
    screen.queryByRole("dialog", { name: "Applied style" }) !== null;
  // The popup hands focus back a task after it closes.
  const settled = (): Promise<void> =>
    act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });

  it("closes the cards when another block is selected, and keeps them closed on coming back", () => {
    const { rerender } = render(panel("first"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    blockStyleCards();
    expect(cardsOpen()).toBe(true);
    rerender(panel("between"));
    expect(cardsOpen()).toBe(false);
    rerender(panel("first"));
    expect(cardsOpen()).toBe(false);
  });

  it("leaves focus on the canvas when another block's selection closes the cards", async () => {
    // The canvas is a frame of its own: focus going into it is never heard
    // in the panel's document, so the cards stay open until the selection
    // moves, and focus must stay where the click put it.
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const canvas = frame.contentDocument?.createElement("button");
    if (canvas === undefined) throw new Error("no frame");
    frame.contentDocument?.body.append(canvas);
    const { rerender } = render(panel("first"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    blockStyleCards();
    act(() => canvas.focus());
    // Focus is on the canvas: its frame in the panel's document, and the
    // canvas's own element in the frame's.
    const onCanvas = (): void => {
      expect(document.activeElement).toBe(frame);
      expect(frame.contentDocument?.activeElement).toBe(canvas);
    };
    onCanvas();
    expect(cardsOpen()).toBe(true);
    rerender(panel("second"));
    await settled();
    expect(cardsOpen()).toBe(false);
    // Still there: not on Change, another control of the panel, or the page.
    onCanvas();
    frame.remove();
  });

  it("leaves focus on the canvas when a Section the filter hides is selected there", async () => {
    // Set here on: the first Section wears Hero, so its row is kept; the
    // second wears its own style, so its row is hidden. Focus is on the
    // canvas, where the click put it, and is left there.
    const { frame, canvas } = canvasFrame();
    const { rerender } = render(panel("first", true));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    fireEvent.click(setHereButton());
    blockStyleCards();
    act(() => canvas.focus());
    const onCanvas = (): void => {
      expect(document.activeElement).toBe(frame);
      expect(frame.contentDocument?.activeElement).toBe(canvas);
    };
    onCanvas();
    expect(cardsOpen()).toBe(true);
    rerender(panel("second", true));
    await settled();
    expect(cardsOpen()).toBe(false);
    onCanvas();
    frame.remove();
  });

  it("gives focus back to Change when the person closes the cards", async () => {
    render(panel("first"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    fireEvent.keyDown(blockStyleCards(), { key: "Escape" });
    await settled();
    expect(cardsOpen()).toBe(false);
    expect(document.activeElement).toBe(changeAppliedStyle());
  });

  it("closes the cards when another Section is selected, so they never act on it", () => {
    const { rerender } = render(panel("first"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    blockStyleCards();
    rerender(panel("second"));
    expect(cardsOpen()).toBe(false);
  });
});

describe("one undo for the cards", () => {
  // A real editor, its history included, as the shell holds it.
  let live: EditorState | undefined;
  const now = (): EditorState => {
    if (live === undefined) throw new Error("the editor is not drawn");
    return live;
  };
  function Live(): React.JSX.Element {
    const state = useEditorState({
      initialDocument: {
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [nodeOf("core/section")],
      } as BlockDocument,
    });
    live = state;
    return (
      <NoticeSinkProvider raise={() => {}}>
        <InspectorPanel editor={state} classLibrary={LIBRARY} />
      </NoticeSinkProvider>
    );
  }
  const original = (): BlockNode | undefined =>
    now().document.nodes.find(node => node.id === "a");

  it("gives focus to Change when the block is duplicated from a focused card", async () => {
    // Its key, with a tile focused: the copy is selected and the cards close
    // with the focus still in them, which must not fall to the page.
    render(<Live />);
    act(() => now().select("a", "replace"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    const hero = within(blockStyleTiles()).getByRole("radio", {
      name: /^Hero/,
    });
    act(() => hero.focus());
    act(() => {
      const editor = now();
      const plan = selectionDuplication(editor.document, editor.selection.ids);
      if (plan === null) throw new Error("nothing to duplicate");
      editor.applyAll(plan.ops);
      const [copy] = plan.newIds;
      if (copy !== undefined) editor.select(copy, "replace");
    });
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    expect(screen.queryByRole("dialog", { name: "Applied style" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(changeAppliedStyle());
  });

  it("takes back every style chosen while the cards were open with one Undo", () => {
    render(<Live />);
    act(() => now().select("a", "replace"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    // Hero, then Dark, from the keyboard, the cards open throughout.
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(original()?.classes).toEqual([lookId("core/section", "dark")]);
    fireEvent.click(changeAppliedStyle());

    act(() => now().undo());
    expect(original()?.classes).toBeUndefined();
  });

  it("keeps a duplicate made with the cards open an undo of its own", () => {
    render(<Live />);
    act(() => now().select("a", "replace"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    // With the cards open, Hero chosen from the keyboard.
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(original()?.classes).toEqual([lookId("core/section", "hero")]);
    // Then the block duplicated, as its key does it: the copy is selected.
    act(() => {
      const editor = now();
      const plan = selectionDuplication(editor.document, editor.selection.ids);
      if (plan === null) throw new Error("nothing to duplicate");
      editor.applyAll(plan.ops);
      const [copy] = plan.newIds;
      if (copy !== undefined) editor.select(copy, "replace");
    });
    expect(now().document.nodes).toHaveLength(2);
    // Then the cards closed, where they are still open.
    if (screen.queryByRole("dialog", { name: "Applied style" }) !== null) {
      fireEvent.click(changeAppliedStyle());
    }

    // The first Undo takes back the duplicate alone.
    act(() => now().undo());
    expect(now().document.nodes).toHaveLength(1);
    expect(original()?.classes).toEqual([lookId("core/section", "hero")]);
    // The second, the style.
    act(() => now().undo());
    expect(original()?.classes).toBeUndefined();
  });
});

describe("which section opens first", () => {
  // With nothing remembered, the tab's first section opens for being first:
  // the "Applied style" row above it is a row, not a section, so on a
  // Section that is Layout.
  it("opens Layout, the first section under the row, on a Section", () => {
    const tab = mountStyle(nodeOf("core/section"));
    expect(headings(tab)[0]).toBe("Layout");
    expect(sectionOpen(tab, "Layout")).toBe(true);
  });

  it("keeps Layout held for a role that may not change it, opened first", () => {
    // Words and images and layout both out of the role's reach: a block's
    // own Layout is held, saying why, as it was before the row moved up.
    render(
      <EditorAllowedEditsContext.Provider
        value={new Set<PageEditKind>(["structure", "customValues", "code"])}
      >
        <NoticeSinkProvider raise={() => {}}>
          <InspectorPanel
            editor={editorFor(nodeOf("core/section"))}
            classLibrary={LIBRARY}
          />
        </NoticeSinkProvider>
      </EditorAllowedEditsContext.Provider>
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    const tab = screen.getByRole("tabpanel", { name: "Style" });
    expect(appliedRow(tab)).not.toBeNull();
    expect(headings(tab)[0]).toBe("Layout");
    expect(sectionOpen(tab, "Layout")).toBe(true);
    const layout = tab.querySelector('[data-section="layout"]');
    expect(
      layout?.querySelector(".nx-inspector__held-reason")?.textContent
    ).toBe(ROLE_RIGHT_WORDS.content);
    const controls = [
      ...(layout?.querySelectorAll<HTMLElement>(
        'button[role="combobox"], [role="radio"], input'
      ) ?? []),
    ];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(control.matches(":disabled")).toBe(true);
    }
  });

  it("opens the first section under the bar where no row is drawn", () => {
    const tab = mountStyle(nodeOf("core/heading"));
    expect(appliedRow(tab)).toBeNull();
    const first = headings(tab)[0];
    expect(sectionOpen(tab, first ?? "")).toBe(true);
  });
});

describe("the Applied style row while the panel is filtered", () => {
  /** The row, or null when the filter hides it. */
  const shownSection = (tab: HTMLElement): Element | null => {
    const row = appliedRow(tab);
    return row === null || row.closest("[hidden]") !== null ? null : row;
  };
  const setHere = (): void => {
    fireEvent.click(setHereButton());
  };
  const find = (words: string): void => {
    fireEvent.change(findSettingField(), { target: { value: words } });
  };

  it("is found by its name and by a style's name", () => {
    const tab = mountStyle(nodeOf("core/section"));
    find("applied style");
    expect(shownSection(tab)).not.toBeNull();
    find("hero");
    expect(shownSection(tab)).not.toBeNull();
    // A word it holds nothing for hides it, as any section.
    find("opacity");
    expect(shownSection(tab)).toBeNull();
  });

  it("stays under Set here while the block wears a style of its own", () => {
    const tab = mountStyle(
      nodeOf("core/section", [lookId("core/section", "hero")])
    );
    setHere();
    expect(shownSection(tab)).not.toBeNull();
    expect(
      within(blockStyleTiles()).getByRole("radio", { checked: true })
        .textContent
    ).toContain("Hero");
  });

  it("stays in view after Collapse all, which folds only the sections", () => {
    // Hero worn and an opacity of the block's own: Set here keeps the row
    // and Effects.
    const tab = mountStyle(
      nodeOf("core/section", [lookId("core/section", "hero")], {
        base: { base: { opacity: 0.5 } },
      })
    );
    setHere();
    const state = (key: string) =>
      tab.querySelector(`[data-section="${key}"]`)?.getAttribute("data-state");
    expect(state("effects")).toBe("open");
    fireEvent.keyDown(screen.getByRole("button", { name: /^Actions for / }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Collapse all" }));
    expect(state("effects")).toBe("closed");
    expect(shownSection(tab)?.textContent).toBe("Applied styleHeroChange");
  });

  it("goes under Set here while the block wears its own style", () => {
    const tab = mountStyle(nodeOf("core/section"));
    setHere();
    expect(shownSection(tab)).toBeNull();
  });
});

describe("a block style the block can't take", () => {
  it("says why in plain words, without naming classes", () => {
    const raise = vi.fn();
    // As many shared styles as a block may list: no room for Hero.
    const full = Array.from(
      { length: MAX_CLASSES_PER_NODE },
      (_, index) => `c-${index}`
    );
    mountStyle(nodeOf("core/section", full), undefined, raise);
    fireEvent.click(
      within(blockStyleTiles()).getByRole("radio", { name: /^Hero/ })
    );
    expect(raise).toHaveBeenCalledWith(
      "Hero could not be applied to this block: it already wears as many styles as a block can."
    );
  });
});

/** The block's own props, set on a node `nodeOf` drew. */
function withProps(node: BlockNode, props: Record<string, unknown>): BlockNode {
  return { ...node, props: { ...node.props, ...props } } as BlockNode;
}

/**
 * The panel on the Style tab over a canvas that draws the selected block as
 * `drawn` (its picture, for an Image), as the builder's canvas would.
 */
function mountOverCanvas(
  node: BlockNode,
  drawn: string,
  library: readonly NamedClass[] = LIBRARY
): HTMLElement {
  const canvasRoot = document.createElement("div");
  canvasRoot.innerHTML = drawn;
  document.body.append(canvasRoot);
  render(
    <NoticeSinkProvider raise={() => {}}>
      <InspectorPanel
        editor={editorFor(node)}
        classLibrary={library}
        canvasRoot={canvasRoot}
        onEditBlockStyles={() => {}}
      />
    </NoticeSinkProvider>
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  return screen.getByRole("tabpanel", { name: "Style" });
}

/** Each tile's sample of its block, by the tile's style name. */
function samples(): Map<string, HTMLElement> {
  return new Map(
    within(blockStyleTiles())
      .getAllByRole("radio")
      .map(radio => {
        const name =
          radio.querySelector(".nx-look-tile__name")?.firstChild?.textContent ??
          "";
        const sample = radio.querySelector<HTMLElement>(
          ".nx-look-tile__specimen"
        );
        if (sample === null) throw new Error(`${name} draws no sample`);
        return [name, sample];
      })
  );
}

/** One tile's sample, which must be there. */
function sampleOf(name: string): HTMLElement {
  const found = samples().get(name);
  if (found === undefined) throw new Error(`no ${name} tile`);
  return found;
}

/**
 * The cards as the inspector test per block reads them: the row in the Style
 * tab, one tile per block style in order, and "Edit block styles" under them.
 */
function expectBlockStyleCards(tab: HTMLElement, names: string[]): void {
  expect(appliedRow(tab)).not.toBeNull();
  expect(tileNames()).toEqual(names);
  expect(
    within(blockStyleCards()).getByRole("button", { name: "Edit block styles" })
  ).toBeTruthy();
}

describe("an Image's block styles, drawn as that Image", () => {
  afterEach(() => {
    // The panel first, whose open cards sit in a portal of the body.
    cleanup();
    document.body.innerHTML = "";
  });

  it("shows Square, Rounded and Circle as the Image's own picture in each shape", () => {
    const tab = mountOverCanvas(
      withProps(nodeOf("core/image"), { src: "/media/harbour.jpg" }),
      '<figure data-nx-node="a"><img src="/media/harbour.jpg" alt=""></figure>'
    );
    expectBlockStyleCards(tab, ["SquareDefault", "Rounded", "Circle"]);
    // The picture the canvas shows, in every tile: not a swatch.
    for (const sample of samples().values()) {
      expect(sample.getAttribute("data-kind")).toBe("image");
      expect(sample.querySelector("img")?.getAttribute("src")).toBe(
        "/media/harbour.jpg"
      );
    }
    // Each in its shape: Square as the picture is, Rounded's corners, and
    // Circle's round square.
    expect(sampleOf("Square").style.borderRadius).toBe("");
    expect(sampleOf("Rounded").style.borderRadius).toBe("12px");
    expect(sampleOf("Circle").style.borderRadius).toBe("9999px");
    expect(sampleOf("Circle").style.aspectRatio).toBe("1 / 1");
  });

  it("fits the picture as each style fits it, cropping where none says", () => {
    // A style of the site's own that fits the whole picture in: the tile's
    // picture is fitted, not cropped as the others are.
    const fit = {
      id: "look:core/image:fit",
      slug: "image-fit",
      label: "Fit",
      orderIndex: 9,
      blockType: "core/image",
      styles: { base: { base: { objectFit: "contain" } } },
    } as unknown as NamedClass;
    mountOverCanvas(
      withProps(nodeOf("core/image"), { src: "/media/harbour.jpg" }),
      '<figure data-nx-node="a"><img src="/media/harbour.jpg" alt=""></figure>',
      [...LIBRARY, fit]
    );
    const fitOf = (name: string) =>
      sampleOf(name).querySelector("img")?.style.objectFit;
    expect(fitOf("Fit")).toBe("contain");
    expect(fitOf("Circle")).toBe("cover");
    expect(fitOf("Square")).toBe("cover");
  });

  it("draws a picture's outline in each shape while the Image has none", () => {
    mountStyle(nodeOf("core/image"), () => {});
    for (const sample of samples().values()) {
      expect(sample.querySelector("img")).toBeNull();
      expect(sample.querySelector(".nx-look-tile__placeholder")).not.toBeNull();
    }
    expect(sampleOf("Circle").style.aspectRatio).toBe("1 / 1");
  });
});

describe("a Quote's block styles, drawn as that Quote", () => {
  it("shows Line, Plain and Large as the Quote's own words in each style", () => {
    const tab = mountStyle(
      withProps(nodeOf("core/quote"), { text: "Well begun is half done." }),
      () => {}
    );
    expectBlockStyleCards(tab, ["LineDefault", "Plain", "Large"]);
    for (const sample of samples().values()) {
      expect(sample.getAttribute("data-kind")).toBe("quote");
      expect(sample.textContent).toBe("Well begun is half done.");
    }
    // Line: the accent line at the start; Plain takes it away; Large is
    // bigger, centred words with no line.
    expect(sampleOf("Line").style.borderStyle).toBe("solid");
    expect(sampleOf("Line").style.borderInlineStartWidth).toBe("4px");
    expect(sampleOf("Line").style.paddingInlineStart).toBe("1.5em");
    expect(sampleOf("Plain").style.borderStyle).toBe("none");
    expect(sampleOf("Large").style.borderStyle).toBe("none");
    expect(sampleOf("Large").style.fontSize).toBe("1.5em");
    expect(sampleOf("Large").style.textAlign).toBe("center");
  });

  it("quotes the words the canvas shows, as a bound Quote's are", () => {
    // Bound to an entry's field, the Quote's stored words are not what the
    // page shows: the tiles quote what the canvas draws.
    mountOverCanvas(
      withProps(nodeOf("core/quote"), { text: "Stored words." }),
      '<figure data-nx-node="a"><blockquote>Words from the entry.</blockquote><figcaption>Someone</figcaption></figure>'
    );
    for (const sample of samples().values()) {
      expect(sample.textContent).toBe("Words from the entry.");
    }
  });

  it("quotes the block's own sample words while the Quote has none", () => {
    mountStyle(nodeOf("core/quote"), () => {});
    expect(sampleOf("Line").textContent).toBe(
      "Simplicity is the soul of efficiency."
    );
  });
});

describe("a Section's block styles, drawn as a section band", () => {
  it("shows Plain, Hero and Dark as a band of the page in each style", () => {
    const tab = mountStyle(nodeOf("core/section"), () => {});
    expectBlockStyleCards(tab, ["PlainDefault", "Hero", "Dark"]);
    for (const sample of samples().values()) {
      expect(sample.getAttribute("data-kind")).toBe("band");
      // A band holding a heading and its lines, not a word standing in.
      expect(sample.textContent).toBe("");
      expect(sample.querySelectorAll(".nx-look-tile__line")).toHaveLength(3);
    }
    // Plain is the section's own band; Hero a tall, centred, surfaced band,
    // its height following the sample's frame as the page's screen. (The
    // section's fluid padding, a `clamp()` jsdom does not keep, is read in
    // `look-tiles.test.ts`.)
    expect(sampleOf("Plain").style.textAlign).toBe("");
    expect(sampleOf("Hero").style.textAlign).toBe("center");
    expect(sampleOf("Hero").style.minHeight).toBe("60cqh");
    expect(sampleOf("Hero").style.paddingBlockStart).toBe("6rem");
    expect(sampleOf("Hero").style.backgroundColor).not.toBe("");
    // Dark is a band in the site's Text color with its words in the site's
    // Background color: here the page colours a site without its own gets,
    // Text #111827 and Background #ffffff, so swapped tokens would fail.
    expect(sampleOf("Dark").style.backgroundColor).toBe("rgb(17, 24, 39)");
    expect(sampleOf("Dark").style.color).toBe("rgb(255, 255, 255)");
  });
});

describe("the Style tab's words", () => {
  // A block style is never called a Look, nor a shared style a Class, in the
  // panel: the words an author meets are "Block style" and "Shared style",
  // on each block with block styles, wearing its own style or another.
  it.each([
    ["core/section", "hero"],
    ["core/button", "outline"],
    ["core/image", "circle"],
    ["core/quote", "large"],
  ])(
    "never says Look or Classes on %s, with its own style or %s",
    (type, worn) => {
      for (const classes of [undefined, [lookId(type, worn)]]) {
        cleanup();
        const tab = mountStyle(nodeOf(type, classes), () => {});
        const open = blockStyleCards();
        const words = `${tab.textContent ?? ""} ${open.textContent ?? ""}`;
        expect(words).toContain("Applied style");
        expect(words).toContain("A block style for every");
        expect(words).not.toMatch(/\bLooks?\b/i);
        expect(words).not.toMatch(/\bClasses\b/i);
        // Nor in what a reader hears for each control, or a tooltip says.
        const names = [
          ...tab.querySelectorAll("[aria-label], [title]"),
          ...open.querySelectorAll("[aria-label], [title]"),
        ].map(
          each =>
            `${each.getAttribute("aria-label") ?? ""} ${each.getAttribute("title") ?? ""}`
        );
        expect(names.join(" ")).not.toMatch(/\bLooks?\b|\bClasses\b/i);
      }
    }
  );
});

describe("a block style changed from the keyboard", () => {
  type Op = {
    readonly id: string;
    readonly patch: { readonly classes?: string[] };
    readonly unset?: readonly string[];
  };

  /**
   * The Style tab and the shell's notices, as the editor draws them, over a
   * page that takes each write, so Undo reads the block as it is now.
   */
  function StyleWithNotices({
    node,
    onApply,
    replace = false,
    unreadable = false,
  }: {
    readonly node: BlockNode;
    readonly onApply: (ops: readonly Op[]) => void;
    /** The block as another surface changed it, in place of the held one. */
    readonly replace?: boolean;
    /** The site's library cannot be read (a refetch failed): none is given. */
    readonly unreadable?: boolean;
  }): React.JSX.Element {
    const notices = useNoticeQueue();
    const [kept, setHeld] = React.useState(node);
    const held = replace ? node : kept;
    const base = editorFor(held);
    const editor = {
      ...base,
      applyAll: (ops: readonly Op[]) => {
        onApply(ops);
        setHeld(current => {
          const op = ops[0];
          if (op === undefined) return current;
          const { classes: _gone, ...rest } = current;
          return op.unset?.includes("classes") === true
            ? (rest as BlockNode)
            : ({ ...rest, classes: op.patch.classes } as BlockNode);
        });
        return base.document;
      },
    } as unknown as EditorState;
    return (
      <NoticeSinkProvider raise={notices.raise}>
        <InspectorPanel
          editor={editor}
          classLibrary={unreadable ? undefined : LIBRARY}
        />
        <BuilderNoticeRegion
          notices={notices.notices}
          onDismiss={notices.dismiss}
        />
      </NoticeSinkProvider>
    );
  }

  function mountWithNotices(node: BlockNode): ReturnType<typeof vi.fn> {
    const onApply = vi.fn();
    render(<StyleWithNotices node={node} onApply={onApply} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    return onApply;
  }

  const tile = (name: string) =>
    within(blockStyleTiles()).getByRole("radio", { name: new RegExp(name) });
  // The shell's notices, apart from the panel's own spoken status line.
  const notice = (): HTMLElement => {
    const region = document.querySelector<HTMLElement>(".nx-notices");
    if (region === null) throw new Error("no notice region");
    return region;
  };
  const undo = () =>
    fireEvent.click(within(notice()).getByRole("button", { name: "Undo" }));

  it("says so with Space on a focused tile, and Undo puts the old style back", () => {
    const onApply = mountWithNotices(nodeOf("core/section"));
    // Space on a focused button clicks it with no pointer press behind it,
    // which the click's count of 0 says.
    fireEvent.click(tile("Hero"), { detail: 0 });
    expect(onApply).toHaveBeenLastCalledWith([
      {
        kind: "update",
        id: "a",
        patch: { classes: [lookId("core/section", "hero")] },
      },
    ]);
    expect(notice().textContent).toContain("Style changed to Hero ·");

    undo();

    // The Section wore no style, so its own comes back.
    expect(onApply).toHaveBeenLastCalledWith([
      { kind: "update", id: "a", patch: {}, unset: ["classes"] },
    ]);
    expect(tile("Plain").getAttribute("aria-checked")).toBe("true");
    expect(notice().textContent).toBe("");
  });

  it("says so with an arrow key, and Undo goes back past every step held", () => {
    const onApply = mountWithNotices(nodeOf("core/button"));
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(notice().textContent).toContain("Style changed to Outline ·");

    undo();

    expect(onApply).toHaveBeenLastCalledWith([
      { kind: "update", id: "a", patch: {}, unset: ["classes"] },
    ]);
    expect(tile("Primary").getAttribute("aria-checked")).toBe("true");
  });

  it("withdraws a key run's notice once the library can no longer be read, and starts afresh when it can", () => {
    const onApply = vi.fn();
    const node = nodeOf("core/button");
    const { rerender } = render(
      <StyleWithNotices node={node} onApply={onApply} />
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(notice().textContent).toContain("Style changed to Secondary ·");
    // A refetch fails with the block still selected: the row goes, and so
    // does the notice whose Undo could no longer read the block's styles.
    rerender(<StyleWithNotices node={node} onApply={onApply} unreadable />);
    expect(notice().textContent).toBe("");
    // Read again, a key change runs from the style worn now, so its Undo
    // goes back one step, not to the style the earlier run began on.
    rerender(<StyleWithNotices node={node} onApply={onApply} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(notice().textContent).toContain("Style changed to Outline ·");
    undo();
    expect(tile("Secondary").getAttribute("aria-checked")).toBe("true");
  });

  it("moves focus to the chosen tab when Set here hides the row a key emptied and nothing is drawn after it", async () => {
    mountWithNotices(nodeOf("core/section", [lookId("core/section", "hero")]));
    fireEvent.click(setHereButton());
    blockStyleCards();
    const row = document.querySelector<HTMLElement>("[data-applied-style]");
    if (row === null) throw new Error("no Applied style row");
    const plain = tile("Plain");
    act(() => plain.focus());
    fireEvent.click(plain, { detail: 0 });
    // The popup hands focus on a task after it closes.
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    // Hidden by Set here, with no other set setting drawn after it, so the
    // chosen tab: the next-control path is asked in applied-style-row.test.
    expect(row.closest("[hidden]")).not.toBeNull();
    const chosen = document.querySelector<HTMLElement>(
      '.nx-inspector [role="tab"][aria-selected="true"]'
    );
    expect(chosen?.id).toMatch(/-trigger-style$/);
    expect(document.activeElement).toBe(chosen);
  });

  it("starts a new run each time the cards open, so Undo goes back to the style they opened on", () => {
    const onApply = mountWithNotices(nodeOf("core/button"));
    // Primary to Secondary from the keyboard, then the cards closed.
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    fireEvent.click(changeAppliedStyle());
    expect(screen.queryByRole("dialog", { name: "Applied style" })).toBeNull();
    // Opened again on Secondary, a key steps on to Outline.
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(notice().textContent).toContain("Style changed to Outline ·");

    undo();

    expect(onApply).toHaveBeenLastCalledWith([
      {
        kind: "update",
        id: "a",
        patch: { classes: [lookId("core/button", "secondary")] },
      },
    ]);
  });

  it("closes the cards when a key chooses the default under Set here", () => {
    // Hero worn, so Set here keeps the row; the default chosen from the
    // keyboard leaves the block nothing of its own, so the row goes, and the
    // cards, drawn outside it, go with it rather than stay open without it.
    mountWithNotices(nodeOf("core/section", [lookId("core/section", "hero")]));
    fireEvent.click(setHereButton());
    blockStyleCards();
    fireEvent.click(tile("Plain"), { detail: 0 });
    expect(screen.queryByRole("dialog", { name: "Applied style" })).toBeNull();
  });

  it("goes when a click chooses after it, so its Undo can't overwrite that choice", () => {
    mountWithNotices(nodeOf("core/button"));
    fireEvent.click(tile("Secondary"), { detail: 0 });
    // Then deliberate clicks, back to the style the notice named.
    fireEvent.click(tile("Outline"), { detail: 1 });
    expect(notice().textContent).toBe("");
    fireEvent.click(tile("Secondary"), { detail: 1 });

    expect(notice().textContent).toBe("");
    expect(tile("Secondary").getAttribute("aria-checked")).toBe("true");
  });

  it("starts a new run from a style confirmed by a click on its tile", () => {
    const onApply = mountWithNotices(nodeOf("core/button"));
    fireEvent.click(tile("Secondary"), { detail: 0 });
    // A click on the tile already worn confirms it.
    fireEvent.click(tile("Secondary"), { detail: 1 });
    expect(notice().textContent).toBe("");
    fireEvent.keyDown(blockStyleTiles(), { key: "ArrowRight" });
    expect(notice().textContent).toContain("Style changed to Outline ·");

    undo();

    expect(onApply).toHaveBeenLastCalledWith([
      {
        kind: "update",
        id: "a",
        patch: { classes: [lookId("core/button", "secondary")] },
      },
    ]);
  });

  it("leaves a style changed elsewhere since, when the run is still going", () => {
    // Undo puts back only the change it named: once the block wears another
    // style by any other way, the newer one is kept.
    const node = nodeOf("core/button");
    const onApply = vi.fn();
    const { rerender } = render(
      <StyleWithNotices node={node} onApply={onApply} />
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    fireEvent.click(tile("Secondary"), { detail: 0 });
    rerender(
      <StyleWithNotices
        node={nodeOf("core/button", [lookId("core/button", "outline")])}
        onApply={onApply}
        replace
      />
    );
    const writes = onApply.mock.calls.length;

    undo();

    expect(onApply.mock.calls.length).toBe(writes);
  });

  it("swaps only the block style back, keeping the block's other classes", () => {
    const onApply = mountWithNotices(nodeOf("core/button", ["shared-brand"]));
    fireEvent.click(tile("Secondary"), { detail: 0 });

    undo();

    expect(onApply).toHaveBeenLastCalledWith([
      { kind: "update", id: "a", patch: { classes: ["shared-brand"] } },
    ]);
  });

  it("withdraws the notice when the tiles go, so Undo never acts on what they last saw", () => {
    // Undo reads the block through the tiles. Gone (the author opened
    // another tab), a later choice made after coming back would be undone
    // from the old reading.
    mountWithNotices(nodeOf("core/button"));
    fireEvent.click(tile("Secondary"), { detail: 0 });
    expect(notice().textContent).toContain("Style changed to Secondary ·");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Content" }));

    expect(
      screen.queryByRole("radiogroup", { name: "Block style" })
    ).toBeNull();
    expect(notice().textContent).toBe("");
  });

  it("says nothing for a click, which is meant", () => {
    const onApply = mountWithNotices(nodeOf("core/section"));
    fireEvent.click(tile("Hero"), { detail: 1 });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(notice().textContent).toBe("");
  });
});

describe("the Button's link-drawn style", () => {
  it("is named with the glossary's word, which the block library spells on its own", () => {
    // The block library cannot read the builder's glossary, so the two
    // spellings are held to each other here.
    const text = LIBRARY.find(
      entry => entry.id === lookId("core/button", "text")
    );
    expect(text?.label).toBe(CHOICE_WORDS.linkStyle);
  });
});

// @vitest-environment jsdom

/**
 * The Style tab's "Block style" section, drawn for core blocks with the looks
 * they ship: first in the tab, one picture tile per style, the block's own
 * style marked as the default, the worn one chosen, and the line under the
 * tiles that says what a block style is and opens Design's Block styles at
 * the block's type.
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
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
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

import type { EditorState } from "../../store/editor-state";
import { CHOICE_WORDS } from "../../glossary/words";
import { InspectorPanel } from "../inspector-panel";
import {
  BuilderNoticeRegion,
  NoticeSinkProvider,
  useNoticeQueue,
} from "../../shell/builder-notices";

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

const tiles = () => screen.getByRole("radiogroup", { name: "Block style" });

/** Each tile's name and tag, as the tile reads them. */
const tileNames = (): string[] =>
  within(tiles())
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
    const chosen = within(tiles()).getByRole("radio", { checked: true });
    expect(chosen.querySelector(".nx-look-tile__tag")?.textContent).toBe(
      "Not offered"
    );
  });
});

describe("the Block style section", () => {
  it("is the Style tab's first section on a Section: Plain, marked the default, Hero and Dark", () => {
    const tab = mountStyle(nodeOf("core/section"));
    expect(headings(tab)[0]).toBe("Block style");
    // The tiles sit in the section, and the section is above the editing
    // bar, which is above every other section.
    const section = tab.querySelector('[data-section="block-style"]');
    expect(section?.contains(tiles())).toBe(true);
    const bar = within(tab).getByRole("region", {
      name: "What you're editing",
    });
    expect(
      section !== null &&
        (section.compareDocumentPosition(bar) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
    ).toBe(true);
    // A Section's looks: its own Plain, the Hero band, and the Dark band in
    // the site's own colors.
    expect(tileNames()).toEqual(["PlainDefault", "Hero", "Dark"]);
    // Wearing no style is wearing the default.
    expect(
      within(tiles()).getByRole("radio", { checked: true }).textContent
    ).toContain("Plain");
  });

  it("chooses the style a Section wears", () => {
    mountStyle(nodeOf("core/section", [lookId("core/section", "hero")]));
    const chosen = within(tiles()).getByRole("radio", { checked: true });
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
      within(tiles())
        .getByRole("radio", { checked: true })
        .querySelector(".nx-look-tile__name")?.textContent
    ).toBe("Outline");
  });

  it("says what a block style is, under the tiles, by the block's own name", () => {
    const tab = mountStyle(nodeOf("core/section"), () => {});
    const line = tab.querySelector(".nx-block-style__line");
    expect(line?.textContent).toBe(
      "A block style for every Section. Edit block styles"
    );
    // After the tiles, in the same section.
    expect(
      (tiles().compareDocumentPosition(line as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
    ).toBe(true);
  });

  it("opens the block's type in Design's Block styles from Edit block styles", () => {
    const onEdit = vi.fn();
    const tab = mountStyle(nodeOf("core/button"), onEdit);
    fireEvent.click(
      within(tab).getByRole("button", { name: "Edit block styles" })
    );
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith("core/button");
  });

  it("offers no way to edit block styles where the host has none", () => {
    const tab = mountStyle(nodeOf("core/section"));
    expect(
      within(tab).queryByRole("button", { name: "Edit block styles" })
    ).toBeNull();
    expect(tab.querySelector(".nx-block-style__line")?.textContent).toBe(
      "A block style for every Section."
    );
  });

  it("draws no section for a block whose type has no block styles", () => {
    const tab = mountStyle(nodeOf("core/spacer"));
    expect(headings(tab)).not.toContain("Block style");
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

describe("which section opens first", () => {
  // With nothing remembered, only the tab's first section opens for being
  // first: Block style, where it is drawn, and not the first under the bar.
  it("opens Block style and leaves Layout closed on a Section", () => {
    const tab = mountStyle(nodeOf("core/section"));
    expect(headings(tab).slice(0, 2)).toEqual(["Block style", "Layout"]);
    expect(sectionOpen(tab, "Block style")).toBe(true);
    expect(sectionOpen(tab, "Layout")).toBe(false);
  });

  it("opens the first section under the bar where no Block style is drawn", () => {
    const tab = mountStyle(nodeOf("core/heading"));
    const first = headings(tab)[0];
    expect(first).not.toBe("Block style");
    expect(sectionOpen(tab, first ?? "")).toBe(true);
  });
});

describe("the Block style section while the panel is filtered", () => {
  /** The section, or null when the filter hides it. */
  const shownSection = (tab: HTMLElement): Element | null => {
    const section = tab.querySelector('[data-section="block-style"]');
    return section === null || section.closest("[hidden]") !== null
      ? null
      : section;
  };
  const find = (words: string): void => {
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Find a setting" }),
      {
        target: { value: words },
      }
    );
  };

  it("is found by its name and by a style's name", () => {
    const tab = mountStyle(nodeOf("core/section"));
    find("block style");
    expect(shownSection(tab)).not.toBeNull();
    find("hero");
    expect(shownSection(tab)).not.toBeNull();
    // A word it holds nothing for hides it, as any section.
    find("opacity");
    expect(shownSection(tab)).toBeNull();
  });

  it("stays under Only changed while the block wears a style of its own", () => {
    const tab = mountStyle(
      nodeOf("core/section", [lookId("core/section", "hero")])
    );
    fireEvent.click(screen.getByRole("button", { name: "Only changed" }));
    expect(shownSection(tab)).not.toBeNull();
    expect(
      within(tiles()).getByRole("radio", { checked: true }).textContent
    ).toContain("Hero");
  });

  it("folds apart from the sections under the bar, after Collapse all", () => {
    // Hero worn and an opacity of the block's own: Only changed keeps Block
    // style and Effects, the two lists the tab draws.
    const tab = mountStyle(
      nodeOf("core/section", [lookId("core/section", "hero")], {
        base: { base: { opacity: 0.5 } },
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Only changed" }));
    const state = (key: string) =>
      tab.querySelector(`[data-section="${key}"]`)?.getAttribute("data-state");
    expect(state("block-style")).toBe("open");
    expect(state("effects")).toBe("open");
    fireEvent.keyDown(screen.getByRole("button", { name: "Panel options" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Collapse all" }));
    expect(state("block-style")).toBe("closed");
    expect(state("effects")).toBe("closed");
    // Opening Block style opens it alone; Effects stays as the menu left it.
    const trigger = tab.querySelector<HTMLElement>(
      '[data-section="block-style"] [data-slot="accordion-trigger"]'
    );
    if (trigger === null) throw new Error("no Block style heading");
    fireEvent.click(trigger);
    expect(state("block-style")).toBe("open");
    expect(state("effects")).toBe("closed");
    // And back: closing Effects' neighbour list leaves Block style open.
    const effects = tab.querySelector<HTMLElement>(
      '[data-section="effects"] [data-slot="accordion-trigger"]'
    );
    if (effects === null) throw new Error("no Effects heading");
    fireEvent.click(effects);
    expect(state("effects")).toBe("open");
    expect(state("block-style")).toBe("open");
  });

  it("goes under Only changed while the block wears its own style", () => {
    const tab = mountStyle(nodeOf("core/section"));
    fireEvent.click(screen.getByRole("button", { name: "Only changed" }));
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
    fireEvent.click(within(tiles()).getByRole("radio", { name: /^Hero/ }));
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
    within(tiles())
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
 * The section as the inspector test per block reads it: first in the Style
 * tab, one tile per block style in order, and "Edit block styles" under them.
 */
function expectBlockStylesFirst(tab: HTMLElement, names: string[]): void {
  expect(headings(tab)[0]).toBe("Block style");
  expect(tileNames()).toEqual(names);
  expect(
    within(tab).getByRole("button", { name: "Edit block styles" })
  ).toBeTruthy();
}

describe("an Image's block styles, drawn as that Image", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows Square, Rounded and Circle as the Image's own picture in each shape", () => {
    const tab = mountOverCanvas(
      withProps(nodeOf("core/image"), { src: "/media/harbour.jpg" }),
      '<figure data-nx-node="a"><img src="/media/harbour.jpg" alt=""></figure>'
    );
    expectBlockStylesFirst(tab, ["SquareDefault", "Rounded", "Circle"]);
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
    expectBlockStylesFirst(tab, ["LineDefault", "Plain", "Large"]);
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
    expectBlockStylesFirst(tab, ["PlainDefault", "Hero", "Dark"]);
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
        const words = tab.textContent ?? "";
        expect(words).toContain("Block style");
        expect(words).not.toMatch(/\bLooks?\b/i);
        expect(words).not.toMatch(/\bClasses\b/i);
        // Nor in what a reader hears for each control, or a tooltip says.
        const names = [...tab.querySelectorAll("[aria-label], [title]")].map(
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
  }: {
    readonly node: BlockNode;
    readonly onApply: (ops: readonly Op[]) => void;
    /** The block as another surface changed it, in place of the held one. */
    readonly replace?: boolean;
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
        <InspectorPanel editor={editor} classLibrary={LIBRARY} />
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
    within(tiles()).getByRole("radio", { name: new RegExp(name) });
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
    fireEvent.keyDown(tiles(), { key: "ArrowRight" });
    fireEvent.keyDown(tiles(), { key: "ArrowRight" });
    expect(notice().textContent).toContain("Style changed to Outline ·");

    undo();

    expect(onApply).toHaveBeenLastCalledWith([
      { kind: "update", id: "a", patch: {}, unset: ["classes"] },
    ]);
    expect(tile("Primary").getAttribute("aria-checked")).toBe("true");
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
    fireEvent.keyDown(tiles(), { key: "ArrowRight" });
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

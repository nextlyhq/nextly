// @vitest-environment jsdom

/**
 * Under a linked Box, Card or Column's Link: a block inside it that scrolls
 * keeps its clicks, as scrolling it needs, so one there doesn't follow the
 * link. The Link says so, with "Show me", which selects that block.
 *
 * On the real core blocks and the real editor, through the whole inspector,
 * so "Show me" selects in the editor the panel reads.
 *
 * @module inspector-content-links.scroll.test
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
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
import { LINK_SCROLL_WORDS, scrollKeepsClicks } from "../glossary/editor-words";

import { InspectorPanel } from "./inspector-panel";

/** The site's shared styles, as the canvas hands them to the inspector. */
const SITE = {
  classes: [
    {
      id: "pane",
      slug: "pane",
      orderIndex: 0,
      styles: { base: { base: { overflow: "auto" } } },
    },
  ],
};
/** What the canvas is drawn with; a case replaces it. */
let canvas: { siteStyles: unknown; render?: unknown } = { siteStyles: SITE };
vi.mock("../canvas/canvas-inputs", async original => ({
  ...(await original<object>()),
  useCanvasInputs: () => canvas,
}));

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
  canvas = { siteStyles: SITE };
});

function nodeOf(
  id: string,
  type: string,
  props: Record<string, unknown> = {},
  children: BlockNode[] = [],
  styles?: Record<string, unknown>,
  device = "base"
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id,
    type,
    version: block.version,
    props,
    ...(children.length === 0 ? {} : { slots: { children } }),
    ...(styles === undefined ? {} : { styles: { base: { [device]: styles } } }),
  } as BlockNode;
}

const words = (id: string): BlockNode =>
  nodeOf(id, "core/text", { text: "Simple monthly plans." });

/** A linked Card holding a Box with these styles, around a Text. */
const cardWith = (
  id: string,
  styles: Record<string, unknown>,
  device?: string
): BlockNode =>
  nodeOf("card-" + id, "core/card", { as: "article", link: "/pricing" }, [
    nodeOf(
      "inner-" + id,
      "core/box",
      { as: "div" },
      [words("t-" + id)],
      styles,
      device
    ),
  ]);

const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    cardWith("auto", { overflow: "auto" }),
    cardWith("scroll", { overflow: "scroll" }),
    cardWith("one-axis", { overflow: "auto hidden" }),
    cardWith("mobile", { overflow: "auto" }, "mobile"),
    // The controls: clipped, not scrolled; and what draws a block over the
    // link, which a click goes through.
    cardWith("hidden", { overflow: "hidden" }),
    cardWith("clipped", { overflow: "clip" }),
    cardWith("effects", {
      transform: "rotate(3deg)",
      filter: "blur(2px)",
      opacity: 0.9,
      mixBlendMode: "multiply",
      position: { type: "relative", zIndex: 5 },
    }),
    // Two blocks down.
    nodeOf("card-deep", "core/card", { link: "/deep" }, [
      nodeOf("outer-deep", "core/box", {}, [
        nodeOf("inner-deep", "core/box", {}, [words("t-deep")], {
          overflow: "auto",
        }),
      ]),
    ]),
    // An inner linked Box is a link of its own.
    nodeOf("card-nested", "core/card", { link: "/outer" }, [
      nodeOf("linked-inner", "core/box", { link: "/inner" }, [
        nodeOf("inner-nested", "core/box", {}, [words("t-nested")], {
          overflow: "auto",
        }),
      ]),
    ]),
    // By a shared style it wears, and by one its own value replaces.
    nodeOf("card-shared", "core/card", { link: "/shared" }, [
      {
        ...nodeOf("inner-shared", "core/box", {}, [words("t-shared")]),
        classes: ["pane"],
      },
    ]),
    nodeOf("card-replaced", "core/card", { link: "/replaced" }, [
      {
        ...nodeOf("inner-replaced", "core/box", {}, [words("t-replaced")], {
          overflow: "hidden",
        }),
        classes: ["pane"],
      },
    ]),
    // No link, so nothing it keeps from one.
    nodeOf("card-unlinked", "core/card", {}, [
      nodeOf("inner-unlinked", "core/box", {}, [words("t-unlinked")], {
        overflow: "auto",
      }),
    ]),
  ],
} as BlockDocument;

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host(): React.JSX.Element {
  const state = useEditorState({ initialDocument: PAGE });
  editorRef = state;
  return <InspectorPanel editor={state} />;
}

/** The Content tab's Link section on `id`, opened. */
function linkOf(id: string): HTMLElement {
  render(<Host />);
  act(() => editor().select(id));
  const content = screen.getByRole("tabpanel", { name: "Content" });
  const header = within(content)
    .getAllByRole("button")
    .find(button => /^Link/.test(button.textContent ?? ""));
  if (header === undefined) throw new Error(`no Link section on ${id}`);
  if (header.getAttribute("aria-expanded") !== "true") fireEvent.click(header);
  return within(content).getByRole("region", { name: /^Link/ });
}

/** The line under the Link about a block that scrolls, or null. */
function scrollLine(link: HTMLElement): HTMLElement | null {
  return link.querySelector<HTMLElement>("[data-link-scroll]");
}

describe("a block that scrolls inside a linked container", () => {
  it.each(["auto", "scroll", "one-axis", "mobile", "deep", "shared"])(
    "is said under the Link: %s",
    id => {
      expect(scrollLine(linkOf("card-" + id))?.textContent).toContain(
        scrollKeepsClicks("Box", "card")
      );
    }
  );

  const look = { "core/box": { base: { base: { overflow: "auto" } } } };
  it.each([
    [
      "its type's look, stated for the site",
      "card-effects",
      { siteStyles: { blockBases: look } },
    ],
    [
      "its type's look, stated for the page",
      "card-effects",
      { siteStyles: {}, render: { styleContext: { blockBases: look } } },
    ],
    [
      "a shared style the page is drawn with, whatever the site's are",
      "card-shared",
      {
        siteStyles: { classes: [] },
        render: { styleContext: { namedClasses: SITE.classes } },
      },
    ],
  ])("is said where it scrolls by %s", (_, id, drawnWith) => {
    // The control: without those styles, it doesn't scroll.
    canvas = { siteStyles: {} };
    expect(scrollLine(linkOf(id))).toBeNull();
    cleanup();
    canvas = drawnWith;
    expect(scrollLine(linkOf(id))?.textContent).toContain(
      scrollKeepsClicks("Box", "card")
    );
  });

  it("is said in the decided words", () => {
    expect(scrollKeepsClicks("Box", "card")).toBe(
      "Box scrolls, so a click on it doesn't open this card's link."
    );
  });

  it("is selected on Show me", () => {
    const line = scrollLine(linkOf("card-auto"));
    if (line === null) throw new Error("no line about scrolling");
    fireEvent.click(
      within(line).getByRole("button", { name: LINK_SCROLL_WORDS.showMe })
    );
    expect(editor().selectedId).toBe("inner-auto");
  });

  it.each([
    ["a block that only clips", "card-hidden"],
    ["a block clipped without scrolling", "card-clipped"],
    ["an effect, a Position or an overlap order", "card-effects"],
    ["what an inner linked Box holds", "card-nested"],
    ["a shared style that scrolls, replaced on the block", "card-replaced"],
  ])("is not said for %s", (_, id) => {
    expect(scrollLine(linkOf(id))).toBeNull();
  });

  it("is not said on a container with no link", () => {
    render(<Host />);
    act(() => editor().select("card-unlinked"));
    const content = screen.getByRole("tabpanel", { name: "Content" });
    expect(content.querySelector("[data-link-scroll]")).toBeNull();
  });
});

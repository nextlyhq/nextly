// @vitest-environment jsdom

/**
 * Under a linked Box, Card or Column's Link: a block inside it whose own
 * effect (a transform, a filter, an opacity, a blend mode) draws it on a
 * layer of its own is drawn over the container's stretched link, so a click
 * there stops following the link. The Link says so, with "Show me", which
 * selects that block.
 *
 * On the real core blocks and the real editor, through the whole inspector,
 * so "Show me" selects in the editor the panel reads.
 *
 * @module inspector-content-links.effect.test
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
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";
import { LINK_EFFECT_WORDS, effectShrinksLink } from "../glossary/editor-words";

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
});

function nodeOf(
  id: string,
  type: string,
  props: Record<string, unknown> = {},
  children: BlockNode[] = [],
  effect?: Record<string, unknown>
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id,
    type,
    version: block.version,
    props,
    ...(children.length === 0 ? {} : { slots: { children } }),
    ...(effect === undefined ? {} : { styles: { base: { base: effect } } }),
  } as BlockNode;
}

const words = (id: string): BlockNode =>
  nodeOf(id, "core/text", { text: "Simple monthly plans." });

/** A linked Card holding a Box with this effect, around a Text. */
const cardWith = (id: string, effect: Record<string, unknown>): BlockNode =>
  nodeOf("card-" + id, "core/card", { as: "article", link: "/pricing" }, [
    nodeOf(
      "inner-" + id,
      "core/box",
      { as: "div" },
      [words("t-" + id)],
      effect
    ),
  ]);

const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    cardWith("rotated", { transform: "rotate(3deg)" }),
    cardWith("blurred", { filter: "blur(2px)" }),
    cardWith("faded", { opacity: 0.9 }),
    cardWith("blended", { mixBlendMode: "multiply" }),
    // The controls: effects that leave the link's area whole.
    cardWith("plain", { transform: "none", opacity: 1 }),
    // An effect three blocks down still draws over the link.
    nodeOf("card-deep", "core/card", { link: "/deep" }, [
      nodeOf("outer-deep", "core/box", {}, [
        nodeOf("inner-deep", "core/box", {}, [words("t-deep")], {
          transform: "scale(1.02)",
        }),
      ]),
    ]),
    // A Button is a control, drawn above the link whatever its effect.
    nodeOf("card-button", "core/card", { link: "/pricing" }, [
      nodeOf(
        "b",
        "core/button",
        { label: "Start free trial", href: "/signup" },
        [],
        { transform: "translateY(-2px)" }
      ),
    ]),
    // An inner linked Box is drawn above the outer link, as its own link.
    nodeOf("card-nested", "core/card", { link: "/outer" }, [
      nodeOf(
        "linked-inner",
        "core/box",
        { link: "/inner" },
        [words("t-nested")],
        { filter: "blur(1px)" }
      ),
    ]),
    // No link, so nothing to shrink.
    nodeOf("card-unlinked", "core/card", {}, [
      nodeOf("inner-unlinked", "core/box", {}, [words("t-unlinked")], {
        transform: "rotate(3deg)",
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

/** The effect line under the Link, or null. */
function effectLine(link: HTMLElement): HTMLElement | null {
  return link.querySelector<HTMLElement>("[data-link-effect]");
}

describe("an effect inside a linked container", () => {
  it.each(["rotated", "blurred", "faded", "blended"])(
    "on a %s Box is said under the Link",
    id => {
      const line = effectLine(linkOf("card-" + id));
      expect(line).not.toBeNull();
      expect(line?.textContent).toContain(effectShrinksLink("Box", "card"));
    }
  );

  it("is said in the decided words", () => {
    expect(effectShrinksLink("Box", "card")).toBe(
      "An effect on Box makes only part of this card clickable."
    );
    expect(LINK_EFFECT_WORDS.showMe).toBe("Show me");
  });

  it("is found however deep the block sits", () => {
    expect(effectLine(linkOf("card-deep"))).not.toBeNull();
  });

  it("selects that block on Show me", () => {
    const line = effectLine(linkOf("card-rotated"));
    if (line === null) throw new Error("no effect line");
    fireEvent.click(
      within(line).getByRole("button", { name: LINK_EFFECT_WORDS.showMe })
    );
    expect(editor().selectedId).toBe("inner-rotated");
  });

  it.each([
    ["an effect that changes nothing", "card-plain"],
    ["a Button's own effect", "card-button"],
    ["an inner linked Box's effect", "card-nested"],
  ])("is not said for %s", (_, id) => {
    expect(effectLine(linkOf(id))).toBeNull();
  });

  it("is not said on a container with no link", () => {
    // The control: the line is about the link's area.
    render(<Host />);
    act(() => editor().select("card-unlinked"));
    const content = screen.getByRole("tabpanel", { name: "Content" });
    expect(content.querySelector("[data-link-effect]")).toBeNull();
  });
});

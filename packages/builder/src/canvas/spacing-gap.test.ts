// @vitest-environment jsdom

/**
 * Which container's gap a block's top space is, for blocks inside an
 * Accordion question: they sit in the question's body, which draws no box of
 * its own until the question is arranged, so the gap is still the
 * question's, the first block's included (it follows the title).
 *
 * @module spacing-gap.test
 */
import {
  CHILD_GAP_CLASS,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { gapOwnerOf, gapReadingOf } from "./spacing-gap";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const DOCUMENT = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "q",
      type: "core/accordion-item",
      version: 1,
      props: { title: "Q" },
      slots: {
        children: [
          { id: "a", type: "core/text", version: 1, props: {} },
          { id: "b", type: "core/text", version: 1, props: {} },
        ],
      },
    },
  ],
} as unknown as BlockDocument;

const lookup = (type: string) =>
  (type === "core/accordion-item"
    ? { name: type, editor: { label: "Question" } }
    : undefined) as AnyBlockDefinition | undefined;

/**
 * A question drawn as the canvas draws it, its body's display as given; the
 * blocks' top margin is the gap while the question wears the gap marker.
 */
function drawn(bodyDisplay: string) {
  document.body.innerHTML = `
    <details ${NODE_ID_ATTRIBUTE}="q" class="${CHILD_GAP_CLASS}" open>
      <summary>Q</summary>
      <div class="body"><p ${NODE_ID_ATTRIBUTE}="a">A</p><p ${NODE_ID_ATTRIBUTE}="b">B</p></div>
    </details>`;
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation(((
    element: Element
  ) => {
    const style = real(element);
    if (element.classList.contains("body")) {
      return { ...style, display: bodyDisplay } as CSSStyleDeclaration;
    }
    if (element.tagName === "P") {
      const spaced =
        bodyDisplay === "contents" &&
        element.closest("details")?.classList.contains(CHILD_GAP_CLASS);
      return {
        ...style,
        display: "block",
        writingMode: "horizontal-tb",
        marginTop: spaced ? "16px" : "0px",
      } as CSSStyleDeclaration;
    }
    return style;
  }) as typeof window.getComputedStyle);
  const block = (id: string) =>
    document.querySelector(`[${NODE_ID_ATTRIBUTE}="${id}"]`) as Element;
  return { first: block("a"), second: block("b") };
}

describe("the gap of an Accordion question", () => {
  it("is the question's for each block in its body, the first one too", () => {
    const { first, second } = drawn("contents");
    expect(gapOwnerOf(first, DOCUMENT, lookup)).toBe("Question");
    expect(gapOwnerOf(second, DOCUMENT, lookup)).toBe("Question");
  });

  it("is no one's once the body is arranged, which spaces them with its gap", () => {
    const { first, second } = drawn("flex");
    expect(gapOwnerOf(first, DOCUMENT, lookup)).toBeUndefined();
    expect(gapOwnerOf(second, DOCUMENT, lookup)).toBeUndefined();
  });
});

/**
 * What a browser would read for a block in {@link boxDrawn}'s Box: its own top
 * margin, or the Box's gap while the Box wears the gap marker. A block that
 * `moves` keeps reading the gap until its transition is held off.
 */
function styleInBox(
  block: HTMLElement,
  { boxDisplay, gap, moves }: BoxDrawing & { moves: boolean }
): Partial<CSSStyleDeclaration> {
  const spaced =
    boxDisplay === "block" &&
    block.previousElementSibling !== null &&
    block.parentElement?.classList.contains(CHILD_GAP_CLASS) === true;
  const late = moves && block.style.transitionProperty === "";
  // A margin is read in px, as a browser computes it: a gap of zero in any
  // unit (`0%`, `0rem`) draws a margin of `0px`, and so does `normal`, which
  // the page writes as no space in flow.
  const drawnGap =
    gap === "normal" || Number.parseFloat(gap) === 0 ? "0px" : gap;
  const taken = spaced || late ? drawnGap : "0px";
  return {
    display: "block",
    writingMode: "horizontal-tb",
    fontSize: block.style.fontSize,
    lineHeight: block.style.lineHeight,
    fontFamily: block.style.fontFamily,
    marginTop: block.hasAttribute("data-own") ? "4px" : taken,
    transitionDuration: moves ? "0.2s" : "0s",
  };
}

/** The Box's own display and gap, as {@link boxDrawn} is asked for them. */
interface BoxDrawing {
  boxDisplay: string;
  gap: string;
}

/**
 * A Box drawn as the canvas draws it, its display as given, holding three
 * blocks: the gap is a top margin on the second and third while the Box
 * wears the gap marker, and the third has a top margin of its own, which
 * outranks the gap whether the marker is there or not. `gap` is the Box's
 * gap. With `transition`, the second block has one over its margin, so, as in
 * a browser, its margin keeps reading what it was when the rule deciding it
 * goes, unless the transition is held off.
 */
function boxDrawn(
  boxDisplay: string,
  {
    gap = "16px",
    transition = false,
    rowGap,
  }: { gap?: string; transition?: boolean; rowGap?: string } = {}
) {
  document.body.innerHTML = `
    <div ${NODE_ID_ATTRIBUTE}="box" class="${CHILD_GAP_CLASS}">
      <p ${NODE_ID_ATTRIBUTE}="a">A</p><p ${NODE_ID_ATTRIBUTE}="b">B</p><p ${NODE_ID_ATTRIBUTE}="c" data-own>C</p>
    </div>`;
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation(((
    element: Element
  ) => {
    const style = real(element);
    if (element.getAttribute(NODE_ID_ATTRIBUTE) === "box") {
      return {
        ...style,
        display: boxDisplay,
        // The Box's CSS gap, which is the space its blocks sit apart by only
        // where the Box's own layout writes the two as one.
        rowGap: rowGap ?? gap,
      } as CSSStyleDeclaration;
    }
    if (element.tagName !== "P") return style;
    const moves = transition && element.getAttribute(NODE_ID_ATTRIBUTE) === "b";
    return {
      ...style,
      ...styleInBox(element as HTMLElement, { boxDisplay, gap, moves }),
    } as CSSStyleDeclaration;
  }) as typeof window.getComputedStyle);
  const block = (id: string) =>
    document.querySelector(`[${NODE_ID_ATTRIBUTE}="${id}"]`) as Element;
  return [block("a"), block("b"), block("c")] as const;
}

describe("whose space a block's top margin is", () => {
  it("is the container's gap, or the block's own margin that overrides it, in block flow", () => {
    const [first, second, third] = boxDrawn("block");
    expect(gapReadingOf(first)).toEqual({ kind: "none" });
    // With the gap's size, the length the block sits apart by, or would
    // without its own margin.
    expect(gapReadingOf(second)).toEqual({
      kind: "gap",
      ownerId: "box",
      size: "16px",
    });
    expect(gapReadingOf(third)).toEqual({
      kind: "own",
      ownerId: "box",
      size: "16px",
    });
    // The marker is put back after each reading.
    expect(
      document
        .querySelector(`[${NODE_ID_ATTRIBUTE}="box"]`)
        ?.classList.contains(CHILD_GAP_CLASS)
    ).toBe(true);
  });

  it("is the gap for a block whose margin has a transition, which is left as it was", () => {
    const [, second] = boxDrawn("block", { transition: true });
    expect(gapReadingOf(second)).toMatchObject({ kind: "gap", ownerId: "box" });
    expect(second.hasAttribute("style")).toBe(false);

    second.setAttribute("style", "color: red");
    expect(gapReadingOf(second)).toMatchObject({ kind: "gap", ownerId: "box" });
    expect(second.getAttribute("style")).toBe("color: red");
  });

  it("is no one's where the gap is zero, which leaves nothing to override", () => {
    const [, second, third] = boxDrawn("block", { gap: "0px" });
    expect(gapReadingOf(second)).toEqual({ kind: "none" });
    expect(gapReadingOf(third)).toEqual({ kind: "none" });
  });

  it("is no one's where the gap is zero in another unit, which leaves nothing to override either", () => {
    for (const gap of ["0%", "0rem", "0em"]) {
      const [, second, third] = boxDrawn("block", { gap });
      expect(gapReadingOf(second)).toEqual({ kind: "none" });
      expect(gapReadingOf(third)).toEqual({ kind: "none" });
      vi.restoreAllMocks();
    }
  });

  it("is no one's where the gap is normal, which is no space between blocks", () => {
    // A computed `row-gap` keeps the keyword, and the page spaces blocks in
    // flow by nothing for it.
    const [, second, third] = boxDrawn("block", { gap: "normal" });
    expect(gapReadingOf(second)).toEqual({ kind: "none" });
    expect(gapReadingOf(third)).toEqual({ kind: "none" });
  });

  it("reads the gap's size from the space the blocks sit apart by, not the container's CSS gap", () => {
    // A Grid with a 32px gap that becomes a Stack on this device: the 32px
    // belongs to the grid, and its blocks in flow sit 20px apart.
    const [, second, third] = boxDrawn("block", {
      gap: "20px",
      rowGap: "32px",
    });
    expect(gapReadingOf(second)).toMatchObject({ kind: "gap", size: "20px" });
    expect(gapReadingOf(third)).toMatchObject({ kind: "own", size: "20px" });
  });

  it("is the block's own over a gap in flow where the container's CSS gap is zero", () => {
    // A Grid with no gap that becomes a Stack spaced by its type's default.
    const [, , third] = boxDrawn("block", { gap: "20px", rowGap: "0px" });
    expect(gapReadingOf(third)).toMatchObject({ kind: "own", size: "20px" });
  });

  it("leaves the size unsaid where no block beside it shows the gap", () => {
    const [, second, third] = boxDrawn("block", {
      gap: "20px",
      rowGap: "32px",
    });
    second.remove();
    expect(gapReadingOf(third)).toEqual({
      kind: "own",
      ownerId: "box",
      size: undefined,
    });
  });

  it("leaves the size unsaid where a block beside it may show another length, as an em gap does", () => {
    const [, second, third] = boxDrawn("block", {
      gap: "20px",
      rowGap: "32px",
    });
    (second as HTMLElement).style.fontSize = "40px";
    (third as HTMLElement).style.fontSize = "16px";
    expect(gapReadingOf(third)).toMatchObject({ kind: "own", size: undefined });
  });

  it("leaves the size unsaid at another font size even where it equals the container's CSS gap", () => {
    // A 1em gap on a container whose font is 20px: the container's CSS gap
    // and a 20px neighbour's margin both read 20px, but the gap this block's
    // own margin overrides is 40px, at its own 40px font.
    const [, second, third] = boxDrawn("block", {
      gap: "20px",
      rowGap: "20px",
    });
    (second as HTMLElement).style.fontSize = "20px";
    (third as HTMLElement).style.fontSize = "40px";
    expect(gapReadingOf(third)).toEqual({
      kind: "own",
      ownerId: "box",
      size: undefined,
    });
  });

  it("leaves the size unsaid beside a block at the same font size with another line height or font", () => {
    // A gap in `lh` is a length of the line height, and one in `ch` or `ex`
    // a length of the font, so each is another length on each block.
    for (const [name, beside, own] of [
      ["lineHeight", "20px", "32px"],
      ["fontFamily", "serif", "monospace"],
    ] as const) {
      const [, second, third] = boxDrawn("block", { gap: "20px" });
      (second as HTMLElement).style.fontSize = "16px";
      (third as HTMLElement).style.fontSize = "16px";
      (second as HTMLElement).style[name] = beside;
      (third as HTMLElement).style[name] = own;
      expect(gapReadingOf(third)).toMatchObject({
        kind: "own",
        size: undefined,
      });
      vi.restoreAllMocks();
    }
  });

  it("is the block's own where the gap is a small length, not zero", () => {
    const [, , third] = boxDrawn("block", { gap: "0.5%" });
    expect(gapReadingOf(third)).toEqual({
      kind: "own",
      ownerId: "box",
      size: "0.5%",
    });
  });

  it("overrides nothing once the container lays its blocks out flex", () => {
    const [, second, third] = boxDrawn("flex");
    expect(gapReadingOf(second)).toEqual({ kind: "none" });
    expect(gapReadingOf(third)).toEqual({ kind: "none" });
  });
});

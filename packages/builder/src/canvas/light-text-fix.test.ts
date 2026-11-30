/**
 * The "Use light text" hint's logic: which text blocks have just landed, and
 * the one edit that makes a just-landed block readable on the dark container
 * it sits in, judged by the page check's own rule.
 */
import type {
  BlockDocument,
  BlockNode,
  SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { landedTextBlocks, lightTextFix, samePage } from "./light-text-fix";

/** A site whose Text is near-black and Background is white, in light mode. */
const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.text", kind: "color", values: { light: "#111827" } },
    { name: "color.background", kind: "color", values: { light: "#ffffff" } },
    // Listed before the best: it passes at 4.7:1, so a chooser that took the
    // first passing color, not the best, would pick it.
    { name: "color.charcoal", kind: "color", values: { light: "#080808" } },
    { name: "color.ink", kind: "color", values: { light: "#000000" } },
    { name: "color.mist", kind: "color", values: { light: "#d1d5db" } },
  ],
} as SiteTokenSet;

function node(
  id: string,
  type: string,
  props: Record<string, unknown> = {},
  base?: Record<string, unknown>,
  children?: BlockNode[]
): BlockNode {
  return {
    id,
    type,
    version: 1,
    props,
    ...(base === undefined ? {} : { styles: { base: { base } } }),
    ...(children === undefined ? {} : { slots: { children } }),
  } as BlockNode;
}

const page = (nodes: BlockNode[]): BlockDocument =>
  ({ formatVersion: 1, kind: "page", nodes }) as BlockDocument;

/** A just-added, empty Text. */
const newText = (id: string, base?: Record<string, unknown>) =>
  node(id, "core/text", { text: "" }, base);

const hero = (background: string, children: BlockNode[]) =>
  node("hero", "core/section", {}, { backgroundColor: background }, children);

describe("which text blocks have just landed", () => {
  it("finds a text block that is new on the page", () => {
    const before = page([hero("#111827", [])]);
    const after = page([hero("#111827", [newText("t")])]);
    expect(landedTextBlocks(before, after)).toEqual(["t"]);
  });

  it("finds a text block moved under another container", () => {
    const text = node("t", "core/heading", { text: "Hi", level: "h2" });
    const before = page([text, hero("#111827", [])]);
    const after = page([hero("#111827", [text])]);
    expect(landedTextBlocks(before, after)).toEqual(["t"]);
  });

  it("finds the text inside a pasted container, and no container itself", () => {
    const before = page([]);
    const after = page([hero("#111827", [newText("t"), newText("u")])]);
    expect(landedTextBlocks(before, after)).toEqual(["t", "u"]);
  });

  it("tells one page at two moments from two different pages", () => {
    const before = page([hero("#111827", [newText("t")])]);
    expect(samePage(before, page([hero("#111827", [newText("t")])]))).toBe(
      true
    );
    expect(samePage(page([]), before)).toBe(true);
    expect(samePage(before, page([newText("other")]))).toBe(false);
  });

  it("finds nothing where no text block came or went", () => {
    const text = newText("t");
    const before = page([hero("#111827", [text])]);
    const after = page([
      hero("#1f2937", [{ ...text, props: { text: "Typed" } }]),
    ]);
    expect(landedTextBlocks(before, after)).toEqual([]);
  });
});

describe("the edit that makes a just-landed block readable", () => {
  it("sets the dark container's text to the site's Background color", () => {
    const document = page([hero("#111827", [newText("t")])]);
    const fix = lightTextFix(document, "t", { tokens: SITE });
    expect(fix?.painter).toBe("hero");
    expect(fix?.op).toMatchObject({
      kind: "update",
      id: "hero",
      patch: {
        styles: {
          base: {
            base: {
              backgroundColor: "#111827",
              color: { $token: "color.background" },
            },
          },
        },
      },
    });
  });

  it("picks the kit color with the best contrast where Background doesn't reach the rule", () => {
    // On this gray the site's near-black text is 4.1:1 and white 4.2:1, both
    // short of 4.5:1; black is 5.0:1, the best the kit has.
    const document = page([hero("#7b7b7b", [newText("t")])]);
    const fix = lightTextFix(document, "t", { tokens: SITE });
    expect(fix?.op).toMatchObject({
      patch: {
        styles: { base: { base: { color: { $token: "color.ink" } } } },
      },
    });
  });

  it("falls back to a fixed light value where every variable turns dark in dark mode", () => {
    // A default-like site: Background is white in light mode and near-black
    // in dark mode, so on a fixed near-black section no variable reads in
    // both. The Background's light value, fixed, does.
    const modes: SiteTokenSet = {
      tokens: [
        {
          name: "color.text",
          kind: "color",
          values: { light: "#111827", dark: "#f9fafb" },
        },
        {
          name: "color.background",
          kind: "color",
          values: { light: "#ffffff", dark: "#0b0f19" },
        },
      ],
    } as SiteTokenSet;
    const document = page([hero("#111827", [newText("t")])]);
    expect(lightTextFix(document, "t", { tokens: modes })?.op).toMatchObject({
      patch: { styles: { base: { base: { color: "#ffffff" } } } },
    });
  });

  it("changes the nearest container that paints the dark background", () => {
    const inner = node("band", "core/box", {}, { backgroundColor: "#0f172a" }, [
      newText("t"),
    ]);
    const document = page([hero("#111827", [inner])]);
    expect(lightTextFix(document, "t", { tokens: SITE })?.painter).toBe("band");
  });

  it("offers nothing where the block reads already", () => {
    const document = page([hero("#ffffff", [newText("t")])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing where the block's own color would still win", () => {
    // Its own dark color beats anything its container sets.
    const document = page([
      hero("#111827", [newText("t", { color: "#1f2937" })]),
    ]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing over a picture, which the rule doesn't judge", () => {
    const document = page([
      node("pic", "core/section", {}, { background: { image: "/a.jpg" } }, [
        newText("t"),
      ]),
    ]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing where the site's colors can't be read", () => {
    // With no variables, no candidate can be measured, so none is offered.
    const document = page([hero("#111827", [newText("t")])]);
    expect(lightTextFix(document, "t", {})).toBeUndefined();
  });
});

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

import {
  contains,
  landedTextBlocks,
  lightTextFix,
  samePage,
} from "./light-text-fix";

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

  it("finds a text block moved together with the box around it", () => {
    const box = node("box", "core/box", {}, undefined, [
      node("t", "core/text", { text: "Inside" }),
    ]);
    const before = page([box, hero("#111827", [])]);
    const after = page([hero("#111827", [box])]);
    expect(landedTextBlocks(before, after)).toEqual(["t"]);
  });

  it("knows a block sits inside a container whose id has a space", () => {
    const document = page([
      node("dark band", "core/section", {}, undefined, [newText("t")]),
    ]);
    expect(contains(document, "dark band", "t")).toBe(true);
    expect(contains(document, "dark", "t")).toBe(false);
  });

  it("tells an empty page from a header it switches to", () => {
    const header = {
      formatVersion: 1,
      kind: "component",
      nodes: [node("logo", "core/text", { text: "Logo" })],
    } as BlockDocument;
    expect(samePage(page([]), header)).toBe(false);
    // An empty page that gains its first block is still that page.
    expect(samePage(page([]), page([newText("t")]))).toBe(true);
  });

  it("knows which blocks sit inside a container", () => {
    const document = page([hero("#111827", [newText("t")])]);
    expect(contains(document, "hero", "t")).toBe(true);
    expect(contains(document, "t", "t")).toBe(true);
    expect(contains(document, "t", "hero")).toBe(false);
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

  it("picks the lighter kit color with the best contrast where Background doesn't reach the rule", () => {
    // A site whose Background is a mid gray, 2.2:1 on near-black. Two lighter
    // kit colors read; the paler one reads best, though listed second, so a
    // chooser taking the first passing color would pick the other.
    const kit: SiteTokenSet = {
      tokens: [
        { name: "color.text", kind: "color", values: { light: "#111827" } },
        {
          name: "color.background",
          kind: "color",
          values: { light: "#4b5563" },
        },
        { name: "color.dim", kind: "color", values: { light: "#9ca3af" } },
        { name: "color.mist", kind: "color", values: { light: "#d1d5db" } },
      ],
    } as SiteTokenSet;
    const document = page([hero("#111827", [newText("t")])]);
    expect(lightTextFix(document, "t", { tokens: kit })?.op).toMatchObject({
      patch: {
        styles: { base: { base: { color: { $token: "color.mist" } } } },
      },
    });
  });

  it("offers nothing on a background where dark text reads better, so the words stay true", () => {
    // On this mid gray, black reads better than white: "use light text"
    // would be the wrong help, even where black would pass.
    const document = page([hero("#7b7b7b", [newText("t")])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing where the container's new color would make other text in it fail", () => {
    // A pale card inside the dark section, its dark text reading today: light
    // text for the whole section would reach the card's words too.
    const card = node("card", "core/box", {}, { backgroundColor: "#f9fafb" }, [
      node("c", "core/text", { text: "Card words" }),
    ]);
    const document = page([hero("#111827", [newText("t"), card])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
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

  it("offers nothing where an empty text in a pale card would turn light on light once typed in", () => {
    // The card's Text has no words yet: judged as it will read once typed,
    // it reads dark on the pale card today and would not with light text.
    const card = node("card", "core/box", {}, { backgroundColor: "#f9fafb" }, [
      newText("c"),
    ]);
    const document = page([hero("#111827", [newText("t"), card])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing where other text in the container sits over a picture, whose reading isn't known", () => {
    // Dark words over a pale picture inside the dark section: not measured,
    // so the section-wide light text could make them unreadable unseen.
    const pictured = node(
      "pic",
      "core/box",
      {},
      { background: { image: "/pale.jpg" } },
      [node("c", "core/text", { text: "Over the picture" })]
    );
    const document = page([hero("#111827", [newText("t"), pictured])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("skips a variable whose dark value can't be measured, for a fixed light value", () => {
    // Background's dark value is a color the check can't read: dark mode
    // could draw it dark on the dark section, so the fixed white is used.
    const unread: SiteTokenSet = {
      tokens: [
        { name: "color.text", kind: "color", values: { light: "#111827" } },
        {
          name: "color.background",
          kind: "color",
          values: { light: "#ffffff", dark: "oklch(0.15 0 0)" },
        },
      ],
    } as SiteTokenSet;
    const document = page([hero("#111827", [newText("t")])]);
    expect(lightTextFix(document, "t", { tokens: unread })?.op).toMatchObject({
      patch: { styles: { base: { base: { color: "#ffffff" } } } },
    });
  });

  it("offers nothing where the container's colors change at another screen width", () => {
    // Dark at the base width, light on narrow screens: light text written at
    // the base would land on the light background there.
    const narrowLight = {
      id: "hero",
      type: "core/section",
      version: 1,
      props: {},
      styles: {
        base: {
          base: { backgroundColor: "#111827" },
          mobile: { backgroundColor: "#ffffff" },
        },
      },
      slots: { children: [newText("t")] },
    } as unknown as BlockNode;
    expect(
      lightTextFix(page([narrowLight]), "t", { tokens: SITE })
    ).toBeUndefined();
    // A text color of its own at another width would beat the write there.
    const ownNarrow = {
      ...newText("t"),
      styles: { base: { mobile: { color: "#1f2937" } } },
    } as unknown as BlockNode;
    expect(
      lightTextFix(page([hero("#111827", [ownNarrow])]), "t", { tokens: SITE })
    ).toBeUndefined();
  });

  it("offers nothing where other text in the container changes its colors at another screen width", () => {
    // Failing at the base width, so exempt there; light on narrow screens,
    // where the section-wide light text would not read.
    const box = {
      id: "box",
      type: "core/box",
      version: 1,
      props: {},
      styles: {
        base: {
          base: { backgroundColor: "#1f2937" },
          mobile: { backgroundColor: "#ffffff" },
        },
      },
      slots: { children: [node("c", "core/text", { text: "Inner" })] },
    } as unknown as BlockNode;
    const document = page([hero("#111827", [newText("t"), box])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing where other text in the container can't be judged, under a class the site styles", () => {
    const styled = {
      ...node("pale", "core/box", {}, undefined, [
        node("c", "core/text", { text: "Card words" }),
      ]),
      cssClasses: "pale-card",
    } as BlockNode;
    const document = page([hero("#111827", [newText("t"), styled])]);
    expect(lightTextFix(document, "t", { tokens: SITE })).toBeUndefined();
  });

  it("offers nothing where a container's colors change on hover or press", () => {
    const hovered = {
      id: "hero",
      type: "core/section",
      version: 1,
      props: {},
      styles: {
        base: { base: { backgroundColor: "#111827" } },
        hover: { base: { backgroundColor: "#ffffff" } },
      },
      slots: { children: [newText("t")] },
    } as unknown as BlockNode;
    expect(
      lightTextFix(page([hovered]), "t", { tokens: SITE })
    ).toBeUndefined();
  });

  it("offers nothing where the site's colors can't be read", () => {
    // With no variables, no candidate can be measured, so none is offered.
    const document = page([hero("#111827", [newText("t")])]);
    expect(lightTextFix(document, "t", {})).toBeUndefined();
  });
});

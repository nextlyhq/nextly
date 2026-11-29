// @vitest-environment jsdom

/**
 * Which elements the canvas draws a placeholder in, and with which words.
 *
 * The core blocks are drawn by the real renderer, with the editor's addresses
 * as the canvas asks for them and without as a published page is, and each
 * rule's selector is asked of the drawn elements. jsdom paints no generated
 * content, so what is checked is where each rule lands and what it would
 * say; a browser test reads the words drawn.
 *
 * @module text-placeholders.test
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  type AnyBlockDefinition,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { PageRenderer, type BlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import { BUILDER_CHROME_CLASS, CANVAS_ROOT_CLASS } from "../shell-state";

import {
  announcePlaceholder,
  placeholderWordsAt,
  textPlaceholderRules,
} from "./text-placeholders";

afterEach(cleanup);

const CORE: BlockResolver = {
  get: type => coreBlocks.find(definition => definition.name === type),
};

/** Each rule, as the selectors it is written for and the words it draws. */
function rulesOf(sheet: string): { selectors: string[]; words: string }[] {
  return [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(
    ([, selectors, body]) => ({
      selectors: (selectors ?? "")
        .split(",\n")
        .map(selector => selector.trim().replace(/::(before|after)$/, "")),
      // As written: the core blocks' words hold nothing a CSS string escapes.
      words: /content: "([^"]*)";/.exec(body ?? "")?.[1] ?? "",
    })
  );
}

/** The words every rule matching `element` would draw in or after it. */
function wordsDrawnOn(sheet: string, element: Element): string[] {
  return rulesOf(sheet)
    .filter(rule => rule.selectors.some(selector => element.matches(selector)))
    .map(rule => rule.words);
}

/** The page drawn inside a builder's canvas, addressed or not. */
async function drawn(
  nodes: BlockNode[],
  addressed: boolean
): Promise<HTMLElement> {
  const view = render(
    <div className={BUILDER_CHROME_CLASS}>
      <div className={CANVAS_ROOT_CLASS}>
        <PageRenderer
          document={{ formatVersion: 1, kind: "page", nodes } as never}
          blocks={CORE}
          nodeAttribute={addressed}
        />
      </div>
    </div>
  );
  await waitFor(() =>
    expect(view.container.querySelector(".nx-pb-page")).not.toBeNull()
  );
  return view.container;
}

const EMPTY_TEXT = {
  root: { type: "root", children: [{ type: "paragraph", children: [] }] },
};

const NEW_BLOCKS: BlockNode[] = [
  { id: "t", type: "core/text", version: 2, props: { text: EMPTY_TEXT } },
  {
    id: "h",
    type: "core/heading",
    version: 1,
    props: { text: "", level: "h2" },
  },
  {
    id: "l",
    type: "core/list",
    version: 1,
    props: { kind: "unordered", items: [""] },
  },
  { id: "q", type: "core/quote", version: 2, props: { text: "" } },
];

describe("the canvas's placeholder rules", () => {
  it("draw each new block's words in its empty text, and the Quote's citation under it", async () => {
    const page = await drawn(NEW_BLOCKS, true);
    const sheet = textPlaceholderRules(coreBlocks, NEW_BLOCKS, CORE);
    const at = (selector: string) => {
      const element = page.querySelector(selector);
      if (element === null) throw new Error(`nothing drawn at ${selector}`);
      return wordsDrawnOn(sheet, element);
    };

    expect(at('[data-nx-node="t"]')).toEqual(["Type text…"]);
    expect(at('[data-nx-node="h"]')).toEqual(["Type a heading…"]);
    expect(at('[data-nx-node="l"] li')).toEqual(["List item"]);
    // The quotation's words in it, and who said it after the block.
    expect(at('[data-nx-node="q"] p')).toEqual(["Type a quote…"]);
    expect(at('[data-nx-node="q"]')).toEqual(["Who said it"]);
  });

  it("draw nothing once there are words", async () => {
    const written: BlockNode[] = [
      {
        id: "h",
        type: "core/heading",
        version: 1,
        props: { text: "Our story" },
      },
      { id: "l", type: "core/list", version: 1, props: { items: ["One", ""] } },
      {
        id: "q",
        type: "core/quote",
        version: 2,
        props: { text: "Less is more.", attribution: "Mies" },
      },
    ];
    const page = await drawn(written, true);
    const sheet = textPlaceholderRules(coreBlocks, written, CORE);
    const items = [...page.querySelectorAll('[data-nx-node="l"] li')];

    expect(
      wordsDrawnOn(sheet, page.querySelector('[data-nx-node="h"]')!)
    ).toEqual([]);
    // Only the empty item shows the words.
    expect(items.map(item => wordsDrawnOn(sheet, item))).toEqual([
      [],
      ["List item"],
    ]);
    expect(
      [
        ...page.querySelectorAll('[data-nx-node="q"], [data-nx-node="q"] *'),
      ].flatMap(element => wordsDrawnOn(sheet, element))
    ).toEqual([]);
  });

  it("never reach a page drawn without the editor's addresses, as a published page is", async () => {
    const page = await drawn(NEW_BLOCKS, false);
    const sheet = textPlaceholderRules(coreBlocks, NEW_BLOCKS, CORE);

    expect(
      [...page.querySelectorAll("*")].flatMap(element =>
        wordsDrawnOn(sheet, element)
      )
    ).toEqual([]);
  });

  it("write a block's words as a string that cannot end the rule or its style element", () => {
    const hostile = {
      name: "acme/note",
      version: 1,
      description: "A note.",
      example: { props: {} },
      props: {
        text: {
          type: "text",
          inline: true,
          placeholder: 'Say "hi" </style>\\',
        },
      },
      render: () => null,
    } as unknown as AnyBlockDefinition;
    const sheet = textPlaceholderRules([hostile], [], CORE);

    expect(sheet).not.toContain("</style>");
    expect(rulesOf(sheet)).toHaveLength(1);
    expect(sheet).toContain('content: "Say \\22 hi\\22  \\3c /style>\\5c ";');
  });
});

describe("a placeholder's words for a screen reader", () => {
  it("are found for a value, an item of a list included", () => {
    expect(placeholderWordsAt(NEW_BLOCKS, "l", "items.0", CORE)).toBe(
      "List item"
    );
    expect(placeholderWordsAt(NEW_BLOCKS, "t", "text", CORE)).toBe(
      "Type text…"
    );
    expect(placeholderWordsAt(NEW_BLOCKS, "l", "kind", CORE)).toBeUndefined();
    expect(
      placeholderWordsAt(NEW_BLOCKS, "gone", "text", CORE)
    ).toBeUndefined();
  });

  it("are given to an element being edited, and taken away after", () => {
    const element = document.createElement("p");
    announcePlaceholder(element, "Type text…");
    expect(element.getAttribute("aria-placeholder")).toBe("Type text…");
    announcePlaceholder(element, undefined);
    expect(element.hasAttribute("aria-placeholder")).toBe(false);
  });
});

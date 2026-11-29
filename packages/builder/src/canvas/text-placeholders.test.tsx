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
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  createStandaloneContext,
  PageRenderer,
  type BlockResolver,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import { BUILDER_CHROME_CLASS, CANVAS_ROOT_CLASS } from "../shell-state";

import {
  type DrawnDocument,
  addressedDocuments,
  announcePlaceholder,
  markEditedEmpty,
  placeholderWordsAt,
  textPlaceholderRules,
} from "./text-placeholders";

afterEach(cleanup);

const CORE: BlockResolver = {
  get: type => coreBlocks.find(definition => definition.name === type),
};

interface Rule {
  /** Each selector, without its pseudo-element, and which one it draws. */
  selectors: { element: string; pseudo: string }[];
  /** The words it draws; empty for `content: none`. */
  words: string;
}

/** Each rule, as the selectors it is written for and the words it draws. */
function rulesOf(sheet: string): Rule[] {
  return [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(
    ([, selectors, body]) => ({
      selectors: (selectors ?? "").split(",\n").map(selector => {
        const [, element = "", pseudo = ""] =
          /^(.*?)::(before|after)$/.exec(selector.trim()) ?? [];
        return { element, pseudo };
      }),
      // As written: the core blocks' words hold nothing a CSS string escapes.
      words: /content: "([^"]*)";/.exec(body ?? "")?.[1] ?? "",
    })
  );
}

/**
 * Whether an element matches a selector. jsdom's engine refuses some
 * selectors a browser takes (`:has()`), which then match nothing here.
 */
function matches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}

/**
 * How specific one of these selectors is, as far as they differ: each
 * attribute and class counts one. They are otherwise built alike.
 */
function weight(selector: string): number {
  return (selector.match(/[[.]/g) ?? []).length;
}

/**
 * The words drawn before and after `element`, as the cascade leaves them:
 * the most specific matching rule for each pseudo-element wins, and among
 * equals the last.
 */
function wordsDrawnOn(sheet: string, element: Element): string[] {
  const won = new Map<string, { words: string; weight: number }>();
  for (const rule of rulesOf(sheet)) {
    for (const { element: selector, pseudo } of rule.selectors) {
      if (!matches(element, selector)) continue;
      const held = won.get(pseudo);
      if (held === undefined || weight(selector) >= held.weight) {
        won.set(pseudo, { words: rule.words, weight: weight(selector) });
      }
    }
  }
  return [won.get("before")?.words, won.get("after")?.words].filter(
    (words): words is string => words !== undefined && words !== ""
  );
}

/**
 * The context a host draws its canvas with: an author is looking, so a block
 * with no words is still drawn, as a published page would not draw it.
 */
const CANVAS_CONTEXT = createStandaloneContext({ diagnostics: true });

/** The page drawn inside a builder's canvas, addressed or not. */
async function drawn(
  nodes: BlockNode[],
  addressed: boolean,
  definitions?: ReadonlyMap<string, BlockDocument>
): Promise<HTMLElement> {
  const view = render(
    <div className={BUILDER_CHROME_CLASS}>
      <div className={CANVAS_ROOT_CLASS}>
        <PageRenderer
          document={{ formatVersion: 1, kind: "page", nodes } as never}
          blocks={CORE}
          context={CANVAS_CONTEXT}
          nodeAttribute={addressed}
          {...(definitions === undefined ? {} : { definitions })}
        />
      </div>
    </div>
  );
  await waitFor(() =>
    expect(view.container.querySelector(".nx-pb-page")).not.toBeNull()
  );
  return view.container;
}

/** A page holding `nodes`, as the canvas draws it. */
function pageOf(nodes: BlockNode[]): DrawnDocument[] {
  return [
    { document: { formatVersion: 1, kind: "page", nodes } as BlockDocument },
  ];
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
    const sheet = textPlaceholderRules(coreBlocks, pageOf(NEW_BLOCKS), CORE);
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
    const sheet = textPlaceholderRules(coreBlocks, pageOf(written), CORE);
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
    const sheet = textPlaceholderRules(coreBlocks, pageOf(NEW_BLOCKS), CORE);

    expect(
      [...page.querySelectorAll("*")].flatMap(element =>
        wordsDrawnOn(sheet, element)
      )
    ).toEqual([]);
  });

  it("keep the words in a Text a rich-text editor holds open with nothing typed", () => {
    // What the editor leaves in an empty Text while the caret is in it: one
    // paragraph holding its line break, so the Text is never `:empty`.
    const scope = document.createElement("div");
    scope.className = BUILDER_CHROME_CLASS;
    scope.innerHTML = `<div class="${CANVAS_ROOT_CLASS}"><p class="nx-bt-core--text" data-nx-node="t" data-nx-prop="text" contenteditable="true"></p></div>`;
    const text = scope.querySelector("p");
    text?.append(document.createElement("p"));
    text?.firstElementChild?.append(document.createElement("br"));
    document.body.append(scope);
    const sheet = textPlaceholderRules(coreBlocks, pageOf([]), CORE);

    expect(wordsDrawnOn(sheet, text!)).toEqual(["Type text…"]);
    // The control: once a letter is typed, the editor draws it in a span of
    // its own where the line break was, and the words go.
    const typed = document.createElement("span");
    typed.textContent = "B";
    text?.firstElementChild?.replaceChildren(typed);
    expect(wordsDrawnOn(sheet, text!)).toEqual([]);
    scope.remove();
  });

  it("give a block nested in another its own words, never the container's", () => {
    // A contributed container whose own value has the same name as the
    // Heading's inside it, `text`.
    const box = {
      name: "acme/box",
      version: 1,
      description: "A box.",
      example: { props: {} },
      props: {
        text: { type: "text", inline: true, placeholder: "Box words" },
      },
      render: () => null,
    } as unknown as AnyBlockDefinition;
    const scope = document.createElement("div");
    scope.className = BUILDER_CHROME_CLASS;
    scope.innerHTML = `<div class="${CANVAS_ROOT_CLASS}"><div class="nx-bt-acme--box" data-nx-node="b"><span data-nx-prop="text"></span><h2 class="nx-bt-core--heading" data-nx-node="h" data-nx-prop="text"></h2></div></div>`;
    document.body.append(scope);
    const sheet = textPlaceholderRules([...coreBlocks, box], pageOf([]), CORE);

    expect(wordsDrawnOn(sheet, scope.querySelector("span")!)).toEqual([
      "Box words",
    ]);
    expect(wordsDrawnOn(sheet, scope.querySelector("h2")!)).toEqual([
      "Type a heading…",
    ]);
    scope.remove();
  });

  it("draw none in a block whose value a field fills", async () => {
    const bound: BlockNode[] = [
      {
        id: "h",
        type: "core/heading",
        version: 1,
        props: { text: "" },
        bindings: { text: { $bind: "title" } },
      },
      { id: "h2", type: "core/heading", version: 1, props: { text: "" } },
    ];
    const page = await drawn(bound, true);
    const sheet = textPlaceholderRules(coreBlocks, pageOf(bound), CORE);

    expect(
      wordsDrawnOn(sheet, page.querySelector('[data-nx-node="h"]')!)
    ).toEqual([]);
    // The control: the same Heading, unbound, shows its words.
    expect(
      wordsDrawnOn(sheet, page.querySelector('[data-nx-node="h2"]')!)
    ).toEqual(["Type a heading…"]);
  });

  it("judge a placed component's blocks as the canvas draws them", async () => {
    // A component holding a Heading bound to a field and an empty Quote,
    // placed on the page: its blocks are drawn under ids of their own.
    const card: BlockDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "card-heading",
          type: "core/heading",
          version: 1,
          props: { text: "" },
          bindings: { text: { $bind: "title" } },
        },
        {
          id: "card-quote",
          type: "core/quote",
          version: 2,
          props: { text: "" },
        },
      ],
    };
    const definitions = new Map([["card", card]]);
    const placed: BlockNode[] = [
      {
        id: "placed",
        type: "nextly/component-instance",
        version: 1,
        props: { componentId: "card" },
      },
    ];
    const page = await drawn(placed, true, definitions);
    const sheet = textPlaceholderRules(
      coreBlocks,
      [
        {
          document: { formatVersion: 1, kind: "page", nodes: placed },
          components: definitions,
        },
      ],
      CORE
    );
    const heading = page.querySelector(".nx-bt-core--heading");
    const quote = page.querySelector(".nx-bt-core--quote");
    if (heading === null || quote === null) throw new Error("not drawn");

    // The field fills the Heading, so it shows none of the words.
    expect(wordsDrawnOn(sheet, heading)).toEqual([]);
    // The Quote's citation, a value it does not draw in place, shows its own.
    expect(wordsDrawnOn(sheet, quote)).toEqual(["Who said it"]);
  });

  it("keep the words in a plain-text value its editor marks as emptied", () => {
    // A Heading typed into and emptied: the browser keeps a `<br>`.
    const scope = document.createElement("div");
    scope.className = BUILDER_CHROME_CLASS;
    scope.innerHTML = `<div class="${CANVAS_ROOT_CLASS}"><h2 class="nx-bt-core--heading" data-nx-node="h" data-nx-prop="text" contenteditable="plaintext-only"><br></h2></div>`;
    document.body.append(scope);
    const heading = scope.querySelector("h2");
    if (heading === null) throw new Error("not drawn");
    const sheet = textPlaceholderRules(coreBlocks, pageOf([]), CORE);

    // The control: unmarked, the `<br>` alone draws no words.
    expect(wordsDrawnOn(sheet, heading)).toEqual([]);
    markEditedEmpty(heading, true);
    expect(wordsDrawnOn(sheet, heading)).toEqual(["Type a heading…"]);
    markEditedEmpty(heading, false);
    expect(heading.hasAttribute("data-nx-edited-empty")).toBe(false);
    scope.remove();
  });

  it("judge a header edited in place from its own document, whatever order the rules land in", async () => {
    // The region's bound Heading, drawn from the region's document.
    const header: BlockNode[] = [
      {
        id: "region-heading",
        type: "core/heading",
        version: 1,
        props: { text: "" },
        bindings: { text: { $bind: "title" } },
      },
      {
        id: "region-quote",
        type: "core/quote",
        version: 2,
        props: { text: "" },
      },
    ];
    const region = await drawn(header, true);
    // Its own rules first, then every block type's: a later, equally
    // specific rule would put the words back.
    const sheet =
      textPlaceholderRules([], [...pageOf([]), ...pageOf(header)], CORE) +
      "\n" +
      textPlaceholderRules(coreBlocks, [], CORE);
    const heading = region.querySelector('[data-nx-node="region-heading"]');
    const quote = region.querySelector('[data-nx-node="region-quote"]');
    if (heading === null || quote === null) throw new Error("not drawn");

    expect(wordsDrawnOn(sheet, heading)).toEqual([]);
    expect(wordsDrawnOn(sheet, quote)).toEqual(["Who said it"]);
  });

  it("judge only the document drawn with addresses: an edited region, never the page under it", async () => {
    // The page and the header share an id, as two documents may: the page's
    // Heading is bound, the header's is not.
    const shared = (bound: boolean): BlockNode[] => [
      {
        id: "same",
        type: "core/heading",
        version: 1,
        props: { text: "" },
        ...(bound ? { bindings: { text: { $bind: "title" } } } : {}),
      },
    ];
    const page = pageOf(shared(true))[0]!;
    const header = pageOf(shared(false))[0]!;
    const region = await drawn(shared(false), true);
    const heading = region.querySelector('[data-nx-node="same"]');
    if (heading === null) throw new Error("not drawn");
    const sheet = textPlaceholderRules(
      coreBlocks,
      addressedDocuments(page, header),
      CORE
    );

    expect(addressedDocuments(page, header)).toEqual([header]);
    expect(addressedDocuments(page, undefined)).toEqual([page]);
    // The page's binding says nothing of the header's Heading.
    expect(wordsDrawnOn(sheet, heading)).toEqual(["Type a heading…"]);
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
    const sheet = textPlaceholderRules([hostile], pageOf([]), CORE);

    expect(sheet).not.toContain("</style>");
    // Its two rules: empty, and empty while edited.
    expect(rulesOf(sheet)).toHaveLength(2);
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

/**
 * "Turn into" between Text, Rich text and Heading: every pair, planned through
 * the engine's "Turn into" with the blocks' own definitions, so what is tested
 * is what the editor applies.
 *
 * Each pair pins what the words become and what is said to be lost; the last
 * group pins what a turned block keeps whatever its type, and that the turn is
 * one undo step.
 */
import {
  type AnyBlockDefinition,
  applyOp,
  DOCUMENT_FORMAT_VERSION,
  planTurnInto,
  TEXT_FORMAT,
  toOneParagraph,
  turnIntoTargets,
  type BlockDocument,
  type BlockNode,
  type RichTextNode,
  type RichTextValue,
  type TurnIntoPlan,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { heading } from "./heading";
import { paragraph } from "./paragraph";
import { richText } from "./rich-text";
import {
  HEADING_BLOCK,
  RICH_TEXT_BLOCK,
  TEXT_BLOCK,
  TURN_INTO_WORDS,
} from "./text-conversions";

const DEFINITIONS = new Map<string, AnyBlockDefinition>(
  [paragraph, richText, heading].map(each => [
    each.name,
    each as unknown as AnyBlockDefinition,
  ])
);
const lookup = (name: string) => DEFINITIONS.get(name);

const words = (text: string, format = 0): RichTextNode => ({
  type: "text",
  text,
  format,
});
const link = (url: string, children: RichTextNode[]): RichTextNode => ({
  type: "link",
  url,
  children,
});
const root = (...children: RichTextNode[]): RichTextValue => ({
  root: { type: "root", children },
});
const para = (...children: RichTextNode[]): RichTextNode => ({
  type: "paragraph",
  children,
});

/** "Read the bold news here.", with "bold" bold and "here" a link. */
const MARKED = root(
  para(
    words("Read the "),
    words("bold", TEXT_FORMAT.BOLD),
    words(" news "),
    link("https://example.com", [words("here")]),
    words(".")
  )
);

function block(type: string, props: Record<string, unknown>): BlockNode {
  const version = DEFINITIONS.get(type)?.version ?? 1;
  return { id: "b1", type, version, props };
}

function page(node: BlockNode): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [node],
  };
}

function turn(node: BlockNode, to: string): TurnIntoPlan {
  const plan = planTurnInto(page(node), node.id, to, lookup);
  if ("refused" in plan) throw new Error(`refused: ${plan.refused}`);
  return plan;
}

function refusal(node: BlockNode, to: string): string | undefined {
  const plan = planTurnInto(page(node), node.id, to, lookup);
  return "refused" in plan ? plan.refused : undefined;
}

describe("what each block offers", () => {
  it("Text offers Rich text and Heading; Rich text offers Text and Heading; Heading offers Text and Rich text", () => {
    expect(turnIntoTargets(TEXT_BLOCK, lookup)).toEqual([
      RICH_TEXT_BLOCK,
      HEADING_BLOCK,
    ]);
    expect(turnIntoTargets(RICH_TEXT_BLOCK, lookup)).toEqual([
      TEXT_BLOCK,
      HEADING_BLOCK,
    ]);
    expect(turnIntoTargets(HEADING_BLOCK, lookup)).toEqual([
      TEXT_BLOCK,
      RICH_TEXT_BLOCK,
    ]);
  });
});

describe("Text → Rich text", () => {
  it("keeps the words, bold and the link, and says nothing is lost", () => {
    const plan = turn(block(TEXT_BLOCK, { text: MARKED }), RICH_TEXT_BLOCK);
    expect(plan.op.node.type).toBe(RICH_TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({ content: MARKED });
    expect(plan.dropped).toBeUndefined();
  });

  it("reads a Text stored as a plain string as its paragraph", () => {
    const plan = turn(block(TEXT_BLOCK, { text: "One\nTwo" }), RICH_TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({
      content: root(para(words("One"), { type: "linebreak" }, words("Two"))),
    });
  });
});

describe("Text → Heading", () => {
  it("keeps the words, bold and the link, and says nothing is lost", () => {
    // A heading holds what a Text holds: one paragraph of words with bold,
    // italic, links and line breaks.
    const plan = turn(block(TEXT_BLOCK, { text: MARKED }), HEADING_BLOCK);
    expect(plan.op.node.props).toEqual({ text: MARKED, level: "h2" });
    expect(plan.dropped).toBeUndefined();
  });

  it("says nothing is lost for plain words, and keeps a line break as the heading's", () => {
    const plan = turn(block(TEXT_BLOCK, { text: "One\nTwo" }), HEADING_BLOCK);
    expect(plan.op.node.props).toEqual({
      text: root(para(words("One"), { type: "linebreak" }, words("Two"))),
      level: "h2",
    });
    expect(plan.dropped).toBeUndefined();
  });
});

describe("Rich text → Heading", () => {
  it("keeps one paragraph's words, bold and the link, and says nothing is lost", () => {
    const plan = turn(
      block(RICH_TEXT_BLOCK, { content: MARKED }),
      HEADING_BLOCK
    );
    expect(plan.op.node.props).toEqual({ text: MARKED, level: "h2" });
    expect(plan.dropped).toBeUndefined();
  });

  it("keeps one heading's words and its level", () => {
    const content = root({
      type: "heading",
      tag: "h3",
      children: [words("Our team")],
    });
    const plan = turn(block(RICH_TEXT_BLOCK, { content }), HEADING_BLOCK);
    expect(plan.op.node.props).toEqual({
      text: root(para(words("Our team"))),
      level: "h3",
    });
    expect(plan.dropped).toBeUndefined();
  });

  it("keeps italic, and says what a heading cannot hold is removed", () => {
    const soft = root(para(words("Soft", TEXT_FORMAT.ITALIC)));
    const kept = turn(block(RICH_TEXT_BLOCK, { content: soft }), HEADING_BLOCK);
    expect(kept.op.node.props).toEqual({ text: soft, level: "h2" });
    expect(kept.dropped).toBeUndefined();

    const underlined = root(para(words("Line", TEXT_FORMAT.UNDERLINE)));
    const plan = turn(
      block(RICH_TEXT_BLOCK, { content: underlined }),
      HEADING_BLOCK
    );
    expect(plan.op.node.props).toEqual({
      text: root(para(words("Line"))),
      level: "h2",
    });
    expect(plan.dropped).toBe(TURN_INTO_WORDS.onlyLightMarks);
  });

  it("is not offered for a paragraph holding a button, and says why", () => {
    const content = root(
      para(words("Join "), {
        type: "button-link",
        text: "Sign up",
        url: "https://example.com/join",
      })
    );
    expect(refusal(block(RICH_TEXT_BLOCK, { content }), HEADING_BLOCK)).toBe(
      "It holds a button or something else a Heading can't hold."
    );
    expect(refusal(block(RICH_TEXT_BLOCK, { content }), TEXT_BLOCK)).toBe(
      "It holds a button or something else a Text can't hold."
    );
  });

  it("is not offered for two paragraphs, and says why", () => {
    const content = root(para(words("One")), para(words("Two")));
    expect(refusal(block(RICH_TEXT_BLOCK, { content }), HEADING_BLOCK)).toBe(
      "Only a Rich text with one paragraph or one heading can become a Heading."
    );
  });
});

describe("Rich text → Text", () => {
  it("keeps one paragraph with its bold and its link", () => {
    const plan = turn(block(RICH_TEXT_BLOCK, { content: MARKED }), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({ text: MARKED });
    expect(plan.dropped).toBeUndefined();
  });

  it("turns one heading into a paragraph of its words", () => {
    const content = root({
      type: "heading",
      tag: "h2",
      children: [words("Our "), words("team", TEXT_FORMAT.ITALIC)],
    });
    const plan = turn(block(RICH_TEXT_BLOCK, { content }), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({
      text: root(para(words("Our "), words("team", TEXT_FORMAT.ITALIC))),
    });
    expect(plan.dropped).toBeUndefined();
  });

  it("says what a Text cannot hold is removed: only bold, italic, links and colors are kept", () => {
    const content = root(para(words("Under", TEXT_FORMAT.UNDERLINE)));
    const plan = turn(block(RICH_TEXT_BLOCK, { content }), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({ text: root(para(words("Under"))) });
    expect(plan.dropped).toBe("Only bold, italic, links and colors are kept");
  });

  it("is not offered for two paragraphs or a list, and says why", () => {
    const two = root(para(words("One")), para(words("Two")));
    const list = root({
      type: "list",
      listType: "bullet",
      children: [{ type: "listitem", children: [words("Item")] }],
    });
    for (const content of [two, list]) {
      expect(refusal(block(RICH_TEXT_BLOCK, { content }), TEXT_BLOCK)).toBe(
        "Only a Rich text with one paragraph or one heading can become Text."
      );
    }
  });

  it("is offered again once only one paragraph is left", () => {
    const content = root(para(words("One")));
    expect(
      refusal(block(RICH_TEXT_BLOCK, { content }), TEXT_BLOCK)
    ).toBeUndefined();
    expect(
      refusal(block(RICH_TEXT_BLOCK, { content }), HEADING_BLOCK)
    ).toBeUndefined();
  });
});

describe("Heading → Text and Rich text", () => {
  const HEADING_PROPS = { text: "Our team", level: "h3" };

  it("Text keeps the words", () => {
    const plan = turn(block(HEADING_BLOCK, HEADING_PROPS), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({ text: root(para(words("Our team"))) });
    expect(plan.dropped).toBeUndefined();
  });

  it("Rich text keeps the words as a heading of the same level", () => {
    const plan = turn(block(HEADING_BLOCK, HEADING_PROPS), RICH_TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({
      content: root({
        type: "heading",
        tag: "h3",
        children: [words("Our team")],
      }),
    });
  });

  it("keeps a link to an address around the words", () => {
    const props = {
      ...HEADING_PROPS,
      href: "https://example.com/team",
      target: "_blank",
    };
    const plan = turn(block(HEADING_BLOCK, props), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({
      text: root(
        para({
          type: "link",
          url: "https://example.com/team",
          target: "_blank",
          children: [words("Our team")],
        })
      ),
    });
    expect(plan.dropped).toBeUndefined();
  });

  it("keeps the link's relationship words, however they are spaced or cased", () => {
    const props = {
      ...HEADING_PROPS,
      href: "https://example.com/team",
      rel: " Nofollow   sponsored ",
    };
    const plan = turn(block(HEADING_BLOCK, props), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({
      text: root(
        para({
          type: "link",
          url: "https://example.com/team",
          rel: "nofollow sponsored",
          children: [words("Our team")],
        })
      ),
    });
    expect(plan.dropped).toBeUndefined();
  });

  it("says when a relationship a Text cannot hold is removed", () => {
    const props = {
      ...HEADING_PROPS,
      href: "https://example.com/team",
      rel: "x-partner",
    };
    const plan = turn(block(HEADING_BLOCK, props), RICH_TEXT_BLOCK);
    expect(JSON.stringify(plan.op.node.props)).not.toContain("x-partner");
    expect(plan.dropped).toBe("The link's relationship is removed");
  });

  it("removes the link when the words come from a field, and says so", () => {
    // A bound field fills the whole of the new block's words, so a link put
    // around the stored words would never be drawn.
    const bound: BlockNode = {
      ...block(HEADING_BLOCK, {
        ...HEADING_PROPS,
        href: "https://example.com/team",
      }),
      bindings: { text: { $bind: "title" } },
    };
    const plan = turn(bound, TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({ text: root(para(words("Our team"))) });
    expect(plan.op.node.bindings).toEqual({ text: { $bind: "title" } });
    expect(plan.dropped).toBe("The link is removed");
  });

  it("keeps the heading's bold, italic and word links", () => {
    const plan = turn(
      block(HEADING_BLOCK, { text: MARKED, level: "h3" }),
      TEXT_BLOCK
    );
    expect(plan.op.node.props).toEqual({ text: MARKED });
    expect(plan.dropped).toBeUndefined();

    const passage = turn(
      block(HEADING_BLOCK, { text: MARKED, level: "h3" }),
      RICH_TEXT_BLOCK
    );
    expect(passage.op.node.props).toEqual({
      content: root({
        type: "heading",
        tag: "h3",
        children: MARKED.root.children[0]?.children ?? [],
      }),
    });
  });

  it("puts the heading's own link around its words, a word's link kept as its words", () => {
    // As the heading draws it: one link, holding all its words.
    const plan = turn(
      block(HEADING_BLOCK, {
        text: MARKED,
        href: "https://example.com/team",
      }),
      TEXT_BLOCK
    );
    expect(plan.op.node.props).toEqual({
      text: root(
        para({
          type: "link",
          url: "https://example.com/team",
          children: [
            words("Read the "),
            words("bold", TEXT_FORMAT.BOLD),
            words(" news here."),
          ],
        })
      ),
    });
  });

  it("removes a link to an entry, which a Text cannot hold, and says so", () => {
    const props = {
      ...HEADING_PROPS,
      entryCollection: "people",
      entryId: "p1",
    };
    for (const to of [TEXT_BLOCK, RICH_TEXT_BLOCK]) {
      const plan = turn(block(HEADING_BLOCK, props), to);
      expect(JSON.stringify(plan.op.node.props)).not.toContain('"link"');
      expect(plan.dropped).toBe("The link is removed");
    }
  });
});

describe("what a turned block keeps", () => {
  /** A Text with every setting "Turn into" carries over. */
  const DRESSED: BlockNode = {
    id: "t1",
    type: TEXT_BLOCK,
    version: 2,
    props: { text: MARKED },
    name: "Intro",
    styles: { base: { desktop: { color: "#c00", fontSize: "1.25rem" } } },
    classes: ["look-text-lead", "shared-brand"],
    visibility: {
      devices: { mobile: false },
      conditions: [[{ field: "status", op: "eq", value: "vip" }]],
    },
  };

  it("keeps the id, name, styles, block style, shared styles, visibility and conditions", () => {
    for (const to of [RICH_TEXT_BLOCK, HEADING_BLOCK]) {
      const { op } = turn(DRESSED, to);
      expect(op.node).toMatchObject({
        id: "t1",
        type: to,
        name: "Intro",
        styles: DRESSED.styles,
        classes: DRESSED.classes,
        visibility: DRESSED.visibility,
      });
    }
  });

  it("keeps a binding to words where the new block shows words, and removes it where it cannot", () => {
    const bound: BlockNode = {
      ...DRESSED,
      bindings: { text: { $bind: "title" } },
    };
    const toHeading = turn(bound, HEADING_BLOCK);
    expect(toHeading.op.node.bindings).toEqual({ text: { $bind: "title" } });
    expect(toHeading.unbound).toEqual([]);

    const toRichText = turn(bound, RICH_TEXT_BLOCK);
    expect(toRichText.op.node.bindings).toBeUndefined();
    expect(toRichText.unbound).toEqual(["text"]);

    const back = turn({ ...toHeading.op.node, version: 1 }, TEXT_BLOCK);
    expect(back.op.node.bindings).toEqual({ text: { $bind: "title" } });
  });

  it("is one undo step that gives the Text back exactly", () => {
    const before = page(DRESSED);
    const { op } = turn(DRESSED, RICH_TEXT_BLOCK);
    const applied = applyOp(before, op);
    expect(applied.document.nodes[0]?.type).toBe(RICH_TEXT_BLOCK);
    expect(applyOp(applied.document, applied.inverse).document).toEqual(before);
  });

  it("turns a Text into Rich text and back with nothing lost", () => {
    const there = turn(DRESSED, RICH_TEXT_BLOCK).op.node;
    const back = turn(there, TEXT_BLOCK);
    expect(back.op.node).toEqual(DRESSED);
    expect(back.dropped).toBeUndefined();
  });
});

describe("a heading's line breaks, turned", () => {
  const BROKEN = "YOUR WORKING\nPARTNER.";

  it("Heading → Text keeps each break as the Text's own line break", () => {
    const plan = turn(block(HEADING_BLOCK, { text: BROKEN }), TEXT_BLOCK);
    expect(plan.op.node.props).toEqual({ text: toOneParagraph(BROKEN).value });
  });

  it("keeps the breaks inside a link to an address", () => {
    const plan = turn(
      block(HEADING_BLOCK, { text: BROKEN, href: "https://example.com" }),
      TEXT_BLOCK
    );
    const kept = plan.op.node.props.text as RichTextValue;
    const linked = kept.root.children[0]?.children?.[0];
    expect(linked?.type).toBe("link");
    expect(linked?.children?.map(node => node.type)).toEqual([
      "text",
      "linebreak",
      "text",
    ]);
  });

  it("keeps every line of a heading of very many lines inside its link, as Text and as Rich text", () => {
    // More lines than one restriction reads nodes: the words go into the
    // link once restricted, and no second walk may cut the last ones.
    const props = {
      text: `${"x\n".repeat(25_001)}END`,
      href: "https://example.com",
      level: "h2",
    };
    const text = turn(block(HEADING_BLOCK, props), TEXT_BLOCK);
    const rich = turn(block(HEADING_BLOCK, props), RICH_TEXT_BLOCK);
    const kept = [
      (text.op.node.props.text as RichTextValue).root.children[0],
      (rich.op.node.props.content as RichTextValue).root.children[0],
    ];
    for (const holder of kept) {
      const linked = holder?.children?.[0];
      expect(linked?.type).toBe("link");
      expect(linked?.children).toHaveLength(50_003);
      expect(linked?.children?.at(-1)).toEqual(words("END"));
    }
    expect(text.dropped).toBeUndefined();
    expect(rich.dropped).toBeUndefined();
  });

  it("keeps every word of a word link wider than a call takes arguments, inside the heading's link", () => {
    // Its words are taken out of the word link one by one: never handed to
    // a call as arguments, which a list this long would overflow.
    const many = Array.from({ length: 200_000 }, (_, index) =>
      words(index % 2 === 0 ? "x" : "y", index % 2)
    );
    const props = {
      text: root(para(link("https://example.com/word", many))),
      href: "https://example.com",
      level: "h2",
    };
    const plan = turn(block(HEADING_BLOCK, props), TEXT_BLOCK);
    const linked = (plan.op.node.props.text as RichTextValue).root.children[0]
      ?.children?.[0];
    expect(linked?.type).toBe("link");
    expect(linked?.url).toBe("https://example.com");
    expect(linked?.children?.length).toBeGreaterThan(0);
  });

  it("says what the one restriction left out of a heading's words, as Text and as Rich text", () => {
    // More runs than the restriction reads: the last word is not kept, and a
    // turn that stores the shorter words says so rather than losing them in
    // silence.
    const many = Array.from({ length: 50_000 }, (_, index) =>
      words("x", index % 2 === 0 ? 1 : 2)
    );
    const props = { text: root(para(...many, words("END"))), level: "h2" };
    // The fixture reaches the budget: the restriction itself leaves words out.
    expect(toOneParagraph(props.text).dropped).toBe(true);
    const text = turn(block(HEADING_BLOCK, props), TEXT_BLOCK);
    const rich = turn(block(HEADING_BLOCK, props), RICH_TEXT_BLOCK);
    expect(text.dropped).toBe(TURN_INTO_WORDS.onlyLightMarks);
    expect(rich.dropped).toBe(TURN_INTO_WORDS.onlyLightMarks);
  });

  it("says both the words left out and the link removed, for a heading that links to an entry", () => {
    const many = Array.from({ length: 50_000 }, (_, index) =>
      words("x", index % 2 === 0 ? 1 : 2)
    );
    const props = {
      text: root(para(...many, words("END"))),
      level: "h2",
      entryCollection: "people",
      entryId: "p1",
    };
    const plan = turn(block(HEADING_BLOCK, props), TEXT_BLOCK);
    expect(plan.dropped).toBe(
      `${TURN_INTO_WORDS.onlyLightMarks}. ${TURN_INTO_WORDS.linkRemoved}`
    );
  });

  it("Heading → Text → Heading gives the same words, breaks and all", () => {
    const text = turn(block(HEADING_BLOCK, { text: BROKEN }), TEXT_BLOCK);
    const back = turn(
      block(TEXT_BLOCK, text.op.node.props as Record<string, unknown>),
      HEADING_BLOCK
    );
    expect(back.op.node.props).toMatchObject({
      text: toOneParagraph(BROKEN).value,
    });
  });

  it("Rich text → Heading keeps its one paragraph's breaks", () => {
    const plan = turn(
      block(RICH_TEXT_BLOCK, {
        content: root(
          para(words("YOUR WORKING"), { type: "linebreak" }, words("PARTNER."))
        ),
      }),
      HEADING_BLOCK
    );
    expect(plan.op.node.props).toMatchObject({
      text: toOneParagraph(BROKEN).value,
    });
  });

  it("Rich text → Heading turns words nested deeper than a call stack runs", () => {
    // A chain of links as deep as a stored document's size allows: read
    // without recursing, so turning it never overflows the stack.
    let node: RichTextNode = words("deep");
    for (let depth = 0; depth < 100_000; depth += 1) {
      node = { type: "link", url: "https://example.com", children: [node] };
    }
    expect(() =>
      turn(block(RICH_TEXT_BLOCK, { content: root(para(node)) }), HEADING_BLOCK)
    ).not.toThrow();
  });

  it("Rich text → Heading keeps a tab between words as a space", () => {
    const plan = turn(
      block(RICH_TEXT_BLOCK, {
        content: root(para(words("YOUR"), { type: "tab" }, words("WORKING"))),
      }),
      HEADING_BLOCK
    );
    expect(plan.op.node.props).toMatchObject({
      text: root(para(words("YOUR WORKING"))),
    });
  });
});

/**
 * What a selection shares, and what changing it costs.
 *
 * The op layer is tested in `ops.test.ts` and the single-node style write in
 * `style-values.test.ts`; nothing here re-asserts that a write writes. What is
 * only true HERE is what happens across MORE THAN ONE node: that a disagreement
 * is reported as its own answer rather than as an absence, that each block's op
 * is built from its own before-state, and that a group applies as one action or
 * not at all.
 *
 * @module batch-style.test
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_LIMITS,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";

import {
  batchStyleClearOps,
  batchStylePasteOps,
  batchStyleWriteOps,
  batchStyleWritesOps,
  sharedValueAt,
} from "./batch-style";
import { applyOp, applyOps } from "../ops";
import type { StyleAddress } from "./style-values";

const AT: StyleAddress = {
  state: "base",
  breakpoint: "base",
  property: "fontSize",
  path: [],
};

/** The composite address the structural-comparison tests read. */
const PAD: StyleAddress = { ...AT, property: "padding" };

/** A node holding one value at {@link PAD}. */
function padNode(id: string, padding: unknown): BlockNode {
  return {
    id,
    type: "acme/box",
    version: 1,
    props: {},
    styles: { base: { base: { padding } } },
  } as unknown as BlockNode;
}

/** A node holding one value at {@link AT}, or nothing when none is given. */
function node(id: string, fontSize?: unknown): BlockNode {
  return {
    id,
    type: "acme/box",
    version: 1,
    props: {},
    ...(fontSize === undefined
      ? {}
      : { styles: { base: { base: { fontSize } } } }),
  } as unknown as BlockNode;
}

function doc(...nodes: BlockNode[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes } as unknown as BlockDocument;
}

describe("what a selection shares at one address", () => {
  it("reports the value when every block holds it", () => {
    expect(sharedValueAt([node("a", "8px"), node("b", "8px")], AT)).toEqual({
      kind: "same",
      value: "8px",
    });
  });

  it("reports MIXED when they differ", () => {
    expect(sharedValueAt([node("a", "8px"), node("b", "12px")], AT)).toEqual({
      kind: "mixed",
    });
  });

  it("treats set-and-unset as a disagreement, not as unset", () => {
    /*
     * The case a naive "read the first one" would get wrong in the expensive
     * direction: it would show an empty control, and typing into an empty
     * control reads as "nothing here yet" when in fact it is about to overwrite
     * a value on half the selection.
     */
    expect(sharedValueAt([node("a", "8px"), node("b")], AT)).toEqual({
      kind: "mixed",
    });
    expect(sharedValueAt([node("a"), node("b", "8px")], AT)).toEqual({
      kind: "mixed",
    });
  });

  it("reports unset when NO block holds anything", () => {
    // The control on the pair above: agreeing on nothing is agreement.
    expect(sharedValueAt([node("a"), node("b")], AT)).toEqual({
      kind: "same",
      value: undefined,
    });
  });

  it("compares a composite structurally, and by what the compiler emits", () => {
    /*
     * Two questions in one fixture, and the second one changed deliberately.
     *
     * STRUCTURAL: two blocks holding equal trees hold equal values however
     * separately those trees were built. Reference equality would report every
     * selection as mixed the moment the values came from different nodes, which
     * is always.
     *
     * KEY ORDER: not a disagreement, because `partDeclarations` sorts a
     * composite's keys before emitting it and says so beside the sort — "two
     * documents differing only in the order their keys were written compile to
     * the same bytes". Two blocks like these render identically, so a surface
     * calling them Mixed would describe an overwrite that changes nothing.
     *
     * The WRITE path reads the same predicate, which is what makes this safe to
     * answer: committing the shared value onto a differently ordered node
     * produces no op at all, rather than rewriting the document and costing an
     * undo entry for bytes that do not change.
     */
    const at = { ...AT, property: "padding" };
    const composite = (id: string, styles: Record<string, string>) =>
      ({
        id,
        type: "acme/box",
        version: 1,
        props: {},
        styles: { base: { base: { padding: styles } } },
      }) as unknown as BlockNode;

    // Same tree, same order: structural, so equal despite being separate objects.
    expect(
      sharedValueAt(
        [
          composite("a", { blockStart: "1px", inlineStart: "2px" }),
          composite("b", { blockStart: "1px", inlineStart: "2px" }),
        ],
        at
      )
    ).toEqual({
      kind: "same",
      value: { blockStart: "1px", inlineStart: "2px" },
    });

    // Same tree, other order: still an agreement, because the style compiler
    // sorts a composite's keys and both compile to the same bytes. The writer
    // uses this same predicate, so committing the shared value emits no op
    // rather than rewriting every differently ordered node.
    expect(
      sharedValueAt(
        [
          composite("a", { blockStart: "1px", inlineStart: "2px" }),
          composite("b", { inlineStart: "2px", blockStart: "1px" }),
        ],
        at
      )
    ).toEqual({
      kind: "same",
      value: { blockStart: "1px", inlineStart: "2px" },
    });
  });

  it("says nothing is mixed in an EMPTY selection", () => {
    // Nothing disagrees when there is nothing to disagree, and "Mixed" over no
    // blocks would describe a conflict that cannot exist.
    expect(sharedValueAt([], AT)).toEqual({ kind: "same", value: undefined });
  });
});

describe("the ops that change a whole selection", () => {
  it("builds one op per block that needs one", () => {
    const { ops, refused } = batchStyleWriteOps(
      [node("a", "8px"), node("b", "12px")],
      AT,
      "16px"
    );
    expect(ops).toHaveLength(2);
    expect(refused).toBeUndefined();
  });

  it("skips a block that already holds the value", () => {
    /*
     * Not a refusal and not an op. Setting a value half the selection already
     * had is the ordinary case, and an op per block regardless would put an
     * entry in the history that undoes to no visible effect on those blocks.
     */
    const { ops, refused } = batchStyleWriteOps(
      [node("a", "16px"), node("b", "12px")],
      AT,
      "16px"
    );
    expect(ops).toHaveLength(1);
    expect(refused).toBeUndefined();
  });

  it("builds each op from its OWN block's before-state", () => {
    /*
     * The defect this exists to prevent, and it is only visible through UNDO.
     * An op built once from the primary and repeated would carry the primary's
     * before-state into every inverse, so undoing the batch would restore the
     * primary's old value onto blocks that never held it.
     *
     * Driven through the real op layer in both directions rather than asserted
     * on the ops' shape: what matters is the document that comes back.
     */
    const withColour = {
      id: "a",
      type: "acme/box",
      version: 1,
      props: {},
      styles: { base: { base: { fontSize: "8px", color: "red" } } },
    } as unknown as BlockNode;
    const before = doc(withColour, node("b", "12px"));
    const { ops } = batchStyleWriteOps(before.nodes, AT, "16px");

    let working = before;
    for (const op of ops) working = applyOp(working, op).document;
    expect(sizesOf(working)).toEqual(["16px", "16px"]);

    /*
     * The separating property. Both blocks get the font size either way, so
     * asserting that alone passes on an op built from the wrong block. What
     * only the correct build produces is `b` WITHOUT the colour `a` happened to
     * be carrying — a style op patches the whole envelope, so the primary's
     * unrelated declarations travel with it.
     */
    expect(colourOf(working, "a")).toBe("red");
    expect(colourOf(working, "b")).toBeUndefined();
  });

  it("writes different values at sibling paths as ONE op per block, so one undo takes both back", () => {
    /*
     * Two parts of one value set together (the top and the bottom of a
     * padding, each its own size). Built as two single writes from one
     * before-state, the second op's whole envelope would drop the first's
     * value: one op per block, carrying both, is what keeps them and costs
     * one history entry.
     */
    const before = doc(padNode("a", { inlineStart: "4px" }));
    const { ops, refused } = batchStyleWritesOps(before.nodes, [
      { address: { ...PAD, path: ["blockStart"] }, value: "8px" },
      { address: { ...PAD, path: ["blockEnd"] }, value: "16px" },
    ]);
    expect(refused).toBeUndefined();
    expect(ops).toHaveLength(1);
    const applied = applyOps(before, ops, DEFAULT_LIMITS);
    const padding = (
      applied.document.nodes[0]?.styles as {
        base: { base: { padding: Record<string, string> } };
      }
    ).base.base.padding;
    expect(padding).toEqual({
      inlineStart: "4px",
      blockStart: "8px",
      blockEnd: "16px",
    });
    // Its one inverse is the one undo step, and it restores both at once.
    expect(applied.inverses).toHaveLength(1);
    const [inverse] = applied.inverses;
    if (inverse === undefined) throw new Error("no inverse");
    const undone = applyOp(applied.document, inverse, DEFAULT_LIMITS).document;
    expect(undone.nodes[0]?.styles).toEqual(before.nodes[0]?.styles);
  });

  it("clears across the selection, skipping blocks with nothing to clear", () => {
    const { ops, refused } = batchStyleClearOps(
      [node("a", "8px"), node("b")],
      AT
    );
    expect(ops).toHaveLength(1);
    expect(refused).toBeUndefined();

    const applied = applyOp(doc(node("a", "8px"), node("b")), ops[0] as never);
    expect(sizesOf(applied.document)).toEqual([undefined, undefined]);
  });

  it("reports MIXED when an inherited `toJSON` would decide the comparison", () => {
    /*
     * `JSON.stringify` invokes `toJSON` before a replacer sees the object, so a
     * value carrying one through its prototype chose its own comparison text.
     * Measured on the serialising version: two paddings differing at
     * `blockStart` came back `same`, because the inherited `toJSON` returned a
     * constant for both — the surface would have shown one block's value while
     * the other held a different one, and the next edit would have overwritten
     * it silently.
     *
     * The comparison walks OWN data properties now, so the prototype is never
     * consulted and the real difference is seen.
     */
    const proto = {
      toJSON() {
        return { identical: true };
      },
    };
    const a = Object.assign(Object.create(proto), { blockStart: "1px" });
    const b = Object.assign(Object.create(proto), { blockStart: "2px" });

    // Population first: these differ, and differ at a property the walk reads.
    expect(a.blockStart).not.toBe(b.blockStart);
    expect(sharedValueAt([padNode("a", a), padNode("b", b)], PAD)).toEqual({
      kind: "mixed",
    });
  });

  it("answers instead of hanging on two distinct cyclic values", () => {
    /*
     * `sameStoredValue` is iterative and budgeted, so a cycle costs the budget
     * and then answers "different" — the safe direction, since a pair reported
     * different becomes "Mixed" rather than a silent agreement.
     *
     * DISTINCT objects on purpose: two references to one object are settled by
     * identity before any bound is reached, so a fixture sharing one proves
     * nothing about either.
     */
    const left: Record<string, unknown> = { blockStart: "1px" };
    left.self = left;
    const right: Record<string, unknown> = { blockStart: "1px" };
    right.self = right;

    expect(
      sharedValueAt([padNode("a", left), padNode("b", right)], PAD)
    ).toEqual({ kind: "mixed" });
  });
  it("does not confuse a number with the string that prints the same", () => {
    // Types are part of the comparison: `1` and `"1"` are different values and
    // a text-only shape would merge them.
    expect(
      sharedValueAt(
        [padNode("a", { blockStart: 1 }), padNode("b", { blockStart: "1" })],
        PAD
      )
    ).toEqual({ kind: "mixed" });
  });

  it("does not let a string leaf forge a record boundary", () => {
    /*
     * The encoding is compared as TEXT, so every variable-length part has to
     * say where it ends or its content can impersonate the punctuation between
     * parts. Measured on the unprefixed version: a one-key record whose value
     * contained the separator produced the same text as a two-key record, and
     * `sharedValueAt` answered `same` for values that plainly disagree.
     *
     * Length-prefixing pins the extent of every leaf and key, so no content can
     * end one early.
     */
    // Built to respect the SORT: `blockEnd` precedes `blockStart`, so the forged
    // text has to continue from `blockEnd`. A fixture ignoring that produces no
    // collision even on the broken encoding, and passes while proving nothing.
    const forging = { blockEnd: 'y,"blockStart":sx' };
    const genuine = { blockEnd: "y", blockStart: "x" };

    // Population before the property: these are different shapes — one key
    // against two — which is exactly what the collision hid.
    expect(Object.keys(forging)).toHaveLength(1);
    expect(Object.keys(genuine)).toHaveLength(2);

    expect(
      sharedValueAt([padNode("a", forging), padNode("b", genuine)], PAD)
    ).toEqual({ kind: "mixed" });
  });

  it("still sees two separately built equal trees as the SAME", () => {
    /*
     * The control on all four above. A comparison that answered `mixed` for
     * everything would pass every one of them, and would make the surface
     * useless: it exists to tell an author when a selection agrees.
     */
    expect(
      sharedValueAt(
        [
          padNode("a", { blockStart: "1px", blockEnd: "2px" }),
          // A separate object holding the same tree in the same order.
          padNode("b", { blockStart: "1px", blockEnd: "2px" }),
        ],
        PAD
      )
    ).toEqual({ kind: "same", value: { blockStart: "1px", blockEnd: "2px" } });
  });

  it("returns the ops in SELECTION order", () => {
    /*
     * The contract the interface states, pinned because there is a standing
     * reason to want a different one: writing the shrinking blocks first would
     * keep a batch at the byte cap from depending on the order its blocks were
     * selected in.
     *
     * Selection order holds anyway, because knowing which block shrinks means
     * measuring what each one currently holds — and `measureBytes` invokes a
     * value's own `toJSON`, on nodes no guard has accepted yet. An ordering is
     * an optimisation of the peak, never a gate, so running author code to
     * obtain one is the wrong trade.
     */
    const first = padNode("first", { blockStart: "1px" });
    const second = padNode("second", { blockStart: "1px" });

    const { ops } = batchStyleWriteOps([first, second], PAD, {
      blockStart: "2px",
    } as never);

    expect(ops.map(op => (op as { id: string }).id)).toEqual([
      "first",
      "second",
    ]);
  });

  it("asks the SITE about a token once for the whole selection", () => {
    /*
     * `kindOf` is the site's own lookup and may be expensive — a table read, a
     * network-backed resolve. The value layer memoizes it for the span of ONE
     * validation, so a batch used to ask once per node: measured at ten nodes,
     * ten calls, for a token whose kind cannot vary by block.
     *
     * Sound to answer once because the question is not about the node:
     * `kindOf` is handed a token NAME and nothing else.
     */
    let calls = 0;
    const nodes = Array.from({ length: 10 }, (_, i) => node(`n${i}`));

    const { refused, ops } = batchStyleWriteOps(
      nodes,
      AT,
      {
        $token: "space.large",
      } as never,
      {
        tokens: {
          kindOf: () => {
            calls += 1;
            return "dimension";
          },
        },
      }
    );

    // Population before the property: all ten were really written, so this is
    // one lookup serving ten writes rather than one write happening.
    expect(refused).toBeUndefined();
    expect(ops).toHaveLength(10);
    expect(calls).toBe(1);
  });

  it("carries a warning the value layer reported about an ACCEPTED value", () => {
    /*
     * A warning is the validator explaining something about a value it took —
     * here a token reference the supplied table does not define, which renders
     * as nothing. `style-values` carries these for the reason its own comment
     * gives: a surface that dropped them presents an accepted-with-reservations
     * value as an unremarkable one. A batch that swallowed them would be the
     * same edit explaining less about itself the more blocks it touched.
     */
    const { ops, refused, warnings } = batchStyleWriteOps(
      [node("a"), node("b")],
      AT,
      { $token: "space.nosuch" } as never,
      { tokens: { kindOf: () => undefined } }
    );

    // Population before the property: the write was ACCEPTED, so this is a
    // warning about a value that is being stored rather than a refusal wearing
    // a different name.
    expect(refused).toBeUndefined();
    expect(ops).toHaveLength(2);
    expect(warnings.length).toBeGreaterThan(0);

    /*
     * Reported ONCE for a selection of two, not once per block. Every node is
     * asked about the same value under the same policy, so repeating it is
     * noise — and the count is what would silently grow with the selection if
     * the deduplication were dropped.
     */
    expect(warnings).toHaveLength(1);
  });

  it("keeps two findings that differ only in WHERE they are", () => {
    /*
     * The deduplication above is keyed on every field an issue carries, and
     * this is why the key cannot be narrowed to `code`. A composite value can
     * warn twice with the identical code and message about different
     * sub-values — `unknown-token` at `/padding/blockStart` and at
     * `/padding/blockEnd` — and merging those tells an author about one of the
     * two tokens that will render as nothing.
     *
     * Measured rather than reasoned: keying on `code` alone leaves ONE warning
     * here, and this assertion is what fails when it does.
     */
    const { refused, warnings } = batchStyleWriteOps(
      [node("a"), node("b")],
      { ...AT, property: "padding" },
      {
        blockStart: { $token: "space.a" },
        blockEnd: { $token: "space.b" },
      } as never,
      { tokens: { kindOf: () => undefined } }
    );

    expect(refused).toBeUndefined();
    // Both survive the selection AND the deduplication: two sub-values, two
    // findings, however many blocks were asked.
    expect(warnings).toHaveLength(2);
    expect(warnings.map(w => w.path).sort()).toEqual([
      "/padding/blockEnd",
      "/padding/blockStart",
    ]);
    // The population that makes the assertion above about the KEY rather than
    // about the codes: they are identical, so only the path separates them.
    expect(new Set(warnings.map(w => w.code)).size).toBe(1);
  });

  it("reports no warning for a token the site DOES define", () => {
    /*
     * The control that makes the assertion above evidence. Without it, a batch
     * layer that fabricated a warning for every write — or one whose fixture
     * warns for some unrelated reason — passes exactly the same way.
     */
    const { refused, warnings } = batchStyleWriteOps(
      [node("a"), node("b")],
      AT,
      { $token: "space.large" } as never,
      { tokens: { kindOf: () => "dimension" } }
    );

    expect(refused).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("refuses the WHOLE selection, naming no block, when the value cannot be used", () => {
    /*
     * All-or-nothing, and the name of this test used to say the opposite.
     *
     * It described the shape the module was first designed with — the refusing
     * block NAMED while the rest still moved — which is a partial batch, and
     * the implementation deliberately does not do it. The assertions below
     * always matched the real contract; only the explanation was left behind,
     * and a maintainer following it would have reintroduced partial writes
     * against a suite that kept passing.
     *
     * Why all-or-nothing is right here: every node is asked the SAME question,
     * because `styleWriteOp` refuses on the VALUE and the POLICY rather than on
     * anything about the receiving block. So a second answer would repeat the
     * first, and writing the blocks that agreed while the rest did not would
     * leave a selection half-styled from one gesture — with one undo entry that
     * only takes back the half that landed.
     */
    /*
     * `padding` is a composite — four sides — so a bare string is refused by the
     * value layer for every block. Chosen because it refuses DETERMINISTICALLY:
     * a fixture that only sometimes produces a refusal makes the assertions
     * below conditional, and a conditional assertion is satisfied by the
     * refusal never happening.
     */
    const at = { ...AT, property: "padding" };
    const { ops, refused } = batchStyleWriteOps(
      [node("a"), node("b")],
      at,
      "8px"
    );
    expect(refused).toContain("plain object");
    expect(ops).toEqual([]);
  });

  it("refuses the whole selection rather than styling half of it", () => {
    /*
     * A refusal is a property of the VALUE, not of any block: every node is
     * asked the same question with the same policy. Measured — a node carrying
     * an unrelated invalid stored value is still accepted — so there is no
     * fixture in which one block refuses and another does not, and writing the
     * agreeing half would leave a selection half-styled from one gesture.
     */
    const at = { ...AT, property: "padding" };
    const { ops, refused } = batchStyleWriteOps(
      [node("a"), node("b", "12px")],
      at,
      "8px"
    );
    expect(refused).toContain("plain object");
    expect(ops).toEqual([]);
  });

  it("accepts the same property when the value fits it", () => {
    // The control on the pair above: `padding` is not the problem, the string
    // was — so the refusal is about the value rather than about the property.
    const at = { ...AT, property: "padding" };
    const { ops, refused } = batchStyleWriteOps([node("a")], at, {
      blockStart: "8px",
    } as never);
    expect(refused).toBeUndefined();
    expect(ops).toHaveLength(1);
  });
});

/** Text styles, a shared style and two block styles, as the site holds them. */
const eyebrow: NamedClass = {
  id: "t-eyebrow",
  slug: "eyebrow",
  label: "Eyebrow",
  orderIndex: 4,
  role: "text",
  styles: { base: { base: { fontSize: "12px" } } } as NodeStyles,
};
const display: NamedClass = {
  id: "t-display",
  slug: "display",
  label: "Display",
  orderIndex: 3,
  role: "text",
  styles: { base: { base: { fontSize: "64px" } } } as NodeStyles,
};
const card: NamedClass = {
  id: "c-card",
  slug: "card",
  orderIndex: 0,
  styles: { base: { base: { color: "blue" } } } as NodeStyles,
};
const bigHeading: NamedClass = {
  id: "look:acme/heading:big",
  slug: "heading-big",
  orderIndex: 1,
  blockType: "acme/heading",
  styles: { base: { base: { fontSize: "40px" } } } as NodeStyles,
};
const smallHeading: NamedClass = {
  id: "look:acme/heading:small",
  slug: "heading-small",
  orderIndex: 2,
  blockType: "acme/heading",
  styles: { base: { base: { fontSize: "18px" } } } as NodeStyles,
};
const LIBRARY = [eyebrow, display, card, bigHeading, smallHeading];

/** A heading takes text and colour; an image takes neither. */
const DEFINITIONS: Record<string, AnyBlockDefinition> = {
  "acme/heading": {
    name: "acme/heading",
    label: "Heading",
    supports: { typography: true, color: true, spacing: true },
  } as unknown as AnyBlockDefinition,
  "acme/image": {
    name: "acme/image",
    label: "Image",
    supports: { spacing: true, border: true },
  } as unknown as AnyBlockDefinition,
};
const definitions = (type: string): AnyBlockDefinition | undefined =>
  DEFINITIONS[type] ??
  (type === "acme/button"
    ? ({
        name: "acme/button",
        label: "Button",
        supports: { color: true },
        mayBeDisabled: true,
      } as unknown as AnyBlockDefinition)
    : undefined);

/** A block of one type with its own values, classes and words. */
function styled(
  id: string,
  type: string,
  styles: NodeStyles | undefined,
  classes?: string[]
): BlockNode {
  return {
    id,
    type,
    version: 1,
    props: { text: `words of ${id}` },
    ...(styles === undefined ? {} : { styles }),
    ...(classes === undefined ? {} : { classes }),
  } as unknown as BlockNode;
}

/** A source heading's look: colours and sizes on two devices and on hover. */
const SOURCE_STYLES = {
  base: {
    base: { color: "red", fontSize: "32px", padding: "8px" },
    mobile: { fontSize: "20px" },
  },
  hover: { base: { color: "darkred" } },
} as unknown as NodeStyles;

describe("pasting one block's style onto many", () => {
  it("gives every target the source's values on every device and state, and its styles, as one group", () => {
    const before = doc(
      styled("a", "acme/heading", {
        base: { base: { color: "green", letterSpacing: "1px" } },
      } as unknown as NodeStyles),
      styled("b", "acme/heading", undefined, [smallHeading.id, display.id])
    );
    const { ops, skipped } = batchStylePasteOps(
      before.nodes,
      {
        styles: SOURCE_STYLES,
        classes: [bigHeading.id, eyebrow.id, card.id],
      },
      { library: LIBRARY, definitions }
    );
    expect(skipped).toEqual([]);
    expect(ops).toHaveLength(2);
    const applied = applyOps(before, ops, DEFAULT_LIMITS);
    for (const each of applied.document.nodes) {
      // The target's own values are replaced, not merged into.
      expect(each.styles).toEqual(SOURCE_STYLES);
      expect(each.classes).toEqual([bigHeading.id, eyebrow.id, card.id]);
    }
    // Content is never copied.
    expect(applied.document.nodes.map(each => each.props)).toEqual([
      { text: "words of a" },
      { text: "words of b" },
    ]);
    // One undo step puts both back.
    let undone = applied.document;
    for (const inverse of [...applied.inverses].reverse()) {
      undone = applyOp(undone, inverse, DEFAULT_LIMITS).document;
    }
    expect(undone.nodes).toEqual(before.nodes);
  });

  it("puts the source's text style Eyebrow in place of the target's Display", () => {
    const before = doc(
      styled("t", "acme/heading", undefined, [card.id, display.id])
    );
    const { ops } = batchStylePasteOps(
      before.nodes,
      { styles: undefined, classes: [eyebrow.id] },
      { library: LIBRARY, definitions }
    );
    const after = applyOps(before, ops, DEFAULT_LIMITS).document;
    expect(after.nodes[0]?.classes).toEqual([eyebrow.id]);
  });

  it("clears the target's text style when the source wears none", () => {
    const before = doc(
      styled(
        "t",
        "acme/heading",
        { base: { base: { color: "green" } } } as unknown as NodeStyles,
        [display.id]
      )
    );
    const { ops } = batchStylePasteOps(
      before.nodes,
      { styles: undefined, classes: [] },
      { library: LIBRARY, definitions }
    );
    const after = applyOps(before, ops, DEFAULT_LIMITS).document;
    expect(after.nodes[0]).not.toHaveProperty("classes");
    expect(after.nodes[0]).not.toHaveProperty("styles");
  });

  it("writes only the blocks: every op updates a target's own styles and classes", () => {
    const targets = [
      styled("a", "acme/heading", undefined, [display.id]),
      styled("b", "acme/image", undefined),
    ];
    const { ops } = batchStylePasteOps(
      targets,
      { styles: SOURCE_STYLES, classes: [card.id, eyebrow.id] },
      { library: LIBRARY, definitions }
    );
    expect(ops.length).toBeGreaterThan(0);
    for (const op of ops) {
      expect(op.kind).toBe("update");
      if (op.kind !== "update") continue;
      expect(["a", "b"]).toContain(op.id);
      expect(
        Object.keys(op.patch).every(
          key => key === "styles" || key === "classes"
        )
      ).toBe(true);
    }
  });

  it("skips what a target does not support, and counts each setting skipped", () => {
    const before = doc(
      styled("i", "acme/image", {
        base: { base: { borderRadius: "4px" } },
      } as unknown as NodeStyles)
    );
    const { ops, skipped } = batchStylePasteOps(
      before.nodes,
      // Colour, size on two devices and hover colour: four settings an
      // image has no place for; the padding it keeps. A heading's block
      // style and a text style don't apply to it either.
      {
        styles: SOURCE_STYLES,
        classes: [bigHeading.id, eyebrow.id, card.id],
      },
      { library: LIBRARY, definitions }
    );
    expect(skipped).toEqual([{ nodeId: "i", type: "acme/image", count: 6 }]);
    const after = applyOps(before, ops, DEFAULT_LIMITS).document;
    expect(after.nodes[0]?.styles).toEqual({
      base: { base: { padding: "8px" } },
    });
    // The shared style is worn by any block.
    expect(after.nodes[0]?.classes).toEqual([card.id]);
  });

  it("asks for nothing when a target already looks like the source", () => {
    const { ops, skipped } = batchStylePasteOps(
      [styled("a", "acme/heading", SOURCE_STYLES, [card.id])],
      { styles: SOURCE_STYLES, classes: [card.id] },
      { library: LIBRARY, definitions }
    );
    expect(ops).toEqual([]);
    expect(skipped).toEqual([]);
  });
});

/** The font size each node holds, in document order. */
function sizesOf(document: BlockDocument): (string | undefined)[] {
  return document.nodes.map(each => {
    const styles = each.styles as
      | { base?: { base?: { fontSize?: string } } }
      | undefined;
    return styles?.base?.base?.fontSize;
  });
}

/** The colour one node holds, for telling one block's op from another's. */
function colourOf(document: BlockDocument, id: string): string | undefined {
  const found = document.nodes.find(each => each.id === id);
  const styles = found?.styles as
    | { base?: { base?: { color?: string } } }
    | undefined;
  return styles?.base?.base?.color;
}

describe("pasting a Button's Disabled look", () => {
  const BUTTON_STYLES = {
    base: { base: { color: "white" } },
    disabled: { base: { color: "gray" } },
  } as unknown as NodeStyles;

  it("keeps Disabled on a Button, and leaves it out, counted, on a block that can't be disabled", () => {
    const before = doc(
      styled("btn", "acme/button", undefined),
      styled("head", "acme/heading", undefined)
    );
    const { ops, skipped } = batchStylePasteOps(
      before.nodes,
      { styles: BUTTON_STYLES, classes: [] },
      { library: LIBRARY, definitions }
    );
    const after = applyOps(before, ops, DEFAULT_LIMITS).document;
    expect(after.nodes[0]?.styles).toEqual(BUTTON_STYLES);
    expect(after.nodes[1]?.styles).toEqual({
      base: { base: { color: "white" } },
    });
    // Said as a setting that didn't apply, as an unsupported property is.
    expect(skipped).toEqual([
      { nodeId: "head", type: "acme/heading", count: 1 },
    ]);
  });
});

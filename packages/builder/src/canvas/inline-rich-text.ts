/**
 * Which of a block's passages an author may edit on the canvas, and the op a
 * finished edit produces.
 *
 * The rich half of {@link module:inline-text}, and pure for the same reason:
 * whether a value is editable in place, and whether a finished edit changed
 * anything, are derivations — and a component test cannot separate a correct
 * answer from a plausible wrong one, because both render a caret.
 *
 * **The block decides, not this module.** A prop is offered here only when its
 * schema declares itself rich AND inline, which is the same pair the renderer
 * reads when it marks the element holding the value. Both halves must agree or
 * the value is simply not editable in place, which is the safe direction.
 *
 * @module inline-rich-text
 */

import {
  findNode,
  getBlock,
  isOneParagraphProp,
  isRichTextValue,
  takesLineBreaks,
  toOneParagraph,
  type BlockDocument,
  type BlockNode,
  type PropSchema,
  type RichTextValue,
} from "@nextlyhq/blocks-engine";

import { propPatch } from "../inspector/inspector";
import type { BuilderOp } from "../op-vocabulary";

import { inlinePropKindAt } from "./inline-prop-kind";
import { inlinePropsOfKind } from "./inline-target";

/** One passage a canvas may let an author edit in place. */
export interface InlineRichTextTarget {
  readonly nodeId: string;
  readonly prop: string;
  /**
   * The passage EXACTLY as the document holds it, before any narrowing.
   *
   * Kept beside {@link InlineRichTextTarget.value} because the narrowing loses
   * the difference between two unusable values: a prop holding the string "A"
   * and one holding the string "B" both read as `undefined`, so a comparison
   * over the narrowed form reports no change between them. A passage opened on
   * one and committed after another surface stored the other would overwrite it
   * silently.
   */
  readonly stored: unknown;
  /**
   * The passage as the document holds it, or `undefined` when it holds nothing
   * usable.
   *
   * Undefined rather than an empty passage, because what an EMPTY passage looks
   * like is the editor's answer and not this module's: inventing one here would
   * be a second statement of that shape, and the two would drift.
   */
  readonly value: RichTextValue | undefined;
  /**
   * Whether the value is restricted to ONE paragraph of words with bold,
   * italic, links and line breaks (`oneParagraph`): edited with only those,
   * and written only as that.
   */
  readonly oneParagraph?: true;
  /**
   * Whether the value takes line breaks on Shift+Enter while Enter ends the
   * edit (`lineBreaks`, a heading's words), rather than Enter breaking the
   * line as it does in a Text.
   */
  readonly lineBreaks?: true;
}

function targetFor(
  node: BlockNode,
  prop: string,
  schema: PropSchema | undefined
): InlineRichTextTarget {
  const stored = (node.props as Record<string, unknown> | undefined)?.[prop];
  if (isOneParagraphProp(schema)) {
    // Read through the restriction the page is drawn by, so an older string
    // opens as its words and line breaks, and a value holding more opens as
    // what the page shows of it.
    return {
      nodeId: node.id,
      prop,
      stored,
      value: toOneParagraph(stored).value,
      oneParagraph: true,
      ...(takesLineBreaks(schema) ? { lineBreaks: true as const } : {}),
    };
  }
  return {
    nodeId: node.id,
    prop,
    stored,
    // Narrowed with the engine's own predicate rather than trusted from the
    // schema: the schema says what an editor OFFERS, and the document holds
    // whatever a migration, an import or a hand-edited row left there.
    value: isRichTextValue(stored) ? stored : undefined,
  };
}

/**
 * A finished edit of a target as it is written: restricted to one paragraph
 * for a target that is (the save half of the restriction the renderer applies
 * when it reads), and as the editor gave it otherwise.
 */
function writtenValue(
  target: Pick<InlineRichTextTarget, "oneParagraph">,
  value: unknown
): unknown {
  return target.oneParagraph === true ? toOneParagraph(value).value : value;
}

/**
 * Every passage on this node that may be edited on the canvas, in the order the
 * block declared them.
 *
 * Empty for a LOCKED block, and for a node whose type is not registered. A lock
 * is what an author set to stop the block changing, and editing is a change —
 * honoured at every entry point or it is honoured at none, which is the state
 * where an author believes a block is protected.
 *
 * @param document - the document being edited
 * @param nodeId - the node to ask about
 * @returns the editable passages, empty when there are none
 */
export function richInlineTargets(
  document: BlockDocument,
  nodeId: string
): readonly InlineRichTextTarget[] {
  const found = inlinePropsOfKind(document, nodeId, ["rich", "line"]);
  if (found === null) return [];
  return found.entries.map(([name, schema]) =>
    targetFor(found.node, name, schema)
  );
}

/**
 * One named passage, or `null` when it is not editable on the canvas.
 *
 * Derived from {@link richInlineTargets} rather than repeating its rules, so a
 * block that is locked, unregistered or has not declared the prop answers the
 * same way to both.
 *
 * @param document - the document being edited
 * @param nodeId - the node to ask about
 * @param prop - the passage's name
 * @returns the target, or `null`
 */
export function richInlineTarget(
  document: BlockDocument,
  nodeId: string,
  prop: string
): InlineRichTextTarget | null {
  return richInlineTargets(document, nodeId).find(t => t.prop === prop) ?? null;
}

/**
 * Whether a finished edit actually changed the passage.
 *
 * Both sides must come from the SAME producer — the editor's own reading of the
 * passage when it opened, against its reading when it closed. Comparing what
 * the editor produced against what the DOCUMENT stored would report a change
 * for every passage merely opened and closed, because an editor normalises what
 * it loads: it fills in the version, direction and format fields its own
 * serializer always writes, and a value that reached storage from another
 * surface, an import or an older schema will not carry them identically.
 *
 * That difference is invisible to an author and would put an entry on the undo
 * stack that appears to do nothing — which reads as the history being broken
 * rather than as an empty change.
 *
 * Compared as serialized JSON, which is sound only because of that same
 * constraint: one producer emits one key order for one state, so two readings
 * of an untouched passage are identical strings.
 *
 * @param before - what the editor read when it opened the passage
 * @param after - what it read when the edit finished
 * @returns whether anything about the passage differs
 */
export function richTextChanged(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) !== JSON.stringify(after);
}

/**
 * Whether the document's copy of this passage changed since a session opened
 * it.
 *
 * Asked separately from the write because the two `null`s a commit can produce
 * mean opposite things to an author. "Nothing to write" is an edit that changed
 * nothing, and letting go is right. "The document moved on" is an edit that
 * cannot be written — and letting go there discards words the author typed,
 * with the surface they were typing into gone before they could copy them.
 *
 * @param document - the document as it stands NOW
 * @param nodeId - the node being edited
 * @param prop - the passage being edited
 * @param opened - the RAW stored value the session was handed
 * @returns whether the stored value is no longer the one that was opened
 */
export function richTextMovedOn(
  document: BlockDocument,
  nodeId: string,
  prop: string,
  opened: unknown
): boolean {
  const target = richInlineTarget(document, nodeId, prop);
  // A passage that stopped being editable is refused by the write for its own
  // reasons; it has not "moved on" in the sense this question asks about.
  if (target === null) return false;
  return richTextChanged(opened, target.stored);
}

/**
 * The op a finished edit produces, or `null` when there is nothing to write.
 *
 * `null` for an unchanged passage, for one the editor did not return as rich
 * text at all, and for a value that stopped being editable while the edit was
 * open — a node can be deleted or locked from the layers panel, from a keyboard
 * action, or by another surface entirely, and writing then would either address
 * a node that is gone or defeat a lock applied after the caret went in.
 *
 * `null` too when the STORED passage changed while the caret was open. Another
 * surface, an undo, or an op applied from anywhere else can rewrite the same
 * prop, and this editor has been holding a copy taken before that happened —
 * writing it back would patch the older passage over the newer one and lose the
 * intervening change with nothing raised. Refusing keeps what is in the
 * document; the author's own edit is the one lost, but it is the one still on
 * their screen.
 *
 * @param document - the document as it stands NOW, not when the edit began
 * @param nodeId - the node being edited
 * @param prop - the passage being edited
 * @param next - what the editor read when the edit finished
 * @param before - what it read when the passage opened
 * @param opened - the RAW stored value the session was handed, before narrowing
 * @returns one op, or `null`
 */
export function richInlineTextOp(
  document: BlockDocument,
  nodeId: string,
  prop: string,
  next: unknown,
  before: unknown,
  opened: unknown
): BuilderOp | null {
  const target = richInlineTarget(document, nodeId, prop);
  if (target === null) return null;
  // Compared RAW against raw: both sides come from the document untouched, so a
  // difference is a real change rather than one serializer's normalisation
  // against another's — and two values that merely fail to be passages stay
  // distinguishable, which the narrowed form cannot manage.
  if (richTextChanged(opened, target.stored)) return null;
  // Refused rather than stored. A value the editor could not produce as a
  // passage is not one, and writing it would put a shape into the document that
  // every reader of the format would then have to survive.
  if (!isRichTextValue(next)) return null;
  // Both readings through the restriction, for a one-paragraph value: the
  // editor's raw state carries fields its serializer adds, and only the
  // restricted form is what is stored.
  const written = writtenValue(target, next);
  if (!richTextChanged(writtenValue(target, before), written)) return null;
  const node = findNode(document.nodes, nodeId);
  if (node === undefined) return null;
  return { kind: "update", id: nodeId, patch: propPatch(node, prop, written) };
}

/**
 * The blocks a whole passage keeps and a one-paragraph value cannot: a
 * heading, a list and a quote. A paste bringing any of them into a Text is
 * what makes the block a Rich text, so they are kept.
 */
const WHOLE_PASSAGE_BLOCKS: ReadonlySet<string> = new Set([
  "heading",
  "list",
  "quote",
]);

/**
 * Whether a passage holds a heading, a list or a quote at its top: what a
 * paste into a one-paragraph value would lose to its words.
 */
export function holdsWholePassageBlocks(value: unknown): boolean {
  return (
    isRichTextValue(value) &&
    value.root.children.some(block => WHOLE_PASSAGE_BLOCKS.has(block.type))
  );
}

/**
 * The name of the first whole passage a block type declares (a Rich text's
 * content), or `undefined` when it declares none.
 */
export function wholePassageProp(type: string): string | undefined {
  const props = getBlock(type)?.props;
  return Object.keys(props ?? {}).find(
    prop => inlinePropKindAt(props, prop) === "rich"
  );
}

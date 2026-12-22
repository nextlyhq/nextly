// Which recorded declaration a node actually shows.
//
// The trace says what the compiler wrote and in what order. This says which of those entries the
// browser is using for one node, one property, at one width — the question an inspector asks to
// label a control "from the Card class" rather than leaving an author guessing whose value they
// are looking at.
//
// Almost everything that makes this hard was settled by recording rather than re-deriving. The
// trace holds only declarations that were EMITTED, in emission order, so tier order, both
// breakpoint axes, states joining the base rules, a refused value, a refused map, a leaf refused
// inside a composite, a class that lost its name to an earlier one, and two catalog keys writing
// one CSS property are all already answered. None of them can be got wrong here because none of
// them is decided here.
//
// Two things are left, and they are the only two.
//
// SCOPE. An entry was written under a selector, and a selector reaches some elements and not
// others. A node is reached by its own rules, by the classes it applies, by its block type's
// defaults, and by the page — and, for a property that styles something INSIDE a block, by any
// ancestor's rule of the same kind, because `.ancestor a` lands on this node's links directly.
//
// SPECIFICITY. Everything is emitted at one specificity except the descendant selectors, which
// carry whatever pseudo-classes the catalog gave them: a declaration on ` a:hover` outranks one
// on ` a` however early it was written. Order decides only between equals.
//
// @module style/style-origin

import type { StyleState } from "../document";

import { SITE_TEXT_ROOT } from "./site-text";
import type { StyleTraceEntry } from "./style-trace";

/**
 * A node, and the ancestors whose rules can reach into it.
 *
 * The caller holds the document, so it names the node rather than this walking a tree it would
 * have to be handed anyway. `ancestors` is outermost first; an empty list is a root node.
 */
export interface StyleSubject {
  nodeId: string;
  /** The block type, when the node has one the site supplies defaults for. */
  blockType?: string;
  /** The ids of the classes the node applies. Order is irrelevant: the trace already carries it. */
  classIds?: readonly string[];
  /**
   * The element this node's own box renders as, when the caller knows it.
   *
   * Only the typographic baseline needs it: those rules land on `h1` itself
   * rather than on any class, so nothing else in the subject can tell whether
   * one reaches this node. Optional because the knowledge lives in a block's
   * render — a caller that cannot state it gets a baseline reported as not
   * reaching, which is the quiet answer rather than a guessed one.
   */
  tag?: string;
  /** Outermost first. Only their descendant-selector rules can reach this node. */
  ancestors?: readonly Omit<StyleSubject, "ancestors">[];
}

/** What is being asked about. */
export interface StyleQuery {
  /** The CSS property, as the trace records it — `color`, not the catalog key. */
  property: string;
  state: StyleState;
  /**
   * The breakpoints whose rules are live at the width being viewed.
   *
   * Supplied rather than derived because it is a fact about the viewer, not about the document:
   * an editor simulating a narrow viewport inside a wide window is the normal case, and a page
   * can respond to a viewport and a container at once. Everything else about breakpoints — which
   * of two live rules wins — is already in the trace's order.
   */
  breakpoints: readonly string[];
}

/**
 * What a recorded declaration weighs, as `[reach, classes, types]`.
 *
 * **`reach` comes first because specificity only settles a contest between
 * rules matching the SAME element.** Page settings compile onto the page ROOT,
 * so a block reads them by INHERITANCE — and any rule landing on the block
 * itself beats an inherited value however little it weighs. Measured in a
 * browser: `.nx-pb-page.nx-pb-page { color: A }` at `0-2-0` against
 * `.nx-pb-page :where(.nx-bt-box) { color: B }` at `0-1-0`, the box is B.
 * Ranking those two by specificity picks the page and the page is not what
 * renders.
 *
 * A page rule carrying a DESCENDANT is the exception, and it is a real one:
 * `.page a` lands on the same `a` the node's own `a` rule does, so those two do
 * compete and specificity decides between them.
 *
 * Within one reach, `classes` before `types`, because a type never outranks a
 * class however many of it there are. A block type's defaults are anchored to
 * a SINGLE page-root class with the rest of the selector inside `:where()`,
 * where a descendant and its pseudo-classes contribute nothing — so a block
 * default's `a:hover` must not count as heavier than a node's own `a`, which
 * is what counting pseudo-classes alone made it. The element baseline wraps
 * the page root too and weighs its element alone.
 *
 * Derived from what the compiler emits rather than parsed out of a selector:
 * the anchor is a property of the ORIGIN, and the two live in one package so
 * they cannot drift.
 */
function weightOf(entry: StyleTraceEntry): readonly [number, number, number] {
  const origin = entry.origin;
  switch (origin.kind) {
    // Anchored to one class, everything else inside `:where()`. A descendant
    // adds nothing, which is the whole point of the wrapper.
    // The page root's own text (Site text's Body) lands on the root, so a
    // block reads it by inheritance, on the single root class: below the
    // page's values, which are written on the doubled one. Every other
    // element's rule wraps the root too and weighs the bare element alone.
    case "element":
      return origin.tag === SITE_TEXT_ROOT ? [INHERITED, 1, 0] : [DIRECT, 0, 1];
    case "blockType":
      return [DIRECT, 1, 0];
    case "page":
      return entry.descendant === undefined
        ? [INHERITED, 2, 0]
        : [DIRECT, ...descendantWeight(entry.descendant, 2)];
    // The doubled root plus the node's or class's own class.
    case "node":
    case "class":
      return [DIRECT, ...descendantWeight(entry.descendant, 3)];
  }
}

/** A value the node reads from an ancestor, which any rule of its own beats. */
const INHERITED = 0;

/** A value from a rule landing on the node's own element. */
const DIRECT = 1;

/**
 * A tier's own classes plus whatever its descendant selector adds.
 *
 * The catalog declares exactly two descendants, `a` and `a:hover`, so this
 * counts one element and its pseudo-classes rather than parsing a selector
 * grammar. A general parser here would be a second model of CSS specificity
 * living outside the compiler that emits it.
 */
function descendantWeight(
  descendant: string | undefined,
  anchorClasses: number
): readonly [number, number] {
  if (descendant === undefined) return [anchorClasses, 0];
  const [element = ""] = descendant.split(":");
  const pseudoClasses = descendant.split(":").length - 1;
  return [anchorClasses + pseudoClasses, element.trim() === "" ? 0 : 1];
}

/**
 * Whether one recorded declaration outranks another in the cascade the compiler
 * emits.
 *
 * Exported because `styleOrigin` cannot answer every form of this question: it
 * is asked once per STATE, so comparing the winners of two states happens in the
 * caller. That comparison is the same question, and a caller re-deriving it held
 * a second idea of what makes one selector beat another — which disagreed the
 * moment the default tiers stopped weighing what every other tier weighs, and
 * disagreed exactly where the answer is hard.
 *
 * So the weighting has one owner, here, beside the compiler that produces the
 * selectors it describes. A caller ranks THROUGH this rather than beside it.
 */
export function outranksEntry(
  entry: StyleTraceEntry,
  other: StyleTraceEntry
): boolean {
  return outranks(weightOf(entry), weightOf(other));
}

/** Whether `a` outranks `b`: reach first, then classes, then types. */
function outranks(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): boolean {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left > right;
  }
  return false;
}

/**
 * Whether a class's rule lands on the node: a class it applies, a look only on
 * its own block type, and a type's ★ look on a block of the type that applies
 * none of the type's looks, as the compiler's ★ rule selects it.
 */
function classReaches(
  origin: Extract<StyleTraceEntry["origin"], { kind: "class" }>,
  subject: Pick<StyleSubject, "blockType" | "classIds">
): boolean {
  const applied = subject.classIds ?? [];
  if (origin.unlessWearing !== undefined) {
    return (
      origin.blockType === subject.blockType &&
      !origin.unlessWearing.some(id => applied.includes(id))
    );
  }
  return (
    applied.includes(origin.id) &&
    (origin.blockType === undefined || origin.blockType === subject.blockType)
  );
}

/**
 * Whether an element-tier rule lands on the node: the page root's text on
 * every node, any other on a node rendering that element, a Site text row a
 * text style replaces on one wearing none of the site's text styles, and the
 * rule written in that row's place on one wearing any of them.
 */
function elementReaches(
  origin: Extract<StyleTraceEntry["origin"], { kind: "element" }>,
  subject: Pick<StyleSubject, "tag" | "classIds">
): boolean {
  if (origin.tag === SITE_TEXT_ROOT) return true;
  if (subject.tag === undefined || origin.tag !== subject.tag) return false;
  const applied = subject.classIds ?? [];
  if (origin.ifWearing !== undefined) {
    return origin.ifWearing.some(id => applied.includes(id));
  }
  return !(origin.unlessWearing ?? []).some(id => applied.includes(id));
}

/**
 * Whether an entry's origin reaches this node directly.
 *
 * Directly means the selector lands on the node's own element: its own rules, a class it applies,
 * its block type's defaults, or the page root it sits under.
 */
function reachesNode(entry: StyleTraceEntry, subject: StyleSubject): boolean {
  const origin = entry.origin;
  switch (origin.kind) {
    case "page":
      return true;
    case "node":
      return origin.id === subject.nodeId;
    // A rule for one of the block's PARTS lands on an element the block marks
    // inside its root, never on the node's own box — so it does not compete for
    // the node's value, and reporting it would offer a control over a value the
    // browser applies somewhere else. Refused rather than matched against a part
    // the subject names, because a subject has no way to say which part it is:
    // the answer would have to be guessed, and the quiet answer is the one this
    // module already gives a caller that cannot state its tag.
    //
    // A default written for one block of the type (a Section's padding
    // preset) reaches that block alone.
    case "blockType":
      return (
        origin.part === undefined &&
        origin.type === subject.blockType &&
        (origin.node === undefined || origin.node === subject.nodeId)
      );
    case "class":
      return classReaches(origin, subject);
    // The baseline lands on the ELEMENT, so only a node rendering that element
    // is wearing it. A subject that does not state its tag gets `false`: the
    // tag lives in a block's render, and a caller that cannot say is answered
    // quietly rather than told a heading's baseline styles its paragraph.
    //
    // The page root's own text is the exception: every node sits under it.
    case "element":
      return elementReaches(origin, subject);
  }
}

/**
 * Whether an entry's origin reaches this node through an ancestor.
 *
 * Only for a rule with a descendant selector. `.ancestor a` styles the links inside everything the
 * ancestor contains, including this node, and competes with this node's own `a` rules at equal
 * specificity — so it is not inheritance, and treating it as inheritance reports the wrong colour
 * for a link inside a styled parent.
 */
function reachesThroughAncestor(
  entry: StyleTraceEntry,
  subject: StyleSubject
): boolean {
  if (entry.descendant === undefined) return false;
  return (subject.ancestors ?? []).some(ancestor =>
    reachesNode(entry, { ...ancestor, ancestors: [] })
  );
}

/**
 * The entry a node is showing for one property, or `undefined` when nothing wrote it.
 *
 * Undefined is a real answer and not a failure: a property no tier set is one the browser takes
 * from its own defaults, and a control over it is genuinely empty.
 */
export function styleOrigin(
  trace: readonly StyleTraceEntry[],
  subject: StyleSubject,
  query: StyleQuery
): StyleTraceEntry | undefined {
  const live = new Set(query.breakpoints);
  let winner: StyleTraceEntry | undefined;
  for (const entry of trace) {
    if (entry.property !== query.property) continue;
    if (entry.state !== query.state) continue;
    if (!live.has(entry.breakpoint)) continue;
    if (!reachesNode(entry, subject) && !reachesThroughAncestor(entry, subject))
      continue;
    // Later beats earlier only at EQUAL weight, which is the cascade the
    // compiler emits: a tier's own anchor, plus whatever a descendant selector
    // adds outside the weightless wrapper. Through the exported comparator, so
    // this ranking and a caller's cross-state one cannot be two rankings.
    if (winner !== undefined && outranksEntry(winner, entry)) continue;
    winner = entry;
  }
  return winner;
}

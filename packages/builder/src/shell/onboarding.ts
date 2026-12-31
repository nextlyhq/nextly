/**
 * What a first-time author has not done yet, derived from the page itself.
 *
 * Every step is DERIVED from the document rather than tracked as the author
 * works. Tracking would need a second store of "has this person inserted a
 * block", which drifts from the page the moment anything else changes it —
 * an import, a duplicate of an existing page, a colleague's edit — and then
 * congratulates someone for work they did not do, or asks them to do what is
 * already there.
 *
 * Derivation has one honest cost: a step completed and then undone goes back to
 * incomplete. That is the right reading. The checklist describes the PAGE, not
 * a person's history with it, and a page with no blocks is a page whose author
 * still needs to add one.
 *
 * ## Why these three
 *
 * They are the gestures nothing else in the editor teaches, in the order an
 * author meets them, and each is separately observable in the document. A step
 * that completed as a side effect of another would tell an author they had
 * learned something they never did.
 *
 * @module onboarding
 */

import {
  getBlock,
  oneParagraphWords,
  walkNodes,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import { richInlineTargets } from "../canvas/inline-rich-text";
import { inlineTargets } from "../canvas/inline-text";
import { startWords } from "../canvas/page-start-words";
import { insertionPropSets } from "../panels/add/inserter";

/** One thing to do, and whether the page shows it has been done. */
export interface ChecklistStep {
  readonly id: string;
  /** What to do, in the imperative. */
  readonly label: string;
  /** How to do it, naming the gesture. */
  readonly hint: string;
  readonly done: boolean;
}

/**
 * The texts a block can start with when it is placed, for one of its values:
 * what the inserter places it with, as itself or as any of its variations,
 * none of which an author has written. Its example's words count too: a block
 * whose prop now names a placeholder is placed empty, but one placed before
 * that holds the example's words, which nobody typed either.
 */
function startingTexts(node: BlockNode, prop: string): ReadonlySet<string> {
  const definition = getBlock(node.type);
  if (definition === undefined) return new Set();
  const example = definition.example?.props as
    | Record<string, unknown>
    | undefined;
  return new Set(
    [...insertionPropSets(definition), example ?? {}].flatMap(props => {
      const value = props[prop];
      // A Text starts with a one-paragraph value: its words are what it
      // started with.
      if (typeof value === "string") return [value.trim()];
      const words = oneParagraphWords(value).trim();
      return words === "" ? [] : [words];
    })
  );
}

/**
 * Whether any block on the page carries text an author typed: text that is
 * neither empty nor what the block started with, so placing a heading whose
 * default reads "Heading" does not count as writing something.
 */
function hasAuthoredText(document: BlockDocument): boolean {
  let found = false;
  walkNodes(document.nodes, node => {
    if (found) return;
    // Asked of the same rule the canvas uses to decide what may be typed into,
    // so "text an author could have written here" means one thing in both
    // places. A block with no inline values cannot satisfy this step, which is
    // correct: there was nothing to type.
    // A Text's words count as typed text as a line's do: its one-paragraph
    // value, read as the words it draws.
    const typed = [
      ...inlineTargets(document, node.id),
      ...richInlineTargets(document, node.id)
        .filter(target => target.oneParagraph === true)
        .map(target => ({
          prop: target.prop,
          value: oneParagraphWords(target.stored),
        })),
    ];
    found = typed.some(target => {
      const text = target.value.trim();
      return text !== "" && !startingTexts(node, target.prop).has(text);
    });
  });
  return found;
}

/** How many top-level blocks the page holds. */
function topLevelCount(document: BlockDocument): number {
  return document.nodes.length;
}

/**
 * The checklist for this page.
 *
 * @param document - the page being edited
 * @returns the steps, in the order an author meets them
 */
export function builderChecklist(
  document: BlockDocument
): readonly ChecklistStep[] {
  const blocks = topLevelCount(document);
  return [
    {
      id: "add-block",
      label: "Add your first block",
      // The empty page's own Add section button first, which is on the canvas
      // beside this step, then the rail, which is there on every page.
      hint: `Click ${startWords(document.kind).start}, or open Add in the left rail.`,
      done: blocks > 0,
    },
    {
      id: "write-text",
      label: "Write something",
      hint: "Double-click text on the canvas, or select a block and press Enter.",
      done: hasAuthoredText(document),
    },
    {
      id: "build-page",
      label: "Add a second block",
      hint: "A page is a stack of blocks. Drag one above another to reorder.",
      done: blocks > 1,
    },
  ];
}

/**
 * Whether every step is done.
 *
 * Derived here rather than counted by each caller, so the card and anything
 * that decides whether to render it cannot disagree about what finished means.
 */
export function checklistComplete(steps: readonly ChecklistStep[]): boolean {
  return steps.length > 0 && steps.every(step => step.done);
}

/** How many are done, for a progress reading. */
export function checklistDoneCount(steps: readonly ChecklistStep[]): number {
  return steps.filter(step => step.done).length;
}

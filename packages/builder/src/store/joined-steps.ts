/**
 * Steps joined since a mark: several writes an author makes as ONE change,
 * such as everything done in a popup that edits a block between opening and
 * closing it, taken back by one undo.
 *
 * A surface marks the history when the change begins and joins what came
 * after as it ends. Each write is still a step of its own meanwhile, so an
 * undo pressed inside the popup, and Escape putting back a field's typing,
 * work as they do anywhere. Joined only while every step since the mark is
 * a document edit still on the history as it was pushed: an undo back past
 * the mark, a save since it (`endTypingRuns`, which ends every run), a step
 * recorded from outside the document, or an edit dropped off the old end
 * leaves the steps as they are, so the history never describes an edit that
 * did not happen and a save point never falls inside a joined step.
 *
 * Steps that end on the document the mark began on are taken off rather
 * than joined: an undo of them would change nothing, which reads as the
 * history being broken, the case `applyOps` refuses for one group of ops.
 *
 * @module joined-steps
 */

import type { BlockDocument } from "@nextlyhq/blocks-engine";

import { sameStoredValue, type BuilderOp } from "../op-vocabulary";

import type { HistoryEntry } from "./editor-history";
import { typingEpoch } from "./typing-run";

/**
 * Where the history stood when it was marked. Read only by the history that
 * gave it.
 * @experimental
 */
export interface StepsMark {
  /** The newest undo entry then, which must still be there. */
  readonly newest: HistoryEntry | undefined;
  /** How many undo entries there were. */
  readonly depth: number;
  /** How many document edits had fallen off the old end. */
  readonly forgotten: number;
  /** The stretch of typing then: a save since moves it on. */
  readonly epoch: number;
  /** The document then, where the editor marked it (`withDocument`). */
  readonly document?: BlockDocument;
}

/**
 * Mark the history, and later join what came after the mark into one step.
 * @experimental
 */
export interface JoinedSteps {
  /** Where the history stands now. */
  readonly mark: () => StepsMark;
  /**
   * Join every step since `mark` into one, which undo takes back to the
   * document as it was at the mark. Answers whether it joined: not for one
   * step or none, and not where the history has moved past the mark in any
   * other way than by new document edits.
   */
  readonly joinSince: (mark: StepsMark) => boolean;
}

/**
 * The history's own steps: its join is told whether the document is back
 * where the mark began, which only the editor holding the document knows.
 */
export interface HistorySteps {
  readonly mark: () => StepsMark;
  readonly joinSince: (mark: StepsMark, unchanged: boolean) => boolean;
}

/** The editor's steps, one per history, so their identity holds. */
const withDocuments = new WeakMap<HistorySteps, JoinedSteps>();

/**
 * `steps` of a history, marked with the document as `document` holds it
 * then, and joined knowing whether the document is back where it began.
 */
export function withDocument(
  steps: HistorySteps,
  document: { readonly current: BlockDocument }
): JoinedSteps {
  const known = withDocuments.get(steps);
  if (known !== undefined) return known;
  const made: JoinedSteps = {
    mark: () => ({ ...steps.mark(), document: document.current }),
    joinSince: mark =>
      steps.joinSince(
        mark,
        mark.document !== undefined &&
          sameStoredValue(mark.document, document.current)
      ),
  };
  withDocuments.set(steps, made);
  return made;
}

/**
 * The editor state's part in it: the history's steps, for a surface whose
 * several writes are one change to the author.
 * @experimental
 */
export interface EditorSteps {
  /** Mark the history, and join the steps since a mark into one. */
  readonly steps: JoinedSteps;
}

/** The mark of an undo stack as it stands, with its count of forgotten edits. */
export function markOf(
  undo: readonly HistoryEntry[],
  forgotten: number
): StepsMark {
  return {
    newest: undo.at(-1),
    depth: undo.length,
    forgotten,
    epoch: typingEpoch(),
  };
}

/**
 * The undo stack with every entry since `mark` joined into one, or
 * `undefined` where they may not be joined (the module's rules). The joined
 * entry's inverses run newest first, as undoing each entry in turn would.
 */
export function joinedSince(
  undo: readonly HistoryEntry[],
  mark: StepsMark,
  forgotten: number,
  unchanged = false
): HistoryEntry[] | undefined {
  if (mark.epoch !== typingEpoch() || mark.forgotten !== forgotten) {
    return undefined;
  }
  const start = mark.depth;
  // The entry below the mark is gone or replaced: undone past, or dropped.
  if (start > 0 && undo[start - 1] !== mark.newest) return undefined;
  const since = undo.slice(start);
  if (since.length < 2) return undefined;
  const ops: BuilderOp[] = [];
  for (const entry of [...since].reverse()) {
    if (entry.kind !== "ops") return undefined;
    ops.push(...entry.ops);
  }
  // Back where the mark began: the steps are taken off, not joined.
  if (unchanged) return undo.slice(0, start);
  return [...undo.slice(0, start), { kind: "ops", ops }];
}

"use client";

/**
 * Several style writes that are ONE change to the author, as one step of the
 * editor's history: an import stores its variables, then its text styles,
 * then the Site text following them, since the site refuses each before the
 * one it names, and one Undo takes all three back.
 *
 * The step takes its place in the history with the first write, and each
 * later one joins it. Only a write made inside the group's own `within` does,
 * so an edit made while the group is still being stored keeps its own step.
 *
 * Apart from the builder's `joined-steps`, which joins document edits already
 * on the history: these writes are stored one by one, and each is taken back
 * by a write of its own, which can be refused.
 *
 * @module admin/editor/design/site-style-one-step
 */
import { useCallback, useContext } from "react";

import {
  releaseHeldSiteStyle,
  SiteStyleHistoryContext,
  type SiteStyleHistory,
} from "../../site-style-client";

/** One step as the editor's history holds it. */
export interface EditorStep {
  readonly undo: () => Promise<boolean>;
  readonly redo: () => Promise<boolean>;
}

/** Hands a step to the history; answers a function that withdraws it. */
export type RecordStep = (step: EditorStep) => () => void;

/** Runs one of a group's writes, whose step joins the group's. */
export type WithinOneStep = <T>(write: () => T) => T;

/** Begin a group: every write run through what it answers is one step. */
export type OneStep = () => WithinOneStep;

/** One half of a group: every step moved, or none. */
async function moveAll(
  steps: readonly EditorStep[],
  half: "undo" | "redo"
): Promise<boolean> {
  const back = half === "undo" ? "redo" : "undo";
  // Newest first going back, oldest first coming forward: each write is
  // accepted only while what it names is stored.
  const order = half === "undo" ? [...steps].reverse() : steps;
  const moved: EditorStep[] = [];
  for (const step of order) {
    if (await step[half]()) {
      moved.unshift(step);
      continue;
    }
    // Refused part-way: what had moved goes back, so the change stays whole.
    for (const each of moved) await each[back]();
    return false;
  }
  return true;
}

/**
 * A recorder whose steps are one step of `record`: recorded with the first,
 * joined by the rest until the group is first undone, from when a late one
 * is a step of its own. A step withdrawn leaves the group, and the group
 * leaves the history with its last.
 */
export function recordedAsOne(record: RecordStep): RecordStep {
  let steps: EditorStep[] = [];
  let withdrawGroup: (() => void) | null = null;
  let replayed = false;
  const half = (which: "undo" | "redo") => (): Promise<boolean> => {
    replayed = true;
    return moveAll(steps, which);
  };
  return step => {
    if (replayed) return record(step);
    steps = [...steps, step];
    withdrawGroup ??= record({ undo: half("undo"), redo: half("redo") });
    return () => {
      steps = steps.filter(each => each !== step);
      if (steps.length > 0) return;
      withdrawGroup?.();
      withdrawGroup = null;
    };
  };
}

/**
 * How each editor's history begins a group. Kept beside the history rather
 * than on it: the saves that record steps have no use for it.
 */
const groups = new WeakMap<SiteStyleHistory, OneStep>();

/**
 * A history's recorder that a group can stand in for while one of its writes
 * runs, and the group it begins. A step is recorded as its write is made,
 * before anything is awaited, so standing in for that long is enough.
 */
export function joinable(current: () => RecordStep | null): {
  readonly record: RecordStep;
  readonly oneStep: OneStep;
} {
  let standIn: RecordStep | null = null;
  return {
    record: step => (standIn ?? current())?.(step) ?? (() => {}),
    oneStep: () => {
      const group = recordedAsOne(step => current()?.(step) ?? (() => {}));
      return write => {
        const before = standIn;
        standIn = group;
        try {
          return write();
        } finally {
          standIn = before;
        }
      };
    },
  };
}

/** Let `useOneStyleStep` find how `history` begins a group. */
export function offerOneStep(
  history: SiteStyleHistory,
  oneStep: OneStep
): SiteStyleHistory {
  groups.set(history, oneStep);
  return history;
}

/**
 * Begin a group in the editor around this surface. What an edit left waiting
 * for the author's pause is written before each of the group's writes, and
 * the write itself is not left waiting, so no edit made around the group
 * joins its step or takes one of its writes into its own. Outside an editor
 * there is no history, and each write just runs.
 */
export function useOneStyleStep(): OneStep {
  const history = useContext(SiteStyleHistoryContext);
  return useCallback(() => {
    const oneStep = history === null ? undefined : groups.get(history);
    if (oneStep === undefined) return write => write();
    const within = oneStep();
    return write => {
      void releaseHeldSiteStyle(history);
      const made = within(write);
      void releaseHeldSiteStyle(history);
      return made;
    };
  }, [history]);
}

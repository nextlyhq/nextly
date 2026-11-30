"use client";

/**
 * Whether the shell around a subtree is currently interactive.
 *
 * Its own module rather than a member of `builder-shell`, because the answer has
 * two kinds of consumer and they sit on opposite sides of that file. The shell
 * PROVIDES it; the notice machinery and the command palette CONSUME it. Declared
 * in the shell, a consumer that the shell also imports — `builder-notices` is
 * both — has to import back into it, which is an import cycle for a boolean.
 *
 * @module shell-active
 */
import * as React from "react";

import { startedOnCanvas, startedOnNothing } from "../canvas/canvas-escape";
import { CANVAS_ROOT_CLASS } from "../shell-state";

/**
 * Whether the shell around this subtree is currently interactive.
 *
 * Defaults to `true`, which covers both callers outside a shell entirely and the
 * server render, where the width is unknowable — the same assumption the shell's
 * own width hook makes and for the same reason.
 */
export const ShellActiveContext: React.Context<boolean> =
  React.createContext(true);

/**
 * Whether the surrounding shell is interactive, for content that has to answer for itself.
 *
 * The shell hides its slots behind `hidden` and `inert` below its minimum width, which is enough
 * for anything rendering in place. It is NOT enough for two other cases. Anything that portals to
 * the document body escapes the wrapper — a dialog would sit over the narrow-screen notice, fully
 * interactive. And anything DECIDING WHERE TO SPEAK has to know as well: `hidden` and `inert` do
 * not unmount, so a component behind the notice is still mounted and would go on reporting into a
 * subtree that is excluded from the accessibility tree.
 *
 * Such a component reads this instead of re-deriving the width, so one media query decides them
 * all and they cannot disagree.
 *
 * @experimental
 */
export function useShellIsActive(): boolean {
  return React.useContext(ShellActiveContext);
}

/**
 * Whether focus is on the canvas, or on nothing at all: where a key that means
 * "act on the page", a panel letter or Ctrl/Cmd+A, can only be meant for the
 * editor. Anywhere else (the right panel, a menu, a popup, a dialog, a field)
 * the author may be typing or working a control, so the key is theirs.
 *
 * Asked of the editor's own document, where focus inside the canvas's frame
 * reads as the frame. With a frame, the canvas is what Escape counts as the
 * canvas (`startedOnCanvas`). With none, the canvas shares the editor's
 * document, and it is its root or an element holding it: the canvas's region.
 */
export function focusIsOnCanvas(
  canvasFrame: HTMLIFrameElement | null,
  doc: Document = document
): boolean {
  const active = doc.activeElement;
  if (active === null || startedOnNothing(active)) return true;
  if (canvasFrame !== null) return startedOnCanvas(active, canvasFrame);
  const root = `.${CANVAS_ROOT_CLASS}`;
  return active.closest(root) !== null || active.querySelector(root) !== null;
}

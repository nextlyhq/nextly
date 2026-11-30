"use client";

/**
 * Whether the shell around a subtree is currently interactive, and whether
 * focus is on its canvas.
 *
 * Its own module rather than a member of `builder-shell`, because the answer has
 * two kinds of consumer and they sit on opposite sides of that file. The shell
 * PROVIDES it; the notice machinery and the command palette CONSUME it. Declared
 * in the shell, a consumer that the shell also imports — `builder-notices` is
 * both — has to import back into it, which is an import cycle for a boolean.
 * The keys that act on the page (the rail's panel letters, the block keys)
 * ask the canvas question here for the same reason.
 *
 * @module shell-active
 */
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";

import { startedOnCanvas, startedOnNothing } from "../canvas/canvas-escape";
import { useCanvasFrame } from "../canvas/canvas-frame-context";
import { isIFrame } from "../canvas/dom-kind";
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
  return holdsCanvas(active);
}

/**
 * Whether an element is the canvas, or holds it, with no frame registered:
 * the canvas's root in the editor's document, or a frame whose page is the
 * canvas (a frame that provides for itself, or one not registered yet).
 */
function holdsCanvas(element: Element): boolean {
  const root = `.${CANVAS_ROOT_CLASS}`;
  if (element.closest(root) !== null || element.querySelector(root) !== null) {
    return true;
  }
  const frames = isIFrame(element)
    ? [element]
    : Array.from(element.querySelectorAll("iframe"));
  return frames.some(
    frame => frame.contentDocument?.querySelector(root) != null
  );
}

/**
 * Holds the canvas's frame, or `null` while there is none.
 *
 * A slot rather than a context read where a key is bound: the canvas frame's
 * context changes with every zoom and resize the canvas reports, and a binding
 * needs only the frame, when the key lands. Filled by {@link CanvasFrameReader},
 * so a resize re-renders that child alone.
 */
export type CanvasFrameSlot = React.MutableRefObject<HTMLIFrameElement | null>;

/**
 * Keeps a canvas frame slot pointing at the frame the canvas has registered,
 * and draws nothing. Its own component so that the canvas reporting a new
 * zoom or size re-renders this and not the bindings that read the slot.
 */
export function CanvasFrameReader({ into }: { into: CanvasFrameSlot }): null {
  const frame = useCanvasFrame().frame;
  useIsomorphicLayoutEffect(() => {
    into.current = frame;
    return () => {
      // Cleared with the frame, so a slot never points at a frame that has
      // left the page.
      if (into.current === frame) into.current = null;
    };
  }, [into, frame]);
  return null;
}

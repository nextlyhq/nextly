"use client";

/**
 * The bar at the foot of the editor on a phone, where the document's main
 * action sits under the thumb: Save or the workflow's step or Publish, with
 * its arrow, and the step beside it (Request changes… beside Approve). The
 * editor's top row keeps the way back, History, Languages and ⋯.
 *
 * The bar is only a place. The editor's frame draws it at its foot, on a
 * phone (the panel's `sheet` mode, the editor's one phone breakpoint), and
 * the header's own action bar draws its main action into it rather than into
 * the top row (`DocumentActionBar`). So the main action has one
 * implementation, the header's, and is drawn in exactly one of the two places
 * at any width.
 *
 * It sticks to the foot of the editor's scroll area rather than being fixed
 * to the window: it spans the editor's width, not the window's (a preview
 * beside the editor keeps its own), and it takes its own room at the end of
 * the editor, so the last field scrolls clear of it and nothing is drawn
 * under it. The admin's top bar can't hold it: its backdrop blur makes it the
 * box a fixed descendant is placed in. While it is drawn, toasts rise above
 * it rather than covering it.
 *
 * @module components/features/entries/EntryForm/PhoneActionBar
 */

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useToastClearance } from "@admin/hooks/useToastClearance";

/**
 * Where the phone bar is, for the header to draw its main action into: the
 * bar's element once it is drawn, null for the moment before it is, and
 * undefined where the editor draws no phone bar (wider than a phone, or a
 * surface outside the editor's frame), so the header keeps its main action.
 */
const PhoneActionBarContext = createContext<HTMLElement | null | undefined>(
  undefined
);

/** The phone bar's element, null before it is drawn; undefined where there is none. */
export function usePhoneActionBar(): HTMLElement | null | undefined {
  return useContext(PhoneActionBarContext);
}

/** Marks the bar, for what styles or tests read it. */
export const PHONE_ACTION_BAR_ATTRIBUTE = "data-phone-action-bar";

/**
 * The bar's look: a row along the editor's foot, above its content, with the
 * device's safe area kept clear below and to each side, every control at
 * least 44 by 44 px for a thumb, and nothing drawn while it holds nothing.
 */
const PHONE_BAR_CLASS = [
  "sticky bottom-0 z-20 flex items-center justify-end gap-2",
  "border-t border-border bg-background",
  "pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))]",
  "pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))]",
  "[&_button]:min-h-11 [&_button]:min-w-11",
  "empty:hidden",
].join(" ");

/**
 * Provides the bar to everything the editor draws, and draws it after them
 * where `shown` (on a phone). A region named "Actions", so it is found as a
 * landmark, and last in the editor's reading order, as it is on screen.
 */
export function PhoneActionBarFrame({
  shown,
  children,
}: {
  shown: boolean;
  children: ReactNode;
}): JSX.Element {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const placeBar = useCallback((next: HTMLDivElement | null) => {
    barRef.current = next;
    setElement(next);
  }, []);
  // Toasts rise above the bar while it is drawn, rather than covering the
  // main action (WCAG 2.4.11): the bar's whole height, its safe area
  // included, and a 0.5rem gap. Empty, it holds no height and claims nothing.
  useToastClearance(barRef, shown && element !== null, "0.5rem");
  return (
    <PhoneActionBarContext.Provider value={shown ? element : undefined}>
      {children}
      {shown ? (
        <div
          ref={placeBar}
          role="region"
          aria-label="Actions"
          {...{ [PHONE_ACTION_BAR_ATTRIBUTE]: "" }}
          className={PHONE_BAR_CLASS}
        />
      ) : null}
    </PhoneActionBarContext.Provider>
  );
}

/**
 * Draws `children` in the phone bar where the editor has one, else nothing:
 * the caller decides it belongs there, and the moment before the bar is
 * drawn shows the action nowhere rather than in the top row for a frame.
 */
export function InPhoneActionBar({
  bar,
  children,
}: {
  bar: HTMLElement | null;
  children: ReactNode;
}): JSX.Element | null {
  return bar === null ? null : createPortal(children, bar);
}

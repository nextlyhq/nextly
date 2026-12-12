/**
 * The control a dialog hands focus back to when it closes.
 *
 * A dialog opened from a menu row has lost its opener by the time it closes:
 * the row went with the menu, and focus would fall to the top of the page,
 * leaving a keyboard user to find their place again. The menu's own trigger
 * is the control they reached it from, and Radix names a menu by its trigger
 * (`aria-labelledby`), so that is where focus goes back to.
 *
 * Anything other than a menu row is its own opener: a button in the panel
 * stays on screen and takes focus back as it is.
 *
 * @module components/features/releases/dialog-opener
 */
import { useRef } from "react";

export function dialogOpenerOf(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement)) return null;
  const menu = active.closest('[role="menu"]');
  if (menu === null) return active;
  const triggerId = menu.getAttribute("aria-labelledby");
  const trigger =
    triggerId === null ? null : active.ownerDocument.getElementById(triggerId);
  return trigger instanceof HTMLElement ? trigger : null;
}

/**
 * Focus the opener on close, where it is still on the page; otherwise the
 * control `fallback` names, where it names one (a step taken may redraw the
 * header without its opener); otherwise leave the dialog's own handling alone.
 */
export function returnFocusTo(
  opener: HTMLElement | null,
  event: Event,
  fallback?: () => HTMLElement | null
): void {
  // The page's body is no control: focus that rested there has no place to go back to.
  const back =
    opener !== null &&
    opener.isConnected &&
    opener !== opener.ownerDocument.body
      ? opener
      : (fallback?.() ?? null);
  if (back === null) return;
  event.preventDefault();
  back.focus();
}

/**
 * A dialog's focus handed back to what opened it, for a dialog opened from
 * state rather than from a trigger of its own: answers the dialog content's
 * `onCloseAutoFocus`.
 *
 * The opener is read as the dialog opens, during that render: the dialog's
 * own effects move focus inside it before any effect of this component runs,
 * so by then the opener is no longer the focused element.
 */
export function useReturnFocusOnClose(
  open: boolean,
  fallback?: () => HTMLElement | null
): (event: Event) => void {
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") {
    opener.current = dialogOpenerOf(document.activeElement);
  }
  wasOpen.current = open;
  return event => returnFocusTo(opener.current, event, fallback);
}

/**
 * Where focus goes once a schedule has landed: the place that shows its
 * outcome, where the opener sits inside one, otherwise the opener.
 *
 * An opener inside such a place may go the moment the new release shows,
 * taking focus with it to the top of the page; the place itself stays, and
 * names the release next.
 */
export function focusAfterScheduling(
  opener: HTMLElement | null
): HTMLElement | null {
  const outcome = opener?.closest(`[${SCHEDULE_OUTCOME_ATTRIBUTE}]`);
  return outcome instanceof HTMLElement ? outcome : opener;
}

/** Marks the element that shows a schedule's outcome and can take focus. */
export const SCHEDULE_OUTCOME_ATTRIBUTE = "data-schedule-outcome";

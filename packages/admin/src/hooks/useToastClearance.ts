/**
 * Lifts the toaster above something that holds the bottom of the screen
 * while it is there: the media library's upload tray, the editor's phone bar.
 * It sets the toaster's bottom offset (`TOAST_OFFSET_BOTTOM_PROPERTY`, on the
 * document root) to the element's height plus `beyond`, follows the height
 * as the element changes, and removes it when the element goes or is no
 * longer active, which puts toasts back in their corner. An element holding
 * nothing (the phone bar with no action drawn into it, which hides itself)
 * claims nothing.
 *
 * So a toast never covers the controls under it (WCAG 2.4.11, Focus Not
 * Obscured), and every claim on that corner goes through one property.
 *
 * @module hooks/useToastClearance
 */

import { useEffect, type RefObject } from "react";

import { TOAST_OFFSET_BOTTOM_PROPERTY } from "@admin/constants/ui";

export function useToastClearance(
  target: RefObject<HTMLElement | null>,
  active: boolean,
  /** What lies between the element and the screen's edge, plus a gap above it. */
  beyond: string
): void {
  useEffect(() => {
    const element = target.current;
    if (!active || !element) return;
    const root = document.documentElement;
    const clear = () => {
      if (element.childElementCount === 0) {
        root.style.removeProperty(TOAST_OFFSET_BOTTOM_PROPERTY);
        return;
      }
      root.style.setProperty(
        TOAST_OFFSET_BOTTOM_PROPERTY,
        `calc(${element.offsetHeight}px + ${beyond})`
      );
    };
    clear();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(clear);
    observer?.observe(element);
    // The phone bar's content is drawn into it from elsewhere (a portal), so
    // a child arriving or leaving is a change of height too.
    const children =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(clear);
    children?.observe(element, { childList: true });
    return () => {
      observer?.disconnect();
      children?.disconnect();
      root.style.removeProperty(TOAST_OFFSET_BOTTOM_PROPERTY);
    };
  }, [target, active, beyond]);
}

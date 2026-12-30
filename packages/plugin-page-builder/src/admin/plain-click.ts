/**
 * Following a link to the builder within the admin, or leaving it to the
 * browser.
 *
 * Every way into the builder from the entry screen is a real link, so it opens
 * in a new tab or window like any link. Only a plain primary click is handled
 * here, moving within the admin so the form and its unsaved work stay mounted.
 *
 * @module @nextlyhq/plugin-page-builder/admin/plain-click
 */
import type { MouseEvent } from "react";

/**
 * Whether a click is the plain primary one this page may handle itself.
 * Anything else — a modifier, or another button — belongs to the browser,
 * which is how an author opens the builder in a new tab or window.
 */
function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * The handler that moves to `href` within the admin.
 *
 * A click only, and the click is how Enter arrives too: the browser follows a
 * focused link on Enter by clicking it. Space is not handled, because Space
 * does not activate a link (it scrolls the page); a link answering it as well
 * made Space a way to leave the page from a link a person was only typing
 * near, as when a search box a click missed leaves focus on a link beside it.
 * A link inside a menu item still opens on Space, through the menu item.
 */
export function navigateWithin(
  href: string,
  onNavigate: (href: string) => void
): {
  onClick: (event: MouseEvent) => void;
} {
  return {
    onClick: event => {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      onNavigate(href);
    },
  };
}

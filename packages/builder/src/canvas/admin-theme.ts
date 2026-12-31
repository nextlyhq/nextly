/**
 * The theme an element outside the canvas is drawn in: the admin's own.
 *
 * Words are edited in two places off the canvas, the panel's field and a Rich
 * text's full editor, and both sit on the admin's background. A site colour
 * there has to show the value it has for that theme, since its other one can
 * be unreadable on it; the canvas's mode (`prefers-dark`) follows the site's
 * page and the device, which the admin's theme need not match.
 *
 * @module admin-theme
 */
import type { TokenMode } from "@nextlyhq/blocks-engine";
import * as React from "react";

/** The class the admin puts on whatever it draws in its dark theme. */
const ADMIN_DARK = ".dark";

/**
 * The mode `element` is drawn in, kept current as the admin's theme changes;
 * light until there is an element.
 *
 * Only the element and what is above it are watched, the one place the class
 * can decide this, so the rest of the admin changing costs nothing.
 */
export function useAdminThemeAt(element: Element | null): TokenMode {
  return React.useSyncExternalStore(
    React.useCallback(
      (changed: () => void) => {
        if (element === null) return () => undefined;
        const watch = new MutationObserver(changed);
        for (let at: Element | null = element; at; at = at.parentElement)
          watch.observe(at, { attributes: true, attributeFilter: ["class"] });
        return () => watch.disconnect();
      },
      [element]
    ),
    () => (element?.closest(ADMIN_DARK) ? "dark" : "light"),
    () => "light"
  );
}

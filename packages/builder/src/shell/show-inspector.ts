/**
 * Showing the inspector from a control in the shell's slots, for one that
 * takes the author to a setting (a page check's fix, a notice above the
 * canvas): the setting opens in the inspector, so a hidden inspector is shown
 * first. Lent by the shell around its top bar and its canvas; absent outside a
 * shell, where there is no hidden inspector to show.
 *
 * @module shell/show-inspector
 */
import * as React from "react";

/** Show the inspector, where it is hidden. */
export const ShowInspectorContext: React.Context<(() => void) | undefined> =
  React.createContext<(() => void) | undefined>(undefined);

/**
 * Show the inspector where it is hidden, for a control in the shell's top
 * bar or above its canvas that puts something in it; undefined elsewhere.
 */
export function useShowInspector(): (() => void) | undefined {
  return React.useContext(ShowInspectorContext);
}

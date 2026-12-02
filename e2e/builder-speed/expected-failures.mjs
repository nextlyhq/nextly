/**
 * The budgets the builder misses today, each with how far off it is and why.
 * A listed miss does not fail the run; a listed one that passes does, so the
 * fix that makes it pass also removes its line here, and the gain is kept.
 *
 * One line per measure, so each fix removes only its own line and two fixes
 * landing together merge cleanly. Every measure here names a budget in
 * `budgets.mjs`; a line for one that does not exist fails the run.
 *
 * @module builder-speed/expected-failures
 */

/** @type {Readonly<Record<string, string>>} */
export const EXPECTED_FAILURES = {
  "select-sidebar":
    "about 150 ms against 100 ms on the 150-block page: a selection still renders the editor around it, and lays out the page for its outline, toolbar and spacing bands",
  "select-outline":
    "about 150 ms against 100 ms: the outline moves in the same render as the sidebar",
  "select-requests":
    "1 against 0 on the CI runner, as on dev since 2026-11-27: a selection sends one admin request after it shows; speed debt, not yet traced",
  "add-panel-open":
    "280 ms against 200 ms on the CI runner, 187 to 280 ms across dev runs since 2026-11-27, so it sits at the budget; speed debt, not yet traced",
  undo: "356 ms against 200 ms on the CI runner, 279 to 400 ms on dev since 2026-11-17; speed debt, not yet traced",
  "keystroke-canvas":
    "264 ms against 100 ms on the CI runner, 194 to 232 ms on dev since 2026-11-27 while the heading field was still an input; speed debt, not yet traced",
  "quick-clicks-blocking":
    "about 550 ms against 400 ms: four quick clicks are handled one after another, each a long task",
  "add-panel-insert":
    "about 470 ms against 300 ms: an insert redraws the page and its header and footer",
  "open-canvas-slow-network":
    "about 2.1 s against 2.0 s at 150 ms a round trip: the canvas waits on a chain of requests",
  "open-requests":
    "18 against 15: besides the admin's own reads as it loads, the component library and Layout choices are read on their own as the builder opens",
  "open-round-trips":
    "6 against 3: the requests before the canvas wait on each other",
};

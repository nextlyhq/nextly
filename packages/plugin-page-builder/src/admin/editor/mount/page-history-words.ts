/**
 * The words History speaks in the page editor, apart from the parts that draw
 * them, so the bar's button reads them without loading the version's page.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/mount/page-history-words
 */
/** The words History speaks in the page editor. */
export const PAGE_HISTORY_WORDS = {
  history: "History",
  compare: "Compare with current",
  restore: "Restore as draft",
  back: "Back to current draft",
  loading: "Loading this version…",
  failed: "This version couldn't be loaded.",
  notInVersion: "This row isn't in this version.",
  cannotEdit: "You can't edit it.",
} as const;

/**
 * The workflows a Schema Builder entity may name, as `GET /workflows/candidates` answers on a
 * site that defines "Menu sign-off" in code: the code's workflow first, then the built-in
 * "Review", whose last stage Settings relabelled "Ready to publish" (its code label is
 * "Approved"), so a test can tell the label Settings shows from the code's.
 */
import type { WorkflowCandidate } from "@admin/types/workflows";

export const MENU_SIGNOFF: WorkflowCandidate = {
  slug: "menu-signoff",
  label: "Menu sign-off",
  builtIn: false,
  stages: [
    { name: "draft", shownLabel: "Drafting", colour: null },
    { name: "kitchen", shownLabel: "Kitchen check", colour: "#d97706" },
    { name: "approved", shownLabel: "Approved", colour: "#16a34a" },
  ],
};

export const REVIEW: WorkflowCandidate = {
  slug: "review",
  label: "Review",
  builtIn: true,
  stages: [
    { name: "draft", shownLabel: "Drafting", colour: null },
    { name: "in_review", shownLabel: "In review", colour: "#d97706" },
    { name: "approved", shownLabel: "Ready to publish", colour: "#16a34a" },
  ],
};

/** The candidates read's answer, in the list envelope. */
export function candidatesAnswer(
  items: WorkflowCandidate[] = [MENU_SIGNOFF, REVIEW]
) {
  return {
    items,
    meta: {
      total: items.length,
      page: 1,
      limit: items.length,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    },
  };
}

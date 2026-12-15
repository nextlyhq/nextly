"use client";

/**
 * The top bar's "View only" mark, after the page's status, on a page the
 * person may look at but not change: a persistent label in the bar, as view-
 * only editors elsewhere keep one, so the missing tools read as the page's
 * state rather than as something broken. Its reason, by cause, is its
 * tooltip and is read to a screen reader with the words; the admin's strip
 * above the editor says the same once in full.
 *
 * @module admin/editor/top-bar/view-only-mark
 */
import { MESSAGE_WORDS } from "@nextlyhq/builder";
import { Eye } from "lucide-react";

import type { EditorReadOnly } from "../editor-read-only";

/** Why the page may only be looked at, in words, by cause. */
const REASONS: Readonly<Record<EditorReadOnly, string>> = {
  access: MESSAGE_WORDS.viewOnlyForAccess,
  "removed-from-code": MESSAGE_WORDS.viewOnlyRemovedFromCode,
};

export function ViewOnlyMark({
  because,
}: {
  readonly because: EditorReadOnly;
}): React.JSX.Element {
  const reason = REASONS[because];
  return (
    <span
      className="nx-pb-view-only"
      title={reason}
      data-testid="builder-view-only"
      data-because={because}
    >
      <Eye className="nx-pb-view-only__icon" aria-hidden="true" />
      {/* The word steps aside on a crowded bar, the eye and its tooltip
          staying. */}
      <span data-topbar-word="">{MESSAGE_WORDS.viewOnly}</span>
      <span className="nx-sr-only">. {reason}</span>
    </span>
  );
}

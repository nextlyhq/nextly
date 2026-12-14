/**
 * The statuses a restored entry or Single carries, refused as a person's
 * create refuses them (`unknownStatusRefusal`): where a workflow decides when
 * it is published, a status is "draft" or "published", and nothing else. Its
 * own status and each language's are asked; one it does not carry is not.
 *
 * @module domains/data/restore-write/restored-status
 */
import { unknownStatusRefusal } from "../../../lib/status-transition";

import { restoreIssuesOf } from "./restored-columns";
import type { RestoredEntry, RestoreIssue } from "./types";

/** Which statuses the entry's rows hold, and what decides them. */
export interface StatusRule {
  /** Whether a workflow decides when it is published. */
  governed: boolean;
  /** Whether its own row holds a status (the Draft and Published lifecycle). */
  lifecycle: boolean;
  /** Whether each language's row holds a status of its own. */
  perLanguage: boolean;
  /**
   * Whether it keeps working drafts: the answer the editor's drafts and a
   * save's hold take (`isDraftSplitEligible`), which a lifecycle alone does
   * not give.
   */
  keepsDrafts: boolean;
}

/**
 * The refusals of `entry`'s statuses: one its rows hold but it does not
 * carry, which a restore would otherwise store as nothing or as "draft"; and,
 * where a workflow governs, one that is neither "draft" nor "published".
 */
export function restoredStatusIssues(
  entry: RestoredEntry,
  rule: StatusRule
): RestoreIssue[] {
  const missing = (locale: string | null): RestoreIssue => ({
    path: "status",
    code: "REQUIRED",
    message:
      "A status is required: this row holds one, and a restore stores the one it is given.",
    locale,
  });
  // Only no value is missing: an empty status is one a save may store where
  // no workflow governs, and a workflow refuses it as unknown below.
  const absent = (status: unknown) => status === undefined || status === null;
  const notHeld = (locale: string | null): RestoreIssue => ({
    path: "status",
    code: "NOT_HELD",
    message:
      "This row keeps no status, so a restore cannot store the one given.",
    locale,
  });
  // A row that holds a status needs one; a row that holds none takes none.
  const judged = (held: boolean, status: unknown, locale: string | null) => {
    if (held) return absent(status) ? [missing(locale)] : [];
    return absent(status) ? [] : [notHeld(locale)];
  };
  const required: RestoreIssue[] = [
    ...judged(rule.lifecycle, entry.status, null),
    ...Object.entries(entry.languages).flatMap(([locale, language]) =>
      judged(rule.perLanguage, language.status, locale)
    ),
  ];
  const asked: [string | null, unknown][] = [
    [null, entry.status],
    ...Object.entries(entry.languages).map(
      ([locale, language]): [string, unknown] => [locale, language.status]
    ),
  ];
  // A working draft only where the target keeps them, so the editor shows it.
  const drafts: RestoreIssue[] =
    !rule.keepsDrafts && (entry.workingDrafts?.length ?? 0) > 0
      ? [
          {
            path: "workingDrafts",
            code: "NOT_HELD",
            message:
              "This keeps no working drafts, so a restore cannot store one.",
            locale: null,
          },
        ]
      : [];
  return [
    ...required,
    ...drafts,
    ...asked.flatMap(([locale, status]) => {
      if (absent(status)) return [];
      const refusal = unknownStatusRefusal({ status }, rule.governed);
      return refusal ? restoreIssuesOf(refusal, locale) : [];
    }),
  ];
}

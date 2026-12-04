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

/** The refusals of `entry`'s statuses, where a workflow `governed` it. */
export function restoredStatusIssues(
  entry: RestoredEntry,
  governed: boolean
): RestoreIssue[] {
  const asked: [string | null, unknown][] = [
    [null, entry.status],
    ...Object.entries(entry.languages).map(
      ([locale, language]): [string, unknown] => [locale, language.status]
    ),
  ];
  return asked.flatMap(([locale, status]) => {
    if (status === undefined || status === null) return [];
    const refusal = unknownStatusRefusal({ status }, governed);
    return refusal ? restoreIssuesOf(refusal, locale) : [];
  });
}

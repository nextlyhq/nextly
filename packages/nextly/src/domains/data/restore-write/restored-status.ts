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
  const absent = (status: unknown) =>
    status === undefined || status === null || status === "";
  const required: RestoreIssue[] = [
    ...(rule.lifecycle && absent(entry.status) ? [missing(null)] : []),
    ...(rule.perLanguage
      ? Object.entries(entry.languages)
          .filter(([, language]) => absent(language.status))
          .map(([locale]) => missing(locale))
      : []),
  ];
  const asked: [string | null, unknown][] = [
    [null, entry.status],
    ...Object.entries(entry.languages).map(
      ([locale, language]): [string, unknown] => [locale, language.status]
    ),
  ];
  return [
    ...required,
    ...asked.flatMap(([locale, status]) => {
      if (absent(status)) return [];
      const refusal = unknownStatusRefusal({ status }, rule.governed);
      return refusal ? restoreIssuesOf(refusal, locale) : [];
    }),
  ];
}

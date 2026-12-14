/**
 * The columns a restore writes as given where a person's write decides them:
 * who last changed a row, and the refusals a pass raised, named per language.
 *
 * @module domains/data/restore-write/restored-columns
 */
import { NextlyError } from "../../../errors/nextly-error";

import type {
  RestoredChanger,
  RestoredEntityKind,
  RestoreIssue,
  RestoreWriteAnswer,
} from "./types";

/**
 * A row's three changer columns as the source held them. A row the source
 * knew no changer for keeps none, as a row predating the columns does.
 */
export function restoredChangerColumns(
  changer: RestoredChanger | null
): Record<string, string | null> {
  return {
    _changed_by_kind: changer?.kind ?? null,
    _changed_by_id: changer?.id ?? null,
    _changed_by_principal_kind: changer?.principalKind ?? null,
  };
}

/**
 * The issues a validation refusal carries, each named in `locale`; any other
 * error is no refusal of a value, and is thrown on.
 */
export function restoreIssuesOf(
  error: unknown,
  locale: string | null
): RestoreIssue[] {
  if (!NextlyError.isValidation(error)) throw error;
  const errors = (
    error.publicData as
      | { errors?: { path: string; code: string; message: string }[] }
      | undefined
  )?.errors;
  return (errors ?? []).map(issue => ({
    path: issue.path,
    code: issue.code,
    message: issue.message,
    locale,
  }));
}

/**
 * `issues` with each refusal named once: two checks may refuse the same
 * field in the same language for the same reason (a declared required title
 * and the restore's own title check), and the answer names it once.
 */
export function uniqueIssues(issues: readonly RestoreIssue[]): RestoreIssue[] {
  const seen = new Set<string>();
  return issues.filter(issue => {
    const key = `${issue.locale ?? ""}\u0000${issue.path}\u0000${issue.code}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The answer refusing one entry with the issues it is handed, naming it. */
export function refusalOf(
  kind: RestoredEntityKind,
  slug: string,
  id: unknown
): (issues: RestoreIssue[]) => RestoreWriteAnswer {
  return issues => ({
    restored: false,
    entry: { kind, slug, id: String(id) },
    issues,
  });
}

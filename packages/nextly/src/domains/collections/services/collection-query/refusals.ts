/**
 * How a read's refusals are described: a draft promotion refused, a language's change kept whole
 * that edits shared values, and the problems a query refusal names.
 */

import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import { NextlyError } from "../../../../errors/nextly-error";
import type { ValidationPublicData } from "../../../../errors/public-data";
import type { UserContext } from "../collection-types";

/**
 * Whether the field rules refuse a caller the promotion of an entry's working
 * draft: `CollectionMutationService.workingDraftPromotionRefused`, handed in by
 * the service that holds both, so a read asks the write's own judgement.
 */
export type DraftPromotionRefused = (args: {
  collectionName: string;
  entryId: string;
  snapshot: unknown;
  draftLocale: string | null;
  locale: string | undefined;
  user: UserContext;
  authenticatedScope?: AuthenticatedScope;
}) => Promise<boolean>;

/**
 * Whether a language's change kept whole edits values every language shares:
 * `CollectionMutationService.wholeChangeEditsShared`, handed in by the service
 * that holds both, so the editor read asks the judgement a publish of that
 * language alone is refused by (`SHARED_EDITS_PENDING`).
 */
export type WholeChangeEditsShared = (args: {
  collectionName: string;
  entryId: string;
  locale: string;
  snapshot: unknown;
}) => Promise<boolean>;

/** One reason a list read refuses a query: where, which rule, and why. */
export type QueryRefusalProblem = ValidationPublicData["errors"][number];

/**
 * The problems a refusal from {@link CollectionQueryService.assertQueryReadable}
 * names, or `undefined` for any other failure.
 *
 * The one place the chain's refusal shape is named. Every check in it refuses
 * through `NextlyError.validation` with the problems it found: the release
 * filter (through `refuseFilterProblems`), password fields, hidden columns
 * (`refuseHiddenColumnFilter`), field read rules, field-group rules, the sort,
 * the group key, and fields the read leaves out. A validation error that names
 * no problem is not one of them, nor is a database or programming failure, so
 * those stay failures rather than reading as an answer.
 */
export function queryRefusalProblems(
  error: unknown
): QueryRefusalProblem[] | undefined {
  if (!NextlyError.is(error) || error.code !== "VALIDATION_ERROR") {
    return undefined;
  }
  const data = error.publicData;
  if (data === undefined || !("errors" in data)) return undefined;
  return Array.isArray(data.errors) && data.errors.length > 0
    ? data.errors
    : undefined;
}

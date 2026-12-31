/**
 * The admin's client for `/api/workflows`: a document's review state, taking
 * a step, and assigning a part; and the registered workflows and one
 * workflow's settings, read and changed.
 *
 * Thin over `fetcher`, like every other service here. One route serves
 * collections and Singles alike: a document is named in the query for a read
 * and in the body for a write.
 *
 * @module services/workflowApi
 */

import { fetcher } from "../lib/api/fetcher";
import type { ListResponse, MutationResponse } from "../lib/api/response-types";
import type { ReleaseDocumentRef } from "../types/releases";
import type {
  AssignmentPayload,
  BulkMoveAnswer,
  DocumentReview,
  ReviewStateAnswer,
  StepManyPayload,
  TakeStepPayload,
  WaitingItem,
  WorkflowCandidate,
  WorkflowDocumentRef,
  WorkflowFallback,
  WorkflowSettingsChange,
  WorkflowSettingsView,
  WorkflowSummary,
} from "../types/workflows";

/** A document as the workflow routes name it, from the editor's own reference. */
export function workflowDocument(
  document: ReleaseDocumentRef
): WorkflowDocumentRef {
  return document.scopeKind === "single"
    ? { single: document.scopeSlug }
    : { collection: document.scopeSlug, id: document.entryId };
}

function reviewStateQuery(document: WorkflowDocumentRef): string {
  const search = new URLSearchParams(
    "single" in document
      ? { single: document.single }
      : { collection: document.collection, id: document.id }
  );
  return `?${search.toString()}`;
}

/**
 * A document's review state, or that no workflow is attached to it: the route answers that with
 * no workflow and no parts, not a refusal. A refusal (a document the caller may not read, a
 * server error) is thrown, as a failed read is everywhere else.
 */
export async function fetchReviewState(
  document: WorkflowDocumentRef
): Promise<ReviewStateAnswer> {
  const review = await fetcher<DocumentReview>(
    `/workflows/review-state${reviewStateQuery(document)}`,
    {},
    true
  );
  return review.workflow === null
    ? { attached: false }
    : { attached: true, review };
}

/** The mutation envelope the workflow writes answer with. */
export interface WorkflowMutationResponse {
  message?: string;
  item: unknown;
}

/** Takes one step on one document's parts. */
export const takeWorkflowStep = (
  payload: TakeStepPayload
): Promise<WorkflowMutationResponse> =>
  fetcher<WorkflowMutationResponse>(
    "/workflows/steps",
    { method: "POST", body: JSON.stringify(payload) },
    true
  );

/** Assigns parts, all or nothing. */
export const assignWorkflowParts = (
  assignments: AssignmentPayload[]
): Promise<WorkflowMutationResponse> =>
  fetcher<WorkflowMutationResponse>(
    "/workflows/assignments",
    { method: "POST", body: JSON.stringify({ assignments }) },
    true
  );

/**
 * A page of what waits for the caller: the parts whose next step they may take and that wait for
 * them (assigned to them or one of their roles, or to someone who can't take it, or to no one).
 * `meta.totalCapped` says the total is a floor.
 */
export const fetchWaitingForMe = ({
  page,
  limit,
  before,
}: {
  page: number;
  limit: number;
  /** The `meta.nextBefore` of the page before, to read on from it rather than by page number. */
  before?: string;
}): Promise<ListResponse<WaitingItem>> =>
  fetcher<ListResponse<WaitingItem>>(
    `/workflows/waiting?${new URLSearchParams({
      page: String(page),
      limit: String(limit),
      ...(before === undefined ? {} : { before }),
    }).toString()}`,
    {},
    true
  );

/**
 * Whether anything can ever wait for the caller's review: how many stages' next step they may take,
 * in content they may read. The sidebar shows "Waiting for my review" on it.
 */
export const fetchWaitingScope = (): Promise<{
  reviews: boolean;
  stages: number;
}> =>
  fetcher<{ reviews: boolean; stages: number }>(
    "/workflows/waiting/scope",
    {},
    true
  );

/**
 * Takes one step on several documents: each moves if it may, and each refusal comes back with its
 * reason. The server refuses an approval here outright: each is given from that document's review.
 */
export const stepManyWorkflowDocuments = (
  payload: StepManyPayload
): Promise<BulkMoveAnswer> =>
  fetcher<BulkMoveAnswer>(
    "/workflows/steps/bulk",
    { method: "POST", body: JSON.stringify(payload) },
    true
  );

/** Assigns several documents' parts: each assigned if it may be, each refusal with its reason. */
export const assignManyWorkflowParts = (
  assignments: AssignmentPayload[]
): Promise<BulkMoveAnswer> =>
  fetcher<BulkMoveAnswer>(
    "/workflows/assignments/bulk",
    { method: "POST", body: JSON.stringify({ assignments }) },
    true
  );

/** The registered workflows, each with what its diagram draws and its attachments. */
export async function listWorkflows(): Promise<ListResponse<WorkflowSummary>> {
  return fetcher<ListResponse<WorkflowSummary>>(
    "/workflows",
    { cache: "no-store" },
    true
  );
}

/**
 * The workflows a Schema Builder collection or Single may name: the site's code workflows and the
 * built-in "Review", each with its stages as Settings shows them.
 */
export async function listWorkflowCandidates(): Promise<
  ListResponse<WorkflowCandidate>
> {
  return fetcher<ListResponse<WorkflowCandidate>>(
    "/workflows/candidates",
    { cache: "no-store" },
    true
  );
}

/** The Schema Builder collections and Singles whose workflow could not be used at this start. */
export async function listWorkflowFallbacks(): Promise<
  ListResponse<WorkflowFallback>
> {
  return fetcher<ListResponse<WorkflowFallback>>(
    "/workflows/fallbacks",
    { cache: "no-store" },
    true
  );
}

/** One workflow's settings, as they read now. */
export async function getWorkflowSettings(
  slug: string
): Promise<WorkflowSettingsView> {
  return fetcher<WorkflowSettingsView>(
    `/workflows/${encodeURIComponent(slug)}/settings`,
    { cache: "no-store" },
    true
  );
}

/**
 * Changes a workflow's settings over the revision read, answering them as they
 * then read: the mutation's `item`. A stale revision is refused with a
 * conflict, and a part the server cannot accept with a validation error naming
 * its path.
 */
export async function updateWorkflowSettings(
  slug: string,
  change: WorkflowSettingsChange
): Promise<WorkflowSettingsView> {
  const result = await fetcher<MutationResponse<WorkflowSettingsView>>(
    `/workflows/${encodeURIComponent(slug)}/settings`,
    { method: "PATCH", body: JSON.stringify(change) },
    true
  );
  return result.item;
}

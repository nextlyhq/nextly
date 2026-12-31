/**
 * Background jobs API service.
 *
 * One read, the most recently touched jobs, and a person's two writes on one
 * job: Retry and Cancel. What each does and when it is refused is the
 * server's rule; these only send the request and hand back its answer, or
 * its refusal as the parsed error envelope (`error.data.reason` says which).
 *
 * All three are gated on `manage-background-jobs`. `lastError` carries
 * whatever a handler threw, so the response is private and uncached and its
 * text is delivered exactly as recorded.
 */

import { fetcher } from "../lib/api/fetcher";
import type { ListResponse, MutationResponse } from "../lib/api/response-types";
import type { JobAction, JobListItem, ListJobsParams } from "../types/jobs";

/** Build the query string, omitting an unset limit so the server's default applies. */
function toQuery(params: ListJobsParams): string {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  // A blank slug is "no filter"; only a non-empty value narrows the query.
  if (params.slug) search.set("slug", params.slug);
  if (params.states && params.states.length > 0) {
    search.set("state", params.states.join(","));
  }
  if (params.stuck !== undefined) search.set("stuck", params.stuck);
  const query = search.toString();
  return query ? `?${query}` : "";
}

/**
 * The most recent jobs, newest activity first.
 *
 * `meta.hasNext` says the window was truncated; the meta carries no true total,
 * because the endpoint has no count to give and a fabricated one would disagree
 * with the rows beside it.
 */
export function listJobs(
  params: ListJobsParams = {}
): Promise<ListResponse<JobListItem>> {
  return fetcher<ListResponse<JobListItem>>(
    `/jobs${toQuery(params)}`,
    {},
    true
  );
}

/**
 * Retry or cancel the job `id` names. No body: the path names the job and the
 * action, and who acted is the session's. Answers with the server's words and
 * the job as the list shows it now.
 */
function actOnJob(
  id: string,
  action: JobAction
): Promise<MutationResponse<JobListItem>> {
  return fetcher<MutationResponse<JobListItem>>(
    `/jobs/${encodeURIComponent(id)}/${action}`,
    { method: "POST" },
    true
  );
}

export const jobsApi: {
  listJobs: typeof listJobs;
  actOnJob: typeof actOnJob;
} = { listJobs, actOnJob };

"use client";

/**
 * Background job query hooks.
 *
 * Polled rather than fetched once: this screen is a monitor, and a queue that
 * finishes a job while it is open must not leave a stale row saying the work is
 * still waiting. The interval is deliberately modest and does NOT run while the
 * tab is in the background — TanStack's default for `refetchInterval` — so a
 * forgotten tab costs an installation nothing.
 */

import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import type {
  ListResponse,
  MutationResponse,
} from "@admin/lib/api/response-types";
import { jobsApi } from "@admin/services/jobsApi";
import type { JobAction, JobListItem, ListJobsParams } from "@admin/types/jobs";

/** How often an open monitor asks again. */
export const JOBS_POLL_INTERVAL_MS = 15_000;

export const jobKeys = {
  all: () => ["background-jobs"] as const,
  list: (
    params: ListJobsParams
  ): readonly ["background-jobs", "list", ListJobsParams] =>
    [...jobKeys.all(), "list", params] as const,
};

/**
 * The recent-jobs window.
 *
 * `enabled` lets the caller hold the fetch until it knows the viewer may read,
 * so a viewer without the permission never issues a request that can only 403.
 */
export function useJobs(
  params: ListJobsParams = {},
  options?: { enabled?: boolean }
): UseQueryResult<ListResponse<JobListItem>, Error> {
  return useQuery<ListResponse<JobListItem>, Error>({
    queryKey: jobKeys.list(params),
    queryFn: () => jobsApi.listJobs(params),
    enabled: options?.enabled ?? true,
    // Widening the window refetches; keeping the previous rows on screen means
    // the table does not blink empty on a change the reader initiated.
    placeholderData: keepPreviousData,
    refetchInterval: JOBS_POLL_INTERVAL_MS,
    staleTime: JOBS_POLL_INTERVAL_MS,
  });
}

/** One job and what to do to it. */
export interface JobActionRequest {
  id: string;
  action: JobAction;
}

/**
 * Retry or Cancel one job. Every jobs read is asked again once the server
 * has answered, refused or not: a refusal often means the job moved on (it
 * finished, or another person acted), and the row should show where it is
 * now rather than where it was when the menu opened.
 */
export function useJobAction(): UseMutationResult<
  MutationResponse<JobListItem>,
  Error,
  JobActionRequest
> {
  const queryClient = useQueryClient();
  return useMutation<MutationResponse<JobListItem>, Error, JobActionRequest>({
    mutationFn: ({ id, action }) => jobsApi.actOnJob(id, action),
    onSettled: () => queryClient.invalidateQueries({ queryKey: jobKeys.all() }),
  });
}

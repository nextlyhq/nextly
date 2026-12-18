/**
 * The job routes.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * GET /api/jobs → list the most recently touched jobs.
 * GET or POST /api/jobs/run → run one background job pass.
 * POST /api/jobs/{id}/retry → queue a failed job again.
 * POST /api/jobs/{id}/cancel → cancel a job that hasn't finished.
 *
 * `run` is an operation rather than an id, and a job's id is a UUID, so the
 * two cannot collide: `run` with nothing after it is the trigger, and a
 * person action is always an id followed by its name.
 * GET is accepted because Vercel Cron triggers with a GET; the pass is
 * idempotent under its lease, and the route authorizes either method.
 */
export function parseJobRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/jobs → the recent-runs read. Ahead of the `run` branch because it
  // is the only shape with no id at all, and a reader must not fall through to
  // a trigger: this route is a read, and running the queue is a side effect
  // nobody asked for by listing it.
  if (id === undefined && !subresource && httpMethod === "GET") {
    return {
      service: "jobs",
      operation: "list",
      method: "listJobs",
      routeParams,
    };
  }

  // A person's Retry or Cancel: POST only, as a write, and nothing after its
  // name, so a longer path is refused rather than read as one of them.
  const action =
    subresource === "retry"
      ? "retryJob"
      : subresource === "cancel"
        ? "cancelJob"
        : undefined;
  if (id !== undefined && id !== "run" && action !== undefined) {
    if (httpMethod !== "POST" || subId !== undefined) return null;
    return {
      service: "jobs",
      operation: "update",
      method: action,
      routeParams: { ...routeParams, jobId: id },
    };
  }

  if (id !== "run" || subresource) return null;
  if (httpMethod !== "POST" && httpMethod !== "GET") return null;
  // Running the queue is not a CRUD OperationType, but the dispatch guard
  // rejects a route with no operation before the direct-dispatch jobs branch
  // runs, so a truthy value is required. The handler does its own
  // authorization and this value is otherwise unused — the same accommodation
  // the webhook drain makes one function below.
  return {
    service: "jobs",
    operation: "single",
    method: "runJobs",
    routeParams,
  };
}

/**
 * A person's Retry and Cancel on one background job, over REST:
 *
 * - `POST /api/jobs/{id}/retry` queues a failed job again, the same job with a
 *   fresh set of attempts, due at once.
 * - `POST /api/jobs/{id}/cancel` cancels a job that hasn't finished.
 *
 * Thin on purpose. What each does, who may, and what is refused are decided
 * by the rule in the jobs domain (`job-person-actions`), the same one the
 * Direct API calls, so the two doors cannot answer one request differently.
 * This route authenticates the request, hands the rule its caller and the
 * actor to record, and answers with the job as the jobs list shows it.
 *
 * POST only, and no body: the job is named by the path, and nothing a client
 * sends chooses who acted or what the job becomes.
 *
 * @module api/jobs-action-route
 */

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import { actorFromAuthContext } from "../auth/request-actor";
import { toJobListRow } from "../domains/jobs/job-list-row";
import {
  cancelJob,
  installedJobPersonActionDeps,
  retryJob,
} from "../domains/jobs/job-person-actions";
import { getCachedNextly } from "../init";
import { SKIP_TIMEZONE_FORMAT_HEADER } from "../shared/lib/date-formatting";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { respondMutation } from "./response-shapes";
import { requireRouteAuthentication } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";

/** The two actions, by the method the route parser names. */
const ACTIONS = { retryJob, cancelJob } as const;

/** The route parser's method names for the two actions. */
export type JobActionMethod = keyof typeof ACTIONS;

/**
 * Run one person action on the job `jobId` names. The caller is only
 * authenticated here; whether they may manage background jobs is the rule's
 * first question, asked before the job is read.
 */
export function jobActionRoute(
  method: JobActionMethod,
  jobId: string
): (request: Request) => Promise<Response> {
  return withErrorHandler(async (request: Request): Promise<Response> => {
    const auth = await requireRouteAuthentication(request);
    // A precondition, before anything is read or changed: a write the session
    // cookie authenticated must come from the app's own origin, as an
    // identity's unlink must. An API key is exempt.
    const crossSite = crossSiteSessionWrite(
      request,
      request.method,
      auth,
      "job-action-cross-site"
    );
    if (crossSite !== null) throw crossSite;
    await getCachedNextly();
    const deps = installedJobPersonActionDeps();
    const { message, job } = await ACTIONS[method](deps, {
      id: jobId,
      caller: auth,
      actor: actorFromAuthContext(auth),
    });
    return respondMutation(
      message,
      toJobListRow(job, new Date(), deps.registry),
      {
        // As the jobs list answers, for the same reasons: the row carries the
        // job's last error, internal text no shared cache may replay, and that
        // text must arrive as recorded rather than shifted into a time zone.
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          [SKIP_TIMEZONE_FORMAT_HEADER]: "1",
        },
      }
    );
  });
}

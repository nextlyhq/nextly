/**
 * The approval page's routes as the running site serves them: the handlers
 * of `./page-routes` over the site's own requests, runner, operation list,
 * access decision and AI access level.
 *
 * Loaded by the route handler only when one of these routes is asked, since
 * the runner reaches the Direct API and the operation list; and built per
 * request from the container, so a reloaded site is the one decided on.
 *
 * @module api/approvals/page-wiring
 * @experimental
 */
import { placeSources } from "../../auth/cli-sign-in/place";
import { getService } from "../../di";
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import { getCachedNextly } from "../../init";
import { personHolds, personMayPerform } from "../command-door/site-actor";
import { requireRouteAuthentication } from "../route-auth";

import { liveApprovedRunDeps } from "./live";
import {
  createApprovalPageHandlers,
  dispatchApprovalPage,
  type ApprovalPageDeps,
} from "./page-routes";

/** What the handlers need, from the running site, once a session is found. */
async function liveDeps(): Promise<ApprovalPageDeps> {
  await getCachedNextly();
  return {
    runs: liveApprovedRunDeps,
    holds: personHolds,
    mayPerform: personMayPerform,
    aiAccess: () => effectiveAIAccessLevel(getService("metaService")),
    placeSources: placeSources(getService("config")),
  };
}

const handlers = createApprovalPageHandlers({
  authenticate: requireRouteAuthentication,
  load: liveDeps,
});

/**
 * Serve one of the approval page's routes, as the route table named it.
 *
 * @experimental
 */
export function handleApprovalPageRequest(
  request: Request,
  method: string,
  routeParams: Record<string, string> | undefined
): Promise<Response> {
  return dispatchApprovalPage(handlers, request, method, routeParams ?? {});
}

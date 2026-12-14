/**
 * `GET /api/environment/held`: whether the running site is held, and for a
 * held site why, how many of each kind wait, and whether the signed-in person
 * may adopt it or whom to ask. What the admin's held banner draws on every
 * page. The admin names this path in its startup request, so a page's first
 * answer is this route's, given inside that request; the banner's later
 * counts ask it on their own.
 *
 * Any signed-in caller may ask, a person or an API key: every signed-in
 * person sees the banner. The answer names no project, database or address.
 * The check is here, in the route, not left to middleware.
 *
 * @experimental With held mode.
 * @module api/environment-held
 */
import { isErrorResponse, requireAuthentication } from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { getService } from "../di/service-access";
import { currentSiteEnvironment } from "../domains/environments/current";
import { readHeldAnswer } from "../domains/environments/held/answer";
import { siteHeldGate } from "../domains/environments/held/gate";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { respondDoc } from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";

export const getHeldSite = withErrorHandler(async (req: Request) => {
  const auth = await requireAuthentication(req);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  const [state, mode] = await Promise.all([
    currentSiteEnvironment(),
    siteHeldGate.now(),
  ]);
  const answer = await readHeldAnswer({
    adapter: getService("adapter"),
    logger: getService("logger"),
    state,
    mode,
    // A key adopts nothing here: only a person is told they may.
    userId: auth.authMethod === "session" ? auth.userId : null,
  });
  // What waits changes with every send, and who may adopt with every role
  // change, so the answer is never cached.
  return respondDoc(answer, { headers: PRIVATE_NO_STORE_HEADERS });
});

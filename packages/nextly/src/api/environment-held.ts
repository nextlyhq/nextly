/**
 * `GET /api/environment/held`: whether the running site is held, and for a
 * held site why, how many of each kind wait, and whether the signed-in person
 * may adopt it or whom to ask. What the admin's held banner draws on every
 * page. The admin names this path in its startup request, so a page's first
 * answer is this route's, given inside that request; the banner's later
 * counts ask it on their own.
 *
 * Held or not, the answer also carries the site's environment facts
 * (`site`): its environment and where that came from, the config's label,
 * the stamp and the safety defaults in effect. The environment mark every
 * page draws, and its details, read them from here, so the mark and the
 * banner come from one answer and never disagree.
 *
 * Any signed-in caller may ask, a person or an API key: every signed-in
 * person sees the banner and the mark. The answer names no project, database
 * or address.
 * The check is here, in the route, not left to middleware.
 *
 * @experimental With held mode.
 * @module api/environment-held
 */
import { isErrorResponse, requireAuthentication } from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { getService } from "../di/service-access";
import { siteEmailRule } from "../domains/environments/catch-all/email-rule";
import { currentSiteEnvironment } from "../domains/environments/current";
import { readHeldAnswer } from "../domains/environments/held/answer";
import { siteHeldGate } from "../domains/environments/held/gate";
import { siteEnvironmentFacts } from "../domains/environments/settings/read-model";
import { isProductionStart } from "../init/production-start";
import { siteEnvironmentLabel } from "../route-handler/environment-label";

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
  // From the decision already in memory, and the email rule senders follow,
  // which reads the test inbox only on a site whose email goes to one: so
  // what the details say the site does is what it does.
  const site = siteEnvironmentFacts(state, {
    label: siteEnvironmentLabel(),
    productionStart: isProductionStart(),
    emailRule: await siteEmailRule.now(),
  });
  // What waits changes with every send, and who may adopt with every role
  // change, so the answer is never cached.
  return respondDoc({ ...answer, site }, { headers: PRIVATE_NO_STORE_HEADERS });
});

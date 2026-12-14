/**
 * Settings › Environments, for the admin:
 *
 *   GET   /api/environment/settings → how this site behaves
 *         (`readEnvironmentSettings`)
 *   PATCH /api/environment/test-inbox → set the test inbox, the catch-all
 *         address a staging site sends every email to: `{ "address": string
 *         | null }`, null or empty to remove it
 *   POST  /api/environment/held-sends/:id/release → send a held bulk or
 *         scheduled send now, under the site's email rule
 *   POST  /api/environment/held-sends/:id/discard → discard it
 *
 * Reading asks `read-settings`; every change asks `update-settings`, of a
 * signed-in person only, from the site's own pages, as the usage-data switch
 * does: where a staging site's email goes, and whether a newsletter goes out,
 * is a person's decision. Each check is here, in the route, before anything
 * is read or written, and each change is recorded in the activity log.
 *
 * @module api/environment-settings
 * @experimental
 */

import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import {
  isErrorResponse,
  requireAnyPermission,
  type AuthContext,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext } from "../auth/request-actor";
import { getService } from "../di/service-access";
import {
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
} from "../domains/auth/system-write-policy";
import {
  discardHeldSend,
  releaseHeldSend,
  type HeldSendDecisionDeps,
} from "../domains/environments/bulk-sends/decide";
import { sendsNowIn } from "../domains/environments/bulk-sends/declare";
import { isHeldSendId } from "../domains/environments/bulk-sends/store";
import { currentSiteEnvironment } from "../domains/environments/current";
import { readHeldAnswer } from "../domains/environments/held/answer";
import { siteHeldGate } from "../domains/environments/held/gate";
import { readEnvironmentSettings } from "../domains/environments/settings/read-model";
import {
  changeTestInbox,
  testInboxChangeMessage,
} from "../domains/environments/settings/test-inbox";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { isProductionStart } from "../init/production-start";
import { getHandlerConfig } from "../route-handler/handler-config";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { readJsonBody } from "./read-json-body";
import { respondDoc, respondMutation } from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/** The one change the test inbox route takes. */
const ChangeTestInbox = z
  .object({ address: z.string().max(320).nullable() })
  .strict();

/** How many times a change that lost a deadlock is run again. */
const LOST_RACE_RETRIES = 3;

/**
 * The caller, if it may update settings and is a signed-in person changing
 * them from the site's own pages: every change on this page asks this, before
 * its body is read.
 */
async function personWhoMayChange(
  req: Request,
  reason: string
): Promise<AuthContext> {
  const auth = await requireAnyPermission(req, [
    ...SYSTEM_WRITE_POLICY.settings.update.anyOf,
  ]);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  if (auth.authMethod !== "session") {
    throw NextlyError.personOnly({
      doing: "change the site's environment settings",
      logContext: { reason: "session-only", route: "environment" },
    });
  }
  const crossSite = crossSiteSessionWrite(req, req.method, auth, reason);
  if (crossSite !== null) throw crossSite;
  return auth;
}

/** The site's own name for its environment, as System health reads it. */
function environmentLabel(): string | null {
  const label = getHandlerConfig()?.admin?.environment?.label;
  return typeof label === "string" && label.trim() !== "" ? label : null;
}

/** One transaction on the site's adapter, run again where it loses a deadlock. */
function siteTransaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
  return getService("adapter").transaction(tx => work(tx.getDrizzle()), {
    retryCount: LOST_RACE_RETRIES,
  });
}

/**
 * GET /api/environment/settings
 *
 * @experimental
 */
export const getEnvironmentSettings = withErrorHandler(async (req: Request) => {
  const auth = await requireAnyPermission(req, [
    ...SYSTEM_READ_POLICY.settings.read.anyOf,
  ]);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  await getCachedNextly();
  const [state, mode] = await Promise.all([
    currentSiteEnvironment(),
    siteHeldGate.now(),
  ]);
  const held = await readHeldAnswer({
    adapter: getService("adapter"),
    logger: getService("logger"),
    state,
    mode,
    // A key adopts nothing here: only a person is told they may.
    userId: auth.authMethod === "session" ? auth.userId : null,
  });
  const view = await readEnvironmentSettings({
    state,
    held,
    sendsNow: sendsNowIn(state, mode),
    meta: getService("metaService"),
    label: environmentLabel(),
    productionStart: isProductionStart(),
  });
  // What waits and what is held change with every send: never cached.
  return respondDoc(view, { headers: PRIVATE_NO_STORE_HEADERS });
});

/**
 * PATCH /api/environment/test-inbox
 *
 * @experimental
 */
export const updateTestInbox = withErrorHandler(async (req: Request) => {
  const auth = await personWhoMayChange(req, "test-inbox-cross-site");
  const body = await readJsonBody(req, { route: "environment-test-inbox" });
  const parsed = ChangeTestInbox.safeParse(body);
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);

  await getCachedNextly();
  const result = await changeTestInbox(
    { meta: getService("metaService"), transaction: siteTransaction },
    { address: parsed.data.address, actor: actorFromAuthContext(auth) }
  );
  // Said under the email rule in effect, so a removal never promises the log
  // on a site whose config sends email normally.
  const { defaults } = await currentSiteEnvironment();
  return respondMutation(testInboxChangeMessage(result, defaults.email), {
    address: result.address,
  });
});

/** What a held send's release and discard read and write through. */
function heldSendDeps(): HeldSendDecisionDeps {
  return {
    meta: getService("metaService"),
    held: async () => (await siteHeldGate.now()).held,
    transaction: siteTransaction,
    logger: getService("logger"),
  };
}

/** The held send a route names, refused before anything is read where it can't be one. */
function heldSendIdOf(id: string): string {
  if (!isHeldSendId(id)) {
    throw NextlyError.notFound({ message: "That send isn't held any more." });
  }
  return id;
}

/**
 * The route that acts on a held send: `decide` releases or discards it, and
 * `done` says so. A person who may change settings, a well-formed id, then
 * the decision, in that order.
 */
function heldSendRoute(
  decide: typeof releaseHeldSend,
  done: string
): (req: Request, id: string) => Promise<Response> {
  return (req, id) =>
    withErrorHandler(async (request: Request) => {
      const auth = await personWhoMayChange(request, "held-send-cross-site");
      const heldId = heldSendIdOf(id);
      await getCachedNextly();
      const send = await decide(
        heldSendDeps(),
        heldId,
        actorFromAuthContext(auth)
      );
      return respondMutation(`${done}: ${send.title}.`, { id: send.id });
    })(req);
}

/**
 * POST /api/environment/held-sends/:id/release
 *
 * @experimental
 */
export const releaseHeldSendRoute = heldSendRoute(releaseHeldSend, "Released");

/**
 * POST /api/environment/held-sends/:id/discard
 *
 * @experimental
 */
export const discardHeldSendRoute = heldSendRoute(discardHeldSend, "Discarded");

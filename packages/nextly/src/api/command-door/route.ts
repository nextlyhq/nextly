/**
 * The command door: `POST {api}/command`, where the command line and the
 * agents it signs in reach a live site, and every path beneath it.
 *
 * Each call passes these checks, in this order, and the first that refuses
 * answers:
 *
 * 1. AI access is Off, or `NEXTLY_AI=off` or the config's `ai: "off"` holds
 *    it there: 404, for every path and verb under `/command`, before anything
 *    else is read, so a shut door answers as an address nothing serves.
 * 2. A browser's request from another site: an `Origin` that is not the
 *    site's own, or `Sec-Fetch-Site: cross-site` or `same-site`, gets 403. A
 *    request with no `Origin` is allowed, as the command line sends none.
 *    `GET /command/discovery` is answered here, after the client's own
 *    limit and with no token: the discovery document (`./discovery`), which
 *    holds nothing about anyone.
 * 3. The protocol version the call names (`Nextly-Protocol-Version`): one
 *    the site does not serve, or none, is 400, naming the versions it serves
 *    and which side to upgrade.
 * 4. The client's calls, and its wait after failed authentication: 429 with
 *    `Retry-After`.
 * 5. Authentication, by bearer token alone (`./authenticate`): a CLI
 *    sign-in, an agent pass or an API key, else 401 with
 *    `WWW-Authenticate: Bearer`. A refused token counts toward the client's
 *    failed-authentication wait.
 * 6. The credential's and the person's calls: 429 with `Retry-After`.
 * 7. Only then the door's own paths: `POST /command`, and
 *    `GET /command/caller`, which names who the token acts for and the
 *    site's environment, held state and schema version (`./caller`),
 *    and the caller's own approval requests under `/command/approvals`
 *    (`../approvals/requester-routes`);
 *    any other path under it is 404 and any other verb 405, so an
 *    unauthenticated caller learns nothing of the door's shape. A body
 *    declared larger than the door's limit is 413 before it is read.
 * 8. The operation the call names runs through the one run path, as the
 *    caller, under the AI access level read in check 1 (`./run`); or the
 *    plan it sends, several operations approved once (`./plan`), each of
 *    which counts as a call against the caller's limits of check 6.
 *
 * Every answer carries `Cache-Control: no-store`, and none carries a CORS
 * header, whatever `security.cors` allows elsewhere: the route handler takes
 * these requests before its CORS and REST limit layers. When the limit store
 * cannot answer, the door refuses with 503 rather than let calls through
 * uncounted. A token is never logged or returned.
 *
 * @module api/command-door/route
 * @experimental
 */
import { createCliCredentialService } from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { acceptedOwnOrigin, validateOrigin } from "../../auth/csrf/validate";
import { requireApiKeyAuth } from "../../auth/middleware";
import { getService } from "../../di";
import type { AgentChangeLimit } from "../../domains/agent-access/limits/agent-changes";
import { aiTurnedOff } from "../../domains/ai/ai-switch";
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import {
  createCommandDoorLimits,
  type CommandDoorLimits,
  type CommandDoorLimitVerdict,
} from "../../domains/limits/command-door-limits";
import type { MetaService } from "../../domains/meta/services/meta-service";
import {
  genericPublicMessage,
  NEXTLY_ERROR_STATUS,
} from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import { env } from "../../lib/env";
import { getCoreVersion } from "../../plugins/core-version";
import {
  siteAgentChangeLimit,
  siteLimiterDeps,
} from "../../plugins/limits/plugin-limits";
import { ensureServicesInitialized } from "../../route-handler";
import { approvalRequestsOn } from "../approvals/live";
import {
  answerApprovals,
  isApprovalsPath,
} from "../approvals/requester-routes";
import { respondData } from "../response-shapes";
import { withErrorHandler } from "../with-error-handler";

import {
  authenticateAtCommandDoor,
  type CommandDoorAuthentication,
  type CommandDoorAuthenticators,
  type CommandDoorCaller,
} from "./authenticate";
import {
  callerAnswer,
  isCallerPath,
  type CommandDoorSiteStateDeps,
} from "./caller";
import {
  COMMAND_DOOR_LIMITS,
  DISCOVERY_PATH,
  discoveryDocument,
} from "./discovery/document";
import {
  PROTOCOL_VERSION_HEADER,
  protocolVersionRefusal,
} from "./discovery/protocol";
import { runPlanAtCommandDoor } from "./plan";
import {
  commandDoorCallOf,
  runAtCommandDoor,
  type CommandDoorAccess,
  type CommandDoorRunDeps,
} from "./run";
import type { CommandDoorSiteReads } from "./site-state";

/** An authentication that found no caller. */
type RefusedAuthentication = Extract<CommandDoorAuthentication, { ok: false }>;

/** The one verb the door's one path takes. */
const DOOR_METHOD = "POST";

/** What the door reads, counts and runs through, from the running site. */
export interface CommandDoorDeps
  extends CommandDoorAuthenticators,
    CommandDoorRunDeps,
    CommandDoorSiteStateDeps {
  meta: Pick<MetaService, "getEntry">;
  limits: CommandDoorLimits;
  /** What agents may change on a live site, whichever door they come through. */
  changes: AgentChangeLimit;
  /** Whether the site's configuration allows phone sign-in, for the discovery document. */
  phoneSignInAllowed: () => boolean;
}

/** The door's answer while it is shut: the plain not-found of any address. */
function shut(reason: string): NextlyError {
  return NextlyError.notFound({ logContext: { reason } });
}

/**
 * Whether a browser sent this from a page of another site. `Sec-Fetch-Site`
 * names a cross-site or same-site sender directly (Fetch Metadata); `Origin`,
 * when sent, must be the site's own, judged as every origin check here judges
 * it. A request with neither header is not a browser's, and is not refused.
 */
function fromAnotherSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (site === "cross-site" || site === "same-site") return true;
  return req.headers.get("origin") !== null && !validateOrigin(req, []);
}

/** A limit's refusal, or null when it admitted the call. */
function limitRefusal(
  verdict: CommandDoorLimitVerdict,
  limit: string
): NextlyError | null {
  if (verdict.status === "admitted") return null;
  if (verdict.status === "refused") {
    return NextlyError.rateLimited({
      // Whole seconds, at least one, as `Retry-After` takes them.
      retryAfterSeconds: Math.max(1, Math.ceil(verdict.retryAfterMs / 1000)),
      logContext: { reason: "command-door-limit", limit },
    });
  }
  // Fails closed: a door that let calls through uncounted while its store
  // is away would be open to anyone for as long as the outage lasts.
  return NextlyError.serviceUnavailable({
    publicMessage: "Please try again shortly.",
    logContext: { reason: "command-door-limit-store-unavailable", limit },
  });
}

/**
 * The answer as the door sends it: never stored by a cache, the bearer
 * challenge on a 401 (RFC 6750: an `invalid_token` error when a token was
 * presented, none when it was not), and the one verb on a 405.
 */
function finished(req: Request, response: Response): Response {
  response.headers.set("cache-control", "no-store");
  if (response.status === 401) {
    response.headers.set(
      "www-authenticate",
      req.headers.get("authorization") === null
        ? "Bearer"
        : 'Bearer error="invalid_token"'
    );
  }
  if (response.status === 405) response.headers.set("allow", DOOR_METHOD);
  return response;
}

/**
 * Refuse a call before anyone is asked who they are: while AI access is Off
 * (check 1), and from another site's browser (check 2). Answers the level
 * in force and whether the AI lock holds it, which the call's run is held
 * to: read once per call, so a change applies to the next call.
 */
async function refuseWhileShut(
  req: Request,
  meta: CommandDoorDeps["meta"]
): Promise<CommandDoorAccess> {
  const { level, lockedBy } = await effectiveAIAccessLevel(meta);
  if (level === "off") throw shut("command-door-ai-access-off");
  if (fromAnotherSite(req)) {
    throw NextlyError.originRefused({
      logContext: { reason: "command-door-browser-request" },
    });
  }
  return { level, locked: lockedBy !== null };
}

/**
 * The refusal of a call whose bearer token did not authenticate: a refused
 * API key as API key authentication answered it, an expired CLI token asked
 * to be renewed, and anything else asked only to authenticate. Which way a
 * token failed is for the log.
 */
function unauthenticated(refused: RefusedAuthentication): NextlyError {
  if (refused.reason === "api-key-refused") return refused.refusal;
  const logContext = { reason: `command-door-${refused.reason}` };
  return refused.reason === "expired"
    ? NextlyError.tokenExpired({ logContext })
    : NextlyError.authRequired({ logContext });
}

/** Whether a refused authentication counts toward the client's wait. */
function countsAsFailed(refused: RefusedAuthentication): boolean {
  if (refused.reason === "no-bearer") return false;
  // A key past its own limit, or keys that could not be checked, is no
  // guess at a token.
  if (refused.reason === "api-key-refused") {
    return refused.refusal.statusCode === NEXTLY_ERROR_STATUS.AUTH_REQUIRED;
  }
  return true;
}

/** The ids a caller's limits count by: its credential's, and its person's. */
function limitedAs(caller: CommandDoorCaller): {
  credentialId: string;
  userId: string;
} {
  return caller.kind === "api-key"
    ? { credentialId: caller.key.apiKeyId, userId: caller.key.userId }
    : {
        credentialId: caller.credential.credentialId,
        userId: caller.credential.userId,
      };
}

/**
 * The credential a call is made with, once its client's limit, its bearer
 * token and its caller's limits have admitted it (checks 3 to 5).
 */
async function admittedCaller(
  req: Request,
  deps: CommandDoorDeps
): Promise<CommandDoorCaller> {
  const { limits } = deps;
  const before = await limits.beforeAuthentication(req);
  const tooMany = limitRefusal(before, "client");
  if (tooMany) throw tooMany;

  const authenticated = await authenticateAtCommandDoor(req, deps);
  if (!authenticated.ok) {
    if (countsAsFailed(authenticated)) {
      await limits.authenticationFailed(before.client);
    }
    throw unauthenticated(authenticated);
  }

  const spent = limitRefusal(
    await limits.forCaller(limitedAs(authenticated.caller)),
    "caller"
  );
  if (spent) throw spent;
  return authenticated.caller;
}

/**
 * Counts `calls` more against `caller`'s credential and person, one at a
 * time, and refuses at the first that finds no room, as the admitted call was
 * counted: a plan of N operations counts as N calls. Calls counted before a
 * refusal stay counted, as a refused single call's does.
 */
async function spendCalls(
  limits: CommandDoorLimits,
  caller: CommandDoorCaller,
  calls: number
): Promise<void> {
  for (let counted = 0; counted < calls; counted++) {
    const spent = limitRefusal(
      await limits.forCaller(limitedAs(caller)),
      "caller"
    );
    if (spent) throw spent;
  }
}

/**
 * The door's answer to an admitted caller: its one path and verb (check 6),
 * then the operation the call names, run as the caller at the AI access
 * level and lock read for this call (check 7).
 */
async function answerAdmitted(
  req: Request,
  params: readonly string[],
  caller: CommandDoorCaller,
  access: CommandDoorAccess,
  deps: CommandDoorDeps
): Promise<Response> {
  if (isCallerPath(params) && req.method === "GET") {
    return callerAnswer(caller, deps);
  }
  // The caller's own approval requests: list, read and withdraw.
  if (isApprovalsPath(params) && deps.approvals !== undefined) {
    return answerApprovals(req, params, caller, deps.approvals);
  }
  if (params.length !== 1) {
    throw NextlyError.notFound({
      logContext: { reason: "command-door-unknown-path" },
    });
  }
  if (req.method !== DOOR_METHOD) {
    throw new NextlyError({
      code: "METHOD_NOT_ALLOWED",
      publicMessage: genericPublicMessage("METHOD_NOT_ALLOWED"),
    });
  }
  if (declaredLength(req) > COMMAND_DOOR_LIMITS.requestBytes) {
    throw new NextlyError({
      code: "PAYLOAD_TOO_LARGE",
      publicMessage: `The request is larger than the ${COMMAND_DOOR_LIMITS.requestBytes} bytes this door takes.`,
      logContext: { reason: "command-door-request-too-large" },
    });
  }
  const call = await commandDoorCallOf(req);
  const context = {
    caller,
    access,
    origin: acceptedOwnOrigin(req),
    deps,
    changes: deps.changes,
  };
  if ("plan" in call) {
    return runPlanAtCommandDoor(call, {
      ...context,
      spend: calls => spendCalls(deps.limits, caller, calls),
    });
  }
  return runAtCommandDoor(call, context);
}

/**
 * The body size a request declares in `Content-Length`, or 0 where it
 * declares none it can be read by: the limit the discovery document states
 * is held to what the caller says it sends, before the body is read.
 */
function declaredLength(req: Request): number {
  const length = Number(req.headers.get("content-length") ?? "0");
  return Number.isFinite(length) && length > 0 ? length : 0;
}

/** Whether `req` asks for the discovery document: `GET {api}/command/discovery`. */
function asksForDiscovery(req: Request, params: readonly string[]): boolean {
  return (
    req.method === "GET" &&
    params.length === DISCOVERY_PATH.length &&
    DISCOVERY_PATH.every((segment, index) => params[index] === segment)
  );
}

/**
 * The discovery document, once the client's own limit has admitted the
 * call. No token is asked for: it is what a command line reads before it
 * signs in, and it says nothing about any person. The site's own origin is
 * its sign-in issuer, as the command line keys its sign-ins.
 */
async function discoveryAnswer(
  req: Request,
  deps: CommandDoorDeps
): Promise<Response> {
  const tooMany = limitRefusal(
    await deps.limits.beforeAuthentication(req),
    "client"
  );
  if (tooMany) throw tooMany;
  const list = await deps.operations();
  return respondData(
    discoveryDocument({
      version: getCoreVersion(),
      issuer: acceptedOwnOrigin(req),
      phoneSignIn: deps.phoneSignInAllowed(),
      operations: list.operations,
    })
  );
}

/**
 * The door over the dependencies `deps` gives, asked for only once the
 * request has passed the AI lock, so a site locked off starts nothing for it.
 *
 * @experimental
 */
export function createCommandDoor(
  deps: () => Promise<CommandDoorDeps>
): (req: Request, params: readonly string[]) => Promise<Response> {
  const handled = withErrorHandler(
    async (req: Request, params: readonly string[]): Promise<Response> => {
      if (aiTurnedOff()) throw shut("command-door-ai-locked");
      const site = await deps();
      const access = await refuseWhileShut(req, site.meta);
      if (asksForDiscovery(req, params)) return discoveryAnswer(req, site);
      const unserved = protocolVersionRefusal(
        req.headers.get(PROTOCOL_VERSION_HEADER)
      );
      if (unserved) throw unserved;
      const caller = await admittedCaller(req, site);
      return answerAdmitted(req, params, caller, access, site);
    },
    // A bearer token alone is read (`./authenticate`), and check 2 refuses
    // another site's browser itself.
    { readsNoSession: true }
  );
  return async (req, params) => finished(req, await handled(req, params));
}

/**
 * The running site's reads for the caller answer (`./site-state`), loaded
 * only when a caller asks who they are: the environment service and the held
 * gate reach much of the start. A load that fails is a read that fails, which
 * the answer leaves out.
 */
function lazySiteReads(): CommandDoorSiteReads {
  const reads = async () => (await import("./site-state")).commandDoorSiteReads;
  return {
    environment: async () => (await reads()).environment(),
    held: async () => (await reads()).held(),
    schemaVersion: async () => (await reads()).schemaVersion(),
    warn: (message, context) => getService("logger").warn(message, context),
  };
}

/**
 * The running site's dependencies, built per request so a rotated secret or
 * a reloaded configuration applies at once. Starts the site first: a call to
 * the door presents no session, so nothing else starts it on a cold handler.
 */
async function liveDeps(): Promise<CommandDoorDeps> {
  await ensureServicesInitialized();
  const adapter = getService("adapter");
  return {
    meta: getService("metaService"),
    credentials: createCliCredentialService({
      store: cliCredentialStore(adapter),
      secret: env.NEXTLY_SECRET ?? "",
    }),
    apiKeys: requireApiKeyAuth,
    limits: createCommandDoorLimits(siteLimiterDeps()),
    changes: siteAgentChangeLimit(),
    // Read per call, so the document follows a configuration reloaded since.
    phoneSignInAllowed: () =>
      getService("config").agents?.phoneSignIn !== false,
    // Loaded once a call is admitted: the operation list and the Direct API
    // reach most of the service graph.
    operations: async () => (await import("./site-actor")).siteOperationList(),
    actorFor: async caller =>
      (await import("./site-actor")).siteActorFor(adapter)(caller),
    siteState: lazySiteReads(),
    // The run record the jobs runner and the command line share, so a run started here is the
    // one `nextly jobs` follows.
    runs: () => getService("dataRuns"),
    // Where a run that needs the approval page is held, on the site's own database.
    approvals: () => approvalRequestsOn(adapter, () => getService("dataRuns")),
  };
}

/**
 * Serve a request under `{api}/command`, `params` being its path below the
 * API's base (`["command", ...]`).
 *
 * @experimental
 */
export const serveCommandDoor = createCommandDoor(liveDeps);

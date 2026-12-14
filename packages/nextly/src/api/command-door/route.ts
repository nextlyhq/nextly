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
 * 3. The client's calls, and its wait after failed authentication: 429 with
 *    `Retry-After`.
 * 4. Authentication, by bearer token alone (`./authenticate`): 401 with
 *    `WWW-Authenticate: Bearer`. A refused token counts toward the client's
 *    failed-authentication wait.
 * 5. The credential's and the person's calls: 429 with `Retry-After`.
 * 6. Only then the door's own paths: `POST /command`; any other path under
 *    it is 404 and any other verb 405, so an unauthenticated caller learns
 *    nothing of the door's shape.
 *
 * The door offers no operation yet, so a call that passes every check is
 * answered that no operation runs through it.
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
import {
  createCliCredentialService,
  type CliCredentialService,
  type VerifiedCliCredential,
} from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { validateOrigin } from "../../auth/csrf/validate";
import { getService } from "../../di";
import { aiTurnedOff } from "../../domains/ai/ai-switch";
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import {
  createCommandDoorLimits,
  type CommandDoorLimits,
  type CommandDoorLimitVerdict,
} from "../../domains/limits/command-door-limits";
import type { MetaService } from "../../domains/meta/services/meta-service";
import { genericPublicMessage } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import { env } from "../../lib/env";
import { siteLimiterDeps } from "../../plugins/limits/plugin-limits";
import { ensureServicesInitialized } from "../../route-handler";
import { withErrorHandler } from "../with-error-handler";

import { authenticateAtCommandDoor } from "./authenticate";

/** The one verb the door's one path takes. */
const DOOR_METHOD = "POST";

/** What the door reads and counts through, from the running site. */
export interface CommandDoorDeps {
  meta: Pick<MetaService, "getEntry">;
  credentials: Pick<CliCredentialService, "verify">;
  limits: CommandDoorLimits;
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
 * (check 1), and from another site's browser (check 2).
 */
async function refuseWhileShut(
  req: Request,
  meta: CommandDoorDeps["meta"]
): Promise<void> {
  const { level } = await effectiveAIAccessLevel(meta);
  if (level === "off") throw shut("command-door-ai-access-off");
  if (fromAnotherSite(req)) {
    throw NextlyError.originRefused({
      logContext: { reason: "command-door-browser-request" },
    });
  }
}

/**
 * The credential a call is made with, once its client's limit, its bearer
 * token and its caller's limits have admitted it (checks 3 to 5).
 */
async function admittedCaller(
  req: Request,
  { credentials, limits }: Omit<CommandDoorDeps, "meta">
): Promise<VerifiedCliCredential> {
  const before = await limits.beforeAuthentication(req);
  const tooMany = limitRefusal(before, "client");
  if (tooMany) throw tooMany;

  const caller = await authenticateAtCommandDoor(req, credentials);
  if (!caller.ok) {
    if (caller.reason !== "no-bearer") {
      await limits.authenticationFailed(before.client);
    }
    // Which way a token failed is for the log; the caller is told only to
    // authenticate, or, for an expired token, to renew it.
    const logContext = { reason: `command-door-${caller.reason}` };
    throw caller.reason === "expired"
      ? NextlyError.tokenExpired({ logContext })
      : NextlyError.authRequired({ logContext });
  }

  const { credentialId, userId } = caller.credential;
  const spent = limitRefusal(
    await limits.forCaller({ credentialId, userId }),
    "caller"
  );
  if (spent) throw spent;
  return caller.credential;
}

/**
 * The door's answer to an admitted caller (check 6): its one path and verb,
 * which runs no operation yet.
 */
function answerAdmitted(
  req: Request,
  params: readonly string[],
  credential: VerifiedCliCredential
): never {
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
  throw NextlyError.notFound({
    message: "No operation runs through this door.",
    logContext: {
      reason: "command-door-no-operations",
      credentialId: credential.credentialId,
    },
  });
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
      const { meta, ...rest } = await deps();
      await refuseWhileShut(req, meta);
      return answerAdmitted(req, params, await admittedCaller(req, rest));
    }
  );
  return async (req, params) => finished(req, await handled(req, params));
}

/**
 * The running site's dependencies, built per request so a rotated secret or
 * a reloaded configuration applies at once. Starts the site first: a call to
 * the door presents no session, so nothing else starts it on a cold handler.
 */
async function liveDeps(): Promise<CommandDoorDeps> {
  await ensureServicesInitialized();
  return {
    meta: getService("metaService"),
    credentials: createCliCredentialService({
      store: cliCredentialStore(getService("adapter")),
      secret: env.NEXTLY_SECRET ?? "",
    }),
    limits: createCommandDoorLimits(siteLimiterDeps()),
  };
}

/**
 * Serve a request under `{api}/command`, `params` being its path below the
 * API's base (`["command", ...]`).
 *
 * @experimental
 */
export const serveCommandDoor = createCommandDoor(liveDeps);

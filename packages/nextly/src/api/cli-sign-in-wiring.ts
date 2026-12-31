/**
 * The command line's sign-in routes as the running site serves them: the
 * handlers of `./cli-sign-in` built over the site's own database, its
 * signing secret, its limit store, its configuration, its audit trail and
 * the plugins' auth hooks an admin sign-in runs (@experimental).
 *
 * Built per request from the container, so a configuration reload or a
 * rotated secret applies at once, and nothing is read before the site has
 * started.
 *
 * @module api/cli-sign-in-wiring
 */
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../auth/cli-credentials/service";
import { cliCredentialStore } from "../auth/cli-credentials/store";
import { cliSignInRequestStore } from "../auth/cli-sign-in/database-store";
import { placeSources } from "../auth/cli-sign-in/place";
import { createCliSignInService } from "../auth/cli-sign-in/service";
import { buildAuthRouterDeps } from "../auth/handlers/deps-bridge";
import { RateLimiter } from "../auth/middleware/rate-limiter";
import { container, getService } from "../di";
import { buildAuditLogWriter } from "../domains/audit/audit-log-writer";
import { effectiveAIAccessLevel } from "../domains/command-door/ai-access-setting";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { env } from "../lib/env";
import { ensureServicesInitialized } from "../route-handler";
import { readProxyTrustSettings } from "../utils/proxy-trust";

import {
  createCliSignInHandlers,
  dispatchCliSignIn,
  runAfterLoginHooks,
  type CliSignInRouteDeps,
} from "./cli-sign-in";
import { requireRouteAuthentication } from "./route-auth";

/**
 * The site's signing secret. Read per request, and required: the sign-in's
 * codes and tokens are hashed and signed under keys derived from it, and
 * without one they would be forgeable.
 */
function signingSecret(): string {
  const secret = env.NEXTLY_SECRET;
  if (!secret) {
    throw NextlyError.internal({
      logContext: {
        reason: "cli-sign-in-no-secret",
        remedy:
          "Set NEXTLY_SECRET: the command line's sign-in is signed with keys derived from it.",
      },
    });
  }
  return secret;
}

/**
 * The command line's credentials, over the running site's own database and
 * secret. Asked for once the site has started.
 */
export function liveCliCredentials(): CliCredentialService {
  return createCliCredentialService({
    store: cliCredentialStore(getService("adapter")),
    secret: signingSecret(),
  });
}

/** What the handlers need, from the running site. */
async function liveDeps(): Promise<CliSignInRouteDeps> {
  await getCachedNextly();
  const adapter = getService("adapter");
  const config = getService("config");
  const secret = signingSecret();
  const credentials = liveCliCredentials();
  return {
    signIns: createCliSignInService({
      store: cliSignInRequestStore(adapter),
      credentials,
      secret,
      // Read per call, so a sign-in started before the setting changed is
      // refused at its next step.
      phoneSignInAllowed: () => config.agents?.phoneSignIn !== false,
    }),
    credentials,
    auditLog: buildAuditLogWriter(getService as (name: string) => unknown),
    codeEntryLimiter: new RateLimiter(getService("coreRateLimitStore")),
    proxyTrust: readProxyTrustSettings(() => container.get("config")),
    placeSources: placeSources(config),
    allowedOrigins: env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? [],
    authenticate: requireRouteAuthentication,
    aiAccess: () => effectiveAIAccessLevel(getService("metaService")),
    emailOf: async userId => {
      const [row] = await adapter.select<{ email?: unknown }>("users", {
        columns: ["email"],
        where: { and: [{ column: "id", op: "=", value: userId }] },
        limit: 1,
      });
      return typeof row?.email === "string" ? row.email : null;
    },
    // The admin sign-in's own registry of plugin hooks, each bound to its
    // plugin's context, built only for a sign-in that finished.
    afterLogin: userId =>
      runAfterLoginHooks(
        buildAuthRouterDeps(getService as (name: string) => unknown),
        userId
      ),
  };
}

const handlers = createCliSignInHandlers(liveDeps);

/**
 * Serve one of the command line's sign-in routes, as the route table named
 * it, booting the site first whatever the request carries. A sign-in's
 * start, poll, exchange and renewal present neither a session nor a bearer
 * token by design, so the route handler's credential-gated boot never runs
 * for them, and on a cold handler they would reach services nothing had
 * started.
 */
export async function handleCliSignInRequest(
  request: Request,
  method: string,
  routeParams: Record<string, string> | undefined
): Promise<Response> {
  await ensureServicesInitialized();
  return dispatchCliSignIn(handlers, request, method, routeParams ?? {});
}

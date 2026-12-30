/**
 * The command line's sign-in to a site, and a person's list of their
 * command line sign-ins and agent passes (@experimental).
 *
 * Three callers, kept apart:
 *
 * - **The command line**, holding no session: it starts a sign-in, exchanges
 *   a browser sign-in's code with its PKCE verifier, polls a phone sign-in,
 *   renews its sign-in, and signs out. What it proves is a secret only it
 *   holds (the verifier, the poll token, the refresh token, the access
 *   token), never a cookie.
 * - **The sign-in pages**, which only a person signed in to the admin may
 *   use, from the site's own origin: an API key cannot approve a command
 *   line, and a page on another site cannot approve one with the person's
 *   cookie. Entering a phone code is limited per person and per address.
 * - **The person's list**, also a signed-in person only: their sign-ins and
 *   agent passes, each revocable at once.
 *
 * The command line also asks here for an agent pass, made from its own
 * sign-in for an agent it runs: the sign-in's bearer access token is the
 * subject the pass is exchanged from (as in OAuth 2.0 token exchange), and
 * the pass is issued only from a person's own sign-in, never from another
 * pass, and never while the site's AI access is Off.
 *
 * A finished sign-in is recorded on the sign-in audit trail under its own
 * strategy, `cli-browser` or `cli-phone`, naming the person on success and
 * no one on failure, as every sign-in is. A successful one first runs the
 * plugins' `afterLogin` hooks, as an admin sign-in does, to notify only:
 * `beforeLogin` and `afterAuthenticate` ran when the approver signed in to
 * the admin. A poll still waiting records nothing. No token is ever logged
 * or put in an error.
 *
 * @module api/cli-sign-in
 */
import { z } from "zod";

import { agentNameOf } from "../auth/cli-credentials/purposes";
import type {
  CliCredentialService,
  CliSignInTokens,
  HeldCliCredential,
} from "../auth/cli-credentials/service";
import { approximatePlace, type PlaceSources } from "../auth/cli-sign-in/place";
import {
  CLI_SIGN_IN_STRATEGIES,
  type CliSignInDetails,
  type CliSignInRefusal,
  type CliSignInService,
} from "../auth/cli-sign-in/service";
import { validateOrigin } from "../auth/csrf/validate";
import type { AuthContext } from "../auth/middleware";
import type { RateLimiter } from "../auth/middleware/rate-limiter";
import type { CompleteLoginDeps } from "../auth/plugin-auth-api";
import type { AIAccessLevel } from "../domains/ai/ai-contract";
import type { AuditLogWriter } from "../domains/audit/audit-log-writer";
import { auditReason } from "../domains/audit/audit-reasons";
import { recordConnectionsEnded } from "../domains/command-door/ai-access-activity";
import { agentPassIssuanceRefusal } from "../domains/command-door/door-level";
import { SIGN_INS_SOURCE } from "../domains/connected/core-sources";
import { admitCliSignInCodeEntry } from "../domains/limits/cli-sign-in-code-entry";
import { NextlyError } from "../errors/nextly-error";
import { getNextlyLogger } from "../observability/logger";
import type { AuthUser } from "../types/auth";
import { getTrustedClientIp } from "../utils/get-trusted-client-ip";
import type { ProxyTrustSettings } from "../utils/proxy-trust";

import { readBoundedJsonBody } from "./read-json-body";
import {
  privateToSession,
  respondAction,
  respondData,
  respondDoc,
  respondList,
  respondMutation,
} from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";

/** Where the admin's sign-in pages are, for the command line to open. */
const CLI_SIGN_IN_PAGES = {
  browser: "/admin/cli-sign-in",
  phone: "/admin/cli-sign-in/code",
} as const;

/** What the handlers are built from. */
export interface CliSignInRouteDeps {
  signIns: CliSignInService;
  credentials: CliCredentialService;
  auditLog: Pick<AuditLogWriter, "write">;
  /** Counts phone code entries in the site's limit store. */
  codeEntryLimiter: RateLimiter;
  proxyTrust: ProxyTrustSettings;
  /** Whose location headers the approximate place is read from. */
  placeSources: PlaceSources;
  allowedOrigins: string[];
  /**
   * The site's AI access level in force, and the lock holding it at Off,
   * read on every request for an agent pass.
   */
  aiAccess: () => Promise<{ level: AIAccessLevel; lockedBy: string | null }>;
  /** The verified caller of a request: a session or an API key. */
  authenticate: (request: Request) => Promise<AuthContext>;
  /**
   * The email of the person a sign-in was made for, so the command line can
   * say who it is signed in as; null when the account cannot be read.
   */
  emailOf?: (userId: string) => Promise<string | null>;
  /**
   * Runs the plugins' `afterLogin` hooks for the person a sign-in was just
   * made for.
   */
  afterLogin: (userId: string) => Promise<void>;
}

/**
 * Run the plugins' `afterLogin` hooks for a finished command line sign-in:
 * the registry an admin sign-in runs them from, handed the account as it is
 * stored. An account no longer there is told of nothing.
 */
export async function runAfterLoginHooks(
  auth: Pick<CompleteLoginDeps, "authHooks" | "pluginCtx" | "findUserById">,
  userId: string
): Promise<void> {
  if (auth.authHooks.isEmpty) return;
  const user = await auth.findUserById(userId);
  if (user === null) return;
  await auth.authHooks.runAfterLogin(
    {
      id: user.id as AuthUser["id"],
      email: user.email,
      name: user.name,
      image: user.image,
    },
    auth.pluginCtx
  );
}

/** The longest machine or system name read from the command line. */
const DEVICE_TEXT = z.string().max(200).nullable().optional();

const deviceSchema = z.object({ machine: DEVICE_TEXT, system: DEVICE_TEXT });

const startBrowserSchema = deviceSchema.extend({
  codeChallenge: z.string().max(200),
  redirectUri: z.string().max(200),
  state: z.string().max(200),
});

const exchangeSchema = z.object({
  code: z.string().max(200),
  codeVerifier: z.string().max(200),
});

const pollSchema = z.object({ pollToken: z.string().max(200) });
const codeSchema = z.object({ code: z.string().max(40) });
const renewSchema = z.object({ refreshToken: z.string().max(400) });

/**
 * What the command line says of the agent a pass is for: its name, as the
 * agent's own environment names it ("Claude Code"), and the machine. A name
 * left out, blank or all spaces is an unknown agent. No control characters,
 * since the name is shown on the person's list and in the activity log.
 */
const agentPassSchema = z.object({
  agentName: z
    .string()
    .max(100)
    .regex(/^[^\p{Cc}]*$/u)
    .transform(name => name.trim() || null)
    .nullable()
    .optional(),
  machine: DEVICE_TEXT,
});

/** A body read and parsed, or a validation error naming no value. */
/**
 * The most any sign-in step's body holds: a few short fields. Read no
 * further than this, so a body a public step is sent is refused before it
 * is all buffered, whatever fields it carries.
 */
const SIGN_IN_BODY_LIMIT = 8 * 1024;

async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(
    await readBoundedJsonBody(request, SIGN_IN_BODY_LIMIT)
  );
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: parsed.error.issues.map(issue => ({
        path: issue.path.join("."),
        code: "INVALID",
        message: "Is not what this sign-in step takes.",
      })),
    });
  }
  return parsed.data;
}

/** The most credentials one page of a person's list holds. */
const LIST_LIMIT_MOST = 100;

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MOST).default(20),
});

/** The page of a person's list the address asks for, checked. */
function listPageOf(request: Request): { page: number; limit: number } {
  const search = new URL(request.url).searchParams;
  const parsed = listQuerySchema.safeParse({
    page: search.get("page") ?? undefined,
    limit: search.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: parsed.error.issues.map(issue => ({
        path: issue.path.join("."),
        code: "INVALID",
        message: `Is not a page of the list: page from 1, limit from 1 to ${LIST_LIMIT_MOST}.`,
      })),
    });
  }
  return parsed.data;
}

/** What a page shows of a sign-in, as JSON. */
function detailsBody(details: CliSignInDetails) {
  return {
    flow: details.flow,
    machine: details.machine,
    system: details.system,
    place: details.place,
    userCode: details.userCode,
    startedAt: details.startedAt.toISOString(),
    expiresAt: details.expiresAt.toISOString(),
  };
}

/** The tokens handed to the command line, as JSON. */
function tokensBody(tokens: CliSignInTokens) {
  return {
    credentialId: tokens.credentialId,
    accessToken: tokens.accessToken,
    accessTokenExpiresAt: tokens.accessTokenExpiresAt.toISOString(),
    refreshToken: tokens.refreshToken,
    signInEndsAt: tokens.signInEndsAt.toISOString(),
  };
}

/** One of a person's credentials, as their list shows it. */
function heldBody(held: HeldCliCredential) {
  return {
    credentialId: held.credentialId,
    kind: held.purpose,
    parentId: held.parentId,
    agentName: held.agentName,
    machine: held.machine,
    createdAt: held.createdAt.toISOString(),
    lastUsedAt: held.lastUsedAt?.toISOString() ?? null,
    endsAt: held.endsAt.toISOString(),
  };
}

/** The message a refused page step shows. */
const PAGE_MESSAGES = {
  ended:
    "This sign-in has ended or does not exist. Start it again from your terminal.",
  decided: "This sign-in was already approved or denied.",
  noCode:
    "No sign-in is waiting for that code. Check the code in your terminal; it lasts ten minutes.",
  phoneOff:
    "Phone sign-in is turned off on this site. Sign in through the browser instead.",
} as const;

/** A refused page step as the error the page shows. */
function pageRefusal(
  reason: CliSignInRefusal,
  requestKind: string
): NextlyError {
  const logContext = { reason: `cli-sign-in-${reason}`, requestKind };
  switch (reason) {
    case "decided":
      return NextlyError.conflict({
        reason: "state",
        message: PAGE_MESSAGES.decided,
        logContext,
      });
    case "phone-sign-in-off":
      return NextlyError.conflict({
        reason: "state",
        message: PAGE_MESSAGES.phoneOff,
        logContext,
      });
    case "not-found":
      return NextlyError.notFound({
        message: PAGE_MESSAGES.noCode,
        logContext,
      });
    default:
      return NextlyError.notFound({ message: PAGE_MESSAGES.ended, logContext });
  }
}

/**
 * What the command line is told of a sign-in that did not finish. The
 * states it can act on (still waiting, denied, ended, turned off, the
 * account refused) are answers, not errors; a token that is not one, or a
 * sign-in finished already, is refused without saying which.
 */
const CLI_STATUS: Partial<Record<CliSignInRefusal, string>> = {
  denied: "denied",
  expired: "expired",
  "phone-sign-in-off": "phone-sign-in-off",
  account: "account-refused",
};

export function createCliSignInHandlers(
  load: () => Promise<CliSignInRouteDeps>
) {
  /** The client address, where the site trusts its proxy to name it. */
  const clientIp = (deps: CliSignInRouteDeps, request: Request) =>
    getTrustedClientIp(request, deps.proxyTrust);

  /** The signed-in person behind a page step, from the site's own origin. */
  async function signedInPerson(
    deps: CliSignInRouteDeps,
    request: Request
  ): Promise<string> {
    const caller = await deps.authenticate(request);
    if (caller.authMethod !== "session") {
      throw NextlyError.personOnly({
        doing: "approve a command line's sign-in",
        logContext: { authMethod: caller.authMethod },
      });
    }
    if (
      request.method !== "GET" &&
      !validateOrigin(request, deps.allowedOrigins)
    ) {
      throw NextlyError.csrfFailed({
        logContext: { reason: "cli-sign-in-cross-site" },
      });
    }
    return caller.userId;
  }

  /** Count a phone code entry, refusing past the limit. */
  async function admitCodeEntry(
    deps: CliSignInRouteDeps,
    request: Request,
    userId: string
  ): Promise<void> {
    const admission = await admitCliSignInCodeEntry(deps.codeEntryLimiter, {
      userId,
      clientIp: clientIp(deps, request),
    });
    if (!admission.allowed) {
      throw NextlyError.rateLimited({
        retryAfterSeconds: admission.retryAfterSeconds,
        logContext: { reason: "cli-sign-in-code-entry-limit" },
      });
    }
  }

  /** Record how a sign-in the command line tried to finish ended. */
  /**
   * The approver's email, which the command line names when it says who it
   * is signed in as, or null. Looked up after the sign-in is made, so a
   * failed lookup is left out rather than failing the answer: its tokens
   * were just issued, and no retry could fetch them again.
   */
  async function approverEmail(
    deps: CliSignInRouteDeps,
    userId: string
  ): Promise<string | null> {
    try {
      return (await deps.emailOf?.(userId)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Tell the plugins' `afterLogin` hooks of a finished sign-in. To notify
   * only: its tokens were issued before the hooks run, and no retry could
   * fetch them again, so a hook that throws is logged and the sign-in
   * stands.
   */
  async function notifyAfterLogin(
    deps: CliSignInRouteDeps,
    userId: string,
    strategy: string
  ): Promise<void> {
    try {
      await deps.afterLogin(userId);
    } catch (error) {
      getNextlyLogger().warn({
        op: "cli-sign-in-after-login-failed",
        message:
          "A plugin's afterLogin hook threw on a command line sign-in; the sign-in stands.",
        strategy,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Record how a sign-in the command line tried to finish ended, after
   * running the `afterLogin` hooks for one that signed in, in the order an
   * admin sign-in runs them.
   */
  async function recordFinish(
    deps: CliSignInRouteDeps,
    request: Request,
    strategy: string,
    outcome: { userId: string } | { reason: CliSignInRefusal }
  ): Promise<void> {
    const where = {
      ipAddress: clientIp(deps, request),
      userAgent: request.headers.get("user-agent"),
    };
    if ("userId" in outcome) {
      await notifyAfterLogin(deps, outcome.userId, strategy);
      await deps.auditLog.write({
        kind: "login-succeeded",
        actorUserId: outcome.userId,
        ...where,
        metadata: { strategy },
      });
      return;
    }
    await deps.auditLog.write({
      kind: "login-failed",
      ...where,
      metadata: {
        strategy,
        reason: auditReason(
          outcome.reason === "account" ? "inactive" : "strategy-fail"
        ),
      },
    });
  }

  /** The command line's answer for a finish that did not sign in. */
  function finishRefused(reason: CliSignInRefusal): Response {
    const status = CLI_STATUS[reason];
    if (status) return respondData({ status });
    throw NextlyError.forbidden({
      logContext: { reason: `cli-sign-in-${reason}` },
    });
  }

  const startBrowserSignIn = withErrorHandler(async (request: Request) => {
    const deps = await load();
    const body = await bodyOf(request, startBrowserSchema);
    const started = await deps.signIns.startBrowser({
      codeChallenge: body.codeChallenge,
      redirectUri: body.redirectUri,
      state: body.state,
      machine: body.machine ?? null,
      system: body.system ?? null,
      place: approximatePlace(request, deps.placeSources),
    });
    if (!started.ok) {
      throw NextlyError.validation({
        errors: [
          {
            path: "",
            code: "INVALID",
            message:
              "The sign-in's challenge, address or state is not one this site takes.",
          },
        ],
      });
    }
    return respondData(
      {
        requestId: started.requestId,
        page: `${CLI_SIGN_IN_PAGES.browser}?request=${started.requestId}`,
        expiresAt: started.expiresAt.toISOString(),
      },
      { status: 201 }
    );
  });

  const startPhoneSignIn = withErrorHandler(async (request: Request) => {
    const deps = await load();
    const body = await bodyOf(request, deviceSchema);
    const started = await deps.signIns.startPhone({
      machine: body.machine ?? null,
      system: body.system ?? null,
      place: approximatePlace(request, deps.placeSources),
    });
    if (!started.ok) throw pageRefusal(started.reason, "start-phone");
    return respondData(
      {
        userCode: started.userCode,
        pollToken: started.pollToken,
        page: CLI_SIGN_IN_PAGES.phone,
        pageWithCode: `${CLI_SIGN_IN_PAGES.phone}?code=${started.userCode}`,
        expiresAt: started.expiresAt.toISOString(),
        intervalSeconds: started.intervalSeconds,
      },
      { status: 201 }
    );
  });

  const exchangeBrowserSignIn = withErrorHandler(
    async (request: Request, requestId: string) => {
      const deps = await load();
      const body = await bodyOf(request, exchangeSchema);
      const result = await deps.signIns.exchange({ requestId, ...body });
      const strategy = CLI_SIGN_IN_STRATEGIES.browser;
      await recordFinish(deps, request, strategy, result);
      if (!result.ok) return finishRefused(result.reason);
      return respondData({
        status: "signed-in",
        ...tokensBody(result.tokens),
        email: await approverEmail(deps, result.userId),
      });
    }
  );

  const pollPhoneSignIn = withErrorHandler(async (request: Request) => {
    const deps = await load();
    const body = await bodyOf(request, pollSchema);
    const result = await deps.signIns.poll(body.pollToken);
    if (result.ok && result.status === "pending") {
      return respondData({ status: "pending" });
    }
    const strategy = CLI_SIGN_IN_STRATEGIES.phone;
    await recordFinish(deps, request, strategy, result);
    if (!result.ok) return finishRefused(result.reason);
    return respondData({
      status: "signed-in",
      ...tokensBody(result.tokens),
      email: await approverEmail(deps, result.userId),
    });
  });

  const describeBrowserSignIn = privateToSession(
    withErrorHandler(async (request: Request, requestId: string) => {
      const deps = await load();
      await signedInPerson(deps, request);
      const shown = await deps.signIns.describeBrowser(requestId);
      if (!shown.ok) throw pageRefusal(shown.reason, "describe-browser");
      return respondDoc(detailsBody(shown.details));
    })
  );

  const approveBrowserSignIn = withErrorHandler(
    async (request: Request, requestId: string) => {
      const deps = await load();
      const userId = await signedInPerson(deps, request);
      const approved = await deps.signIns.approveBrowser({ requestId, userId });
      if (!approved.ok) throw pageRefusal(approved.reason, "approve-browser");
      return respondAction(
        "Approved. Your terminal is finishing the sign-in.",
        {
          redirect: approved.redirect,
        }
      );
    }
  );

  const denyBrowserSignIn = withErrorHandler(
    async (request: Request, requestId: string) => {
      const deps = await load();
      await signedInPerson(deps, request);
      const denied = await deps.signIns.denyBrowser(requestId);
      if (!denied.ok) throw pageRefusal(denied.reason, "deny-browser");
      return respondAction("Denied. The command line was not signed in.", {
        redirect: denied.redirect,
      });
    }
  );

  /**
   * A step a signed-in person takes on a phone sign-in by its code: the
   * person, from the site's own origin, the code, counted against the entry
   * limit before it is looked up, and the service.
   */
  async function phoneStep(request: Request) {
    const deps = await load();
    const userId = await signedInPerson(deps, request);
    const { code } = await bodyOf(request, codeSchema);
    await admitCodeEntry(deps, request, userId);
    return { signIns: deps.signIns, userId, code };
  }

  const findPhoneSignIn = privateToSession(
    withErrorHandler(async (request: Request) => {
      const { signIns, code } = await phoneStep(request);
      const found = await signIns.findPhone(code);
      if (!found.ok) throw pageRefusal(found.reason, "find-phone");
      return respondDoc(detailsBody(found.details));
    })
  );

  const approvePhoneSignIn = withErrorHandler(async (request: Request) => {
    const { signIns, userId, code } = await phoneStep(request);
    const approved = await signIns.approvePhone({ userCode: code, userId });
    if (!approved.ok) throw pageRefusal(approved.reason, "approve-phone");
    return respondAction("Approved. Your terminal is finishing the sign-in.");
  });

  const denyPhoneSignIn = withErrorHandler(async (request: Request) => {
    const { signIns, code } = await phoneStep(request);
    const denied = await signIns.denyPhone(code);
    if (!denied.ok) throw pageRefusal(denied.reason, "deny-phone");
    return respondAction("Denied. The command line was not signed in.");
  });

  /** The command line's own sign-in, from its bearer access token. */
  async function commandLineCredential(
    deps: CliSignInRouteDeps,
    request: Request
  ) {
    const header = request.headers.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const verified = token
      ? await deps.credentials.verify(token, "command")
      : null;
    if (!verified?.ok) {
      throw NextlyError.authRequired({
        logContext: { reason: `cli-sign-in-${verified?.reason ?? "no-token"}` },
      });
    }
    return verified.credential;
  }

  const signOutCli = withErrorHandler(async (request: Request) => {
    const deps = await load();
    const credential = await commandLineCredential(deps, request);
    // The sign-in itself, and with it every pass made from it, whichever
    // of them the command line signed out with.
    await deps.credentials.revoke(
      { credentialId: credential.familyId, userId: credential.userId },
      "revoked"
    );
    return respondAction("Signed out. This command line's sign-in is revoked.");
  });

  /**
   * Issue an agent pass from the command line's own sign-in. Every check
   * runs before the pass is made: the bearer token must be a person's own
   * sign-in that stands (a pass can't make another), the body must parse,
   * and AI access must not be Off. The pass lasts 4 hours, never past its
   * sign-in, and its token is returned once, here.
   */
  const issueAgentPass = withErrorHandler(async (request: Request) => {
    const deps = await load();
    const credential = await commandLineCredential(deps, request);
    if (credential.purpose !== "cli-sign-in") {
      throw NextlyError.forbidden({
        logContext: { reason: "agent-pass-not-from-sign-in" },
      });
    }
    const body = await bodyOf(request, agentPassSchema);
    const refusal = agentPassIssuanceRefusal(await deps.aiAccess());
    if (refusal) throw refusal;
    const issued = await deps.credentials.issueAgentPass({
      from: credential,
      agentName: body.agentName ?? null,
      // The machine the agent runs on: the one the command line names, else
      // the one its sign-in was made on.
      machine: body.machine ?? credential.machine,
    });
    if (!issued.ok) {
      throw NextlyError.authRequired({
        logContext: { reason: `agent-pass-${issued.reason}` },
      });
    }
    // A pass is a stored credential this call makes, so it answers in the
    // mutation envelope, `{ message, item }`; the sign-in exchanges above
    // answer bare, as the device sign-in protocol they follow does.
    return respondMutation(
      "Agent pass issued.",
      {
        kind: "agent-pass",
        credentialId: issued.credentialId,
        accessToken: issued.accessToken,
        expiresAt: issued.expiresAt.toISOString(),
        agentName: agentNameOf(body.agentName ?? null),
        machine: body.machine ?? credential.machine,
      },
      { status: 201 }
    );
  });

  const renewCliSignIn = withErrorHandler(async (request: Request) => {
    const deps = await load();
    const { refreshToken } = await bodyOf(request, renewSchema);
    const renewed = await deps.credentials.renew(refreshToken);
    if (!renewed.ok) {
      throw NextlyError.authRequired({
        logContext: { reason: `cli-sign-in-renew-${renewed.reason}` },
      });
    }
    const { ok: _ok, ...tokens } = renewed;
    return respondData({ status: "signed-in", ...tokensBody(tokens) });
  });

  const listCliSignIns = privateToSession(
    withErrorHandler(async (request: Request) => {
      const deps = await load();
      const userId = await signedInPerson(deps, request);
      const { page, limit } = listPageOf(request);
      const { items, total } = await deps.credentials.listPageFor(userId, {
        page,
        limit,
      });
      const totalPages = Math.max(Math.ceil(total / limit), 1);
      return respondList(items.map(heldBody), {
        total,
        page,
        limit,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      });
    })
  );

  const revokeCliSignIn = withErrorHandler(
    async (request: Request, credentialId: string) => {
      const deps = await load();
      const userId = await signedInPerson(deps, request);
      const revoked = await deps.credentials.revoke(
        { credentialId, userId },
        "revoked",
        // The same record an end on "Connected apps and devices" leaves.
        (rows, tx) =>
          recordConnectionsEnded(
            {
              actor: { type: "user", id: userId },
              source: SIGN_INS_SOURCE,
              rows,
            },
            tx
          )
      );
      // Another person's credential answers as a missing one: a known id is
      // not enough to learn whether it exists.
      if (!revoked) {
        throw NextlyError.notFound({
          logContext: { reason: "cli-credential-not-held" },
        });
      }
      return respondAction("Revoked. It is refused from its next call.", {
        credentialId,
      });
    }
  );

  return {
    startBrowserSignIn,
    describeBrowserSignIn,
    approveBrowserSignIn,
    denyBrowserSignIn,
    exchangeBrowserSignIn,
    startPhoneSignIn,
    findPhoneSignIn,
    approvePhoneSignIn,
    denyPhoneSignIn,
    pollPhoneSignIn,
    signOutCli,
    renewCliSignIn,
    issueAgentPass,
    listCliSignIns,
    revokeCliSignIn,
  };
}

/** The handlers, by the method name the route table gives them. */
export type CliSignInHandlers = ReturnType<typeof createCliSignInHandlers>;

/**
 * Send a parsed route to its handler: the path's request or credential id,
 * where it has one, goes with it.
 */
/**
 * Serve one sign-in route, marking its answer as never to be cached: it
 * carries tokens, a poll token or a sign-in's state, whether it signed in,
 * waited or refused. These routes are served outside the auth router,
 * which marks its own answers so.
 */
export async function dispatchCliSignIn(
  handlers: CliSignInHandlers,
  request: Request,
  method: string,
  routeParams: Record<string, string>
): Promise<Response> {
  const response = await answerFor(handlers, request, method, routeParams);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Pragma", "no-cache");
  return response;
}

/** The steps about one browser sign-in, named by its request id. */
const REQUEST_STEPS = [
  "describeBrowserSignIn",
  "approveBrowserSignIn",
  "denyBrowserSignIn",
  "exchangeBrowserSignIn",
] as const;

/** The steps that take the request alone. */
const PLAIN_STEPS = [
  "startBrowserSignIn",
  "startPhoneSignIn",
  "findPhoneSignIn",
  "approvePhoneSignIn",
  "denyPhoneSignIn",
  "pollPhoneSignIn",
  "signOutCli",
  "renewCliSignIn",
  "issueAgentPass",
  "listCliSignIns",
] as const;

function isRequestStep(
  method: string
): method is (typeof REQUEST_STEPS)[number] {
  return (REQUEST_STEPS as readonly string[]).includes(method);
}

function isPlainStep(method: string): method is (typeof PLAIN_STEPS)[number] {
  return (PLAIN_STEPS as readonly string[]).includes(method);
}

function answerFor(
  handlers: CliSignInHandlers,
  request: Request,
  method: string,
  routeParams: Record<string, string>
): Promise<Response> {
  if (isRequestStep(method)) {
    return handlers[method](request, routeParams.requestId ?? "");
  }
  if (isPlainStep(method)) return handlers[method](request);
  if (method === "revokeCliSignIn") {
    return handlers.revokeCliSignIn(request, routeParams.credentialId ?? "");
  }
  throw NextlyError.notFound({
    logContext: { service: "cliSignIn", method },
  });
}

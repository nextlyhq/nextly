/**
 * The one safe way for a plugin to finish a login it authenticated elsewhere.
 *
 * Without it, a plugin holding a verified external identity has to assemble a
 * session itself: mint the token, set the cookies, remember the audit row, and
 * remember every account-state rule the password path applies. Each plugin
 * would reimplement that, and the ones that got it wrong would be the ones
 * granting sessions to accounts core would have refused.
 *
 * @module auth/plugin-auth-api
 * @since 1.0.0
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { readOrGenerateRequestId } from "../api/request-id";
import {
  isStrategyName,
  type AuditLogWriter,
} from "../domains/audit/audit-log-writer";
import { auditReason } from "../domains/audit/audit-reasons";
import { NextlyError } from "../errors/nextly-error";
import { env } from "../lib/env";
import type { PluginContext } from "../plugins/plugin-context";
import type { AuthUser } from "../types/auth";

import type { AiAppPasses } from "./cli-credentials/ai-app-passes";
import type { CliCredentialService } from "./cli-credentials/service";
import { readAccessTokenCookie } from "./cookies/access-token-cookie";
import { setPendingCookie } from "./cookies/pending-cookie";
import { readCsrfCookie, readCsrfFromRequest } from "./csrf/csrf-cookie";
import { readCsrfBody } from "./csrf/read-csrf-body";
import { isUnsafeMethod, validateCsrf, validateOrigin } from "./csrf/validate";
import { recordLoginFailure } from "./handlers/handler-utils";
import {
  gateAccountForSession,
  mintSession,
  type IssueSessionDeps,
} from "./handlers/issue-session";
import type { AuthHookRegistry } from "./pipeline/hooks";
import {
  MUST_CHANGE_PASSWORD_CHALLENGE,
  mintPendingToken,
  newChallengeFlowId,
} from "./pipeline/pending-token";
import type { PluginAiAccess } from "./plugin-ai-access";
import { sanitizeAdminPath } from "./redirect/sanitize-admin-path";
import { readSession } from "./session/get-session";

/** @experimental What `ctx.auth.completeLogin` takes besides the user id. */
export interface CompleteLoginOptions {
  /** The incoming request (for IP/UA in the audit row and the cookie Secure flag). */
  request: Request;
  /**
   * Strategy name recorded on the audit rows. From a plugin it must begin
   * with the plugin's own slug and a colon, e.g. "acme-google-auth:google".
   */
  strategy: string;
  /** Admin path to land on. Sanitized here; anything unsafe becomes "/admin". */
  next?: string;
  /** Extra Set-Cookie values the caller needs on the final response. */
  appendCookies?: string[];
}

/** @experimental `ctx.auth`: finishing an external login, and session reads. */
export interface PluginAuthApi {
  /**
   * Finish a login a plugin authenticated elsewhere (for example an OAuth
   * callback).
   *
   * Order, preconditions first:
   *   1. load the user by id (callers cannot fabricate profile fields);
   *   2. the account-state gate (inactive and unverified refused; the password
   *      lockout applies only to a login recorded as the `password` strategy,
   *      as at the session mint);
   *   3. the beforeLogin hooks (maintenance mode and IP allowlists apply to
   *      an external login too);
   *   4. the afterAuthenticate hooks (second factor);
   *   5. mint the session.
   *
   * The gate comes before the hooks because the account is already known
   * here, and a hook may act — send a code, write a record — for it. The
   * password path runs its beforeLogin hooks first only because no account is
   * known until a strategy names one. An account the gate refuses reaches no
   * hook; its attempt is still recorded in the `login-failed` audit row.
   *
   * Its responses:
   *  - a usable account with no challenge: 302 to `next`, with session cookies;
   *  - a challenge or a forced password change: 302 to `/admin/login?resume=1`
   *    with an HttpOnly pending cookie, so no token ever appears in a URL;
   *  - any refusal: 302 to `/admin/login?error=signin-failed`, with an
   *    actor-less `login-failed` row carrying the strategy and the reason.
   *
   * It always returns a Response and never throws for a login outcome, so
   * every plugin fails the same safe way.
   */
  completeLogin(userId: string, opts: CompleteLoginOptions): Promise<Response>;
  /**
   * The session user for this request, or null. Resolved through `getSession`,
   * so the typed-token rules apply and no plugin parses the cookie itself.
   *
   * A write — POST, PUT, PATCH or DELETE — whose `Origin` (or, without one,
   * `Referer`) is neither this site nor an allowed origin gets null, as a
   * request without a session does: the session cookie travels with a
   * request another site makes, and a handler acting on the user it reads
   * would otherwise act for that site. The check is the one core applies to
   * an authenticated route's cookie writes, and it refuses a write that
   * names no origin at all. Reads are answered whatever their origin.
   *
   * It reads the access token and checks it against the account, as core's
   * own `requireAuth` does: within ten seconds of the account being
   * deactivated, or of an administrator setting its password, a token issued
   * before is answered as null. The account's other state, such as a lockout,
   * is not judged here; a handler acting on something sensitive re-reads the
   * account itself.
   */
  currentUser(request: Request): Promise<{ id: string; email: string } | null>;
  /**
   * Check the double-submit CSRF token on a request.
   *
   * For a handler that needs the check CONDITIONALLY — a route serving both a
   * browser form and an API key, say — where the route-level `csrf` option
   * would apply it to both. Uses the same validation as core's own routes, so
   * a plugin never writes a second implementation of it.
   */
  verifyCsrf(
    request: Request
  ): Promise<{ valid: true } | { valid: false; reason: string }>;
  /**
   * @experimental The passes AI apps hold, for a plugin that opens a door
   * for them: core issues, checks, renews and ends each one and stores only
   * hashes, so the plugin holds no token and can never name the person a
   * pass acts for. See {@link AiAppPasses}. Present only for a plugin that
   * declares `capabilities.auth.aiAppPasses` and that the app lists in
   * `auth.aiAppPassPlugins`; undefined for any other.
   */
  aiAppPasses?: AiAppPasses;
  /**
   * @experimental How the site's AI access stands now: the level in force,
   * and `paused`, which is always false in this version. Read on every call,
   * so a change shows on the next one; do not keep the answer.
   *
   * It is for showing how things stand and for closing your door early. It is
   * not the guard: while the level is `off`, core itself refuses to begin,
   * issue, check and renew an AI-app pass, whatever a plugin does with this
   * answer.
   *
   * Rejects when the setting cannot be read: treat that, and a level you do
   * not know, as `off`. Present for the plugins `aiAppPasses` is present for.
   */
  aiAccess?: () => Promise<PluginAiAccess>;
}

/** Everything `completeLogin` needs, resolved lazily so services can initialise first. */
export interface CompleteLoginDeps extends IssueSessionDeps {
  findUserById: (userId: string) => Promise<{
    id: string;
    email: string;
    name: string;
    image: string | null;
    isActive: boolean;
    mustChangePassword?: boolean | null;
  } | null>;
  authHooks: AuthHookRegistry;
  pluginCtx: PluginContext;
  auditLog: AuditLogWriter;
  challengeTokenTTL: number;
  /**
   * The token service AI-app passes are issued from. Absent where no site
   * database is wired in, as in a unit test of the login path; a call to
   * `ctx.auth.aiAppPasses` is then refused as a fault of the site.
   */
  aiAppCredentials?: () => CliCredentialService;
  /**
   * The site's AI access setting, read on every call, for `ctx.auth.aiAccess`
   * and the AI-app passes. Absent where `aiAppCredentials` is.
   */
  aiAccess?: () => Promise<PluginAiAccess>;
  /** Whether the site lets this person connect AI apps, read on every call. */
  mayConnectAIApps?: (userId: string) => Promise<boolean>;
}

/** Where a refused external login is sent. Generic on purpose: it names nothing. */
const SIGNIN_FAILED_PATH = "/admin/login?error=signin-failed";
/** Where an interrupted login is sent, for the page to resume from the cookie. */
const RESUME_PATH = "/admin/login?resume=1";

/**
 * A plugin supplying a malformed strategy name is a programming error rather
 * than a login outcome, so it throws where the plugin author will see it
 * instead of redirecting an end user to a generic failure.
 */
function assertStrategyName(strategy: string): void {
  if (!isStrategyName(strategy)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "strategy",
          code: "INVALID",
          message:
            "A strategy name must be up to 64 lowercase letters, digits, ':', '_' or '-'.",
        },
      ],
    });
  }
}

/** A 302 that carries cookies and is never cached. */
function redirectWithCookies(location: string, cookies: string[]): Response {
  const headers = new Headers({
    Location: location,
    // A redirect that hands out session cookies must not be stored by anything
    // between the server and the browser.
    "Cache-Control": "no-store",
  });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/**
 * Load the account, establish that it may hold a session, then run the
 * `beforeLogin` hooks.
 *
 * The gate runs BEFORE the hooks, because a hook may act — send a code,
 * notify someone — and an account that may not hold a session must never
 * trigger one. The hooks still run for every account that passes, so a
 * deployment-wide refusal (maintenance, an IP allowlist) applies to an
 * external login as much as to a password one.
 */
async function loadUsableUser(
  deps: CompleteLoginDeps,
  userId: string,
  opts: CompleteLoginOptions
): Promise<{
  id: string;
  email: string;
  name: string;
  image: string | null;
  mustChangePassword?: boolean | null;
}> {
  // Returns the error rather than throwing it, so the throw stays at the site
  // where the check is and the compiler can narrow past it.
  const refusal = (): NextlyError =>
    NextlyError.invalidCredentials({
      logContext: {
        userId,
        reason: auditReason("user-not-found"),
        strategy: opts.strategy,
      },
    });

  const user = await deps.findUserById(userId);
  if (!user) throw refusal();

  // The account gate runs BEFORE any hook: a `beforeLogin` handler may act —
  // send a code, write a record — and must never do so for an account that
  // cannot sign in. The session mint asks the same gate with the same
  // strategy, so the two cannot disagree about one account.
  await gateAccountForSession(deps, user.id, opts.strategy);

  await deps.authHooks.runBeforeLogin(
    { request: opts.request, body: {}, strategyName: opts.strategy },
    deps.pluginCtx
  );

  return user;
}

/**
 * Whether an error is the SYSTEM failing rather than a refusal.
 *
 * completeLogin answers every typed refusal with the audited redirect its
 * contract promises — a hook aborting with validation() or conflict() is a
 * decision about the caller, not an outage. Only errors the system raised
 * about itself keep travelling: answering those as "sign-in failed" would
 * present an infrastructure failure as a verdict about the person's
 * credentials.
 */
// Decided on the STATUS the error carries, not on a list of codes. The
// question — is this a verdict about the caller, or the state of the world —
// is the question 4xx and 5xx already answer, and the catalogue assigns one
// to every code.
//
// A list had to be complete to be right, and was not: it named six codes, so
// a `beforeLogin` hook aborting with `NOT_FOUND`, `BUSINESS_RULE_VIOLATION`,
// `TOKEN_EXPIRED` or `PAYLOAD_TOO_LARGE` — all 4xx, all decisions about the
// caller — was rethrown as an outage. The contract this function serves is
// that a refusal always becomes the audited redirect, and a list that must be
// extended for every new refusal code breaks that contract by default.
//
// An untyped throw and an unrecognised code both land on system failure,
// which is where an error nobody classified belongs: `NextlyError` resolves
// an unknown code to 500 unless the thrower declares otherwise, and a plugin
// code meaning a refusal declares its status, as the code catalogue requires.
function isSystemFailure(err: unknown): boolean {
  if (!NextlyError.is(err)) return true;
  return err.statusCode >= 500;
}

/**
 * Whether the answer being built consulted a session.
 *
 * Per INVOCATION, not per `Request` object. Keyed by the request, this missed
 * `ctx.auth.currentUser(req.clone())` — and `new Request(req)`, and any other
 * equivalent copy — because the clone is a different object: the flag landed
 * on something the dispatcher never looks at, the personalised answer stayed
 * cacheable, and a shared cache could serve one caller's data to another. A
 * route only has to read the session through a copy of its own request, which
 * is an ordinary thing to do when a handler wants to read the body twice.
 *
 * `AsyncLocalStorage` because the two halves are in different frames with
 * nothing but the call stack between them, and a module variable would be
 * shared by every request the process is serving at once.
 */
const consultationScope = new AsyncLocalStorage<{
  consulted: boolean;
  crossSiteRefused: boolean;
  staffHidden: boolean;
}>();

/**
 * Begin tracking one route invocation's session consultation.
 *
 * The caller holds the box, so the flag is readable after the scope exits AND
 * after the invocation THREW. An error response is personal too when the
 * handler read a session before failing, and a refusal a shared cache holds
 * for one caller is the same defect as an answer it holds.
 *
 * `crossSiteRefused` says the invocation was answered "no user" for a write
 * another site posted with a session cookie. The dispatcher, which knows the
 * route, records that once however often the handler asked.
 *
 * `staffHidden` is set for a route that asks for a plugin's kind of signed-in
 * person. Its handler sees that person or nobody, never staff, so
 * `currentUser` answers no user there whatever session the browser holds.
 */
export function beginSessionConsultation(options?: { staffHidden?: boolean }): {
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  consulted: () => boolean;
  crossSiteRefused: () => boolean;
} {
  const box = {
    consulted: false,
    crossSiteRefused: false,
    staffHidden: options?.staffHidden === true,
  };
  return {
    run: fn => consultationScope.run(box, fn),
    consulted: () => box.consulted,
    crossSiteRefused: () => box.crossSiteRefused,
  };
}

/**
 * Record that the answer being built was informed by a session.
 *
 * Takes no request: whichever object the caller read from, it is this
 * invocation's answer that becomes personal. Outside a tracked invocation —
 * the Direct API, a test calling the surface on its own — there is no box and
 * nothing to record, which is correct rather than an error to report.
 */
export function markSessionConsulted(): void {
  const box = consultationScope.getStore();
  if (box) box.consulted = true;
}

/**
 * Record that the invocation answered nobody for a write another site posted
 * with a signed-in browser's cookie, so the dispatcher records the attempt.
 * Shared by `currentUser` and a plugin's kind of signed-in person, so both
 * refusals reach the one record.
 */
export function markCrossSiteRefused(): void {
  const box = consultationScope.getStore();
  if (box) box.crossSiteRefused = true;
}

export function createPluginAuthApi(
  getDeps: () => CompleteLoginDeps
): PluginAuthApi {
  async function redirectToResume(
    deps: CompleteLoginDeps,
    pending: {
      userId: string;
      challengeId: string;
      strategy: string;
      next: string;
    },
    extra: string[]
  ): Promise<Response> {
    const token = await mintPendingToken(
      {
        userId: pending.userId,
        challengeId: pending.challengeId,
        attempts: 0,
        strategy: pending.strategy,
        next: pending.next,
        // A fresh flow: each provider login this redirect pauses gets its own
        // attempt budget, separate from the password login it may share an
        // account and a challenge with. The flow's expiry is FIXED here and
        // carried unchanged by every re-issue, so a renewed token cannot
        // extend the lifetime the budget is bounded by.
        flow: newChallengeFlowId(),
        flowExpiresAt: Math.floor(Date.now() / 1000) + deps.challengeTokenTTL,
      },
      deps.secret,
      deps.challengeTokenTTL
    );
    return redirectWithCookies(RESUME_PATH, [
      setPendingCookie(token, deps.challengeTokenTTL, deps.isProduction),
      ...extra,
    ]);
  }

  return {
    async completeLogin(userId, opts) {
      assertStrategyName(opts.strategy);
      const deps = getDeps();
      const next = sanitizeAdminPath(opts.next);
      const extra = opts.appendCookies ?? [];

      try {
        const user = await loadUsableUser(deps, userId, opts);

        const after = await deps.authHooks.runAfterAuthenticate(
          {
            id: user.id as AuthUser["id"],
            email: user.email,
            name: user.name,
            image: user.image,
          },
          deps.pluginCtx
        );

        if (after && typeof after === "object" && "challenge" in after) {
          return await redirectToResume(
            deps,
            {
              userId: String(after.challenge.userId),
              challengeId: after.challenge.id,
              strategy: opts.strategy,
              next,
            },
            extra
          );
        }

        if (user.mustChangePassword) {
          return await redirectToResume(
            deps,
            {
              userId: user.id,
              challengeId: MUST_CHANGE_PASSWORD_CHALLENGE,
              strategy: opts.strategy,
              next,
            },
            extra
          );
        }

        const minted = await mintSession(after, deps, opts.request, {
          strategy: opts.strategy,
        });
        return redirectWithCookies(next, [...minted.cookies, ...extra]);
      } catch (err) {
        // An EXPECTED refusal is answered; anything else is a failure of the
        // system rather than a verdict about the caller, and must keep
        // travelling. `beforeLogin` hooks may abort with any typed policy
        // error, and only invalid-credentials was handled — so a hook denying
        // by policy or rate limit broke the documented always-return-a-redirect
        // contract, skipped the `login-failed` row, and surfaced the exception
        // in whichever plugin route had called in.
        if (isSystemFailure(err)) throw err;
        // The same actor-less row every sign-in path records, naming the
        // strategy the plugin was completing: the account-state gate raises
        // its own error and knows nothing about the caller.
        await recordLoginFailure(
          deps,
          opts.request,
          err,
          readOrGenerateRequestId(opts.request),
          opts.strategy
        );
        return redirectWithCookies(SIGNIN_FAILED_PATH, extra);
      }
    },

    async verifyCsrf(request) {
      // The token can arrive in the header or as `csrfToken` in a JSON body:
      // core admin requests carry it in the body, and a plugin form posting
      // the same shape was refused for lacking a header it never needed on
      // core routes. The body is read by the same bounded reader the route
      // option uses — from a clone, so the handler still gets its body, not
      // at all when the header is present, and never past its cap — because
      // this runs before the token is known to be valid.
      const { body, tooLarge } = await readCsrfBody(request);
      const result = validateCsrf(
        request,
        readCsrfCookie(request),
        readCsrfFromRequest(body ?? {}, request),
        env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? []
      );
      if (result.valid) return { valid: true };
      // Named apart: the one refusal where a token may well have been sent
      // in a body too large to look inside. Such a caller sends the token in
      // the `x-csrf-token` header instead.
      return {
        valid: false,
        reason: tooLarge ? "body-too-large" : (result.error ?? "csrf-failed"),
      };
    },

    async currentUser(request) {
      // The one read `readCurrentSession` makes, without the epoch, which is
      // core's to judge and no plugin's to see.
      const session = await readCurrentSession(getDeps, request);
      return session === null ? null : { id: session.id, email: session.email };
    },
  };
}

/**
 * The person signed in to the admin on a request, as `ctx.auth.currentUser`
 * answers it, with the session epoch their token was signed at. Every check
 * `currentUser` documents is made here, and `currentUser` is derived from
 * this, so the two cannot disagree about who is signed in.
 *
 * The epoch is read from the verified token, never from the client: core uses
 * it to found something on the session that must end with it, such as an
 * AI-app pass, since the account check admits a token cut off on another
 * instance for a few seconds.
 */
export async function readCurrentSession(
  getDeps: () => Pick<CompleteLoginDeps, "secret">,
  request: Request
): Promise<{ id: string; email: string; sessionEpoch: number } | null> {
  // A route asking for a plugin's kind of signed-in person reads no staff
  // session, so its handler cannot act as staff on a request a person
  // made from a browser that holds both sessions.
  if (consultationScope.getStore()?.staffHidden === true) return null;
  const deps = getDeps();
  // Recorded even when nobody is signed in: the ANSWER differs between
  // an anonymous and a signed-in caller either way, and the cache
  // decision is about the response, not the user.
  markSessionConsulted();
  // A write from another site gets no user. The session cookie travels
  // with any request the browser makes, so without this a public route
  // acting on the user it reads would act for whichever page posted to
  // it. The origin check is the one the route dispatcher applies to an
  // authenticated route's cookie writes.
  if (
    isUnsafeMethod(request.method) &&
    !validateOrigin(request, env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? [])
  ) {
    // With a session cookie this is a forged request the handler was
    // kept from acting on, and the operator should see the attempt, as
    // they do when an authenticated route refuses one. Without one it
    // forges nobody's request: a provider's webhook posts cross-site.
    if (readAccessTokenCookie(request) !== null) markCrossSiteRefused();
    return null;
  }
  const result = await readSession(request, deps.secret);
  return result.authenticated
    ? {
        id: String(result.user.id),
        email: String(result.user.email),
        sessionEpoch: result.sessionEpoch,
      }
    : null;
}

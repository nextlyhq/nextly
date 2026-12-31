// CSRF double-submit cookie + origin check. Setup is a one-time but
// state-changing bootstrap; CSRF guards against a malicious page racing
// the legitimate first-admin form. See docs/auth/csrf.md.
import { z } from "zod";

import { readOrGenerateRequestId } from "../../api/request-id";
import { respondAction, respondData } from "../../api/response-shapes";
import { appPasswordRule } from "../../di/password-digester";
import type { AuditLogWriter } from "../../domains/audit/audit-log-writer";
import { offerSiteUsage } from "../../domains/usage-data/after-response";
import type { HeardFrom } from "../../domains/usage-data/site-sends";
import type { UsageLock } from "../../domains/usage-data/switch";
import { NextlyError } from "../../errors";
import { getNextlyLogger } from "../../observability/logger";
import { getTrustedClientIp } from "../../utils/get-trusted-client-ip";
import { sessionCookies } from "../cookies/session-cookies";
import { validatePasswordStrength } from "../credentials/password-strength";
import { buildClaims } from "../jwt/claims";
import { signAccessTokenWithExpiry } from "../jwt/sign";
import { clientPasswordRule } from "../password/policy";
import type { SessionRoles } from "../session/session-roles";
import type { TokenVerdict } from "../setup-token/setup-token";
// hashPassword not needed here -- seedSuperAdmin handles hashing internally

import {
  buildAuthErrorResponse,
  boundedBody,
  buildCookieHeaders,
  csrfRefusal,
  jsonResponse,
} from "./handler-utils";
import { storeNewRefreshToken } from "./issue-session";
import type { RegisterHandlerDeps } from "./register";

/**
 * The strategy the first administrator's session is recorded under.
 *
 * Its own name rather than `password`: no password was checked, the account
 * was created on the spot by whoever reached the setup route of an empty
 * install. Recorded as `password`, the trail would point anyone asking which
 * door let the first administrator in at a credential check that never ran,
 * rather than at the setup route.
 */
const SETUP_STRATEGY = "setup";

/**
 * The "Share anonymous usage data" switch, as the first-admin screen shows it
 * and setup stores the first administrator's choice.
 */
export interface SetupUsageData {
  /** Where the screen's switch starts, and the server variable locking it. */
  start: () => Promise<{ startsOn: boolean; lockedBy: UsageLock | null }>;
  /**
   * Store the choice: `requested` is the screen's, `undefined` when the
   * request carried none. Answers how to take it back, should the account
   * then not be made.
   */
  save: (
    requested: boolean | undefined
  ) => Promise<{ undo: () => Promise<void> }>;
}

/**
 * The site's own switch, through `nextly_meta` and the server's environment,
 * where the installer's "no" is read. Loaded only when setup asks, so the
 * auth routes' module graph does not carry the usage-data domain.
 */
async function siteUsageData(): Promise<SetupUsageData> {
  const [{ getService }, usage] = await Promise.all([
    import("../../di/service-access"),
    import("../../domains/usage-data/switch"),
  ]);
  return {
    start: () => usage.firstAdminUsageStart(process.env),
    save: requested =>
      usage.saveFirstAdminChoice(getService("metaService"), {
        requested,
        env: process.env,
      }),
  };
}

/** The usage-data switch setup works with: the one given, or the site's own. */
function usageDataOf(deps: {
  usageData?: SetupUsageData;
}): Promise<SetupUsageData> {
  return deps.usageData ? Promise.resolve(deps.usageData) : siteUsageData();
}

/**
 * The first administrator's usage-data choice as a request may carry it:
 * a boolean, or absent (a screen that does not show the switch).
 */
const ShareUsageData = z.boolean().optional();

/**
 * The answer to "How did you hear about Nextly?" a setup request may carry:
 * one of the usage-data catalog's answers, `skipped` among them, or absent
 * where the screen did not ask, which the first administrator's event sends
 * as `not_asked`. A request cannot say `not_asked` itself. The catalog's list
 * is loaded only when a request carries an answer, so the auth routes'
 * module graph does not carry it.
 */
async function heardFromOf(
  value: unknown
): Promise<{ answer: HeardFrom } | { invalid: true }> {
  if (value === undefined) return { answer: "not_asked" };
  const { HEARD_FROM } = await import("@nextlyhq/telemetry");
  const answer = HEARD_FROM.find(
    allowed => allowed === value && allowed !== "not_asked"
  );
  return answer === undefined ? { invalid: true } : { answer };
}

/** The refusal for an answer to "How did you hear about Nextly?" not offered. */
function heardFromRefusal(request: Request): Response {
  return buildAuthErrorResponse(
    NextlyError.validation({
      errors: [
        {
          path: "heardFrom",
          code: "INVALID_VALUE",
          message:
            "How you heard about Nextly must be one of the answers offered.",
        },
      ],
    }),
    readOrGenerateRequestId(request)
  );
}

/**
 * The first administrator's milestone, handed to the site's usage data with
 * the answer, once the account is made. Sent, if at all, after the response;
 * the answer is never stored.
 */
function siteFirstAdminMilestone(heardFrom: HeardFrom): void {
  offerSiteUsage({ mutating: true, firstAdmin: { heardFrom } });
}

/** Hand the milestone on: to the one given, or the site's own. */
function raiseFirstAdminMilestone(
  deps: { firstAdminMilestone?: (heardFrom: HeardFrom) => void },
  heardFrom: HeardFrom
): void {
  (deps.firstAdminMilestone ?? siteFirstAdminMilestone)(heardFrom);
}

export interface SetupHandlerDeps {
  /**
   * Records the session this hands out. Setup is account creation, but it
   * returns a working session, so the trail must show it like any other
   * completed login.
   */
  auditLog: AuditLogWriter;
  secret: string;
  isProduction: boolean;
  accessTokenTTL: number;
  refreshTokenTTL: number;
  allowedOrigins: string[];
  /**
   * Whether anyone holds the `super-admin` role: setup's gate. Not the user
   * count, since a role-less self-registered account can exist before the
   * install has an administrator, and setup must still create one.
   */
  hasAdministrator: () => Promise<boolean>;
  /** The production setup token, and the claim one setup holds at a time. */
  setupToken: {
    /** Whether setup needs a token: in production, until an administrator exists. */
    required: boolean;
    verify: (presented: unknown) => Promise<TokenVerdict>;
    /** The same judgement against the stored record read now, uncached. */
    confirm: (presented: unknown) => Promise<TokenVerdict>;
    /** Discard the stored token once the administrator exists. */
    spend: () => Promise<void>;
    claim: () => Promise<{ release: () => Promise<void> } | null>;
  };
  /**
   * Create the administrator's account, or answer null when another setup
   * created the administrator first: of setups racing on an empty install,
   * exactly one is made the administrator, and the others create nothing.
   */
  createSuperAdmin: (data: {
    email: string;
    name: string;
    password: string;
  }) => Promise<{ id: string; email: string; name: string } | null>;
  /** The roles in force, and when the first of them lapses; see `SessionRoles`. */
  fetchSessionRoles: (userId: string) => Promise<SessionRoles>;
  seedPermissions: () => Promise<void>;
  storeRefreshToken: (record: {
    id: string;
    userId: string;
    tokenHash: string;
    userAgent: string | null;
    ipAddress: string | null;
    expiresAt: Date;
  }) => Promise<void>;
  /** Gate XFF parsing on this. Default false. */
  trustProxy: boolean;
  /** CIDR list of proxy IPs (from TRUSTED_PROXY_IPS). */
  trustedProxyIps: string[];
  /**
   * The usage-data switch the first-admin screen shows and setup stores.
   * Unset, the site's own: `nextly_meta` and the server's environment.
   */
  usageData?: SetupUsageData;
  /**
   * Hands the first administrator's milestone, with the answer to "How did
   * you hear about Nextly?", to the site's usage data once the account is
   * made. Unset, the site's own, which sends it after the response.
   */
  firstAdminMilestone?: (heardFrom: HeardFrom) => void;
}

/** The refusal once the install has its administrator, on every path here. */
function setupCompleteResponse(): Response {
  return jsonResponse(403, {
    error: {
      code: "SETUP_COMPLETE",
      message: "Setup already completed",
    },
  });
}

/**
 * GET /auth/setup-status: what the admin's signed-out screens need to know
 * before anyone signs in. Read once per page by the route guards, the setup
 * form and the sign-in and register screens alike.
 */
export async function handleSetupStatus(
  request: Request,
  deps: Pick<
    SetupHandlerDeps,
    "hasAdministrator" | "setupToken" | "usageData"
  > &
    Pick<RegisterHandlerDeps, "allowRegistration">
): Promise<Response> {
  try {
    const isSetup = await deps.hasAdministrator();
    // `usageData`, only until setup is done, is where the first-admin
    // screen's "Share anonymous usage data" switch starts (off where the
    // installer wrote the person's "no") and which server variable, if any,
    // locks it. Whether such a variable is set is all it tells anyone, and
    // only on an install still waiting for its administrator.
    const usageData = isSetup
      ? undefined
      : await (await usageDataOf(deps)).start();
    // Emit `{ isSetup, requiresInitialUser }` per spec §7.7. Both fields are
    // derived from whether an administrator exists: `isSetup` is true once
    // one does, `requiresInitialUser` is the inverse so the admin client can
    // drive the bootstrap-form redirect guard without reinterpreting the
    // same boolean. The pair also satisfies the section 5.1 "no Boolean-only
    // respondData payload" rule.
    // `requiresSetupToken` tells the admin's setup form to ask for the token,
    // and where it is found; it says nothing about the token itself.
    // `allowRegistration` is the flag the register route is refused by, so
    // the sign-in page offers "Sign up", and the register page its form, only
    // where a registration would be taken. It tells nobody more than a
    // registration attempt's own refusal does.
    // `passwordRule` is what the admin's password forms check before they
    // submit: the minimum length, and the byte limit of the app's hasher
    // where it has one. Every sign-up, reset and invite page shows these rules
    // anyway, and the server judges each write in full.
    return respondData({
      isSetup,
      requiresInitialUser: !isSetup,
      requiresSetupToken: !isSetup && deps.setupToken.required,
      allowRegistration: deps.allowRegistration,
      passwordRule: clientPasswordRule(appPasswordRule().hasher),
      ...(usageData ? { usageData } : {}),
    });
  } catch (err) {
    // Surface a 503 rather than synthesising a default `isSetup` -- the
    // bootstrap-gate must never claim "no users exist" on incomplete data.
    const requestId = readOrGenerateRequestId(request);
    const nextlyErr = NextlyError.is(err)
      ? err
      : NextlyError.busyOr(err, () =>
          NextlyError.serviceUnavailable({
            logMessage: "setup-status: user-count lookup failed",
            cause: err as Error,
          })
        );
    getNextlyLogger().error({
      kind: "setup-status-failed",
      ...nextlyErr.toLogJSON(requestId),
    });
    return buildAuthErrorResponse(nextlyErr, requestId);
  }
}

/** The refusal for a setup token that does not open setup now. */
function tokenRequiredResponse(request: Request): Response {
  return setupTokenError(
    request,
    "A valid setup token is required. Run nextly setup token --reveal against this install's database for one, or set NEXTLY_SETUP_TOKEN."
  );
}

/** SETUP_TOKEN_REQUIRED, through the auth routes' error envelope. */
function setupTokenError(request: Request, publicMessage: string): Response {
  return buildAuthErrorResponse(
    new NextlyError({ code: "SETUP_TOKEN_REQUIRED", publicMessage }),
    readOrGenerateRequestId(request)
  );
}

/**
 * The refusal a token's verdict calls for, or null when setup may go on: a
 * valid token, or an install whose setup needs none. Wrong, missing and
 * expired tokens are answered alike.
 */
function setupTokenRefusal(
  verdict: SetupVerdict,
  request: Request
): Response | null {
  if (verdict === "closed") {
    return setupTokenError(
      request,
      "Setup is closed: the setup token configured for this install is too weak. See the server's output."
    );
  }
  return verdict === "invalid" ? tokenRequiredResponse(request) : null;
}

/** A token's verdict, or that this install's setup needs none. */
type SetupVerdict = TokenVerdict | "not-required";

/**
 * The most of a setup body read before the request is counted. A setup body
 * is a few short fields; one larger than this is refused unread, so a caller
 * whose budget is spent cannot make setup buffer and parse large bodies.
 */
const SETUP_BODY_BYTES = 32 * 1024;

/**
 * How many setup bodies this process reads at once, and how long one may take
 * to arrive. Setup reads a body before any limit can apply (its token decides
 * which limit), so the reads themselves are bounded: past the ceiling a
 * request is refused unread, and a body still arriving at the deadline is
 * cancelled. A legitimate setup is one small request.
 */
export const SETUP_READS_AT_ONCE = 16;
export const SETUP_BODY_DEADLINE_MS = 10_000;

/** Setup bodies being read right now, in this process. */
let setupBodiesBeingRead = 0;

/**
 * The request as the limiter reads it: carrying the bytes setup already read,
 * or none when that read was cut short. The limiter then never reads from the
 * client itself, so the deadline on setup's own read bounds the whole request.
 */
function withBodyRead(request: Request, bytes: Uint8Array | null): Request {
  const headers = new Headers(request.headers);
  // The declared length was the client's; this body is what was read.
  headers.delete("content-length");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: bytes ? new Uint8Array(bytes) : "",
  });
}

/**
 * The setup request's JSON body (an empty one when it is not an object), and
 * the error a body that is too large or not JSON fails with once it has been
 * counted.
 */
async function parseSetupBody(request: Request): Promise<{
  body: Awaited<ReturnType<Request["json"]>>;
  malformed?: Error;
  /** The bytes read, or `null` when the read was cut short. */
  bytes: Uint8Array | null;
}> {
  // A body still arriving at the deadline is cancelled, so a client sending
  // it slowly gives its reading place back rather than holding it.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), SETUP_BODY_DEADLINE_MS);
  try {
    const bytes = await boundedBody(request, SETUP_BODY_BYTES, deadline.signal);
    if (bytes === null) {
      return {
        bytes: null,
        body: {},
        malformed: deadline.signal.aborted
          ? NextlyError.validation({
              errors: [
                {
                  path: "",
                  code: "BODY_TIMEOUT",
                  message: "The request body took too long to arrive.",
                },
              ],
            })
          : new NextlyError({
              code: "PAYLOAD_TOO_LARGE",
              publicMessage: "The request is too large.",
            }),
      };
    }
    const body: Awaited<ReturnType<Request["json"]>> = JSON.parse(
      new TextDecoder().decode(bytes)
    );
    return {
      bytes,
      body: body !== null && typeof body === "object" ? body : {},
    };
  } catch (error) {
    return {
      bytes: null,
      body: {},
      malformed:
        error instanceof Error
          ? error
          : NextlyError.validation({
              errors: [
                { path: "", code: "INVALID_JSON", message: "Invalid JSON" },
              ],
            }),
    };
  } finally {
    clearTimeout(timer);
    // Setup reads a clone, and cancelling that clone's reader ends only its
    // own branch: the client's upload goes on until the request's own body is
    // cancelled too. Nothing reads that body after this read, whatever its
    // outcome, so it is cancelled here, and a body cut short at the size
    // limit or the deadline stops arriving rather than outliving the answer.
    // Not awaited: a cloned body's cancel settles only once both branches
    // have ended, which the client decides.
    request.body?.cancel().catch(() => undefined);
  }
}

/**
 * The request's body and its token's verdict, read before setup does any
 * work. Where setup needs a token, a request without a valid one is counted
 * against the auth limit here, so every refusal after it (setup already
 * complete, a CSRF failure, a weak or wrong token, a bad body) has spent the
 * budget before the administrator is looked up, while a valid token goes on
 * whatever the budget holds. A body that is not JSON is counted, then fails
 * as it always did.
 */
async function readSetupRequest(
  request: Request,
  setupToken: SetupHandlerDeps["setupToken"],
  limit: (request: Request) => Promise<Response | null>
): Promise<
  | { body: Awaited<ReturnType<Request["json"]>>; verdict: SetupVerdict }
  | Response
> {
  if (setupBodiesBeingRead >= SETUP_READS_AT_ONCE) {
    return buildAuthErrorResponse(
      NextlyError.rateLimited({ retryAfterSeconds: 1 }),
      readOrGenerateRequestId(request)
    );
  }
  setupBodiesBeingRead++;
  let parsed: Awaited<ReturnType<typeof parseSetupBody>>;
  try {
    parsed = await parseSetupBody(request);
  } finally {
    setupBodiesBeingRead--;
  }
  const { body, malformed, bytes } = parsed;
  const verdict: SetupVerdict = setupToken.required
    ? await setupToken.verify(body.setupToken)
    : "not-required";
  // A setup that needs no token (outside production) has no token to judge,
  // so it is not held to the limit: it behaves as it always has.
  if (verdict === "invalid" || verdict === "closed") {
    const limited = await limit(withBodyRead(request, bytes));
    if (limited) return limited;
  }
  if (malformed !== undefined) throw malformed;
  return { body, verdict };
}

/**
 * The refusal for a setup body missing a field or carrying a weak password,
 * or null when the administrator can be created from it.
 */
function setupInputRefusal(
  body: {
    email?: string;
    name?: string;
    password?: string;
    shareUsageData?: unknown;
  },
  request: Request
): Response | null {
  const { email, name, password } = body;
  if (!email || !name || !password) {
    return jsonResponse(400, {
      error: {
        code: "VALIDATION_ERROR",
        message: "Email, name, and password are required",
      },
    });
  }
  if (!ShareUsageData.safeParse(body.shareUsageData).success) {
    return buildAuthErrorResponse(
      NextlyError.validation({
        errors: [
          {
            path: "shareUsageData",
            code: "INVALID_TYPE",
            message: "Share anonymous usage data must be true or false.",
          },
        ],
      }),
      readOrGenerateRequestId(request)
    );
  }

  // Judged by the app's hasher, which hashes the first account.
  const strengthResult = validatePasswordStrength(password, appPasswordRule());
  if (strengthResult.ok) return null;
  // The rules a password failed are the only part of this a person can act
  // on, so they travel on `data.errors` -- the key the canonical envelope
  // defines and the only one the admin reads. Reasons put on any other key,
  // `details` included, reach the client and are dropped there in silence.
  // The mapping is the one `registerUser` applies to this same validator
  // output, so both paths describe a weak password identically.
  return buildAuthErrorResponse(
    NextlyError.validation({
      errors: strengthResult.errors.map(message => ({
        path: "password",
        code: "WEAK_PASSWORD",
        message,
      })),
    }),
    readOrGenerateRequestId(request)
  );
}

/**
 * The setup body's fields, or the refusal for a body missing one, carrying a
 * weak password or an answer the screen does not offer.
 */
async function setupInput(
  body: Parameters<typeof setupInputRefusal>[0] & { heardFrom?: unknown },
  request: Request
): Promise<
  | Response
  | {
      email: string;
      name: string;
      password: string;
      shareUsageData: boolean | undefined;
      heardFrom: HeardFrom;
    }
> {
  const refused = setupInputRefusal(body, request);
  if (refused) return refused;
  const heardFrom = await heardFromOf(body.heardFrom);
  if ("invalid" in heardFrom) return heardFromRefusal(request);
  return {
    email: body.email ?? "",
    name: body.name ?? "",
    password: body.password ?? "",
    shareUsageData: ShareUsageData.parse(body.shareUsageData),
    heardFrom: heardFrom.answer,
  };
}

/**
 * Store the first administrator's usage-data choice, answering the refusal
 * setup fails with when it cannot be stored, or null once it is.
 */
async function storeUsageChoice(
  deps: Pick<SetupHandlerDeps, "usageData" | "hasAdministrator">,
  requested: boolean | undefined,
  request: Request
): Promise<{ refused: Response } | { takeBack: () => Promise<void> }> {
  try {
    const stored = await (await usageDataOf(deps)).save(requested);
    return {
      // Taking the choice back must not hide why the account was not made:
      // a failure to undo is logged, and the setup's own outcome stands.
      takeBack: async () => {
        try {
          // A failure after the account was committed (a later seeding step)
          // still left an administrator, made with this choice: it is kept.
          // Asked again here, under the claim, rather than inferred from how
          // creation failed.
          if (await deps.hasAdministrator()) return;
          await stored.undo();
        } catch (err) {
          getNextlyLogger().error({
            kind: "setup-usage-data-undo-failed",
            requestId: readOrGenerateRequestId(request),
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    };
  } catch (err) {
    const requestId = readOrGenerateRequestId(request);
    const nextlyErr = NextlyError.is(err)
      ? err
      : NextlyError.busyOr(err, () =>
          NextlyError.serviceUnavailable({
            logMessage: "setup: storing the usage data choice failed",
            cause: err as Error,
          })
        );
    getNextlyLogger().error({
      kind: "setup-usage-data-failed",
      ...nextlyErr.toLogJSON(requestId),
    });
    return { refused: buildAuthErrorResponse(nextlyErr, requestId) };
  }
}

export async function handleSetup(
  request: Request,
  deps: SetupHandlerDeps,
  hooks: {
    /**
     * Count a setup request against the auth rate limit, answering 429 once
     * it is spent. Called for every request without a valid setup token,
     * before setup does any work: a valid token opens setup whatever the
     * limit holds.
     */
    limitWithoutValidToken?: (request: Request) => Promise<Response | null>;
  } = {}
): Promise<Response> {
  const read = await readSetupRequest(
    request,
    deps.setupToken,
    limited => hooks.limitWithoutValidToken?.(limited) ?? Promise.resolve(null)
  );
  if (read instanceof Response) return read;
  const { body, verdict } = read;
  // Fail closed: an unknown answer must not be treated as "no administrator",
  // otherwise a transient DB failure could allow a second super-admin to be
  // created while the real one is invisible to the query.
  let administratorExists: boolean;
  try {
    administratorExists = await deps.hasAdministrator();
  } catch (err) {
    const requestId = readOrGenerateRequestId(request);
    const nextlyErr = NextlyError.is(err)
      ? err
      : NextlyError.busyOr(err, () =>
          NextlyError.serviceUnavailable({
            logMessage: "setup: administrator pre-check failed",
            cause: err as Error,
          })
        );
    getNextlyLogger().error({
      kind: "setup-precheck-failed",
      ...nextlyErr.toLogJSON(requestId),
    });
    return buildAuthErrorResponse(nextlyErr, requestId);
  }
  if (administratorExists) return setupCompleteResponse();

  const csrfRefused = csrfRefusal(
    request,
    body,
    deps,
    readOrGenerateRequestId(request)
  );
  if (csrfRefused) return csrfRefused;

  const tokenRefused = setupTokenRefusal(verdict, request);
  if (tokenRefused) return tokenRefused;

  const input = await setupInput(body, request);
  if (input instanceof Response) return input;
  const { email, name, password, shareUsageData, heardFrom } = input;

  // One setup at a time: of any number arriving together, exactly one creates
  // the administrator and the rest are refused as setup having completed. The
  // gate is asked again under the claim, for a setup that finished just
  // before this one claimed.
  const claim = await deps.setupToken.claim();
  if (!claim) return setupCompleteResponse();
  let user: { id: string; email: string; name: string };
  try {
    if (await deps.hasAdministrator()) return setupCompleteResponse();
    // The token again, against the stored record as it is now rather than a
    // cached read: one replaced after this request was judged, because it
    // leaked, must not open setup.
    if (
      verdict !== "not-required" &&
      (await deps.setupToken.confirm(body.setupToken)) !== "valid"
    ) {
      return tokenRequiredResponse(request);
    }
    // The usage-data choice, stored after every refusal above, so a refused
    // setup never changes a live site's switch, and before the account, so
    // a choice that cannot be stored fails setup with no account made rather
    // than leaving an administrator whose "no" was lost. Should the account
    // then not be made, the choice is taken back: only an administrator's
    // choice is kept.
    const usage = await storeUsageChoice(deps, shareUsageData, request);
    if ("refused" in usage) return usage.refused;
    // Create super admin (seeds permissions internally, hashes password internally)
    let created: Awaited<ReturnType<SetupHandlerDeps["createSuperAdmin"]>>;
    try {
      created = await deps.createSuperAdmin({ email, name, password });
    } catch (err) {
      await usage.takeBack();
      throw err;
    }
    // Another setup made the administrator while this one was creating it.
    if (!created) {
      await usage.takeBack();
      return setupCompleteResponse();
    }
    user = created;
    // Spent with the administrator's creation: no token opens setup again.
    await deps.setupToken.spend();
  } finally {
    await claim.release();
  }
  // The first administrator is made: its milestone goes to the site's usage
  // data, which decides after the response whether the site shares, and
  // keeps the answer only in the event it sends.
  raiseFirstAdminMilestone(deps, heardFrom);

  const sessionRoles = await deps.fetchSessionRoles(user.id);
  const { roleIds } = sessionRoles;
  const claims = buildClaims({
    userId: user.id,
    email: user.email,
    name: user.name,
    image: null,
    roleIds,
    // The account was created just now, so no change has ended its sessions.
    sessionEpoch: 0,
  });
  const { token: accessToken, expiresAt: accessTokenExpiresAt } =
    // Capped as every session's token is, by the first of its roles to lapse.
    await signAccessTokenWithExpiry(
      claims,
      deps.secret,
      deps.accessTokenTTL,
      "session",
      sessionRoles.validUntil
    );

  const rawRefreshToken = await storeNewRefreshToken(deps, user.id, request);

  // The shared account-state gate does not run here, because this session is
  // handed to the account setup just created: active, and verified by the
  // operator who reached the setup route at all. There is no earlier state for
  // the gate to refuse.
  //
  // Setup issues a real session, so it is a completed login and belongs in the
  // trail like any other. It does not route through `issueSession` because it
  // is account creation rather than authentication — different status, message,
  // and no login hooks — but the session it hands out is the same thing.
  await deps.auditLog.write({
    kind: "login-succeeded",
    actorUserId: user.id,
    ipAddress: getTrustedClientIp(request, {
      trustProxy: deps.trustProxy,
      trustedProxyIps: deps.trustedProxyIps,
    }),
    userAgent: request.headers.get("user-agent"),
    // Which way in, as every other success row says: here, the setup route.
    metadata: { strategy: SETUP_STRATEGY },
  });

  const cookies = sessionCookies(accessToken, rawRefreshToken, deps);

  // Action message is "Setup complete." plus the freshly-issued user +
  // tokens (spec §7.6). Tokens still travel as HttpOnly cookies;
  // surfacing them in the body matches login-handler shape so SDK
  // consumers can pick them up uniformly.
  return respondAction(
    "Setup complete.",
    {
      user: { id: user.id, email: user.email, name: user.name, roleIds },
      accessToken,
      refreshToken: rawRefreshToken,
      // Authoritative server-side exp = the accessToken JWT's own exp claim,
      // not cookie max-age and not a fresh clock reading taken after the
      // awaited work above.
      expiresAt: accessTokenExpiresAt.toISOString(),
    },
    { status: 201, headers: buildCookieHeaders(cookies) }
  );
}

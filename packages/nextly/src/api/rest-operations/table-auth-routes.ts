/**
 * The auth routes (`/auth/*`), declared as rows of the REST operations table: every route the
 * auth router answers, each once, matched through the same matcher as the general router's rows
 * (`match.ts`). The auth router is still caught before the general router, and each route's own
 * handler judges its caller (a sign-in's credentials, a session or pending cookie, a one-time
 * token); the rows say how a write is held to this site (`csrf`) and how the auth rate limit
 * counts it (`limit`), and the router reads both from here.
 *
 * @module api/rest-operations/table-auth-routes
 * @experimental
 */
import type { DeclaredOperation } from "./operation";

/**
 * How the auth rate limit counts a request to a route: before its handler runs, or by its
 * handler, which counts only what it says (setup counts a wrong setup token, never a right one,
 * so a valid token completes setup whatever the budget holds).
 *
 * Every route counted shares one per-address bucket. Sign-in is the obvious credential-stuffing
 * target, but registering, a forgotten password and a reset are sensitive too (account
 * enumeration, mail bombing, token grinding), and an attacker who spends one must not refresh
 * their budget by switching to another.
 */
export type AuthRateLimit = "before" | "handler";

/** One auth route: a declared operation, with how the auth rate limit counts it. */
export interface AuthOperation extends DeclaredOperation {
  readonly limit?: AuthRateLimit;
}

/** The handler judges the caller; a write's CSRF token is checked by the handler too. */
const HANDLER_WITH_TOKEN = {
  kind: "checked-when-called",
  csrf: "token",
} as const;

/** The handler judges the caller; nothing to hold to this site (a read, or a one-time token). */
const HANDLER = { kind: "checked-when-called" } as const;

export const AUTH_OPERATIONS = [
  {
    id: "getSetupStatus",
    verb: "GET",
    path: ["auth", "setup-status"],
    summary:
      "Say whether the site is set up, whether it needs a first administrator, and what a password must be.",
    auth: { kind: "public" },
    envelope: "data",
    stability: "stable",
  },
  {
    id: "getSession",
    verb: "GET",
    path: ["auth", "session"],
    summary:
      "Read the signed-in person and their access token, from the session cookie.",
    auth: HANDLER,
    envelope: "data",
    stability: "stable",
  },
  {
    id: "getCsrfToken",
    verb: "GET",
    path: ["auth", "csrf"],
    summary:
      "Get a CSRF token, set beside it as a cookie, for the auth writes that ask for one.",
    auth: { kind: "public" },
    envelope: "data",
    stability: "stable",
  },
  {
    id: "getAuthUi",
    verb: "GET",
    path: ["auth", "ui"],
    summary: "Read the sign-in screen's settings.",
    auth: { kind: "public" },
    envelope: "data",
    stability: "experimental",
    internal: true,
  },
  {
    id: "getPendingSignIn",
    verb: "GET",
    path: ["auth", "pending"],
    summary: "Say which challenge, if any, an interrupted sign-in left open.",
    auth: HANDLER,
    envelope: "data",
    stability: "experimental",
    internal: true,
  },
  {
    id: "signIn",
    verb: "POST",
    path: ["auth", "login"],
    summary: "Sign in with an email and a password; sets the session cookies.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    limit: "before",
  },
  {
    id: "resolveSignInChallenge",
    verb: "POST",
    path: ["auth", "challenge", "resolve"],
    summary: "Answer the challenge a sign-in asked for, finishing the sign-in.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "experimental",
    limit: "before",
  },
  {
    id: "signOut",
    verb: "POST",
    path: ["auth", "logout"],
    summary: "Sign out; clears the session cookies.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
  },
  {
    id: "refreshSession",
    verb: "POST",
    path: ["auth", "refresh"],
    summary:
      "Renew the session from its refresh cookie; sent from this site or an allowed origin.",
    auth: { kind: "checked-when-called", csrf: "origin" },
    envelope: "data",
    stability: "stable",
  },
  {
    id: "setUpSite",
    verb: "POST",
    path: ["auth", "setup"],
    summary:
      "Create the first administrator, while there is none; in production, with the setup token.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    limit: "handler",
  },
  {
    id: "register",
    verb: "POST",
    path: ["auth", "register"],
    summary: "Register an account, where the site allows registration.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    limit: "before",
  },
  {
    id: "forgotPassword",
    verb: "POST",
    path: ["auth", "forgot-password"],
    summary: "Send a password reset link to an account's email.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    limit: "before",
  },
  {
    id: "resetPassword",
    verb: "POST",
    path: ["auth", "reset-password"],
    summary: "Set a new password with a reset link's token.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    limit: "before",
  },
  {
    id: "acceptInvite",
    verb: "POST",
    path: ["auth", "accept-invite"],
    summary:
      "Accept an invitation with its token, setting the account's password.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    // Same bucket as a reset: both consume a token, so both are grind-able by an attacker
    // holding no token at all.
    limit: "before",
  },
  {
    id: "setInitialPassword",
    verb: "POST",
    path: ["auth", "set-initial-password"],
    summary:
      "Set a first password where a sign-in said one must be chosen, with its pending token.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "experimental",
    // Consumes a single-purpose pending token and sets a password: the same grind and replay
    // surface as the other token-consuming routes.
    limit: "before",
  },
  {
    id: "redeemFirstAdminLink",
    verb: "POST",
    path: ["auth", "first-admin-link"],
    summary:
      "Spend a first administrator's one-time sign-in link, setting their password.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "experimental",
    // Spends a first administrator's one-time sign-in link and sets a password: the same grind
    // surface as a reset, for an attacker holding no link.
    limit: "before",
  },
  {
    id: "verifyEmail",
    verb: "POST",
    path: ["auth", "verify-email"],
    summary: "Verify an account's email with the token its link carries.",
    auth: HANDLER,
    envelope: "action",
    stability: "stable",
    // Consumes the single-use verification token, as a reset consumes its own: the same grind
    // surface for an attacker holding no token.
    limit: "before",
  },
  {
    id: "resendEmailVerification",
    verb: "POST",
    path: ["auth", "verify-email", "resend"],
    summary: "Send an account's email verification link again.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
    // Sends an email on request, like a forgotten password: unlimited, it is a way to mail any
    // registered address as often as someone likes.
    limit: "before",
  },
  {
    id: "changePassword",
    verb: "PATCH",
    path: ["auth", "change-password"],
    summary:
      "Change the signed-in person's password; signs out every session they had.",
    auth: HANDLER_WITH_TOKEN,
    envelope: "action",
    stability: "stable",
  },
] as const satisfies readonly AuthOperation[];

/** The name of an auth route: what the auth router's handler map is keyed by. */
export type AuthOperationId = (typeof AUTH_OPERATIONS)[number]["id"];

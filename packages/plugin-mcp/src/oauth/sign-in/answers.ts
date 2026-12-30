/**
 * How sign-in answers: back to the app through the browser, to the person on
 * a page of this site, or to the app directly from the token endpoint.
 *
 * Every answer that goes back to an app names this site as its issuer (`iss`,
 * RFC 9207), errors included, so an app signed in to several servers can tell
 * whose answer it holds. {@link returnToApp} is the only place such an
 * address is made, and it takes no answer without an issuer.
 *
 * @module oauth/sign-in/answers
 */
import type { RequestError } from "./authorize-request";

/** What an app is told at its return address. */
export type AppAnswer =
  | { readonly code: string }
  | { readonly error: RequestError | "access_denied" };

/**
 * The address that takes `answer` back to the app: its return address with
 * the answer, its own `state` and the issuer added to the query. The address
 * itself is kept as written, a query it already has included. Only for an
 * address already matched against the app's own list.
 */
export function returnToApp(
  to: { readonly redirectUri: string; readonly state: string | null },
  answer: AppAnswer,
  issuer: string
): string {
  const added = new URLSearchParams({ ...answer });
  if (to.state !== null) added.set("state", to.state);
  added.set("iss", issuer);
  const joint = to.redirectUri.includes("?") ? "&" : "?";
  return `${to.redirectUri}${joint}${added.toString()}`;
}

/** Headers for an answer nothing between here and the browser may keep. */
const NOT_KEPT = {
  "cache-control": "no-store",
  // The address holds the app's request, or the handle to one.
  "referrer-policy": "no-referrer",
} as const;

/** Send the browser to `location`, an address on this site. */
export function sendTo(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { ...NOT_KEPT, location },
  });
}

/** `text` with every character HTML gives a meaning replaced. */
function escaped(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * A page of this site for a person whose request can't go on, and can't be
 * answered to the app either. `message` is the site's own words: nothing an
 * app sent is ever part of it. The page runs no script, loads nothing and
 * can't be framed.
 */
export function problemPage(status: number, message: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>This app can't connect</title>
<style>
:root { color-scheme: light dark; }
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 34rem; margin: 15vh auto 0; padding: 0 1.25rem; }
h1 { font-size: 1.375rem; line-height: 1.3; }
</style>
</head>
<body>
<main>
<h1>This app can't connect</h1>
<p>${escaped(message)}</p>
<p>Nothing was shared with the app. You can close this page.</p>
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      ...NOT_KEPT,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

/** A document any page may read, as the standards ask of metadata. */
export function publicDocument(body: Record<string, unknown>): Response {
  return Response.json(body, {
    headers: {
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}

/** The errors the token endpoint answers with. */
export type TokenError =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "invalid_scope"
  | "invalid_target"
  | "unsupported_grant_type"
  | "temporarily_unavailable"
  | "too_many_requests";

/** Each error's status, and one line for whoever builds the app. */
const TOKEN_ERRORS: Readonly<Record<TokenError, readonly [number, string]>> = {
  invalid_request: [
    400,
    "Send the parameters once each as application/x-www-form-urlencoded, with every one the grant needs.",
  ],
  invalid_client: [
    401,
    "This site doesn't know the client, or it sent a secret or an assertion: the only method here is none.",
  ],
  invalid_grant: [
    400,
    "The code or refresh token is wrong, used, expired or revoked, or was issued to another client.",
  ],
  invalid_scope: [400, "The scope names something this site has none of."],
  invalid_target: [400, "The resource is not the one this site issues for."],
  unsupported_grant_type: [
    400,
    "Only authorization_code and refresh_token are supported.",
  ],
  temporarily_unavailable: [
    503,
    "AI apps can't get tokens right now. Nothing was used up: try again with the same request.",
  ],
  too_many_requests: [429, "Too many attempts. Wait, then try again."],
};

/** Headers of every token answer. */
const TOKEN_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
  // A client that runs in a page calls this endpoint too. No cookie is read
  // here, so any page may.
  "access-control-allow-origin": "*",
} as const;

/** How long an app told to wait is told to, when nothing says how long. */
const WAIT_SECONDS = 60;

/**
 * Answer an app's token request with `error`. One that only has to wait is
 * told how long, `retryAfterMs` where it is known.
 */
export function tokenError(error: TokenError, retryAfterMs?: number): Response {
  const [status, description] = TOKEN_ERRORS[error];
  const headers = new Headers(TOKEN_HEADERS);
  if (status === 401) {
    // Every 401 names a scheme (RFC 9110 §15.5.2), and a client that sent its
    // secret in a header is told the one it used (RFC 6749 §5.2).
    headers.set("www-authenticate", 'Basic realm="token endpoint"');
  }
  if (status === 429 || status === 503) {
    const seconds =
      retryAfterMs === undefined
        ? WAIT_SECONDS
        : Math.max(1, Math.ceil(retryAfterMs / 1000));
    headers.set("retry-after", String(seconds));
  }
  return Response.json(
    { error, error_description: description },
    { status, headers }
  );
}

/** Answer an app's token request with its tokens. */
export function tokenAnswer(tokens: {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly refreshToken: string;
  readonly scope: string;
}): Response {
  return Response.json(
    {
      access_token: tokens.accessToken,
      token_type: "Bearer",
      expires_in: tokens.expiresInSeconds,
      refresh_token: tokens.refreshToken,
      scope: tokens.scope,
    },
    { headers: TOKEN_HEADERS }
  );
}

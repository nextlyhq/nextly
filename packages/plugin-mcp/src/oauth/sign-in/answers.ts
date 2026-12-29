/**
 * How sign-in answers: back to the app through the browser, or to the person
 * on a page of this site.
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

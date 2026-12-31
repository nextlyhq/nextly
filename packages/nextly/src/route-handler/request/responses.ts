/**
 * Shaping a response on its way out: private to a signed-in caller, and the
 * global date and time formatting, which leaves marked responses alone.
 */

import { carriesNoCredential } from "@nextly/auth/middleware";

// canonical respondX wire shapes (spec §5.1) instead of the
// hand-rolled `{ data: <payload> }` envelope.
import {
  SKIP_DATE_FORMATTING_HEADER,
  applySessionCacheHeaders,
} from "../../api/response-shapes";
import {
  SKIP_TIMEZONE_FORMAT_HEADER,
  withTimezoneFormatting,
} from "../../lib/date-formatting";

// ============================================================================
// Global API Date/Time Formatting
// ============================================================================

/**
 * Marks a response the global date/time pass must leave alone.
 *
 * That pass renders CONTENT timestamps in the viewer's timezone. A payload of
 * configuration carries none, so every date-like string in it is opaque text
 * belonging to whoever wrote it — a plugin's `clientConfig` most clearly, which
 * is promised to arrive exactly as declared. Rewriting `"2026-08-04T12:34Z"`
 * into a normalised, timezone-shifted form breaks that promise for a value the
 * pass cannot know the meaning of.
 *
 * A header rather than a path test: the handler knows what it is returning,
 * whereas a path can be matched by a plugin route that happens to end in the
 * same segment and should keep its ordinary formatting.
 */

/**
 * The response marked private to its caller where the request was signed in
 * (it carried a session cookie or an `Authorization` header) or the response
 * signs one in (it sets a cookie): `private, no-store` and `Vary` on the
 * credentials, through the one definition every private answer uses.
 *
 * At the boundary every verb passes, rather than per route, so a route added
 * later, a plugin's route asking for `public` caching, or a refusal, cannot
 * reach a signed-in caller as something a shared cache may keep and replay
 * to the next person. A request with no credential is left as its route
 * answered it: a visitor's public read may be cached.
 *
 * Rebuilt over copied headers, since a handler may return a response whose
 * headers cannot be changed.
 */
export function privateToSignedIn(req: Request, response: Response): Response {
  if (carriesNoCredential(req) && !response.headers.has("set-cookie")) {
    return response;
  }
  const headers = new Headers(response.headers);
  applySessionCacheHeaders(headers);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * The response without the control headers a handler used to talk to this
 * boundary.
 *
 * Both markers, unconditionally, and a new response only when one is present so
 * an ordinary reply is not rebuilt for nothing.
 *
 * 🔴 The DECISION they carry has to be read before this runs. Stripping first
 * and asking afterwards silently turns every opt-out back on, which is the
 * failure this helper most invites.
 */
function withoutInternalMarkers(response: Response): Response {
  const marked =
    response.headers.has(SKIP_DATE_FORMATTING_HEADER) ||
    response.headers.has(SKIP_TIMEZONE_FORMAT_HEADER);
  if (!marked) return response;
  const headers = new Headers(response.headers);
  headers.delete(SKIP_DATE_FORMATTING_HEADER);
  headers.delete(SKIP_TIMEZONE_FORMAT_HEADER);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function applyGlobalDateFormatting(
  response: Response,
  req?: Request,
  /**
   * Whether the handler answered with a response it formatted itself
   * (`datesFormatted`, asked of its own response, before the request id was
   * added to it): its dates already read in the configured timezone.
   */
  formattedByHandler = false
): Promise<Response> {
  // READ the markers, then remove them, then act on what they said.
  //
  // Removed before the content-type check rather than after, because that check
  // returns early and `withTimezoneFormatting` — the only other place either
  // marker comes off — is downstream of it. A plugin answering with CSV or XML,
  // which an export or a sitemap route does, therefore carried an internal
  // control header all the way to the client.
  //
  // Marked by the handler rather than matched by path: a plugin may mount its
  // own route ending in the same segment, and it should keep the formatting
  // every other plugin response gets.
  const optedOut =
    response.headers.has(SKIP_DATE_FORMATTING_HEADER) ||
    response.headers.get(SKIP_TIMEZONE_FORMAT_HEADER) === "1";
  const clean = withoutInternalMarkers(response);

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return clean;
  }

  if (optedOut || formattedByHandler) {
    return clean;
  }

  // Skip formatting for auth endpoints to avoid interfering with auth flow
  if (req) {
    const url = new URL(req.url);
    if (url.pathname.includes("/auth/")) {
      return clean;
    }
  }

  return withTimezoneFormatting(clean);
}

/**
 * The response boundary, reachable without booting a route.
 *
 * What it decides — which markers come off, and whether the body is rewritten —
 * is worth holding still, and the only other way to observe it is a full
 * request through the dynamic handlers.
 */
export const _applyGlobalDateFormattingForTest = applyGlobalDateFormatting;

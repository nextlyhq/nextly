/**
 * What the built-in REST router asks of every request it answers, before any
 * work: its REST limit; for a write the session cookie authenticates, that it
 * comes from the app's own origin or one `NEXTLY_ALLOWED_ORIGINS` names; and
 * for a route that reads JSON, that a body is sent as JSON.
 *
 * Asked at the one point the built-in router claims a request
 * ({@link claimForBuiltIn}), after a plugin route has had its turn and before
 * any branch of the router runs, so a route added to the router is asked it
 * without naming it anywhere. Every handler that runs through
 * `withErrorHandler` asks the same origin check (`checkSessionWriteOrigin`):
 * the media handlers and the `nextly/api/*` handlers an app mounts itself.
 *
 * What is not asked, and why, is listed once here:
 * {@link SESSION_WRITE_CHECK_EXEMPTIONS} and {@link RAW_BODY_ROUTES}.
 *
 * @module route-handler/request/session-write-checks
 */

import { buildErrorResponse } from "../../api/error-response";
import { readOrGenerateRequestId } from "../../api/request-id";
import { checkSessionWriteOrigin } from "../../auth/csrf/cross-site-session-write";
import { isUnsafeMethod } from "../../auth/csrf/validate";
import { NextlyError } from "../../errors/nextly-error";
import { currentRestLimitGate } from "../../middleware/rest-limit-gate";

/** A request the origin check is not asked of, and why. */
export interface SessionWriteCheckExemption {
  /** What is exempt, in words. */
  what: string;
  /** Why the check is not asked of it. */
  why: string;
  /**
   * Whether a request by this method to this path (the segments after the
   * API's mount) is one this exemption covers, for a check over the router.
   * `null` where the exemption is by credential, not by path.
   */
  covers: ((method: string, params: readonly string[]) => boolean) | null;
}

/**
 * Every request the session-write origin check is not asked of, with why.
 *
 * The check runs where the built-in router claims a request, so what reaches
 * the router before that point, or never reaches it, is exempt by where it
 * runs; each such entry point is listed here. Nothing the router itself
 * answers is exempt.
 */
export const SESSION_WRITE_CHECK_EXEMPTIONS: readonly SessionWriteCheckExemption[] =
  [
    {
      what:
        "A write an API key, a Bearer token, a command-line credential or an " +
        "agent pass authenticates.",
      why:
        "None is a cookie the browser sends by itself. The check asks whether " +
        "the session cookie authenticates the request, as authentication " +
        "does, where a session wins over any Authorization header.",
      covers: null,
    },
    {
      what: "POST and PATCH under /auth: the auth router, reached before this router.",
      why:
        "It asks its own. Its write routes take a double-submit token as well " +
        "as the same origin check (validateCsrf; the auth CSRF coverage test " +
        "names each), except two: refresh takes the origin check alone, " +
        "since the admin's silent refresh has no token to send, and " +
        "verify-email is authenticated by the one-time token it carries, not " +
        "by the session, and takes neither.",
      covers: (method, params) =>
        params[0] === "auth" && (method === "POST" || method === "PATCH"),
    },
    {
      what: "Every request under /command: the command door.",
      why:
        "It reads no session, and refuses a request from a browser page " +
        "itself, before this router is reached.",
      covers: (_method, params) => params[0] === "command",
    },
    {
      what:
        "Plugin routes: under /plugins/<name>, and at the root where no " +
        "built-in route answers.",
      why:
        "The plugin route dispatcher asks its own check of them: the same " +
        "origin for a write the session cookie authenticates, a token as " +
        "well with csrf: true, a refusal with csrf: false. A public plugin " +
        "route (the form receiver, the fonts stylesheet, a form's uploads) " +
        "authenticates nobody, and ctx.auth.currentUser answers no user to a " +
        "write from an origin the app does not accept.",
      covers: (_method, params) => params[0] === "plugins",
    },
  ];

/** A built-in route that reads a body of its own type, not JSON. */
interface RawBodyRoute {
  service: string;
  method: string;
  why: string;
}

/**
 * The built-in routes that take a body other than JSON, with why. Every
 * other route the router answers reads JSON, and refuses another body.
 */
export const RAW_BODY_ROUTES: readonly RawBodyRoute[] = [
  {
    service: "files",
    method: "receiveLocalFile",
    why:
      "PUT /files/local/:token takes a file's own bytes, in the type its " +
      "signed link names.",
  },
];

/**
 * What a route the built-in router answers reads as its body: JSON, its own
 * bytes, or nothing (a read, or an answer for a path no route serves).
 */
export type BuiltInBody = "json" | "raw" | "unread";

/** What the route this service and method name reads as its body. */
export function builtInRouteBody(service: string, method: string): BuiltInBody {
  return RAW_BODY_ROUTES.some(
    route => route.service === service && route.method === method
  )
    ? "raw"
    : "json";
}

/** Whether a `Content-Type` names JSON: `application/json` or `+json`. */
function isJsonMediaType(contentType: string): boolean {
  const essence = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return (
    essence === "application/json" ||
    (essence.startsWith("application/") && essence.endsWith("+json"))
  );
}

/**
 * Whether a write carries a body that is not JSON: one of another declared
 * type, or one declared by its length or its transfer coding with no type at
 * all. A body declared empty (`Content-Length: 0`) is no body.
 */
function sendsBodyNotJson(req: Request): boolean {
  if (!isUnsafeMethod(req.method)) return false;
  const length = req.headers.get("content-length");
  if (length?.trim() === "0") return false;
  const contentType = req.headers.get("content-type");
  if (contentType !== null) return !isJsonMediaType(contentType);
  // No type and no length or transfer coding: read as no body. Over HTTP/2 a
  // body can arrive with neither header, so one sent with no type that way
  // reaches the route. A browser's cross-site write is not left to this
  // check: the origin check above refuses it whatever its body.
  return length !== null || req.headers.has("transfer-encoding");
}

/**
 * The 415 for a write to a route that reads JSON carrying another body, as
 * an answer; `null` when it carries JSON or nothing.
 */
function refuseBodyNotJson(req: Request): Response | null {
  if (!sendsBodyNotJson(req)) return null;
  return buildErrorResponse(
    NextlyError.bodyNotJson({
      logContext: {
        reason: "body-not-json",
        contentType: req.headers.get("content-type"),
      },
    }),
    { requestId: readOrGenerateRequestId(req) }
  );
}

/**
 * A write handler this package exports for an app to mount itself
 * (`nextly/api/collections-schema` and the others the package's `exports`
 * name), held to the router's claim before its work, since such a handler is
 * reached without passing the router: the origin of a write the session
 * cookie authenticates, then a JSON body. Every write those modules export is
 * wrapped in this, and each reads JSON or nothing.
 */
export function claimedWrite<TArgs extends [Request, ...unknown[]]>(
  handler: (...args: TArgs) => Promise<Response>
): (...args: TArgs) => Promise<Response> {
  return async (...args: TArgs) =>
    (await claimForBuiltIn(args[0], "json")) ?? handler(...args);
}

/**
 * The built-in router's claim on a request: its REST limit, then for a
 * write the origin check, then for a route reading JSON the body's type.
 * The answer refusing it, or `null` when the route may run. A limit already
 * decided answers nothing here, so a request is counted once.
 */
export async function claimForBuiltIn(
  req: Request,
  body: BuiltInBody
): Promise<Response | null> {
  const limited = await currentRestLimitGate()?.settle("core");
  if (limited) return limited;
  const crossSite = await checkSessionWriteOrigin(req);
  if (crossSite) return crossSite;
  return body === "json" ? refuseBodyNotJson(req) : null;
}

// `unstable_rethrow` comes from `../actions/next-runtime`, the one place
// that loads it: lazily, through `createRequire`, with a digest check to
// fall back on when `next/navigation` cannot be loaded.
import { getUnstableRethrow } from "../actions/next-runtime";
import { runWithAccessMemo } from "../auth/access/request-memo";
import { currentCallerScope, runForRequest } from "../auth/caller-scope";
import { checkSessionWriteOrigin } from "../auth/csrf/cross-site-session-write";
import { readInThisContext } from "../auth/read-in-this-context";
import { isDbError } from "../database/errors";
import { withTransactionBoundsDefault } from "../database/transaction-bounds";
import { recordIfServerError } from "../domains/health/server-errors";
import { NextlyError } from "../errors/nextly-error";
import { runWithRequestScope } from "../hooks/request-scope";
import {
  currentFlattenedErrors,
  logFlattenedErrors,
  withSideEffectWarnings,
} from "../hooks/side-effect-warnings";
import { getNextlyLogger } from "../observability/logger";
import { getGlobalOnError, type OnErrorHook } from "../observability/on-error";

import { buildErrorResponse } from "./error-response";
import { readOrGenerateRequestId, withRequestIdHeader } from "./request-id";

type WithErrorHandlerOptions = {
  /** Per-call observability hook. Fired before the global hook. */
  onError?: OnErrorHook;
  /** Public message used when wrapping unknown errors. Default: generic. */
  internalErrorMessage?: string;
  /**
   * The handler authenticates nothing by the session cookie, on any path it
   * answers, so the origin of a write made with the session is not asked: a
   * cookie that comes along carries no authority there, and the handler's own
   * refusal answers the request. For the command door alone; a handler that
   * reads the session, or hands the request to one that does, never sets it.
   */
  readsNoSession?: true;
};

const DEFAULT_INTERNAL_MESSAGE = "An unexpected error occurred.";

/**
 * HTTP boundary wrapper for Next.js App Router Route Handlers.
 *
 * Responsibilities (in order, per spec §11.2):
 * 1. Read or generate a Stripe-style `requestId` for this request.
 * 2. Run the handler.
 * 3. On thrown values: pass Next.js sentinel errors (`redirect`, `notFound`,
 *    dynamic-API bailouts) through `unstable_rethrow` first.
 * 4. Otherwise classify: `NextlyError` directly, `DbError` via the safety
 *    net, anything else wrapped as `NextlyError.internal`.
 * 5. Log the classified error.
 * 6. Fire the per-call `onError` hook, then the global one. Hook failures
 *    are logged but never poison the response.
 * 7. Serialize via `toResponseJSON(requestId)` with `application/problem+json`
 *    content type, the response status, and `X-Request-Id`. `Retry-After`
 *    is set for `RATE_LIMITED`.
 *
 * Generic over `TArgs` so it transparently supports both static handlers
 * (`(req)`) and dynamic-segment handlers (`(req, { params })`).
 */

export function withErrorHandler<TArgs extends unknown[]>(
  handler: (...args: TArgs) => Promise<Response>,
  options?: WithErrorHandlerOptions
): (...args: TArgs) => Promise<Response> {
  const internalMessage =
    options?.internalErrorMessage ?? DEFAULT_INTERNAL_MESSAGE;

  return async (...args: TArgs): Promise<Response> => {
    const req = args[0] as Request;
    const requestId = readOrGenerateRequestId(req);
    const route = (() => {
      try {
        return new URL(req.url).pathname;
      } catch {
        return undefined;
      }
    })();
    const method = req.method;

    let response: Response;
    // Captured inside the scope below, because it closes before the catch that
    // reads this. Development-only detail is built from it.
    let flattenedInRequest: NextlyError[] = [];

    try {
      // Opens the post-commit warning scope for the standalone handlers this
      // package exports for direct re-export (`nextly/api/singles-detail` and
      // friends). Those never pass through `createDynamicHandlers`, so without
      // this a hook that failed after their write committed would be logged
      // and dropped while the equivalent dynamic route reported it.
      //
      // Scopes nest, so a handler reached through the dynamic router is inside
      // that request's scope as well and the failure still reaches both.
      ({ result: response } = await withSideEffectWarnings(async () => {
        try {
          // A write the session cookie authenticates, from an origin the app
          // does not accept, is refused before the handler runs: the check
          // the built-in router asks (`auth/csrf/cross-site-session-write`).
          // Asked here because every route handler this package exports runs
          // through this wrapper, the `nextly/api/*` handlers an app mounts
          // itself and the media handlers among them, and none of those
          // passes the router. Inside the error boundary, so anything it
          // throws is answered as every other failure is. A handler reached
          // through the router was asked already; asking again gives the
          // same answer and reads nothing for a request from an accepted
          // origin.
          const crossSite =
            options?.readsNoSession === true
              ? null
              : await checkSessionWriteOrigin(req);
          if (crossSite) return crossSite;
          // Pins the request for everything this handler reaches, so a hook
          // several layers down is told about the caller without every layer
          // between having to forward it. An operation handed one explicitly
          // still uses that one.
          // With one memo of access lookups for the request; see
          // `runWithAccessMemo`.
          // And every transaction it opens held to the request bounds, as a
          // request through `createDynamicHandlers` is: a standalone handler
          // (a media replace, a Single's detail) whose process stops part way
          // never keeps its locks for good. Scopes nest, so one reached
          // through the dynamic router keeps that request's.
          return await runWithAccessMemo(() =>
            withTransactionBoundsDefault(() =>
              // The key it authenticates with is the caller scope of all it
              // runs, and of an answer it goes on writing once it returned.
              runForRequest(req, () =>
                runWithRequestScope(req, async () => {
                  const answer = await handler(...args);
                  return currentCallerScope() === undefined
                    ? answer
                    : readInThisContext(answer);
                })
              )
            )
          );
        } finally {
          // Captured, not logged, and inside the scope because it closes when
          // this returns. In a `finally` because a request that flattened an
          // error and then threw is exactly the one whose detail an operator
          // needs. Writing them happens once the response is final, so the id
          // in the log is the one the caller actually receives.
          flattenedInRequest = currentFlattenedErrors();
        }
      }));
    } catch (err) {
      // (1) Re-throw Next.js sentinels FIRST. Without this, `redirect()` /
      // `notFound()` inside a handler get silently converted to 500s.
      // `getUnstableRethrow` never throws for any other error, even where
      // `next/navigation` cannot be loaded (see `../actions/next-runtime`).
      getUnstableRethrow()(err);

      // (2) Classify.
      let nextlyErr: NextlyError;
      if (NextlyError.is(err)) {
        nextlyErr = err;
      } else if (isDbError(err)) {
        // Safety net: a DbError reaching the API layer means the service /
        // repository didn't convert. Wrap and warn so the gap is visible.
        getNextlyLogger().warn({
          kind: "stray-db-error-converted",
          requestId,
          route,
          method,
          dbKind: err.kind,
        });
        nextlyErr = NextlyError.fromDatabaseError(err);
      } else {
        // Internal, unless the database was only busy.
        nextlyErr = NextlyError.fromUnexpected(err);
      }

      // (3) Log.
      //
      // Guarded because `logContext` is whatever a thrower attached and the
      // default logger serializes its payload: a cycle or a BigInt in there
      // would throw from inside this catch and reject the request, so the
      // caller would get nothing instead of the error the handler built. The
      // same reason the hooks below are described as never poisoning the
      // response.
      try {
        getNextlyLogger().error({
          kind: "route-handler-error",
          ...nextlyErr.toLogJSON(requestId),
          route,
          method,
        });
      } catch {
        // Deliberately swallowed; see above.
      }

      // (4) Fire hooks (per-call before global). Failures are logged but never
      // poison the response.
      const ctx = {
        kind: "route-handler" as const,
        requestId,
        route,
        method,
        request: req,
      };
      if (options?.onError) {
        try {
          await options.onError(nextlyErr, ctx);
        } catch (hookErr) {
          getNextlyLogger().warn({
            kind: "onError-hook-failed",
            layer: "per-call",
            requestId,
            err: String(hookErr),
          });
        }
      }
      const globalHook = getGlobalOnError();
      if (globalHook) {
        try {
          await globalHook(nextlyErr, ctx);
        } catch (hookErr) {
          getNextlyLogger().warn({
            kind: "onError-hook-failed",
            layer: "global",
            requestId,
            err: String(hookErr),
          });
        }
      }

      // (5) Serialize. The body, its development-only detail, `Retry-After`
      // and the content type belong to the shared builder, so a route reached
      // through this wrapper and one reached through the plugin dispatcher
      // answer with the same thing.
      //
      // `flattenedInRequest` is passed rather than read there: the scope it
      // comes from closed when the handler returned, so this frame is the last
      // one that can still see it.
      response = buildErrorResponse(nextlyErr, {
        requestId,
        ...(options?.internalErrorMessage !== undefined
          ? { internalMessage }
          : {}),
        flattened: flattenedInRequest,
      });
    }

    // Always set X-Request-Id on the way out, unless the handler already did.
    response = withRequestIdHeader(response, requestId);

    // A server error, thrown or answered, counts toward System health's
    // "errors in the last 24 hours"; once per request, however many
    // boundaries it passed.
    recordIfServerError(req, response.status);

    // Written here rather than where they were collected, for two reasons.
    //
    // The id: a handler may put its own `X-Request-Id` on the response, which
    // is preserved above. Logging the request-derived one would hand the
    // operator an id the caller never saw, defeating the join this exists for,
    // so the effective one is read back off the response.
    //
    // The guard: this is observability, and a logger that throws — a custom
    // one, or the default meeting a circular `logContext` — must not replace a
    // response the handler already produced. Losing a log line is recoverable;
    // turning a successful write into a 500 is not.
    logFlattenedErrors(
      flattenedInRequest,
      entry => getNextlyLogger().error(entry),
      {
        requestId: response.headers.get("x-request-id") ?? requestId,
        route,
        method,
      }
    );
    return response;
  };
}

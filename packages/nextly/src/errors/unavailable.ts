/**
 * Whether a failure means Nextly is unavailable, and what a page render does
 * about it: fail in production rather than be served without what Nextly
 * would have given it.
 *
 * A page's head and structured data are asked of Nextly and its plugins while
 * the page renders. A failure there used to cost the page that answer and
 * nothing else, which is right for a failure that is the answer's own (a
 * plugin's bug, an answer of the wrong shape): it fails the same way however
 * often the page is rendered, and the page is better served without it. It
 * is wrong for an outage. Next.js keeps what a render produced: the page
 * rendered while the database was briefly unreachable is cached, or baked
 * into the build, without its SEO, and served that way until it is rendered
 * again. A render that fails instead keeps the page it would have replaced
 * (Next.js serves the last good page when a revalidation throws) and fails a
 * build rather than letting it ship such pages.
 *
 * So in production an unavailable Nextly fails the render, and every other
 * failure falls back as before. In development the fallback stays, with its
 * warning, so a database stopped on a laptop does not take every page down.
 *
 * Generic on purpose: it says nothing about SEO, so any code rendering a page
 * from Nextly, a plugin's included (through `@nextlyhq/plugin-sdk`), asks the
 * same question the same way.
 *
 * @module errors/unavailable
 */
import {
  isDbError,
  isUnreachedDatabaseCode,
  isUnreachedDbErrorKind,
  safeCode,
} from "../database/errors";
import { firstAnswer } from "../database/missing-column";
import { isStartFailure } from "../init/start-failure";
import { nextRenderType } from "../runtime/next-api";
import { isProductionRuntime } from "../shared/builder-refusal";
import { fnv1a36 } from "../shared/lib/fnv1a";

import { NextlyError } from "./nextly-error";

/**
 * The codes Nextly answers with when it cannot serve right now and trying
 * again shortly is the remedy: the database busy, a rule whose query was
 * given no connection, a service unavailable.
 */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "DATABASE_BUSY",
  "RULE_COULD_NOT_RUN",
  "SERVICE_UNAVAILABLE",
]);

/**
 * The same, as the adapters' own `DatabaseError` names them
 * (`@nextlyhq/adapter-drizzle`). Read by shape, as `isDbError` reads core's:
 * importing the adapter here would put a database package in every bundle
 * that reaches `NextlyError`.
 */
const UNAVAILABLE_ADAPTER_KINDS: ReadonlySet<string> = new Set([
  "connection",
  "timeout",
]);

/**
 * How the digest of an error made by `markedUnavailable` starts. In production React hands an error
 * that leaves a `"use cache"` function on as a copy without its message, code or cause: the digest
 * is all that arrives, and Next.js keeps one an error already has.
 */
const UNAVAILABLE_DIGEST = "NEXTLY_UNAVAILABLE;";

/** Whether `error`, or the copy a cached read handed on of it, carries that digest. */
function isMarkedUnavailable(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof error.digest === "string" &&
    error.digest.startsWith(UNAVAILABLE_DIGEST)
  );
}

/** Whether one level of an error chain, on its own, says Nextly is unavailable. */
function levelIsUnavailable(level: unknown): boolean {
  if (isStartFailure(level) || isMarkedUnavailable(level)) return true;
  if (NextlyError.is(level)) return UNAVAILABLE_CODES.has(level.code);
  if (isDbError(level) && isUnreachedDbErrorKind(level.kind)) return true;
  if (
    level instanceof Error &&
    level.name === "DatabaseError" &&
    "kind" in level &&
    typeof level.kind === "string" &&
    UNAVAILABLE_ADAPTER_KINDS.has(level.kind)
  ) {
    return true;
  }
  // Otherwise by the driver's code: a driver's own error, which a read through
  // Drizzle directly hands its caller unconverted, or an adapter's or core's
  // error of another kind that kept the code it could not classify.
  return isUnreachedDatabaseCode(safeCode(level));
}

/**
 * Whether `error` means Nextly is unavailable: its start failed, it answered
 * that the database is busy or a service unavailable, or the database could
 * not be reached or did not answer in time, whether an adapter, core or the
 * driver itself (by its code) said so. The error and every cause it carries
 * are read, since a service or Drizzle usually wraps what the driver threw.
 *
 * Anything else, a refusal, a bad answer, a bug, is not: it would fail the
 * same way on the next render.
 *
 * @experimental Settles with the page-metadata contract.
 */
export function isNextlyUnavailable(error: unknown): boolean {
  return (
    firstAnswer(error, level =>
      levelIsUnavailable(level) ? true : undefined
    ) === true
  );
}

/**
 * `error` as a cached read throws it: where it means Nextly is unavailable, a new error over it
 * whose digest says so, for whoever catches the copy. Anything else, and an error that says so
 * already, as it is.
 *
 * A new error, since the one caught may be shared or frozen, and may have a digest of Next.js's
 * from a cached read inside this one. The digest ends with a hash of the error it is over: Next.js
 * logs the first error under a digest and is silent about the next, so a fixed one would hide a
 * second, different failure.
 */
export function markedUnavailable(error: unknown): unknown {
  if (isMarkedUnavailable(error) || !isNextlyUnavailable(error)) return error;
  const { message, stack } = error as Partial<Error>;
  return Object.assign(
    NextlyError.serviceUnavailable(
      error instanceof Error ? { cause: error } : { logContext: { error } }
    ),
    { digest: `${UNAVAILABLE_DIGEST}${fnv1a36(`${message}${stack}`)}` }
  );
}

/** The phase Next.js sets while `next build` builds and prerenders. */
const PRODUCTION_BUILD_PHASE = "phase-production-build";

/**
 * Whether a page rendered now is rendered for production: by a production
 * server, or by `next build`. `next build` sets `NODE_ENV` to production
 * unless the environment already set it to something else, and sets
 * `NEXT_PHASE` either way, before it starts the workers that prerender, so a
 * build run under another `NODE_ENV` is still one.
 */
function renderingForProduction(): boolean {
  return (
    isProductionRuntime() || process.env.NEXT_PHASE === PRODUCTION_BUILD_PHASE
  );
}

/**
 * Whether the render under way is drawn for one visit only, so nothing of it is kept: Next.js's
 * own record of the render says `"request"` (`nextRenderType`). A prerender (`next build`, a page
 * drawn again once due, one drawn the first time to be kept), a `"use cache"` function, and a
 * render Next.js names no kind of may each be kept for later visitors.
 */
export function renderedForOneVisit(): boolean {
  return nextRenderType() === "request";
}

/** Whether the render under way is for production and may be kept for later visitors. */
function keptForProduction(): boolean {
  return renderingForProduction() && !renderedForOneVisit();
}

/**
 * Throw when the page is rendered for production and the render may be kept for later visitors
 * (not `renderedForOneVisit`), so it fails rather than keeping the fallback a failure gives for
 * everyone: Next.js keeps serving the page's last good render, and a build fails, `logMessage`
 * saying why. Return otherwise, for the caller's fallback, which only that visit is shown.
 *
 * For a failure the next render may not meet (Nextly unavailable, a read out of time). Carries
 * `error` as its cause.
 *
 * @experimental Settles with the page-metadata contract.
 */
export function failKeptRender(error: unknown, logMessage: string): void {
  if (!keptForProduction()) return;
  // Made without reading the clock (`NextlyError`), which a prerender refuses in place of this.
  throw NextlyError.serviceUnavailable({
    logMessage,
    ...(error instanceof Error ? { cause: error } : { logContext: { error } }),
  });
}

/**
 * Throw when `error` means Nextly is unavailable and the page is rendered for
 * production in a render that may be kept, so the render fails rather than
 * keeping the page without what Nextly would have given it; return
 * otherwise, for the caller's fallback. A render drawn for one visit
 * (`renderedForOneVisit`) is drawn with the fallback, which no later visitor
 * is served.
 *
 * For a catch around anything a page render asks of Nextly. Called after
 * Next.js's own control-flow signals are rethrown, and before the fallback:
 *
 * ```ts
 * try {
 *   return await askNextly();
 * } catch (error) {
 *   failRenderWhenUnavailable(error);
 *   return fallback;
 * }
 * ```
 *
 * A `NextlyError` that already says so is thrown as it is; anything else is
 * thrown as `SERVICE_UNAVAILABLE`, carrying it as its cause.
 *
 * @experimental Settles with the page-metadata contract.
 */
export function failRenderWhenUnavailable(error: unknown): void {
  if (!isNextlyUnavailable(error)) return;
  // One that already says so fails the render as it is.
  if (
    NextlyError.is(error) &&
    UNAVAILABLE_CODES.has(error.code) &&
    keptForProduction()
  ) {
    throw error;
  }
  failKeptRender(
    error,
    "Nextly is unavailable, so the page is not rendered: in production a page kept for later visitors is never kept without what Nextly gives it. Next.js keeps serving the page's last good render, and a build fails rather than shipping pages built without it."
  );
}

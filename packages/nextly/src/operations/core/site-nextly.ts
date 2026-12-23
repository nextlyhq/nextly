/**
 * The site's Direct API, as the run path hands an operation it: held to the
 * caller, and only what the boundary opens (`operations/run/site-boundary`).
 *
 * @module operations/core/site-nextly
 * @experimental
 */
import type { Nextly } from "../../direct-api/nextly";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationContext } from "../definition";

/**
 * The handle `context` carries to the site's data. A run that reaches site
 * data always has one; a context without it is the run path's mistake, not
 * the caller's, so it fails as an internal error naming the operation.
 *
 * @experimental
 */
export function siteNextly(
  context: OperationContext,
  operation: string
): Nextly {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "site-operation-without-site",
        operation,
        door: context.door,
      },
    });
  }
  return context.site.nextly;
}

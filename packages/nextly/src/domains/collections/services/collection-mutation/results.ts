/**
 * How a write's outcome is answered: a missing entry's message and item, the service result
 * an error becomes, and the errors a refused write throws.
 */

import { toDbError } from "../../../../database/errors";
import { NEXTLY_ERROR_STATUS, NextlyError } from "../../../../errors";
import { withOriginalError } from "../../../../errors/original-error";
import type { ValidationPublicData } from "../../../../errors/public-data";
import { refusedByDatabase } from "../../../../errors/refused-by-database";
import { recordFlattenedError } from "../../../../hooks/side-effect-warnings";
import type { SupportedDialect } from "../../../../types/database";
import type { CollectionServiceResult } from "../collection-types";

/** A write's words for an entry that is not there, naming it in a batch item. */
export function missingEntryMessage(
  entryId: string,
  identify: boolean
): string {
  return identify ? `Entry not found: ${entryId}` : "Entry not found";
}

/**
 * A batch item's refusal answered as missing, in the words its missing entry
 * gets, so an entry the caller may not read cannot be told apart from one
 * that is not there. Any other refusal is returned as it is.
 */
export function asMissingItem<T>(
  refused: CollectionServiceResult<T>,
  entryId: string,
  identify: boolean
): CollectionServiceResult<T> {
  if (!identify || refused.statusCode !== NEXTLY_ERROR_STATUS.NOT_FOUND) {
    return refused;
  }
  return { ...refused, message: missingEntryMessage(entryId, identify) };
}

/**
 * Convert any thrown error into the legacy CollectionServiceResult shape.
 *
 * - NextlyError instances pass through (publicMessage / statusCode preserved).
 * - What the database refused maps via `refusedByDatabase`, so driver text never
 *   reaches the wire; status & generic message come from §8.2 mapping. Only
 *   where nothing was stored: not once the write had committed (`written`), nor
 *   for a lost connection, which leaves that unknown.
 * - Anything else falls back to the caller-supplied default (status 500 unless
 *   overridden) without leaking error.message in cases the spec disallows it.
 *
 * Identifier-bearing detail in `logContext` is dropped from the result shape
 * because that shape is publicly surfaced — callers reading `result.message`
 * must only ever see §13.8-compliant generic strings.
 */
export function errorToServiceResult<T = unknown>(
  error: unknown,
  fallback: { statusCode?: number; defaultMessage: string },
  dialect: SupportedDialect,
  { written = false }: { written?: boolean } = {}
): CollectionServiceResult<T> {
  if (NextlyError.is(error)) {
    // Kept for the log before the detail is dropped below. The boundary
    // rebuilds an error from what survives this shape, so without this the
    // `cause` and `logContext` the thrower attached are gone before anything
    // logs them and every unexpected failure looks alike.
    recordFlattenedError(error);
    // Preserve per-field validation issues: the dispatcher and Direct API
    // rebuild the canonical envelope from this result, and without the
    // errors array the admin cannot map failures onto form fields.
    const validationErrors =
      error.code === "VALIDATION_ERROR"
        ? (error.publicData as ValidationPublicData | undefined)?.errors
        : undefined;
    // The envelope carries the thrown error itself, not just what survives
    // being made public, so the boundary that rebuilds from it can keep the
    // original as the rebuilt error's `cause`. Symbol-keyed, so it cannot
    // reach a response body.
    return withOriginalError(
      {
        success: false,
        statusCode: error.statusCode,
        // The canonical code rides along so boundary translators can rebuild
        // the exact error (409 alone cannot separate DUPLICATE from CONFLICT).
        code: error.code,
        // A localized error selects its message by key, so dropping it leaves a
        // client unable to render anything but the default string.
        ...(error.messageKey !== undefined
          ? { messageKey: error.messageKey }
          : {}),
        // Public by definition -- it is what `toResponseJSON` puts on the wire --
        // so it rides the envelope and the boundary can rebuild an error whose
        // meaning lives in it rather than in its code.
        ...(error.publicData !== undefined
          ? { publicData: error.publicData }
          : {}),
        message: error.publicMessage,
        data: null,
        ...(validationErrors ? { errors: validationErrors } : {}),
      },
      error
    );
  }
  // Free helper takes dialect explicitly (no `this`) so callers pass
  // `this.dialect` from BaseService. Normalising raw driver errors first
  // is what keeps unique/fk violations from collapsing to INTERNAL_ERROR.
  const refused = refusedByDatabase(error, dialect, { written });
  const mapped =
    refused ?? NextlyError.fromDatabaseError(toDbError(dialect, error));
  // The mapping is where a unique or FK violation gains the context that says
  // WHICH constraint; the envelope below drops it, so it is kept here too.
  recordFlattenedError(mapped);
  // Both mapped branches carry the provenance too. A driver failure is the
  // case where the chained cause is worth the most — it is the only place the
  // constraint that actually rejected the write is named.
  if (refused === undefined) {
    return withOriginalError(
      {
        success: false,
        statusCode: fallback.statusCode ?? 500,
        // A failure the database gave a reason for never lends its own text.
        message:
          error instanceof Error && mapped.code === "INTERNAL_ERROR"
            ? error.message
            : fallback.defaultMessage,
        data: null,
      },
      mapped
    );
  }
  return withOriginalError(
    {
      success: false,
      statusCode: refused.statusCode,
      // Same passthrough as the NextlyError branch: a unique-violation maps to
      // DUPLICATE here, and the code keeps that distinction across the envelope.
      code: refused.code,
      message: refused.publicMessage,
      data: null,
    },
    refused
  );
}

/**
 * Aborts (rolls back) a write transaction when a publish/unpublish transition is
 * refused against the row-locked status. Extends {@link NextlyError} for the same
 * reason {@link VersionConflictError} does — a bare `Error` is disallowed in this
 * package — and is always caught inside the method (the 403 to return is read
 * from an out-of-band variable, since the adapter wraps this on the way out), so
 * it never reaches the API boundary.
 */
export class StatusTransitionDeniedError extends NextlyError {
  constructor() {
    super({
      code: "FORBIDDEN",
      publicMessage:
        "You do not have permission to change the published state.",
      logMessage: "Publish transition denied against the row-locked status",
    });
    this.name = "StatusTransitionDeniedError";
  }
}

/**
 * Thrown inside the update transaction when a language's pending change holds
 * a shared value someone else has published since it began, so the write rolls
 * back. Like {@link StatusTransitionDeniedError} it is always caught inside the
 * method: the fields travel out of band and the refusal is built after the
 * transaction, where the caller's field read rules can be asked which of them
 * may be named.
 */
export class SharedValuesOutOfDateError extends NextlyError {
  constructor() {
    super({
      code: "CONFLICT",
      publicMessage: "Shared values have changed since this change began.",
      logMessage: "Pending change holds out-of-date shared values",
    });
    this.name = "SharedValuesOutOfDateError";
  }
}

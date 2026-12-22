/**
 * Rebuilding a `NextlyError` from the `{ success, statusCode, code, ... }`
 * envelope the services return.
 *
 * @module errors/from-service-envelope
 */

import { recordRefusalReason } from "../auth/access/refusal-message";
import { recordFlattenedError } from "../hooks/side-effect-warnings";

import { afterCommittedWrite } from "./committed-write";
import {
  genericPublicMessage,
  NEXTLY_ERROR_STATUS,
  statusToErrorCode,
} from "./error-codes";
import { NextlyError } from "./nextly-error";
import { originalErrorOf, withOriginalError } from "./original-error";
import type { PublicData, ValidationPublicData } from "./public-data";
import { ruleCouldNotRunIn } from "./rule-could-not-run";

/** The failure fields a service envelope can carry. */
export interface ServiceErrorEnvelope {
  statusCode?: number;
  /** Canonical `NextlyError` code, when the envelope came from one. */
  code?: string;
  /** The original `publicMessage`. */
  message?: string;
  /** Translation key for the public message, when the thrower set one. */
  messageKey?: string;
  /** The error's own public data -- what reaches the wire as `error.data`. */
  publicData?: unknown;
  /**
   * Per-field issues. Canonical `{path}` from collection results, legacy
   * `{field}` from SingleResult; both normalize here.
   */
  errors?: Array<{
    path?: string;
    field?: string;
    code?: string;
    message: string;
    /** The language the issue is in, where it is about one language's own value. */
    locale?: string;
  }>;
  /**
   * Whether the write this envelope reports committed before it failed. A
   * write result carries it; any other envelope leaves it unset.
   */
  committed?: boolean;
  /**
   * Which check refused, for the server's log only, set by an access gate on
   * its refusal. Logged where the refusal reaches its caller, which is never a
   * gate asked only whether something is allowed.
   */
  refusalReason?: string;
}

/**
 * Build the validation error from an envelope's per-field issues.
 *
 * Per-field issues survive into the envelope so the admin can map them onto
 * form fields; the generic single-issue shape is only the fallback for
 * detail-less 400s.
 */
/** What a refused description was made from, where the envelope's public data carries it. */
function describedOf(
  publicData: unknown
): Pick<ValidationPublicData, "described"> {
  const described = (publicData as ValidationPublicData | undefined)?.described;
  return typeof described?._rev === "string" ? { described } : {};
}

function validationFromEnvelope(
  envelope: ServiceErrorEnvelope,
  logContext: Record<string, unknown>,
  cause?: Error
): NextlyError {
  // The issues reach this in one of two shapes. A write path lifts them onto
  // the envelope's own `errors`, normalising the legacy `{field}` key on the
  // way; a read path carries the error's `publicData` verbatim, which is where
  // `NextlyError.validation` puts them. Reading only the first left a read
  // hook's field paths replaced by the fabricated fallback below.
  const errors =
    envelope.errors ??
    (
      envelope.publicData as
        | { errors?: ServiceErrorEnvelope["errors"] }
        | undefined
    )?.errors;
  const normalized = errors?.length
    ? errors.map(e => ({
        path: e.path ?? e.field ?? "",
        code: e.code ?? "INVALID",
        message: e.message,
        // An issue in one language keeps naming it, so a refusal of several languages says
        // which language each issue is in.
        ...(typeof e.locale === "string" ? { locale: e.locale } : {}),
      }))
    : [
        {
          path: "request",
          code: "INVALID",
          message: "The submitted data is invalid.",
        },
      ];

  // Built directly rather than through `NextlyError.validation`, which hardcodes
  // "Validation failed." and takes no message key -- so a localized validation
  // error lost both on the way through, and a client selecting its text by key
  // fell back to the default string.
  return new NextlyError({
    code: "VALIDATION_ERROR",
    // The envelope's message is only trusted when the envelope says it came
    // from a validation error. A code-less 400 reaches here from legacy
    // converters that store a raw exception's text, and promoting that to the
    // public message would put internal paths and driver detail on the wire.
    publicMessage:
      envelope.code === "VALIDATION_ERROR" && envelope.message
        ? envelope.message
        : "Validation failed.",
    statusCode: envelope.statusCode ?? NEXTLY_ERROR_STATUS.VALIDATION_ERROR,
    messageKey:
      envelope.code === "VALIDATION_ERROR" ? envelope.messageKey : undefined,
    publicData: { errors: normalized, ...describedOf(envelope.publicData) },
    logContext,
    // Forwarded like every other branch: a field-transform failure carries
    // the operator context that says which transform rejected the value.
    ...(cause !== undefined ? { cause } : {}),
  });
}

/**
 * Record an access gate's refusal, from the reason its envelope carries, where
 * the refusal reaches its caller: here when it is converted to the caller's
 * error, or where a boundary answers with it some other way, such as a batch
 * reporting every item refused. A failure that is not a gate's refusal
 * carries no reason and records nothing.
 */
export function recordServiceRefusal(envelope: ServiceErrorEnvelope): void {
  if (envelope.refusalReason === undefined) return;
  recordRefusalReason({
    status: envelope.statusCode ?? NEXTLY_ERROR_STATUS.FORBIDDEN,
    code: envelope.code ?? "FORBIDDEN",
    reason: envelope.refusalReason,
  });
}

/**
 * Turn a failed service envelope back into the error that produced it.
 *
 * This is the ONLY place that knows how. Every boundary that hands a service
 * failure to a caller -- the REST dispatcher, the Direct API, the plugin-facing
 * collection facade, the bulk converter -- used to carry its own table of
 * statuses, and each table omitted different codes: a hook throwing
 * `rateLimited()` surfaced as 429 through one and as a 500 through the next.
 * One converter is what makes those answers agree.
 *
 * Reconstruction is keyed on the code, not the status, because only the code
 * identifies an error exactly: three codes share 401, two share 409, two share
 * 500, and plugins declare codes outside the canonical set entirely. The status
 * mapping below is the fallback for envelopes built by hand that carry no code.
 *
 * A write that committed before it failed is never answered with an error that
 * asks for a retry: see {@link afterCommittedWrite}.
 */
export function errorFromServiceEnvelope(
  envelope: ServiceErrorEnvelope,
  logContext: Record<string, unknown> = {},
  // Only for a caller that holds the thrown error WITHOUT an envelope carrying
  // it. An envelope built by a service already carries its own, read below, so
  // passing this is not how a boundary normally forwards provenance.
  // Chained rather than assigned afterwards because `cause` is read-only once
  // a NextlyError exists — and it belongs to the error's identity, not to
  // something bolted on after the fact.
  cause?: Error
): NextlyError {
  const { refusalReason } = envelope;
  // Taken off the envelope rather than from each boundary's argument list. The
  // envelope IS what the services attached the thrown error to, and it is the
  // one value every boundary already hands this function, so reading it here
  // covers all of them — the REST dispatcher, the singles route, the plugin
  // facade, the bulk-by-query paths and the version writes — instead of each
  // remembering to forward it. An explicit argument wins when given, for the
  // caller that has the error but no envelope to carry it. Resolved once, here,
  // so the error chained as `cause` and the one whose details are carried below
  // are always the same error.
  const original = cause ?? originalErrorOf(envelope);
  // The thrower's own log details, carried onto the rebuilt error. The original
  // is chained as `cause`, but `toLogJSON` serializes a cause as its name,
  // message and stack only, and outside a request no collector records the
  // flattened error, so a plugin hook's `NextlyError.notFound({ logContext })`
  // reached a Direct API caller's log as a bare "Not found." with its reason
  // gone. Merged UNDER the boundary's keys and the gate's reason, which are the
  // more specific of the two where both name a key. Log-only: the public
  // message, code, status and public data are built from the envelope alone.
  const boundaryContext = {
    ...logContextOf(original),
    ...logContext,
  };
  const rebuilt = rebuildFromEnvelope(
    envelope,
    refusalReason === undefined
      ? boundaryContext
      : { ...boundaryContext, reason: refusalReason },
    original
  );
  // The refusal reaches its caller here, so it is recorded here, once.
  recordServiceRefusal(envelope);
  // Decided here, on the rebuilt error, because every boundary rebuilds
  // through this function: a busy read in a post-commit step reaches it from a
  // collection write and a Single write alike, already flattened to a code.
  return envelope.committed === true
    ? // The carried details too: the committed-write error wraps the rebuilt
      // one as its cause, so its own context is the only one its log shows.
      afterCommittedWrite(rebuilt, boundaryContext)
    : rebuilt;
}

/**
 * The log details a thrown error carries, when it is a `NextlyError` that
 * attached any. Any other error has none to carry; its message and stack still
 * reach the log through the rebuilt error's `cause`.
 */
function logContextOf(error: Error | undefined): Record<string, unknown> {
  return NextlyError.is(error) ? (error.logContext ?? {}) : {};
}

function rebuildFromEnvelope(
  envelope: ServiceErrorEnvelope,
  logContext: Record<string, unknown>,
  // The error the envelope was built from, already resolved by
  // `errorFromServiceEnvelope`, which is the only caller.
  original: Error | undefined
): NextlyError {
  // Read from the canonical map rather than repeated literals: this converter
  // exists so one place decides how a status and a code correspond, and a
  // literal here would drift the moment that map changed.
  const status = envelope.statusCode ?? NEXTLY_ERROR_STATUS.INTERNAL_ERROR;

  if (envelope.code) {
    // Validation keeps its own path: it also normalises the legacy `{field}`
    // shape into the canonical `{path}` one the admin maps onto form fields.
    if (envelope.code === "VALIDATION_ERROR") {
      return validationFromEnvelope(envelope, logContext, original);
    }
    return new NextlyError({
      code: envelope.code,
      // The envelope's message IS the original `publicMessage`, so this round
      // trips rather than replacing it with generic text.
      publicMessage: envelope.message ?? "The request could not be completed.",
      // Carried explicitly: a plugin code has no entry in the status enum, and
      // the envelope's status is the one the thrower chose.
      statusCode: status,
      messageKey: envelope.messageKey,
      publicData: envelope.publicData as PublicData | undefined,
      logContext,
      ...(original !== undefined ? { cause: original } : {}),
    });
  }

  // Nothing named a code, so the ONE table decides. Every boundary used to
  // decide separately, which is how the same 401 reached a Direct API caller as
  // `AUTH_REQUIRED` and a REST caller as a 500.
  const derived = statusToErrorCode(status);

  // Validation keeps its own path either way: it is the only code whose public
  // data is per-field issues the admin maps onto form inputs.
  if (derived === "VALIDATION_ERROR") {
    return validationFromEnvelope(envelope, logContext, original);
  }

  return new NextlyError({
    code: derived,
    // The GENERIC sentence for the derived code, never the envelope's own
    // message. A code-less envelope comes from a legacy converter that may have
    // stored a raw exception's text, and promoting that would put driver
    // output and internal paths on the wire (spec 13.8). It stays in
    // `logContext` for the operator.
    publicMessage: genericPublicMessage(derived),
    // The envelope's status rather than the code's canonical one, so an
    // unrecognised legacy status still answers with what the producer chose
    // instead of being rounded to 500.
    statusCode: status,
    // Forwarded even though the message is not. They are not the same kind of
    // field: `message` is prose a legacy converter may have filled with a raw
    // exception's text, while `publicData` is the structured payload whose
    // whole purpose is to reach the caller. Dropping it silently disarmed the
    // derived code -- a 429 answered RATE_LIMITED while `Retry-After` is read
    // from `publicData.retryAfterSeconds`, so the caller was told to back off
    // and not told for how long.
    publicData: envelope.publicData as PublicData | undefined,
    logContext,
    ...(original !== undefined ? { cause: original } : {}),
  });
}

/**
 * The failure fields a service envelope should carry for a typed error.
 *
 * The inverse of {@link errorFromServiceEnvelope}, and its necessary partner: a
 * boundary can only rebuild what the envelope carried, so a catch that records
 * the status alone leaves the code-keyed rebuild nothing to key on and the
 * error reaches the caller as a generic 500 however good the converter is.
 *
 * Always returns an object, so no caller needs a null guard. A `NextlyError`
 * yields the full set of envelope fields; any other `Error` yields no fields at
 * all but still carries the thrown error itself, which
 * {@link errorFromServiceEnvelope} reads back off the envelope; a non-`Error`
 * value yields an empty object. Spreading the result is therefore correct in
 * every case, and a caller that keeps its own fallback for an untyped failure
 * keeps it by seeing no fields rather than by testing for null.
 */
export function errorEnvelopeFields(
  error: unknown
): Partial<
  Pick<
    ServiceErrorEnvelope,
    "code" | "statusCode" | "message" | "messageKey" | "publicData"
  >
> {
  // A raw driver rejection has no typed fields to lift, but it is still the
  // failure the operator needs to see — so it leaves with the provenance and
  // nothing else, rather than with nothing at all. Returning an object in both
  // cases is what stops this being an opt-in: a caller spreads the result and
  // is covered, instead of each failure branch remembering to attach the
  // original itself.
  //
  // Except a busy database, which arrives raw too: the request waited out its
  // bound for a connection, and the caller should be told DATABASE_BUSY and
  // when to retry, not the 500 a service gives an unexpected failure.
  if (!NextlyError.is(error)) {
    // The answer a raw failure is known to deserve, if any; otherwise it
    // leaves with its provenance alone.
    const known = answerForRawFailure(error);
    if (known === undefined) {
      return error instanceof Error ? withOriginalError({}, error) : {};
    }
    // Its public fields, with the raw error kept as the envelope's original:
    // it carries the driver's message and stack, and the error a boundary
    // rebuilds logs only its immediate cause.
    recordFlattenedError(known);
    return error instanceof Error
      ? withOriginalError(publicFieldsOf(known), error)
      : publicFieldsOf(known);
  }
  // Kept for the operator before the detail is dropped. This function IS the
  // flattening for every path that uses it, so recording here covers them all
  // rather than each call site remembering to.
  recordFlattenedError(error);
  // The provenance rides on the fields themselves, so every producer that
  // spreads this gets it without remembering to. This function IS the
  // flattening for the read paths and the singles, exactly as it is the one
  // place they record the error — attaching anywhere else would mean each of
  // them opting in separately, which is how the first version of this reached
  // only the collection writes.
  return withOriginalError(publicFieldsOf(error), error);
}

/**
 * The typed answer a raw failure (not a `NextlyError`) is known to deserve,
 * or undefined for one that is simply unexpected:
 * - a rule that could not run, re-wrapped on its way out of a transaction,
 *   keeps its own answer: the request ends saying which rule, not as a busy
 *   database or an internal error;
 * - a transaction the database ended for sitting idle past its bound: the
 *   save was rolled back, and the caller is told so (SERVICE_UNAVAILABLE), as
 *   a collection write is. Only PostgreSQL has the bound, so its
 *   classification reads the error;
 * - a busy database: a connection or a lock waited out its bound, and the
 *   caller is told DATABASE_BUSY and when to retry.
 */
function answerForRawFailure(error: unknown): NextlyError | undefined {
  const couldNotRun = ruleCouldNotRunIn(error);
  if (couldNotRun) return couldNotRun;
  return NextlyError.databaseAnswerFor(error);
}

/** The fields of an envelope that reach the caller, for a typed error. */
function publicFieldsOf(error: NextlyError) {
  return {
    code: String(error.code),
    statusCode: error.statusCode,
    message: error.publicMessage,
    ...(error.messageKey !== undefined ? { messageKey: error.messageKey } : {}),
    ...(error.publicData !== undefined ? { publicData: error.publicData } : {}),
  };
}

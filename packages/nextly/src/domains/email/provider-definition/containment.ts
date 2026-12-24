/**
 * Containing what a provider's callbacks return or throw: failures are
 * normalized and classified, and results and statuses leave without the
 * provider's secrets.
 */

import { NextlyError } from "../../../errors";
import { type EmailFailure, failureOf, withEmailFailure } from "../failure";
import { isEmailSetupCategory, withSetupCategory } from "../setup-category";
import type { EmailProviderAdapter } from "../types";

import { declaredSecretValues, withoutDeclaredSecrets } from "./secrets";
import type { DeclaredSecretValues } from "./secrets";
import type {
  ConnectionTestResult,
  EmailDomainStatus,
  EmailSendResult,
  RegisteredEmailProvider,
} from "./types";

/**
 * Drop a `messageId` that carries one of this provider's credentials.
 *
 * Dropped rather than redacted. A message id exists to be matched against the
 * provider's own record of the send, and a partially rewritten one matches
 * nothing while still looking like an identifier — so the honest outcome is
 * that this send has no id. The row is still written, and still says the
 * message was sent.
 */
/**
 * A domain status free of the declared credentials. It goes to every reader
 * of the provider, and the callback that built it held decrypted
 * configuration, so a credential written into a record would be handed to the
 * browser. Where a credential cannot be compared, no status is shown. Read
 * defensively: a contributed callback may answer with anything.
 */
const DOMAIN_STATES: ReadonlyArray<EmailDomainStatus["status"]> = [
  "verified",
  "pending",
  "failed",
];

export function withoutLeakedStatus(
  status: EmailDomainStatus | null,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): EmailDomainStatus | null {
  if (status === null || typeof status !== "object") return null;
  if (secrets.hasUnmatchable) return null;
  const clean = (text: unknown) =>
    withoutDeclaredSecrets(typeof text === "string" ? text : "", secrets);
  const records = Array.isArray(status.records) ? status.records : [];
  return {
    domain: clean(status.domain),
    status: DOMAIN_STATES.includes(status.status) ? status.status : "pending",
    records: records.map(record => ({
      type: clean(record.type),
      name: clean(record.name),
      value: clean(record.value),
      // A number is compared as its digits: a contributed provider may
      // declare a numeric credential and hand it back as a priority.
      ...(typeof record.priority === "number" &&
      clean(String(record.priority)) === String(record.priority)
        ? { priority: record.priority }
        : {}),
    })),
  };
}

/**
 * A probe's answer with its `detail` free of the declared credentials. The
 * detail is the provider's own text, written with decrypted configuration in
 * scope, and goes to the server log: a probe that returns
 * `Invalid key ${config.apiKey}` rather than throwing it must not be the way
 * around the containment a thrown failure gets. Where a credential cannot be
 * compared, the detail is dropped. Read defensively: a contributed probe may
 * answer with anything.
 */
export function withoutLeakedDetail(
  result: ConnectionTestResult,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): ConnectionTestResult {
  if (result === null || typeof result !== "object") return { ok: false };
  const { detail, ...rest } = result;
  if (typeof detail !== "string" || secrets.hasUnmatchable) return rest;
  return { ...rest, detail: withoutDeclaredSecrets(detail, secrets) };
}

export function withoutLeakedSecrets(
  result: EmailSendResult,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): EmailSendResult {
  // A refusal's reason is the provider's own text, contained like any other.
  // Read defensively: this runs after the provider has answered, so a throw
  // here would report a message it accepted as failed. A value that is not a
  // list, or an entry that is not an object, is dropped rather than read.
  const refusals: unknown = result.refusals;
  const contained = Array.isArray(refusals)
    ? {
        ...result,
        refusals: refusals.flatMap(refusal => {
          if (refusal === null || typeof refusal !== "object") return [];
          const entry = refusal as NonNullable<
            EmailSendResult["refusals"]
          >[number];
          // Every entry through containment, a reason-less one included: its
          // status reaches the caller too, and could be a credential.
          return [
            typeof entry.reason === "string"
              ? containedClassification(
                  { ...entry, reason: entry.reason },
                  secrets
                )
              : withContainedStatus(entry, secrets),
          ];
        }),
      }
    : refusals === undefined
      ? result
      : { ...result, refusals: undefined };
  return withoutLeakedMessageId(contained, secrets);
}

/** `result` without a message id that carries a declared credential. */
function withoutLeakedMessageId(
  result: EmailSendResult,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): EmailSendResult {
  const messageId = result.messageId;
  if (typeof messageId !== "string") return result;

  // A provider holding a secret too short to compare loses its message ids
  // entirely. That is the honest trade: the id is a convenience for matching a
  // send against the provider's own dashboard, and a credential in a database
  // column is not recoverable. A provider that wants its ids back declares a
  // longer credential.
  if (secrets.hasUnmatchable) return { ...result, messageId: undefined };

  // Case-insensitive, for the same reason the trimmed form is compared: a
  // parser that lowercases a hex token leaves the adapter holding a value this
  // never saw. An id that carries the credential in any casing is dropped.
  const haystack = messageId.toLowerCase();
  if (
    !secrets.comparable.some(secret => haystack.includes(secret.toLowerCase()))
  ) {
    return result;
  }
  return { ...result, messageId: undefined };
}

/**
 * A provider failure, split into what may be shown and what must be logged.
 *
 * Normalising a provider's own error moves the useful half onto `cause`, where
 * a log line reading `error.message` no longer sees it — so the operator gets
 * "the reason is in the server log" and a log containing that same sentence.
 * Shared by every site that reports one, because two sites deciding separately
 * how deep to look is how one of them ends up looking one level short.
 *
 * The chain is walked rather than read once: a provider may wrap its own error
 * before throwing, and the sentence worth having is at the bottom.
 */
export function describeProviderFailure(error: unknown): {
  message: string;
  cause?: string;
} {
  const message = error instanceof Error ? error.message : String(error);

  const causes: string[] = [];
  let current: unknown = error instanceof Error ? error.cause : undefined;
  // Bounded: a cycle in a `cause` chain would otherwise hang the log call that
  // was meant to describe a failure.
  for (let depth = 0; current instanceof Error && depth < 5; depth += 1) {
    causes.push(current.message);
    current = current.cause;
  }

  return causes.length > 0
    ? { message, cause: causes.join(": ") }
    : { message };
}

/**
 * A provider's own diagnostic, with its declared credentials taken out.
 *
 * A thrown error is the longest route a credential has out of a provider: the
 * wrapper keeps it out of the response by refusing to make the message public,
 * but `describeProviderFailure` walks the `cause` chain into the `email.failed`
 * log line, and `Error(config.apiKey)` is an easy thing for a provider to
 * write. A process log is shipped to aggregators and read by more people than
 * the configuration is.
 *
 * Done HERE rather than at the log site because this is the only place that
 * knows which values are credentials — the same knowledge the message-id
 * containment beside it uses.
 *
 * The rest of the text survives. An SMTP status line or an API error code is
 * the one fact worth having when a send fails, and redacting the whole
 * diagnostic to remove a credential that may not be in it would trade a real
 * disclosure for a permanent loss of the reason.
 */
function containedFailure(
  error: unknown,
  secrets: DeclaredSecretValues
): Error | undefined {
  if (!(error instanceof Error)) return undefined;

  const texts: string[] = [];
  let current: unknown = error;
  // Bounded like the reader that consumes this: a cycle in a `cause` chain
  // must not hang the failure path.
  for (let depth = 0; current instanceof Error && depth < 5; depth += 1) {
    texts.push(current.message);
    current = current.cause;
  }

  // Nothing here can say which text is safe, so none of it is kept -- the same
  // answer the message id gets when its credentials cannot be compared.
  if (secrets.hasUnmatchable) {
    return new NextlyError({
      code: "INTERNAL_ERROR",
      publicMessage:
        "Provider diagnostics were withheld: this provider's credentials cannot be checked for in its own text.",
      logContext: { reason: "provider-diagnostic-unmatchable" },
    });
  }

  // Case-insensitively, for the same reason the message id is compared that
  // way: a parser that lowercases a key leaves the adapter holding a spelling
  // this never saw, and a provider quoting it back would slip past an exact
  // match. The literal is escaped before it becomes a pattern, so a credential
  // containing characters a regular expression would read as syntax matches
  // itself rather than whatever they would have meant.
  const text = withoutDeclaredSecrets(texts.join(": "), secrets);
  // A `NextlyError`, not a bare one: this value is attached as the `cause` of
  // the error the wrapper throws, and everything constructed as an error in
  // this package is a `NextlyError`. Its sentence is the provider's own
  // diagnostic with the declared credentials taken out, which is what the
  // failure log is for -- the caller sees the OUTER error's message, never
  // this one.
  return new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: text,
    logContext: { reason: "provider-diagnostic" },
  });
}

/**
 * A provider's classification, with its reason fit to reach a caller: free of
 * the declared credentials, or, where they cannot be compared, replaced by the
 * sentence the classification itself gives.
 */
/**
 * A status a provider chose, unless it could be a declared credential: one
 * that equals a credential, or any status at all where a credential is too
 * short to compare, is not passed on.
 */
function containedStatus(
  status: number | undefined,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): number | undefined {
  return status !== undefined &&
    !secrets.hasUnmatchable &&
    !secrets.comparable.includes(String(status))
    ? status
    : undefined;
}

/** `entry` with its status contained, for a refusal that gave no reason. */
function withContainedStatus<E extends { status?: number }>(
  entry: E,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): Omit<E, "status"> & { status?: number } {
  const status = containedStatus(entry.status, secrets);
  const { status: _withheld, ...rest } = entry;
  return { ...rest, ...(status !== undefined ? { status } : {}) };
}

function containedClassification<F extends EmailFailure>(
  failure: F,
  secrets: { comparable: readonly string[]; hasUnmatchable: boolean }
): Omit<F, "status" | "reason"> & EmailFailure {
  const status = containedStatus(failure.status, secrets);
  const reason = secrets.hasUnmatchable
    ? (failureOf({ emailFailure: { retryable: failure.retryable, status } })
        ?.reason ?? failure.reason)
    : withoutDeclaredSecrets(failure.reason, secrets);
  const { status: _withheld, reason: _replaced, ...rest } = failure;
  return { ...rest, ...(status !== undefined ? { status } : {}), reason };
}

/**
 * A provider's deliberate error with its `cause` contained. The public
 * sentence is the provider's choice and is kept; the cause is whatever it
 * wrapped, often the raw failure with a credential in its message, and it
 * reaches the server log as the cause of every failure built from this one.
 */
function withContainedCause(
  error: NextlyError,
  secrets: DeclaredSecretValues
): void {
  if (error.cause === undefined) return;
  Object.defineProperty(error, "cause", {
    value: containedFailure(error.cause, secrets),
    configurable: true,
    writable: true,
    enumerable: false,
  });
}

export function normalizeProviderFailure(
  type: string,
  error: unknown,
  stage: "createAdapter" | "testConnection" | "domainStatus" | "send",
  secrets: DeclaredSecretValues
): unknown {
  // A provider that threw a `NextlyError` deliberately chose its own public
  // sentence and field paths; passing it through is the point. Containment is
  // applied to everything else, HERE rather than at the call sites, so a
  // contained cause can never be handed back into this check and mistaken for
  // that deliberate error.
  // Its classification, if it has one, is carried across, contained like the
  // rest of what the provider said.
  const failure = failureOf(error);
  // The setup category is one of a fixed set of words, with nothing of the
  // provider's in it, so it crosses as it is. Only a provider's check and
  // test send read it; a send's result never carries it.
  const attached = (error as { emailSetup?: unknown } | null)?.emailSetup;
  const setup = isEmailSetupCategory(attached) ? attached : undefined;
  const keepSetup = <E extends object>(value: E): E =>
    setup && value instanceof Error ? withSetupCategory(value, setup) : value;
  if (NextlyError.is(error)) {
    withContainedCause(error, secrets);
    return keepSetup(
      failure
        ? withEmailFailure(error, containedClassification(failure, secrets))
        : error
    );
  }
  // Constructed rather than `NextlyError.internal()`, which fixes its own
  // public sentence: naming the provider is what tells an operator which of
  // several configured providers failed, and the type comes from the install's
  // own code rather than from a request.
  const normalized = new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: `The "${type}" email provider failed. Check the server logs for the reason.`,
    cause: containedFailure(error, secrets),
    logContext: { providerType: type, stage },
  });
  return keepSetup(
    failure
      ? withEmailFailure(normalized, containedClassification(failure, secrets))
      : normalized
  );
}

/**
 * Wrap a provider's callbacks so a credential cannot leave through one.
 *
 * `defineEmailProvider` applies this to what it builds, and the registry
 * applies it to everything it is handed. Both, because
 * `RegisteredEmailProvider` is a STRUCTURAL type: a JavaScript plugin or a
 * hand-built object reaches `register()` with its own `createAdapterFrom`, and
 * containment that lived only in the authoring helper would protect exactly the
 * authors least likely to need it.
 *
 * Applying it twice is harmless: `normalizeProviderFailure` passes a
 * `NextlyError` through unchanged, and a message id with no credential in it is
 * returned as it is. That is what makes enforcing at both ends safe.
 *
 * The secrets are read from the configuration this adapter was built FROM,
 * because the parsed form never leaves `createAdapterFrom` -- the erased
 * definition returns an adapter, not the value it parsed. The adapter can
 * therefore hold a credential in a shape this never saw, so the stored string
 * and its trimmed form are both compared and the comparison ignores case,
 * which covers the normalisations a credential field ordinarily receives.
 *
 * A parser that transforms a credential further -- encodes it, or derives a
 * token from it -- is outside what any comparison here can reach. Closing that
 * needs the parsed value, which is a change to the provider contract rather
 * than to this wrapper.
 */
export function containProviderCallbacks(
  provider: RegisteredEmailProvider
): RegisteredEmailProvider {
  const probe = provider.testConnectionFrom;
  const domainProbe = provider.domainStatusFrom;

  return {
    ...provider,
    createAdapterFrom: (input: unknown): EmailProviderAdapter => {
      // Read BEFORE the callback runs. Building the adapter is itself a stage
      // that can throw a credential -- `createAdapter` receives the decrypted
      // configuration -- so containment cannot wait until after it succeeds.
      const secrets = declaredSecretValues(provider.configFields, input);

      let adapter: EmailProviderAdapter;
      try {
        adapter = provider.createAdapterFrom(input);
      } catch (error) {
        throw normalizeProviderFailure(
          provider.type,
          error,
          "createAdapter",
          secrets
        );
      }

      return {
        ...adapter,
        send: async options => {
          let result: EmailSendResult;
          try {
            result = await adapter.send(options);
          } catch (error) {
            throw normalizeProviderFailure(
              provider.type,
              error,
              "send",
              secrets
            );
          }
          return withoutLeakedSecrets(result, secrets);
        },
      };
    },
    ...(probe
      ? {
          testConnectionFrom: async (input: unknown) => {
            // The probe holds the decrypted configuration exactly as `send`
            // does, and `testProvider` writes its cause into the process log.
            const secrets = declaredSecretValues(provider.configFields, input);
            try {
              return withoutLeakedDetail(await probe(input), secrets);
            } catch (error) {
              throw normalizeProviderFailure(
                provider.type,
                error,
                "testConnection",
                secrets
              );
            }
          },
        }
      : {}),
    ...(domainProbe
      ? {
          domainStatusFrom: async (input: unknown, domain: string) => {
            // Contained as the probe is: it holds the decrypted configuration.
            const secrets = declaredSecretValues(provider.configFields, input);
            try {
              return withoutLeakedStatus(
                await domainProbe(input, domain),
                secrets
              );
            } catch (error) {
              throw normalizeProviderFailure(
                provider.type,
                error,
                "domainStatus",
                secrets
              );
            }
          },
        }
      : {}),
  };
}

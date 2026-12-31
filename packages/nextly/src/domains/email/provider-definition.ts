/**
 * What a mail provider has to tell Nextly about itself.
 *
 * A provider used to be a `type` string plus a factory, which was enough to
 * dispatch a send and not enough for anything else: the REST layer validated
 * against a hardcoded union, the admin rendered one of three bespoke forms, and
 * redaction guessed which values were secret from their key names. Each of
 * those had to be edited to add a provider, so the extension point existed
 * without being reachable.
 *
 * A definition carries the answers instead. Core stops knowing provider names.
 *
 * @module domains/email/provider-definition
 */

// The parts of a provider definition live in `./provider-definition/`, one
// module per area; this file keeps `defineEmailProvider` and re-exports what
// it always exported, so every import of it keeps working.

import { NextlyError } from "../../errors";

import { assertConfigFieldsAreUsable } from "./provider-definition/config-field-checks";
import {
  containProviderCallbacks,
  normalizeProviderFailure,
  withoutLeakedSecrets,
  withoutLeakedDetail,
  withoutLeakedStatus,
} from "./provider-definition/containment";
import {
  assertProviderTextIsRenderable,
  MAX_EMAIL_PROVIDER_TYPE_LENGTH,
  emailProviderTypeTooLong,
} from "./provider-definition/provider-checks";
import { secretsFromBothForms } from "./provider-definition/secrets";
import type {
  EmailProviderDefinition,
  RegisteredEmailProvider,
} from "./provider-definition/types";
import type { EmailProviderAdapter } from "./types";

export type {
  EmailProviderConfigField,
  EmailProviderCapabilities,
  ConnectionTestResult,
  EmailDomainStatus,
  EmailProviderDefinition,
  RegisteredEmailProvider,
  ProviderAvailability,
  EmailProviderDescriptor,
} from "./provider-definition/types";

export {
  MAX_EMAIL_PROVIDER_TYPE_LENGTH,
  emailProviderTypeTooLong,
  assertProviderTextIsRenderable,
} from "./provider-definition/provider-checks";

export { assertConfigFieldsAreUsable } from "./provider-definition/config-field-checks";

export { REDACTED_SECRET } from "./provider-definition/secrets";

export {
  describeProviderFailure,
  containProviderCallbacks,
} from "./provider-definition/containment";

export { toDescriptor } from "./provider-definition/descriptor";

/**
 * Register a provider, erasing its config type.
 *
 * This is the function a provider package calls. Its argument stays fully
 * typed, so an author gets checking on the shape they actually wrote, while
 * the registry receives something it can store beside every other provider.
 */
export function defineEmailProvider<TConfig>(
  definition: EmailProviderDefinition<TConfig>
): RegisteredEmailProvider {
  assertProviderTextIsRenderable(definition);

  if (definition.type.length > MAX_EMAIL_PROVIDER_TYPE_LENGTH) {
    throw emailProviderTypeTooLong(definition.type);
  }

  assertConfigFieldsAreUsable(definition.type, definition.configFields);

  // Captured so the branch below narrows: an optional read off the object
  // inside a closure does not stay narrowed, and asserting it would hide a
  // definition that removed the probe after registration.
  const probe = definition.testConnection;
  const domainProbe = definition.domainStatus;

  /**
   * Parse, turning any failure into one the API boundary can report.
   *
   * A provider is free to validate with whatever library it likes, and the
   * documented example uses `schema.parse(input)` — which throws that library's
   * own error. Unrecognised errors are classified as internal, so a caller's
   * malformed configuration would come back as a 500 rather than as the
   * validation failure it is. A deliberately thrown `NextlyError` passes
   * through untouched, so a provider that wants specific field paths keeps them.
   */
  const parse = (input: unknown): TConfig => {
    try {
      return definition.parseConfig(input);
    } catch (error) {
      // `NextlyError.is` rather than `instanceof`: a provider package bundling
      // its own copy of nextly throws an error from a different class object,
      // and the brand is what survives that boundary. Without it, a plugin's
      // carefully-pathed validation error would be flattened below.
      if (NextlyError.is(error)) throw error;

      // The parser's own message is NOT made public. A plugin may interpolate
      // configuration into it -- `Invalid API key ${input.apiKey}` is an easy
      // thing to write -- and adapter resolution parses DECRYPTED stored
      // configuration before sending, so an authenticated caller could provoke
      // a failure and read back a credential the masked provider APIs exist to
      // withhold. The original is kept as the logged cause for operators.
      throw NextlyError.validation({
        errors: [
          {
            path: "configuration",
            code: "INVALID_PROVIDER_CONFIG",
            message: "Provider configuration is invalid.",
          },
        ],
        cause: error instanceof Error ? error : undefined,
        logContext: { providerType: definition.type },
      });
    }
  };

  /**
   * Keep a provider's own failure out of a response.
   *
   * `createAdapter` and `testConnection` receive DECRYPTED configuration, and
   * `testProvider` reports a caught error's `message` to the caller. A provider
   * that writes its configuration into a diagnostic — `Invalid key ${apiKey}`
   * is an easy thing to write — would therefore hand a credential back to any
   * authenticated caller who pressed Test, which is the exact leak the parse
   * wrapper already closes for `parseConfig`.
   *
   * A deliberately thrown `NextlyError` passes through, for the same reason it
   * does there: its `publicMessage` is an authoring decision about what is safe
   * to show, while a bare `Error`'s message is whatever the throw site
   * happened to interpolate.
   */

  // Built raw, then contained. The wrapper is the same one `register()` applies
  // to a hand-built provider, so the two cannot come to differ about what a
  // callback is allowed to let out -- and applying it twice is harmless, which
  // is what makes enforcing at both ends safe.
  return containProviderCallbacks({
    type: definition.type,
    label: definition.label,
    description: definition.description,
    docsUrl: definition.docsUrl,
    senderGuidance: definition.senderGuidance,
    capabilities: definition.capabilities,
    configFields: definition.configFields,
    parseConfiguration: (input: unknown): unknown => parse(input),
    // Parses AND builds, so the typed value never escapes the closure that
    // knows its type. Nothing here catches: the containment above does it.
    createAdapterFrom: (input: unknown): EmailProviderAdapter => {
      const config = parse(input);
      const fromParsed = secretsFromBothForms(
        definition.configFields,
        input,
        config
      );

      // Built inside the containment, not before it. `createAdapter` receives
      // the PARSED configuration and is as free as any other callback to write
      // it into a message -- `throw new Error(\`bad key ${config.token}\`)\` is
      // an easy thing to write, and construction is where a provider is most
      // likely to object to a credential. Left outside, that throw travelled
      // to the caller and into `email.failed` with the value intact.
      let adapter: EmailProviderAdapter;
      try {
        adapter = definition.createAdapter(config);
      } catch (error) {
        throw normalizeProviderFailure(
          definition.type,
          error,
          "createAdapter",
          fromParsed
        );
      }

      return {
        ...adapter,
        send: async options => {
          try {
            return withoutLeakedSecrets(
              await adapter.send(options),
              fromParsed
            );
          } catch (error) {
            // Normalised here rather than thrown contained. The wrapper around
            // this one passes a `NextlyError` through untouched, on the
            // reading that a provider chose it deliberately -- so throwing a
            // bare contained value would make it the error the caller sees,
            // in place of the sentence naming which provider failed.
            throw normalizeProviderFailure(
              definition.type,
              error,
              "send",
              fromParsed
            );
          }
        },
      };
    },
    testConnectionFrom: probe
      ? async (input: unknown) => {
          const config = parse(input);
          try {
            return withoutLeakedDetail(
              await probe(config),
              secretsFromBothForms(definition.configFields, input, config)
            );
          } catch (error) {
            // Contained here, where the parsed configuration is in scope. The
            // outer wrapper contains this callback too, but only against the
            // stored form -- and a probe is handed the parsed one, so a
            // rejection quoting a derived credential passed that pass
            // untouched. Running first also means the outer pass sees a
            // `NextlyError` and leaves it alone, which is what keeps the two
            // from disagreeing about what a probe may say.
            throw normalizeProviderFailure(
              definition.type,
              error,
              "testConnection",
              secretsFromBothForms(definition.configFields, input, config)
            );
          }
        }
      : undefined,
    domainStatusFrom: domainProbe
      ? async (input: unknown, domain: string) => {
          const config = parse(input);
          const secrets = secretsFromBothForms(
            definition.configFields,
            input,
            config
          );
          try {
            return withoutLeakedStatus(
              await domainProbe(config, domain),
              secrets
            );
          } catch (error) {
            // Contained as the probe is: it holds the parsed configuration.
            throw normalizeProviderFailure(
              definition.type,
              error,
              "domainStatus",
              secrets
            );
          }
        }
      : undefined,
    hasConnectionTest: typeof probe === "function",
    // Forwarded rather than invoked here: the answer belongs to the moment the
    // catalog is built, not to the moment the provider was defined, so calling
    // it now would freeze the state the process started in.
    checkAvailability: definition.checkAvailability,
  });
}

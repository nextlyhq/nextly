/**
 * What an email provider declares and what the registry keeps of it: its
 * config fields, capabilities, availability, test and domain results, and
 * the descriptor the admin reads.
 */

import type { EmailSetupCategory } from "../setup-category";
import type { EmailProviderAdapter } from "../types";

/**
 * What an adapter's `send` resolves to.
 *
 * Derived from the adapter contract rather than restated, so a change to what
 * a provider may return cannot leave the containment below checking a shape
 * nothing produces any more.
 */
export type EmailSendResult = Awaited<ReturnType<EmailProviderAdapter["send"]>>;

/**
 * How one configuration value is entered and treated.
 *
 * Serializable on purpose: this is the only part of a definition that crosses
 * to the browser, so a provider can describe its form without shipping React,
 * depending on admin internals, or being renderable in only one place.
 */
export interface EmailProviderConfigField {
  /** Key within the stored `configuration` object. */
  name: string;
  /** Field label shown to whoever is configuring the provider. */
  label: string;
  /** Which control to render, and how to treat the value. */
  kind: "text" | "password" | "number" | "boolean" | "select";
  required?: boolean;
  /** Pre-filled when adding a provider of this type. */
  default?: string | number | boolean;
  /** One line under the field. Say what it is for, not what it is called. */
  help?: string;
  placeholder?: string;
  /** Choices for `kind: "select"`. Ignored otherwise. */
  options?: ReadonlyArray<{ value: string; label: string }>;
  /**
   * Marks a credential.
   *
   * Redaction reads this rather than inferring from the key name, which
   * mistakes a field called `credential` for public and a harmless one called
   * `token` for secret. Declaring it is the only way to be right about a name
   * core has never seen.
   */
  secret?: boolean;
  /**
   * Hints so the form can object before a round trip.
   *
   * Deliberately a tiny closed set rather than an expression language:
   * `parseConfig` stays authoritative, and a rule that can only live there
   * cannot drift from a copy here. A provider whose constraint does not fit in
   * these three keys should express it in `parseConfig` alone.
   */
  constraints?: { min?: number; max?: number; maxLength?: number };
  /**
   * What a BLANK value means for this field, when the field is optional.
   *
   * A client editing a stored provider can express three things about an
   * optional field — leave it, set it, remove it — and a blank input has to be
   * mapped onto one of them. Which one is right depends entirely on how the
   * provider's own parser is written, and nothing else in the descriptor says:
   *
   * - `"omit"` (the default) suits `z.string().min(1).optional()` and
   *   `z.enum(...).optional()`, which accept an absent key and reject `""`.
   * - `"empty"` suits a key nested inside a REQUIRED object, where the parser
   *   demands the key exist and decides for itself what an empty value means.
   *   The built-in SMTP provider is the live example: `auth` is required and
   *   its `user`/`pass` may be empty for a loopback sink, so omitting them
   *   fails with "expected string, received undefined" for the one setup this
   *   repository documents.
   *
   * Declared rather than guessed, for the same reason `secret` is: a client
   * cannot read `parseConfig`, and the two shapes are indistinguishable from
   * the outside. Ignored for a required field, which can never be blank.
   */
  blankAs?: "omit" | "empty";
}

/** What a provider can do, so a UI never offers what it cannot honour. */
export interface EmailProviderCapabilities {
  /** Accepts file attachments. */
  attachments?: boolean;
  /** Can be probed without sending a message (`testConnection`). */
  connectionTest?: boolean;
  /** Honours a Reply-To address. */
  replyTo?: boolean;
  /**
   * Only accepts a sender on a domain verified with the provider.
   *
   * Declared rather than inferred. A hosted API provider generally requires it
   * and a self-hosted relay does not, but nothing else in the descriptor
   * distinguishes them — using the presence of `docsUrl` as the signal reads as
   * a rule and is a coincidence, and it silently drops the warning for any
   * provider that documents itself elsewhere.
   *
   * The consequence of getting it wrong is quiet: a provider saves cleanly with
   * an unusable sender and fails at the first send.
   */
  requiresVerifiedSender?: boolean;
}

/**
 * A registered mail provider.
 *
 * @typeParam TConfig - the shape `parseConfig` produces and `createAdapter`
 *   consumes. Defaulted so a definition can be held without naming it.
 */
/**
 * @experimental What a connection probe found. `detail` is the provider's own
 * text and goes only to the server log; `setup` says what a person setting the
 * provider up should check when the probe failed.
 */
export interface ConnectionTestResult {
  ok: boolean;
  detail?: string;
  setup?: EmailSetupCategory;
}

/**
 * @experimental Whether a provider has verified the domain email is sent
 * from, and the DNS records it expects for it.
 */
export interface EmailDomainStatus {
  domain: string;
  status: "verified" | "pending" | "failed";
  records: Array<{
    type: string;
    name: string;
    value: string;
    /** An MX record's priority. */
    priority?: number;
  }>;
}

export interface EmailProviderDefinition<TConfig = Record<string, unknown>> {
  /** Stored in `email_providers.type`. Unique across built-ins and plugins. */
  type: string;
  /** Shown in the provider picker. */
  label: string;
  description?: string;
  /** Where to read about getting credentials. */
  docsUrl?: string;
  /**
   * One line about which sender addresses this provider will accept.
   *
   * Shown beside the From address. Only for a provider whose rule cannot be
   * derived from `capabilities.requiresVerifiedSender` alone — Resend, for
   * instance, publishes a shared testing address that works before any domain
   * is verified, and a form that says only "use a verified domain" makes a
   * usable configuration look impossible.
   *
   * Prose in a wire format is a cost, and it is the same cost `help` and
   * `description` already pay: the alternative is provider-specific copy
   * hardcoded in a client, which is what a catalog exists to end.
   */
  senderGuidance?: string;
  capabilities?: EmailProviderCapabilities;
  /** Field metadata, in the order a form should render it. */
  configFields: ReadonlyArray<EmailProviderConfigField>;
  /**
   * Validate stored or submitted configuration. The authoritative boundary.
   *
   * A function rather than a schema object so no validation library becomes
   * part of the provider contract: a package may use Zod internally, but a Zod
   * major would otherwise break every third-party provider at once, and each
   * would have to resolve a version compatible with core's.
   *
   * Throws when the input cannot be used. `NextlyError.validation` gives the
   * caller field paths; any thrown error is caught and reported by the service.
   */
  parseConfig: (input: unknown) => TConfig;
  /** Build the adapter that sends. */
  createAdapter: (config: TConfig) => EmailProviderAdapter;
  /**
   * Cheap reachability probe that sends nothing.
   *
   * Only meaningful where the protocol has one — SMTP can open a session and
   * authenticate, a REST provider generally cannot check anything short of
   * sending. Declare `capabilities.connectionTest` alongside it, so a UI can
   * tell the difference between "this failed" and "this cannot be asked".
   */
  testConnection?: (config: TConfig) => Promise<ConnectionTestResult>;
  /**
   * The status of a sending domain, where the provider reports one. Resolves
   * `null` when the provider does not know the domain. Reads only; it must
   * never change anything at the provider.
   */
  domainStatus?: (
    config: TConfig,
    domain: string
  ) => Promise<EmailDomainStatus | null>;
  /**
   * Whether this install can run the provider at all.
   *
   * Distinct from `testConnection`, which asks whether a CONFIGURATION works.
   * This asks whether the code could run given one, which is a question about
   * the machine rather than the credentials -- so it takes no config and is
   * answered before anything is filled in.
   *
   * Omit it unless the provider needs something the host may not have. A
   * provider that declares nothing is treated as ready, which is right for
   * every transport that speaks over `fetch`.
   */
  checkAvailability?: () => ProviderAvailability;
}

/**
 * A registered definition with its config type erased.
 *
 * The registry holds providers whose `TConfig`s differ, and no single generic
 * argument describes them all: `parseConfig` and `createAdapter` are
 * contravariant in it, so `EmailProviderDefinition<unknown>` rejects every
 * concrete definition.
 *
 * The erased form takes `unknown` and returns the parsed value as `unknown`.
 * The TYPE stays inside the closure that knows it, which is what removes the
 * need to cast one back; `createAdapterFrom` still parses AND builds, so an
 * adapter cannot be constructed from configuration that was never validated.
 * That safety property is unchanged.
 *
 * What changed is that the parsed VALUE now comes back out, because the caller
 * that persists a configuration has to persist the one the adapter will run
 * on. While it did not, the stored configuration and the configuration the
 * adapter received could differ, and nothing reconciled them: a parser doing
 * `raw.trim()` meant containment compared a padded credential against an
 * unpadded one, and a `z.coerce` meant the admin rendered a value its own
 * control could not hold. Both were patched at the symptom before the cause
 * was addressed here.
 */
export interface RegisteredEmailProvider {
  type: string;
  label: string;
  description?: string;
  docsUrl?: string;
  senderGuidance?: string;
  capabilities?: EmailProviderCapabilities;
  configFields: ReadonlyArray<EmailProviderConfigField>;
  /**
   * Parse this configuration, or throw if it is unusable.
   *
   * Returns the PARSED value, which is what a caller must persist: what the
   * adapter runs on is this, not the input. `unknown` rather than the concrete
   * type, so the erasure holds — a caller can store it and hand it back, and
   * cannot read it as anything in particular.
   */
  parseConfiguration: (input: unknown) => unknown;
  /** Validate and build in one step; the parsed value never escapes. */
  createAdapterFrom: (input: unknown) => EmailProviderAdapter;
  /** Present only when the definition supplied a probe. */
  testConnectionFrom?: (input: unknown) => Promise<ConnectionTestResult>;
  /** Present only when the definition supplied one. */
  domainStatusFrom?: (
    input: unknown,
    domain: string
  ) => Promise<EmailDomainStatus | null>;
  /** Whether a probe exists, without exposing it. */
  readonly hasConnectionTest: boolean;
  /**
   * Present only when the definition supplied one. Takes no configuration, so
   * unlike the other callbacks it needs no erased wrapper.
   */
  checkAvailability?: () => ProviderAvailability;
}

/**
 * The browser-safe half of a definition.
 *
 * Sent to the admin so it can render a form for a provider core was never
 * compiled against. Functions are dropped rather than serialized to `undefined`
 * by accident, and nothing here carries a stored value.
 */
/**
 * Whether a registered provider can actually run on this install.
 *
 * A provider can be registered and still be unusable, because the transport
 * library it needs is an optional peer dependency the host never installed.
 * The admin has to be able to say so precisely, naming the package and the
 * command, rather than offering an option that fails when a message is sent.
 *
 * A union rather than a boolean plus loose fields: "ready" carries nothing to
 * report, and the unavailable case is useless without the remedy, so the two
 * states have genuinely different shapes.
 */
export type ProviderAvailability =
  | { status: "ready" }
  | {
      status: "needs-dependency";
      /** The npm package that is missing. */
      packageName: string;
      /** The exact command that installs it. */
      installCommand: string;
      /** Where the provider documents its setup, when it does. */
      docsUrl?: string;
    };

export interface EmailProviderDescriptor {
  type: string;
  label: string;
  description?: string;
  docsUrl?: string;
  senderGuidance?: string;
  capabilities: EmailProviderCapabilities;
  configFields: ReadonlyArray<EmailProviderConfigField>;
  availability: ProviderAvailability;
}

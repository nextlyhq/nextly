/**
 * A provider's declared secret values, read from its config in either
 * form, and their removal from any text that leaves the provider.
 */

import type { EmailProviderConfigField } from "./types";

/**
 * Whether the configuration holds a leaf no field declares.
 *
 * Walked as PATHS, matching how `configFields[].name` addresses nested values
 * (`auth.pass`), so a declared branch's children are covered by their own
 * declarations rather than by the branch.
 */
function hasUndeclaredLeaf(
  fields: ReadonlyArray<EmailProviderConfigField>,
  config: Record<string, unknown>
): boolean {
  const declared = new Set(fields.map(field => field.name));

  const walk = (value: unknown, prefix: string): boolean => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return !declared.has(prefix);
    }
    return Object.entries(value as Record<string, unknown>).some(
      ([key, leaf]) => walk(leaf, prefix ? `${prefix}.${key}` : key)
    );
  };

  return Object.entries(config).some(([key, value]) => walk(value, key));
}

/**
 * The values a provider DECLARED as credentials, read out of its configuration.
 *
 * Declared rather than guessed, exactly as masking does: a heuristic over key
 * names calls `credential` public and a harmless `token` secret, and it can
 * only ever be right about names core has seen.
 *
 * A value of one to three characters cannot be compared safely: it matches
 * almost any identifier, so using it as a needle would delete every message id
 * the provider returns. It is reported as UNMATCHABLE rather than skipped, and
 * the caller drops the id instead of trying to match it.
 *
 * A provider that declares NO fields is the same case. An empty list is an
 * absence of information, not a statement that nothing is secret — the service
 * masks every configuration leaf for exactly that reason — so containment
 * fails closed here too.
 */
/** What containment knows about a provider's declared credentials. */
export interface DeclaredSecretValues {
  comparable: string[];
  /** Anything at all that makes an identifier from this provider untrustworthy. */
  hasUnmatchable: boolean;
  /**
   * Whether a DECLARED credential is one this configuration cannot supply a
   * usable needle for: a boolean, a scalar too short to compare without
   * deleting every legitimate id, or one the configuration does not hold at
   * all.
   *
   * Separated from the rest because the two travel differently between the
   * stored configuration and the parsed one. An UNDECLARED leaf describes the
   * shape of a configuration, and a parser is entitled to change that --
   * filling a default, deriving a working field it alone uses -- so reading it
   * from the parsed form would withhold every id from every provider that has
   * a default.
   *
   * A declared credential is different, in both directions. Missing from the
   * STORED configuration, it is one a parser default supplied and nothing here
   * ever saw. Missing from the PARSED configuration, the parser has moved it:
   * `{ apiKey }` becomes `{ token: base64(apiKey) }`, and the adapter now
   * interpolates a value the stored needle cannot match. Neither side can be
   * trusted to have produced a comparable form of it, so both count.
   */
  hasUnusableSecret: boolean;
}

/**
 * Needles covering a credential in BOTH the form it was stored in and the form
 * the provider's own code holds.
 *
 * `containProviderCallbacks` wraps a registered provider from the outside and
 * can only see the stored input, so a parser that derives a credential --
 * Base64-encoding a key, deriving a token -- leaves it comparing a value the
 * provider never used. Every callback that runs AFTER `parseConfig` therefore
 * builds its needles here, where both forms are in scope.
 *
 * The stored side contributes every reason it has, including an UNDECLARED
 * leaf: a value in the stored configuration that no field describes really is
 * a credential nobody accounted for.
 *
 * The parsed side contributes only what it says about DECLARED credentials,
 * because a parser is entitled to add keys of its own and counting those would
 * withhold every identifier from every provider that fills in a default.
 *
 * Both ways a parser can move a declared credential out of reach are covered
 * by that. It may shorten one -- `"00007"` becomes `7` under a numeric
 * coercion -- leaving the provider interpolating a value too ambiguous to use
 * as a needle while the stored form still looks matchable. Or it may rename
 * one -- `{ apiKey }` becomes `{ token: base64(apiKey) }` -- leaving the
 * declared path empty in what the provider holds, and the stored needle unable
 * to match what it interpolates.
 */
export function secretsFromBothForms(
  fields: ReadonlyArray<EmailProviderConfigField>,
  stored: unknown,
  parsed: unknown
): DeclaredSecretValues {
  const fromStored = declaredSecretValues(fields, stored);
  const fromParsed = declaredSecretValues(fields, parsed);

  return {
    comparable: [...fromStored.comparable, ...fromParsed.comparable],
    hasUnmatchable: fromStored.hasUnmatchable || fromParsed.hasUnusableSecret,
    hasUnusableSecret:
      fromStored.hasUnusableSecret || fromParsed.hasUnusableSecret,
  };
}

export function declaredSecretValues(
  fields: ReadonlyArray<EmailProviderConfigField>,
  config: unknown
): DeclaredSecretValues {
  if (config === null || typeof config !== "object") {
    return {
      comparable: [],
      hasUnmatchable: false,
      hasUnusableSecret: false,
    };
  }

  // No metadata and a configuration to protect: nothing here can say which
  // leaf is a credential, so no message id from this provider can be trusted.
  // `declaredSecretPaths` reaches the same conclusion and masks everything.
  if (fields.length === 0) {
    return {
      comparable: [],
      // Shape, not value: nothing here names a credential, so every id from
      // this provider is untrustworthy — but a parser that adds keys to a
      // configuration nobody described has not made it any worse.
      hasUnmatchable: Object.keys(config).length > 0,
      hasUnusableSecret: false,
    };
  }

  const comparable: string[] = [];
  let hasUnmatchable = false;
  let hasUnusableSecret = false;

  // A configuration leaf no field DECLARES is treated as secret by
  // `maskConfiguration`, on the reasoning that absence of information has to
  // mask more rather than less -- a credential left behind by a provider
  // upgrade is exactly the case. Containment has to agree, or a legacy API key
  // is withheld from every read and then handed back inside a message id.
  //
  // Its value is not compared, because an undeclared leaf may be anything;
  // its mere presence makes ids from this provider untrustworthy.
  if (hasUndeclaredLeaf(fields, config as Record<string, unknown>)) {
    hasUnmatchable = true;
  }

  for (const field of fields) {
    if (field.secret !== true) continue;
    let current: unknown = config;
    for (const segment of field.name.split(".")) {
      if (current === null || typeof current !== "object") {
        current = undefined;
        break;
      }
      current = (current as Record<string, unknown>)[segment];
    }
    // Every SCALAR, not only strings. A declared credential may be a number --
    // a numeric PIN on a `kind: "number"` field is a legal declaration -- and
    // reading only strings hands back an empty list for exactly the provider
    // whose credential is about to be interpolated into an identifier.
    //
    // A BOOLEAN credential is unmatchable rather than compared. `secret: true`
    // is permitted on a boolean field, and its two renderings -- "true" and
    // "false" -- appear inside ordinary identifiers often enough that using
    // them as needles would delete legitimate message ids while catching the
    // credential only by accident.
    if (typeof current === "boolean") {
      hasUnmatchable = true;
      hasUnusableSecret = true;
      continue;
    }

    // A declared credential ABSENT from the stored configuration is the case a
    // parser default fires on -- `z.string().default(process.env.KEY)` fills an
    // undefined key and the adapter then holds a credential that was never
    // stored, so there is nothing here to compare an id against. Absence is
    // distinguished from an empty value on purpose: a default does not fire for
    // `""`, so the adapter holds the empty string and has no secret to leak.
    // The built-in SMTP provider's loopback sink sends `auth.pass` as `""` and
    // keeps its message ids because of that distinction.
    if (current === undefined) {
      hasUnmatchable = true;
      hasUnusableSecret = true;
      continue;
    }

    // An object or an array is skipped: its rendering is not what a provider
    // would interpolate, and stringifying one produces a needle that matches
    // nothing while looking like protection.
    const scalar =
      typeof current === "string"
        ? current
        : typeof current === "number" || typeof current === "bigint"
          ? String(current)
          : undefined;
    if (scalar === undefined || scalar.length === 0) continue;
    // Both the stored form and its trimmed form. A parser is free to normalise
    // what it is handed -- `z.string().trim()` is the ordinary way to write a
    // credential field -- and the adapter then closes over the trimmed value
    // while this only ever sees what was stored. Comparing the stored form
    // alone lets `"  key  "` be returned inside `id-key`, which is the whole
    // disclosure this exists to stop.
    for (const needle of new Set([scalar, scalar.trim()])) {
      if (needle.length === 0) continue;
      // A secret of one to three characters matches almost any identifier, so
      // comparing against it would delete every message id this provider
      // returns. It cannot be compared safely and it cannot be ignored either
      // -- it is recorded as UNMATCHABLE, and the caller drops the id
      // outright. Applied per needle, so a credential that is long only
      // because of its whitespace is treated as the short one it really is.
      if (needle.length < 4) {
        hasUnmatchable = true;
        hasUnusableSecret = true;
      } else comparable.push(needle);
    }
  }

  return { comparable, hasUnmatchable, hasUnusableSecret };
}

/** Reduce a registered provider to what may safely leave the server. */
/**
 * A provider callback's failure, as it is allowed to leave the provider.
 *
 * A deliberately thrown `NextlyError` passes through: its `publicMessage` is an
 * authoring decision about what is safe to show, while a bare `Error`'s message
 * is whatever the throw site happened to interpolate — and a provider that
 * writes its configuration into a diagnostic (`Invalid key ${apiKey}` is an
 * easy thing to write) would otherwise hand a credential to any authenticated
 * caller who pressed Test.
 *
 * The provider's own text is not lost: it is moved onto `cause`, which is what
 * the log reads.
 */
/** What a declared credential is replaced with when it appears in a diagnostic. */
export const REDACTED_SECRET = "[secret]";

/**
 * Every occurrence of one literal, whatever its case.
 *
 * The literal is escaped before it becomes a pattern: a credential may contain
 * characters a regular expression reads as syntax, and an unescaped one either
 * matches the wrong text or throws while building.
 *
 * A pattern rather than a hand-rolled scan over `toLowerCase()`, for two
 * reasons that both bite in production. Case folding can CHANGE LENGTH -- `İ`
 * lowercases to two code units -- so an index found in a folded copy does not
 * address the original, and enough of them ahead of a credential shift the
 * replacement clear of it and leave the whole secret in the text. And a folded
 * copy taken per match makes the work grow with the number of matches, so a
 * provider quoting a large remote error body back turns the failure path into
 * a stall. Matching over the ORIGINAL string keeps offsets exact by having
 * none, and one pass is one pass.
 */
function caseInsensitivePattern(literal: string): RegExp {
  return new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

/**
 * `text` with every declared credential replaced, case-insensitively.
 */
export function withoutDeclaredSecrets(
  text: string,
  secrets: { comparable: readonly string[] }
): string {
  // LONGEST first. A provider may declare one credential that is a prefix of
  // another -- `sk_live` beside `sk_live_REAL_SECRET` -- and redacting the
  // short one first consumes the head of the long one, leaving its tail in the
  // text as `[secret]_REAL_SECRET`. Replacing the longest match first cannot
  // be undone by a shorter one, because the characters are already gone.
  const byLengthDescending = [...secrets.comparable].sort(
    (left, right) => right.length - left.length
  );
  let redacted = text;
  for (const secret of byLengthDescending) {
    if (secret.length === 0) continue;
    redacted = redacted.replace(
      caseInsensitivePattern(secret),
      REDACTED_SECRET
    );
  }
  return redacted;
}

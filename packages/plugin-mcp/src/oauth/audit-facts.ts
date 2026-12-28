/**
 * What the audit log records about an app added by hand: its id, its name and
 * each of its return addresses, so a row says what was added or removed
 * without the app's own row.
 *
 * Core keeps a metadata value of at most {@link AUDIT_VALUE_MAX} characters
 * and leaves a longer one out of the row. So every fact is a key of its own,
 * each return address too (`redirectUri1` to `redirectUri10`), and each fits:
 * an address is at most 255 characters and a name at most 100. A value that
 * would still be too long is recorded shortened, with its length and its
 * SHA-256, so the row shows that it was there and which one it was.
 *
 * Core also leaves out a value it takes for a credential, and logs that it
 * did. A name can be taken for one: `Basic CLI` begins like an Authorization
 * header. So the name's SHA-256 and length are recorded beside it, under
 * `appNameSha256`, in a form no credential has, and a row whose name core
 * left out still shows that one was there, and which. A return address can't
 * be taken for one: none begins like a credential, and the one form core
 * finds anywhere in a value holds a space, which an address can't.
 *
 * @module oauth/audit-facts
 */
import { createHash } from "node:crypto";

import { MAX_REDIRECT_URIS } from "./limits";

/** The longest metadata string core's audit trail keeps. */
export const AUDIT_VALUE_MAX = 256;

/** The key the return address at `index` is recorded under, counted from 1. */
function redirectUriKey(index: number): string {
  return `redirectUri${index + 1}`;
}

/** The keys {@link appNameFacts} answers, as an audit kind declares them. */
export const APP_NAME_AUDIT_KEYS: readonly string[] = [
  "appId",
  "appName",
  "appNameSha256",
];

/**
 * Every key a row may carry, as the audit kinds declare them: core leaves out
 * any key a kind does not declare.
 */
export const APP_AUDIT_KEYS: readonly string[] = [
  ...APP_NAME_AUDIT_KEYS,
  ...Array.from({ length: MAX_REDIRECT_URIS }, (_, index) =>
    redirectUriKey(index)
  ),
];

/**
 * `value` as the row can keep it: itself when it fits, else as much of its
 * start as fits beside a note of its full length and its SHA-256. Cut at a
 * whole character, so an emoji is never split in two.
 */
export function auditValue(value: string): string {
  if (value.length <= AUDIT_VALUE_MAX) return value;
  const hash = createHash("sha256").update(value, "utf8").digest("hex");
  const note = `… [shortened from ${value.length} characters, sha256 ${hash}]`;
  let start = "";
  for (const character of value) {
    if (start.length + character.length + note.length > AUDIT_VALUE_MAX) break;
    start += character;
  }
  return `${start}${note}`;
}

/**
 * The SHA-256 and length of `value`, as a row keeps it beside the value: a
 * form no credential has, so core never leaves it out.
 */
function traceOf(value: string): string {
  const hash = createHash("sha256").update(value, "utf8").digest("hex");
  return `sha256 ${hash}, ${[...value].length} characters`;
}

/**
 * What a row records about any app: its id, its name as shown, and the name's
 * trace, which stands even where core leaves the name out.
 */
export function appNameFacts(app: {
  readonly id: string;
  readonly name: string;
}): Record<string, string> {
  return {
    appId: app.id,
    appName: auditValue(app.name),
    appNameSha256: traceOf(app.name),
  };
}

/** The facts a row records about an app added by hand. */
export function appAuditFacts(app: {
  readonly id: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
}): Record<string, string> {
  const facts = appNameFacts(app);
  // Every address gets its key. The routes allow no more than the kinds
  // declare; one past that would be left out by core, which names the key it
  // left out, rather than dropped here without a word.
  app.redirectUris.forEach((uri, index) => {
    facts[redirectUriKey(index)] = auditValue(uri);
  });
  return facts;
}

/**
 * The checks on a provider's own declaration: its type's length, the text
 * it shows, and its capability flags.
 */

import { NextlyError } from "../../../errors";

import type { EmailProviderCapabilities } from "./types";

/**
 * Longest provider type id that every dialect can store.
 *
 * Postgres and MySQL declare `email_providers.type` as `varchar(50)` while
 * SQLite is unbounded text, so a longer namespaced id registers fine, works on
 * SQLite, and is rejected or silently truncated on the other two. Truncation is
 * the worse half: the stored type would no longer match any registered
 * provider, leaving a row nothing can build an adapter for.
 *
 * Enforced at registration so the failure names the plugin at boot, rather than
 * appearing as a database error the first time someone saves a provider.
 */
export const MAX_EMAIL_PROVIDER_TYPE_LENGTH = 50;

/**
 * The single error for an over-long provider type.
 *
 * Shared by the authoring helper and the registry so one invariant does not
 * report itself two ways. A 500 would be wrong: nothing failed inside Nextly,
 * an install declared a provider it cannot store, and the person who can fix it
 * is reading the message. The type is named in the public sentence because it
 * comes from the install's own code, not from a request.
 */
export function emailProviderTypeTooLong(type: string): NextlyError {
  // No inline statusCode: `BUSINESS_RULE_VIOLATION` now carries 422 in the
  // canonical map, so every throw site of this code answers the same way and
  // a change to that meaning happens in one place.
  return new NextlyError({
    code: "BUSINESS_RULE_VIOLATION",
    publicMessage: `Email provider type "${type}" is longer than ${MAX_EMAIL_PROVIDER_TYPE_LENGTH} characters, the width of the column every database stores it in. Shorten the type id.`,
    logContext: { type, max: MAX_EMAIL_PROVIDER_TYPE_LENGTH },
  });
}

/**
 * How one text property is allowed to be absent or blank.
 *
 * - `"required"` — must be a non-empty string. Blank is refused because the
 *   value is a label somewhere: a control with no name, or a picker entry that
 *   cannot be told from its neighbours.
 * - `"identifier"` — must be a string, and emptiness belongs to another rule
 *   that reports it better than "empty" would.
 * - `"optional"` — may be omitted; if present it has to be a string.
 */
type TextRequirement = "required" | "identifier" | "optional";

/**
 * Reject descriptor text that is not text.
 *
 * A descriptor is the only part of a provider that crosses to the browser, and
 * the admin renders these values directly: `help` and `senderGuidance` become
 * React children, where a non-string throws and takes the settings page down
 * with it, and `label` is called as a string while building a select's
 * validation message. A descriptor is also structural, so a JavaScript plugin
 * or a hand-built object supplies whatever it wrote.
 *
 * Refused where the descriptor is published rather than where it is rendered:
 * the admin cannot say which install shipped the bad value, and by then the
 * only symptom is a blank page.
 */
export function assertTextIsRenderable(
  type: string,
  subject: string,
  entries: ReadonlyArray<[key: string, value: unknown, rule: TextRequirement]>
): void {
  for (const [key, value, rule] of entries) {
    if (value === undefined && rule === "optional") continue;

    if (typeof value !== "string") {
      throw new NextlyError({
        code: "BUSINESS_RULE_VIOLATION",
        publicMessage: `Email provider "${type}" gives ${subject} a non-string \`${key}\` (${value === null ? "null" : typeof value}). Descriptor text is rendered by the admin as it arrives, so a value that is not a string breaks the page that would have shown it.`,
        logContext: { type, subject, key, valueType: typeof value },
      });
    }

    if (rule === "required" && value.trim().length === 0) {
      throw new NextlyError({
        code: "BUSINESS_RULE_VIOLATION",
        publicMessage: `Email provider "${type}" gives ${subject} an empty \`${key}\`. It is what names this in the admin, so nothing else identifies it once it is blank.`,
        logContext: { type, subject, key },
      });
    }
  }
}

/**
 * Every text property a descriptor publishes about the provider itself.
 *
 * Exported for the same reason the field rules are: `RegisteredEmailProvider`
 * is structural, so the registry is a second door into the admin and checking
 * only the authoring helper would leave it open.
 */
export function assertProviderTextIsRenderable(provider: {
  type: string;
  label: string;
  description?: string;
  docsUrl?: string;
  senderGuidance?: string;
}): void {
  assertTextIsRenderable(String(provider.type), "the provider", [
    // Before the rules that read `.trim()` and `.length` off it. Emptiness is
    // left to the registry, whose message for it says more than "empty".
    ["type", provider.type, "identifier"],
    ["label", provider.label, "required"],
    ["description", provider.description, "optional"],
    ["docsUrl", provider.docsUrl, "optional"],
    ["senderGuidance", provider.senderGuidance, "optional"],
  ]);

  assertCapabilitiesAreBoolean(provider);
}

/**
 * Reject a capability whose value is not a boolean.
 *
 * Every reader tests a capability for truth, so `"false"` is TRUE and the admin
 * then tells an operator that a verified sender is required by a provider whose
 * author wrote the opposite. The same mistake on a field flag is already
 * refused; a capability crosses to the browser the same way and is read the
 * same way, so it cannot be left to chance because it sits one level up.
 *
 * `EmailProviderCapabilities` is a structural type on a structural definition,
 * so a JavaScript plugin or a hand-built object arrives with whatever it wrote.
 */
function assertCapabilitiesAreBoolean(provider: {
  type: string;
  capabilities?: EmailProviderCapabilities;
}): void {
  const capabilities = provider.capabilities;
  if (capabilities === undefined) return;

  // An array is caught by name rather than by `typeof`, which answers
  // "object" for one. Its entries would then pass the boolean loop below --
  // `Object.entries([true])` yields `["0", true]` -- and `toDescriptor`
  // spreads the result, publishing `{ "0": true }` as a capability no client
  // has a name for.
  if (
    capabilities === null ||
    typeof capabilities !== "object" ||
    Array.isArray(capabilities)
  ) {
    throw new NextlyError({
      code: "BUSINESS_RULE_VIOLATION",
      publicMessage: `Email provider "${provider.type}" declares \`capabilities\` that is not an object (${capabilities === null ? "null" : Array.isArray(capabilities) ? "array" : typeof capabilities}).`,
      logContext: { type: provider.type },
    });
  }

  for (const [name, value] of Object.entries(capabilities)) {
    if (value === undefined || typeof value === "boolean") continue;
    throw new NextlyError({
      code: "BUSINESS_RULE_VIOLATION",
      publicMessage: `Email provider "${provider.type}" gives the capability \`${name}\` a non-boolean value (${value === null ? "null" : typeof value}). Every reader tests it for truth, so anything else reads as \`true\` — including the string "false".`,
      logContext: { type: provider.type, capability: name },
    });
  }
}

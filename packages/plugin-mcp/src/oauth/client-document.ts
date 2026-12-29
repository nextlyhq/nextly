/**
 * Reading an app's client metadata document, once fetched, and how long the
 * site keeps what it said.
 *
 * The document is the app's own JSON at the address its client ID is. What
 * this plugin takes from it, and what it refuses:
 *
 * - `client_id` must be exactly the address it was fetched from.
 * - `client_name` is required and becomes the name consent shows, cleaned
 *   (`display-name.ts`) and at most 100 characters.
 * - `redirect_uris` is a list of addresses. The ones `redirect-uri.ts` accepts
 *   are kept, and there must be 1 to 10 of them; an app may list others for
 *   other places it runs, such as an app link, and those are left out, so
 *   nothing can ever return there.
 * - `token_endpoint_auth_method`, when present, must be `none`, or `none` must
 *   be among its `token_endpoint_auth_methods_supported`: the site serves
 *   public clients only. An app that prefers another method is left with
 *   `none`, since the site's own metadata names no other
 *   (`sign-in/metadata.ts`), and is held as any app without a secret is: by
 *   PKCE and by returning to exactly an address on its list. One that sends a
 *   proof of itself all the same is refused at the token endpoint, never
 *   taken as checked (`sign-in/token-request.ts`).
 * - `grant_types` and `response_types`, when present, must include
 *   `authorization_code` and `code`, the only flow the site serves.
 * - A document holding `client_secret` is refused: the draft forbids a
 *   shared secret in a published document.
 * - Every other member (`jwks`, `logo_uri` and the rest) is ignored.
 *
 * @module oauth/client-document
 */
import { createHash } from "node:crypto";

import { cleanDisplayName } from "./display-name";
import { MAX_DOCUMENT_NAME_LENGTH, MAX_REDIRECT_URIS } from "./limits";
import { readRedirectUri } from "./redirect-uri";

/**
 * The most of a document the site reads, in bytes: the draft's figure. The
 * fetch is asked to stop there, and the body is measured again here.
 */
export const DOCUMENT_MAX_BYTES = 5120;

/** Why a document was refused for what it is or says. */
const DOCUMENT_REFUSALS = [
  "too-large",
  "not-json",
  "not-an-object",
  "client-id",
  "client-name",
  "redirect-uris",
  "auth-method",
  "grant-types",
  "response-types",
  "shared-secret",
] as const;

/** Why a fetched document was refused. */
export type DocumentRefusal = (typeof DOCUMENT_REFUSALS)[number];

/**
 * Whether `reason` is about the document itself, which the site read, and not
 * about reaching it.
 */
export function isDocumentRefusal(reason: string): boolean {
  return (DOCUMENT_REFUSALS as readonly string[]).includes(reason);
}

/** What a valid document says, as the site keeps it. */
export interface ClientDocument {
  readonly name: string;
  /** The listed addresses this site can return to. */
  readonly redirectUris: readonly string[];
  /**
   * The SHA-256, as 64 hex digits, of what consent shows from the document:
   * its name and the redirect addresses kept. A change to anything else in it
   * changes nothing a person agreed to, so it does not change this.
   */
  readonly hash: string;
}

/** A document, read. */
export type DocumentReading =
  | { readonly ok: true; readonly document: ClientDocument }
  | { readonly ok: false; readonly reason: DocumentRefusal };

/** Read `body`, the document fetched from `clientId`. */
export function readClientDocument(
  body: string,
  clientId: string
): DocumentReading {
  const refused = (reason: DocumentRefusal): DocumentReading => ({
    ok: false,
    reason,
  });

  if (Buffer.byteLength(body, "utf8") > DOCUMENT_MAX_BYTES) {
    return refused("too-large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return refused("not-json");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return refused("not-an-object");
  }
  const doc = parsed as Record<string, unknown>;

  if (doc.client_id !== clientId) return refused("client-id");
  if ("client_secret" in doc) return refused("shared-secret");

  const name =
    typeof doc.client_name === "string"
      ? cleanDisplayName(doc.client_name, MAX_DOCUMENT_NAME_LENGTH)
      : null;
  if (name === null) return refused("client-name");

  const listed = doc.redirect_uris;
  if (!isListOfStrings(listed)) return refused("redirect-uris");
  const redirectUris = listed.filter(uri => readRedirectUri(uri).ok);
  if (redirectUris.length < 1 || redirectUris.length > MAX_REDIRECT_URIS) {
    return refused("redirect-uris");
  }

  const method = doc.token_endpoint_auth_method;
  const methods = doc.token_endpoint_auth_methods_supported;
  if (
    method !== undefined &&
    method !== "none" &&
    !(isListOfStrings(methods) && methods.includes("none"))
  ) {
    return refused("auth-method");
  }
  if (!includesWhenPresent(doc.grant_types, "authorization_code")) {
    return refused("grant-types");
  }
  if (!includesWhenPresent(doc.response_types, "code")) {
    return refused("response-types");
  }

  return {
    ok: true,
    document: {
      name,
      redirectUris,
      hash: documentHash(name, redirectUris),
    },
  };
}

/** Whether `value` is a list of strings and nothing else. */
function isListOfStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

/** Whether `value` is absent, or a list of strings holding `needed`. */
function includesWhenPresent(value: unknown, needed: string): boolean {
  return (
    value === undefined || (isListOfStrings(value) && value.includes(needed))
  );
}

/** The hash of what consent shows from a document. */
function documentHash(name: string, redirectUris: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([name, redirectUris]))
    .digest("hex");
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The shortest time a document is kept without fetching it again. */
export const DOCUMENT_LIFETIME_MIN_MS: number = 5 * MINUTE;

/** The longest, whatever the document's own server says. */
export const DOCUMENT_LIFETIME_MAX_MS: number = 24 * HOUR;

/** How long when its server says nothing usable. */
export const DOCUMENT_LIFETIME_DEFAULT_MS: number = HOUR;

/**
 * How long to keep a document, from its response's `Cache-Control`: its
 * `max-age`, held between {@link DOCUMENT_LIFETIME_MIN_MS} and
 * {@link DOCUMENT_LIFETIME_MAX_MS}. `no-store` or `no-cache` keeps it for the
 * least time; no header, no `max-age`, or two disagreeing, the default.
 */
export function documentLifetimeMs(cacheControl: string | null): number {
  if (cacheControl === null) return DOCUMENT_LIFETIME_DEFAULT_MS;
  const directives = cacheControl
    .split(",")
    .map(part => part.trim().toLowerCase())
    .filter(part => part !== "");
  if (directives.some(d => d === "no-store" || d === "no-cache")) {
    return DOCUMENT_LIFETIME_MIN_MS;
  }
  const ages = new Set(
    directives
      .map(d => /^max-age\s*=\s*"?(\d{1,10})"?$/.exec(d)?.[1])
      .filter((age): age is string => age !== undefined)
      .map(Number)
  );
  if (ages.size !== 1) return DOCUMENT_LIFETIME_DEFAULT_MS;
  const [seconds] = [...ages];
  return Math.min(
    DOCUMENT_LIFETIME_MAX_MS,
    Math.max(DOCUMENT_LIFETIME_MIN_MS, (seconds ?? 0) * 1000)
  );
}

/**
 * Webhook domain: a webhook's target address at rest.
 *
 * An address is a credential as often as not. Slack, Discord and Zapier put
 * the key that lets anyone post into the address itself, so holding the
 * address is holding the key. It is stored sealed with the site's main secret,
 * exactly as signing secrets are (`secret.ts`, AES-256-GCM through
 * `utils/encryption`), and changed only by replacing it whole: there is no way
 * to edit part of an address while keeping a hidden rest of it.
 *
 * What screens, alerts and logs see instead is its prefix: the scheme, the
 * host and, at most, the path's first word. That names the service without the
 * parts that carry keys: the rest of the path, the query and the fragment.
 *
 * @module domains/webhooks/address
 */
import { NextlyError } from "../../errors";
import { decrypt, encrypt } from "../../utils/encryption";

import { webhookHost } from "./delivery-failed-notice";
import { webhookEncryptionKey } from "./secret";
import { REDACTED_HEADER_VALUE } from "./types";

/**
 * A path segment a prefix may show: a plain word, such as `services`, `api` or
 * `hooks`. A segment holding digits or other characters can be a key, or part
 * of one, so it is never shown.
 */
const SHOWN_SEGMENT = /^[A-Za-z][A-Za-z_-]{0,23}$/;

/**
 * A sealed value as `utils/encryption` writes it: hex parts joined by dots,
 * four of them now and three in its earlier form. An address always holds a
 * `:` after its scheme, so no address can be read as one.
 */
const SEALED_SHAPE = /^[0-9a-f]+(\.[0-9a-f]+){2,3}$/;

/**
 * The address as screens, alerts and logs show it, ending in `/` where more
 * of it is hidden: the scheme and host (`https://example.com/`), and the
 * path's first segment too when it is a plain word with more path after it
 * (`https://hooks.slack.com/services/`). A path of one segment can be the key
 * itself, however short, so none of it is shown. Empty for an address too
 * malformed to read, which only a row written outside Nextly can hold, since
 * every address is validated before it is stored.
 */
export function webhookUrlPrefix(url: string): string {
  try {
    const parsed = new URL(url);
    const word = shownSegment(parsed);
    return `${parsed.protocol}//${parsed.host}/${word === null ? "" : `${word}/`}`;
  } catch {
    return "";
  }
}

/**
 * The one path segment a prefix shows, or null: the first, when it is a plain
 * word with more path after it. Asked by the prefix and by the redaction
 * alike, so the redaction leaves exactly what the prefix shows and no more.
 */
function shownSegment(parsed: URL): string | null {
  const [first = "", ...rest] = parsed.pathname.split("/").slice(1);
  return SHOWN_SEGMENT.test(first) && rest.some(segment => segment !== "")
    ? first
    : null;
}

/**
 * A stored row's prefix. An address still readable (written before sealing,
 * or by an older server during a rolling deploy, which may have replaced the
 * address and left the column as it was) has its prefix worked out from the
 * address itself; a sealed one has its stored prefix. Every reader asks here,
 * so a screen, an alert and a log never disagree about it.
 */
export function storedUrlPrefix(row: {
  url: unknown;
  urlPrefix?: unknown;
}): string {
  const url = typeof row.url === "string" ? row.url : "";
  if (!isSealedWebhookUrl(url)) return webhookUrlPrefix(url);
  return typeof row.urlPrefix === "string" ? row.urlPrefix : "";
}

/** Whether a stored address is sealed, rather than written before sealing. */
export function isSealedWebhookUrl(stored: string): boolean {
  return SEALED_SHAPE.test(stored);
}

/**
 * Seal an address for storage. The key defaults to the site's main secret,
 * and a missing one throws (`webhookEncryptionKey`) rather than storing the
 * address readable.
 */
export function sealWebhookUrl(
  url: string,
  key: string = webhookEncryptionKey()
): string {
  try {
    return encrypt(url, key);
  } catch (err) {
    throw NextlyError.internal({
      cause: err instanceof Error ? err : undefined,
      logContext: { reason: "webhook-url-seal-failed" },
    });
  }
}

/**
 * The address to send to. An address written before sealing is returned as
 * it is, until `nextly migrate` seals it, so deliveries keep going in between.
 * A sealed one that does not open throws: it was sealed with a main secret
 * this server does not have, and the delivery records that rather than
 * guessing.
 */
export function openWebhookUrl(stored: string, key?: string): string {
  if (!isSealedWebhookUrl(stored)) return stored;
  try {
    return decrypt(stored, key ?? webhookEncryptionKey());
  } catch (err) {
    throw NextlyError.internal({
      cause: err instanceof Error ? err : undefined,
      logContext: { reason: "webhook-url-unreadable" },
    });
  }
}

/**
 * Characters a single path segment or query value needs before it is taken
 * out on its own. A key is long; a shorter part (`in`, `v2`) is no secret,
 * and taking it out would garble unrelated words in the text.
 */
const KEY_PART_MIN_LENGTH = 8;

/**
 * Error text with the address taken out, so what a delivery records names the
 * host and never the address. A transport's message can quote the address it
 * was given, and a receiver's reply any part of it: the path, the query with
 * or without its `?`, or the key alone.
 */
function withoutWebhookUrl(text: string, url: string): string {
  const host = webhookHost(url);
  // The longest spelling first, so a shorter one never leaves the tail of a
  // longer one behind.
  const spellings = [url, ...urlParts(url)]
    .filter(spelling => spelling.length > 1)
    .sort((a, b) => b.length - a.length);
  return spellings.reduce(
    (out, spelling) => out.split(spelling).join(host),
    text
  );
}

/**
 * Reply or error text with each of the endpoint's stored header values taken
 * out, as the endpoint's reads show them (`REDACTED_HEADER_VALUE`). A header
 * value is often the receiver's own credential, and a receiver that echoes the
 * request back quotes it, so what a delivery records and what a test send
 * reports would otherwise hand back what every read of the endpoint hides.
 *
 * Each value comes out in every spelling a reply can quote it in
 * (`headerValueSpellings`), each as it is and as a JSON string spells it, since
 * an echo is usually JSON; the longest spelling first, so a shorter one never
 * leaves the tail of a longer one behind. A value shorter than
 * `KEY_PART_MIN_LENGTH` stays, as a short part of the address does: taking it
 * out would garble unrelated words in the text.
 */
function withoutHeaderValues(
  text: string,
  headers: Readonly<Record<string, string>> | null | undefined
): string {
  if (!headers) return text;
  const spellings = [
    ...new Set(
      Object.values(headers)
        .flatMap(headerValueSpellings)
        .filter(value => value.length >= KEY_PART_MIN_LENGTH)
        .flatMap(value => [value, JSON.stringify(value).slice(1, -1)])
    ),
  ].sort((a, b) => b.length - a.length);
  return spellings.reduce(
    (out, spelling) => out.split(spelling).join(REDACTED_HEADER_VALUE),
    text
  );
}

/** Reply or error text with the endpoint's address and stored header values taken out. */
export function withoutEndpointValues(
  text: string,
  endpoint: {
    url: string;
    headers?: Readonly<Record<string, string>> | null;
  }
): string {
  return withoutHeaderValues(
    withoutWebhookUrl(text, endpoint.url),
    endpoint.headers
  );
}

/** HTTP whitespace at either end of a header value, which fetch strips before sending it. */
const EDGE_WHITESPACE = /^[\t\n\r ]+|[\t\n\r ]+$/g;

/** A value with an authorization scheme: the scheme's one word, then its credentials. */
const SCHEMED = /^(\S+)[\t ]+(\S.*)$/s;

/**
 * The authorization schemes whose credentials a receiver reads out of the header. Only these are
 * split: a value such as a user agent's `My Agent 1.0` carries no credentials to take out.
 */
const AUTH_SCHEMES = new Set([
  "basic",
  "bearer",
  "token",
  "digest",
  "apikey",
  "key",
]);

/**
 * The spellings of a stored header value a reply can quote: as stored; as fetch sends it, without
 * leading and trailing spaces and tabs; and, where it carries an authorization scheme
 * (`Bearer <token>`), its credentials alone, as a receiver that reads them echoes them, with a
 * `Basic` value's decoded `user:password` and its password alone. Other changes a receiver might
 * make (another case, inner whitespace folded, another encoding) are not followed.
 */
function headerValueSpellings(value: string): string[] {
  const sent = value.replace(EDGE_WHITESPACE, "");
  const schemed = SCHEMED.exec(sent);
  const [, scheme = "", credentials = ""] = schemed ?? [];
  if (!AUTH_SCHEMES.has(scheme.toLowerCase())) return [value, sent];
  return [
    value,
    sent,
    credentials,
    ...(scheme.toLowerCase() === "basic" ? basicCredentials(credentials) : []),
  ];
}

/**
 * A `Basic` value's credentials decoded, `user:password`, and the password alone; none where the
 * credentials are not base64 of text holding a colon.
 */
function basicCredentials(credentials: string): string[] {
  const decoded = Buffer.from(credentials, "base64").toString("utf8");
  // Compared without the `=` padding, which a receiver decodes the value with or without.
  const unpadded = (base64: string) => base64.replace(/=+$/, "");
  const exact =
    unpadded(Buffer.from(decoded, "utf8").toString("base64")) ===
    unpadded(credentials);
  const colon = decoded.indexOf(":");
  if (!exact || colon < 0) return [];
  return [decoded, decoded.slice(colon + 1)];
}

/** A path segment percent-decoded, or as it is when it does not decode. */
function decodedPart(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The spellings of an address's key-bearing parts: the path with and without
 * its query, the query with and without its `?`, and each path segment and
 * query value long enough to be a key. The one segment the prefix shows is no
 * secret and stays.
 */
function urlParts(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  const { href, pathname, search } = parsed;
  const keyLike = (part: string) => part.length >= KEY_PART_MIN_LENGTH;
  const shown = shownSegment(parsed);
  return [
    href,
    `${pathname}${search}`,
    pathname,
    search,
    search.slice(1),
    // Every hidden segment, plain word or not: a key can be made of letters.
    // Each as the address holds it and as a receiver that decodes its route
    // quotes it back (`receiver%2Dsecret` and `receiver-secret`).
    ...pathname
      .split("/")
      .filter(segment => segment !== shown)
      .flatMap(segment => [segment, decodedPart(segment)])
      .filter(keyLike),
    // The query's values come decoded already, and the query as written is
    // taken out whole above.
    ...[...parsed.searchParams.values()].filter(keyLike),
  ];
}

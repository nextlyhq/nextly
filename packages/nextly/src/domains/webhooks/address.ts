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
import { KEY_PART_MIN_LENGTH, withoutQuotedValues } from "./quoted-values";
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
 * Reply or error text as a delivery records it and a test send shows it: the
 * endpoint's address and each of its stored header values taken out. A reply
 * can quote the request back, and a transport's message the address it was
 * given, and both are credentials that every read of the endpoint hides.
 *
 * Where the address stood, the text names its host; where a header value
 * stood, alone or joined with a part of the address, it reads as the
 * endpoint's reads show one (`REDACTED_HEADER_VALUE`). Both are looked for in
 * one pass over the text as it came (`withoutQuotedValues`), so neither can
 * leave a part of the other behind.
 *
 * It never throws, and never answers with text it could not clean: a text it
 * cannot read, or an endpoint whose stored values it cannot, is replaced whole.
 */
export function withoutEndpointValues(
  text: string,
  endpoint: {
    url: string;
    headers?: Readonly<Record<string, string>> | null;
  }
): string {
  const { url, headers } = endpoint;
  try {
    const cleaned = withoutQuotedValues(text, [
      { values: headerValues(headers ?? {}), by: REDACTED_HEADER_VALUE },
      {
        values: [url, ...urlParts(url)].filter(part => part.length > 1),
        by: webhookHost(url),
      },
    ]);
    return cleaned ?? REDACTED_HEADER_VALUE;
  } catch {
    return REDACTED_HEADER_VALUE;
  }
}

/**
 * Every stored header value, and every part of one a receiver reads out of it,
 * long enough to be a key. A shorter one stays, as a short part of the address
 * does: taking it out would garble unrelated words in the text.
 */
function headerValues(headers: Readonly<Record<string, string>>): string[] {
  return Object.entries(headers)
    .flatMap(([name, value]) => valueParts(name, value))
    .filter(part => part.length >= KEY_PART_MIN_LENGTH);
}

/** HTTP whitespace, which fetch strips from either end of a header value before sending it. */
const HTTP_WHITESPACE = "\t\n\r ";

/** A header value as fetch sends it. Walked, not matched, so a long run of spaces costs one pass. */
function asSent(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && HTTP_WHITESPACE.includes(value[start])) start += 1;
  while (end > start && HTTP_WHITESPACE.includes(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

/** A value with an authorization scheme: the scheme's one word, then its credentials. */
const SCHEMED = /^(\S+)[\t ]+(\S.*)$/s;

/** The headers whose value is always credentials, whatever scheme it names. */
const AUTHORIZATION_HEADER = /^(?:proxy-)?authorization$/i;

/**
 * The authorization schemes whose credentials a receiver reads out of any other header. Only these
 * are split there: a value such as a user agent's `My Agent 1.0` carries no credentials.
 */
const AUTH_SCHEMES = new Set([
  "basic",
  "bearer",
  "token",
  "digest",
  "apikey",
  "key",
]);

/** What a value that lists named parts gives one: `name="value"` or `name=value`, from its `=`. */
const NAMED_PART = /=(?:"([^"]*)"|([^\s",;]+))/g;

/** Text in either base64 alphabet, without its padding. */
const BASE64 = /^[\w+/-]+$/;

/**
 * A stored header value and what a receiver reads out of it: the value as stored, and as fetch
 * sends it, without leading and trailing spaces and tabs; a cookie header's cookies; and the
 * credentials of an authorization header, or of a value naming a known scheme, with their parts.
 */
function valueParts(name: string, value: string): string[] {
  const sent = asSent(value);
  const parts = [value, sent];
  if (name.toLowerCase() === "cookie") return [...parts, ...namedParts(sent)];
  const [, scheme = "", rest = ""] = SCHEMED.exec(sent) ?? [];
  const authorizes = AUTHORIZATION_HEADER.test(name);
  if (scheme !== "" && (authorizes || AUTH_SCHEMES.has(scheme.toLowerCase()))) {
    parts.push(...credentialParts(rest));
  } else if (authorizes) {
    parts.push(...credentialParts(sent));
  }
  return parts;
}

/** The credentials, the values they name, and both sides of the pair they are, encoded or not. */
function credentialParts(credentials: string): string[] {
  return [
    credentials,
    ...namedParts(credentials),
    ...pairParts(credentials),
    ...encodedPairParts(credentials),
  ];
}

function namedParts(value: string): string[] {
  return [...value.matchAll(NAMED_PART)].map(
    ([, quoted, bare]) => quoted ?? bare ?? ""
  );
}

/** `user:password`, the user and the password; none for text without a colon. */
function pairParts(text: string): string[] {
  const colon = text.indexOf(":");
  return colon < 0 ? [] : [text, text.slice(0, colon), text.slice(colon + 1)];
}

/**
 * Base64 credentials as another writer spells them, without padding and in either alphabet, and the
 * parts of the pair they decode to; none where the credentials are not base64.
 */
function encodedPairParts(credentials: string): string[] {
  const [bare = ""] = credentials.split("=", 1);
  if (!BASE64.test(bare)) return [];
  const urlSafe = bare.replaceAll("+", "-").replaceAll("/", "_");
  const plain = bare.replaceAll("-", "+").replaceAll("_", "/");
  const decoded = Buffer.from(bare, "base64").toString("utf8");
  return [plain, urlSafe, ...pairParts(decoded)];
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

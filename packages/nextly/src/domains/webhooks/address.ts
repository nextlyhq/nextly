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
 * host and the start of the path. That names the service without the parts
 * that carry keys: the rest of the path, the query and the fragment.
 *
 * @module domains/webhooks/address
 */
import { NextlyError } from "../../errors";
import { decrypt, encrypt } from "../../utils/encryption";

import { webhookHost } from "./delivery-failed-notice";
import { webhookEncryptionKey } from "./secret";

/**
 * Characters of the path a prefix keeps, its leading slash included. Enough to
 * tell `/services` from `/api/webhooks` from `/hooks/catch`; a key a service
 * puts in its path comes after them.
 */
const PATH_CHARACTERS_SHOWN = 8;

/**
 * A sealed value as `utils/encryption` writes it: hex parts joined by dots,
 * four of them now and three in its earlier form. An address always holds a
 * `:` after its scheme, so no address can be read as one.
 */
const SEALED_SHAPE = /^[0-9a-f]+(\.[0-9a-f]+){2,3}$/;

/**
 * The address as screens, alerts and logs show it: scheme, host and the start
 * of the path. Empty for an address too malformed to read, which only a row
 * written outside Nextly can hold, since every address is validated before it
 * is stored.
 */
export function webhookUrlPrefix(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.slice(0, PATH_CHARACTERS_SHOWN)}`;
  } catch {
    return "";
  }
}

/**
 * A stored row's prefix. A row written before addresses were sealed has none
 * stored yet and its address is still readable, so the prefix is worked out
 * from the address until `nextly migrate` fills the column. Every reader asks
 * here, so a screen, an alert and a log never disagree about it.
 */
export function storedUrlPrefix(row: {
  url: unknown;
  urlPrefix?: unknown;
}): string {
  if (typeof row.urlPrefix === "string" && row.urlPrefix !== "") {
    return row.urlPrefix;
  }
  const url = typeof row.url === "string" ? row.url : "";
  return isSealedWebhookUrl(url) ? "" : webhookUrlPrefix(url);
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
 * Error text with the address taken out, so what a delivery records names the
 * host and never the address. A transport's message can quote the address it
 * was given, path and query included.
 */
export function withoutWebhookUrl(text: string, url: string): string {
  const host = webhookHost(url);
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  // The longest spelling first, so a shorter one never leaves the tail of a
  // longer one behind.
  const spellings = [
    url,
    parsed?.href,
    parsed ? `${parsed.pathname}${parsed.search}` : undefined,
  ]
    .filter((spelling): spelling is string => !!spelling && spelling.length > 1)
    .sort((a, b) => b.length - a.length);
  return spellings.reduce(
    (out, spelling) => out.split(spelling).join(host),
    text
  );
}

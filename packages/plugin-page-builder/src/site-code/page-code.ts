/**
 * A page's own code as a document holds it (`settings.code`): read from a
 * blocks value, whether stored as text or as a record. A leaf, so the
 * published page's output reads it without the write checks.
 *
 * @module site-code/page-code
 */
import { isPlainRecord } from "@nextlyhq/blocks-engine";
import { currentSiteOrigin } from "@nextlyhq/plugin-sdk";

/** A page's code as one document holds it: each place's text. */
export interface HeldPageCode {
  readonly head: string;
  readonly body: string;
  readonly acknowledgedCsp?: string;
}

/** Text, or empty. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A blocks value as a record: parsed where it is stored as text. */
export function blocksValueRecord(
  value: unknown
): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isPlainRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return isPlainRecord(value) ? value : undefined;
}

/** The code a document holds, or none where it holds no code. */
export function pageCodeOf(value: unknown): HeldPageCode | null {
  const settings = blocksValueRecord(value)?.settings;
  const code = isPlainRecord(settings) ? settings.code : undefined;
  if (!isPlainRecord(code)) return null;
  const held = { head: textOf(code.head), body: textOf(code.body) };
  if (held.head === "" && held.body === "") return null;
  const acknowledged = textOf(code.acknowledgedCsp);
  return acknowledged === ""
    ? held
    : { ...held, acknowledgedCsp: acknowledged };
}

/** Whether two documents' code is the same, the acknowledgement aside. */
export function samePageCode(
  a: HeldPageCode | null,
  b: HeldPageCode | null
): boolean {
  if (a === null || b === null) return a === b;
  return a.head === b.head && a.body === b.body;
}

/**
 * The site's own origin from the app's configured address (such as
 * `NEXT_PUBLIC_APP_URL`), which may carry a path or a trailing slash: what
 * `'self'` and the site's paths stand for when page code is judged on a
 * write, as the request's origin stands for them in the editor's check.
 */
export function appOrigin(address: string | undefined): string {
  if (address === undefined) return UNSERVED_ORIGIN;
  try {
    return new URL(address).origin;
  } catch {
    return UNSERVED_ORIGIN;
  }
}

/**
 * The site's own origin page code is judged from on a write: core's answer
 * for the request being handled (`currentSiteOrigin`: the configured address,
 * else the request's known address), else an address nothing is served from,
 * so only relative URLs count as the site's own. A forged `Host` is never the
 * site's own. The one rule the field's check and the audit both judge by.
 */
export function siteOwnOrigin(): string {
  return appOrigin(currentSiteOrigin() ?? undefined);
}

/**
 * The site's own origin when no address is configured: one nothing can be
 * served from (RFC 2606 reserves `.invalid`). A relative URL resolves to it
 * and so counts as the site's own; any absolute URL, `http://localhost`
 * included, is from elsewhere. A site can be served on any address, so
 * none can be assumed to be its own.
 */
const UNSERVED_ORIGIN = "http://site.invalid";

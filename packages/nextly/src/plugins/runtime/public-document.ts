/**
 * `ctx.publicDocuments` — reading one public document, such as the JSON file
 * a service publishes about itself, at an address the plugin was HANDED
 * rather than one its manifest names.
 *
 * `ctx.fetch` reaches only the hosts a manifest lists, which is the right rule
 * for an API a plugin calls. Some documents live wherever their publisher
 * chose, and the address arrives in a request: a plugin that reads them would
 * otherwise need the whole internet in its manifest, along with every method,
 * header and body `ctx.fetch` allows. This is the narrow alternative, and the
 * narrowness is the point. One kind of request is possible:
 *
 * - a GET over https to port 443, with no body;
 * - `Accept` as the only header the caller sets (core adds `User-Agent`, and
 *   the transport its `Host` and `Accept-Encoding`); no cookie, no
 *   credential, no userinfo in the address;
 * - no redirect followed: any 3xx is refused, never read as the document;
 * - a size and a time limit, each with a default a caller may lower and may
 *   never raise;
 * - the name resolved here, every answer judged by the same address rules
 *   `ctx.fetch` uses (`address-rules.ts`), and the request sent to an address
 *   that was judged (`transport.ts` pins it), so a name that answers publicly
 *   for the check and privately for the request reaches nothing.
 *
 * Nothing about the outcome throws: what happened at the other end is an
 * answer (`PublicDocumentAnswer`), because a caller has to tell a timeout it
 * may retry from an address it must never try again. Only a call core will
 * not make at all (an option it does not know, a limit raised) throws, since
 * that is the calling code's mistake rather than anything the address did.
 *
 * Kept free of DNS and sockets: the resolver and the sender are injected, so
 * every refusal is tested by value, and the provider hands in the real ones.
 *
 * @module plugins/runtime/public-document
 */
import { isIP } from "node:net";

import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";

import { judgeAddress } from "./address-rules";
import { firstConnectedAddress, type ResolvedAddress } from "./fetch";
import type { SendArgs } from "./transport";

/**
 * The most a caller may ask for, and what it gets when it asks for nothing.
 *
 * Sized for the documents this exists for: a service's metadata, a client's
 * description of itself, a key set. Each is a few kilobytes, so 64 KiB is
 * generous, and ten seconds is long enough for a slow host and short enough
 * that a request handler waiting on one is still answering.
 */
export const PUBLIC_DOCUMENT_LIMITS: Readonly<{
  maxBytes: number;
  timeoutMs: number;
}> = Object.freeze({ maxBytes: 64 * 1024, timeoutMs: 10_000 });

/** The `Accept` header sent when the caller names none. */
const DEFAULT_ACCEPT = "application/json";

/**
 * The longest address read. A URL is parsed before anything else, and one
 * longer than any document address in use is refused before it is.
 */
const MAX_URL_LENGTH = 2048;

/**
 * The one port a document is fetched from. Another port on a public machine
 * is another service on it, often one that trusts this server's own address
 * (a database, an admin panel), and nothing a published document needs.
 */
const DOCUMENT_PORT = 443;

/**
 * @experimental What a caller may ask of one fetch. Each limit may only be
 * lowered from its default (`PUBLIC_DOCUMENT_LIMITS`); a higher one is
 * refused.
 */
export interface PublicDocumentOptions {
  /**
   * The `Accept` header, the only header a caller sets. `application/json`
   * when left out. Printable ASCII, at most 256 characters.
   */
  readonly accept?: string;
  /**
   * The most of the body read, in bytes, after any content coding is undone:
   * a whole number from 1 to 65536 (64 KiB), the default. A longer body is
   * `too-large`.
   */
  readonly maxBytes?: number;
  /**
   * How long the whole fetch may take, in milliseconds, from resolving the
   * name to the last byte: a whole number from 1 to 10000, the default.
   */
  readonly timeoutMs?: number;
}

/**
 * @experimental Why a fetch was refused before or instead of a document.
 *
 * - `url`: not an address, longer than 2048 characters, or carrying a user
 *   name or password.
 * - `scheme`: anything but `https:`.
 * - `port`: a port other than 443.
 * - `address`: the name resolved, or the address is written as, one this
 *   server may not reach: loopback, private, link-local (the cloud metadata
 *   service among it), carrier-grade NAT, unique-local, multicast, reserved,
 *   or an IPv6 form carrying one of those (mapped, compatible, NAT64, 6to4).
 *   One such answer among public ones refuses the fetch.
 * - `redirect`: the server answered with a 3xx, which is not followed.
 */
export type PublicDocumentRefusal =
  | "url"
  | "scheme"
  | "port"
  | "address"
  | "redirect";

/**
 * @experimental What one fetch came to.
 *
 * - `answered`: the server replied with a status from 200 to 599 other than
 *   a 3xx, and `body` is what it sent, read as UTF-8. A status other than 200
 *   is still an answer; the caller decides what it means.
 * - `refused`: the request was not sent, or its answer was a redirect.
 * - `too-large`: the body went past `maxBytes`.
 * - `timed-out`: `timeoutMs` passed first.
 * - `unreachable`: the name did not resolve, no connection was made, or the
 *   server's reply was not a usable HTTP answer.
 */
export type PublicDocumentAnswer =
  | {
      readonly outcome: "answered";
      readonly status: number;
      /** The response's `Content-Type`, or null without one. */
      readonly contentType: string | null;
      /** The response's `Cache-Control`, or null without one. */
      readonly cacheControl: string | null;
      readonly body: string;
    }
  | { readonly outcome: "refused"; readonly reason: PublicDocumentRefusal }
  | { readonly outcome: "too-large" }
  | { readonly outcome: "timed-out" }
  | { readonly outcome: "unreachable" };

/**
 * @experimental `ctx.publicDocuments`: present only for a plugin that
 * declares `capabilities.publicDocuments` and that the app lists in
 * `security.publicDocumentPlugins`.
 */
export interface PluginPublicDocuments {
  /** Fetch the document at `url` (see the module comment for the rules). */
  fetch(
    url: string,
    options?: PublicDocumentOptions
  ): Promise<PublicDocumentAnswer>;
}

/** What the helper is built from, injected so the rules test by value. */
export interface PublicDocumentDeps {
  /** Every A and AAAA answer for a name; none when it has no address. */
  resolve: (hostname: string) => Promise<ResolvedAddress[]>;
  /** Sends one request to an address that was vetted (`sendVetted`). */
  send: (request: SendArgs) => Promise<Response>;
  /** The `User-Agent` sent, naming the plugin that asked. */
  userAgent: string;
  /** The clock the deadline is read from. */
  now?: () => number;
}

/**
 * A header value the caller may send: visible ASCII with inner spaces, so no
 * line break can start a header of the caller's own.
 */
const HEADER_VALUE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;

/**
 * The options, strict: a key core does not know is refused, so `headers`,
 * `method`, `body` or `redirect` passed by an untyped caller is an error
 * rather than something quietly ignored or quietly obeyed.
 */
const OPTIONS = z
  .strictObject({
    accept: z.string().max(256).regex(HEADER_VALUE).optional(),
    maxBytes: z
      .int()
      .min(1)
      .max(PUBLIC_DOCUMENT_LIMITS.maxBytes, {
        message: `may be lowered from ${PUBLIC_DOCUMENT_LIMITS.maxBytes}, never raised`,
      })
      .optional(),
    timeoutMs: z
      .int()
      .min(1)
      .max(PUBLIC_DOCUMENT_LIMITS.timeoutMs, {
        message: `may be lowered from ${PUBLIC_DOCUMENT_LIMITS.timeoutMs}, never raised`,
      })
      .optional(),
  })
  .optional();

/** The limits and header one fetch runs with. */
interface FetchPlan {
  accept: string;
  maxBytes: number;
  timeoutMs: number;
}

/**
 * The refusal for options core will not run with, naming the first problem:
 * an unknown key, or a value outside its rule.
 */
function optionsRefusal(issue: z.core.$ZodIssue): NextlyError {
  const at =
    issue.code === "unrecognized_keys"
      ? issue.keys.join(", ")
      : issue.path.map(String).join(".");
  return NextlyError.invalidInput({
    message: `ctx.publicDocuments.fetch does not accept ${at || "these options"}: ${issue.message}. It takes accept, maxBytes and timeoutMs, and each limit may only be lowered.`,
    logContext: {
      reason: "public-document-options-refused",
      option: at,
      issue: issue.message,
    },
  });
}

/**
 * The options as a plan, or a refusal naming what is wrong with them. Thrown,
 * because a call core will not make is the calling code's mistake.
 */
function planOf(url: unknown, options: unknown): FetchPlan {
  if (typeof url !== "string") {
    throw NextlyError.invalidInput({
      message:
        "ctx.publicDocuments.fetch needs the document's address as a string.",
      logContext: { reason: "public-document-url-not-string" },
    });
  }
  const parsed = OPTIONS.safeParse(options);
  if (!parsed.success) throw optionsRefusal(parsed.error.issues[0]);
  const chosen = parsed.data ?? {};
  return {
    accept: chosen.accept ?? DEFAULT_ACCEPT,
    maxBytes: chosen.maxBytes ?? PUBLIC_DOCUMENT_LIMITS.maxBytes,
    timeoutMs: chosen.timeoutMs ?? PUBLIC_DOCUMENT_LIMITS.timeoutMs,
  };
}

/** A refusal answer. */
function refused(reason: PublicDocumentRefusal): PublicDocumentAnswer {
  return { outcome: "refused", reason };
}

const TOO_LARGE: PublicDocumentAnswer = Object.freeze({ outcome: "too-large" });
const TIMED_OUT: PublicDocumentAnswer = Object.freeze({ outcome: "timed-out" });
const UNREACHABLE: PublicDocumentAnswer = Object.freeze({
  outcome: "unreachable",
});

/**
 * The address as a URL this helper will request, or why not. Judged on the
 * parsed URL, so every spelling of a host (`127.1`, `0x7f.1`, a bracketed
 * IPv6) is the one the request would actually go to.
 */
function documentUrl(text: string): URL | PublicDocumentRefusal {
  if (text.length > MAX_URL_LENGTH) return "url";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "url";
  }
  if (url.protocol !== "https:") return "scheme";
  if (url.username !== "" || url.password !== "") return "url";
  const port = url.port === "" ? DOCUMENT_PORT : Number(url.port);
  if (port !== DOCUMENT_PORT) return "port";
  return url;
}

/**
 * The addresses the URL's host stands for: an IP literal is its own one
 * answer, and a name is asked of the resolver.
 */
async function answersFor(
  url: URL,
  resolve: PublicDocumentDeps["resolve"]
): Promise<ResolvedAddress[]> {
  const host = url.hostname;
  const bare = host.startsWith("[") ? host.slice(1, -1) : host;
  const family = isIP(bare);
  if (family === 4 || family === 6) return [{ address: bare, family }];
  return resolve(bare);
}

/** What `beforeDeadline` answers when the deadline came first. */
const DEADLINE_PASSED = Symbol("deadline-passed");

/**
 * `work`, or {@link DEADLINE_PASSED} once `deadlineAt` passes. The transport
 * bounds the socket; this bounds what comes before it, name resolution most
 * of all, which a resolver that never answers would otherwise hold open
 * past the limit the caller asked for.
 */
async function beforeDeadline<T>(
  work: Promise<T>,
  deadlineAt: number,
  now: () => number
): Promise<T | typeof DEADLINE_PASSED> {
  const remaining = deadlineAt - now();
  if (remaining <= 0) return DEADLINE_PASSED;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<typeof DEADLINE_PASSED>(resolve => {
        timer = setTimeout(() => resolve(DEADLINE_PASSED), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * What a failed send means to the caller. The transport refuses with named
 * reasons, and three of them say something the caller acts on; anything else
 * (a refused connection, a reset, a reply that is not HTTP) leaves the
 * document unreached, which a caller may try again later.
 */
function failureAnswer(error: unknown): PublicDocumentAnswer {
  if (!NextlyError.is(error)) return UNREACHABLE;
  const reason = error.logContext?.reason;
  if (reason === "outbound-timeout") return TIMED_OUT;
  if (reason === "outbound-body-too-large") return TOO_LARGE;
  // The socket reached some address other than the one judged: whatever is
  // there was never vetted, so it is refused as an address is.
  if (reason === "outbound-socket-address-mismatch") return refused("address");
  return UNREACHABLE;
}

/**
 * Fetch one public document by the rules in the module comment.
 *
 * The order is the order of the checks' cost and consequence: the options
 * and the address as text first, with nothing sent; then the name, every
 * answer judged before any is used; then one GET to a judged address, with
 * no redirect followed.
 */
async function fetchPublicDocument(
  deps: PublicDocumentDeps,
  urlText: string,
  options: PublicDocumentOptions | undefined
): Promise<PublicDocumentAnswer> {
  const plan = planOf(urlText, options);
  const url = documentUrl(urlText);
  if (typeof url === "string") return refused(url);

  const now = deps.now ?? Date.now;
  // One budget for the whole fetch, fixed before the name is resolved, so
  // the resolver and the socket share it rather than each taking a full one.
  const deadlineAt = now() + plan.timeoutMs;

  let answers: ResolvedAddress[] | typeof DEADLINE_PASSED;
  try {
    answers = await beforeDeadline(
      answersFor(url, deps.resolve),
      deadlineAt,
      now
    );
  } catch {
    // The resolver could not be asked (a timeout of its own, no server):
    // nothing was reached, and asking again later may work.
    return UNREACHABLE;
  }
  if (answers === DEADLINE_PASSED) return TIMED_OUT;
  if (answers.length === 0) return UNREACHABLE;
  // Every answer, not the one that will be used: a name answering with one
  // public and one internal address is refused whichever the send would try.
  if (answers.some(answer => !judgeAddress(answer.address).allowed)) {
    return refused("address");
  }

  let response: Response;
  try {
    response = await firstConnectedAddress(
      "GET",
      answers,
      () => false,
      address =>
        deps.send({
          url,
          address,
          init: {
            method: "GET",
            headers: { accept: plan.accept, "user-agent": deps.userAgent },
            // Handed back rather than followed: a redirect is refused below.
            redirect: "manual",
          },
          deadlineAt,
          maxBodyBytes: plan.maxBytes,
        })
    );
  } catch (error) {
    return failureAnswer(error);
  }

  // Any 3xx, not only the statuses `fetch` follows: nothing was asked that a
  // 304 could answer, and a redirect read as the document would hand the
  // caller whatever the other end chose to send instead.
  if (response.status >= 300 && response.status < 400) {
    return refused("redirect");
  }
  return {
    outcome: "answered",
    status: response.status,
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    body: await response.text(),
  };
}

/**
 * The `ctx.publicDocuments` a granted plugin is given. Frozen, and its
 * `fetch` needs no receiver, so a plugin may hand it on as a plain function.
 */
export function createPublicDocuments(
  deps: PublicDocumentDeps
): PluginPublicDocuments {
  return Object.freeze({
    fetch: (url: string, options?: PublicDocumentOptions) =>
      fetchPublicDocument(deps, url, options),
  });
}

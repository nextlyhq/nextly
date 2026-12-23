/**
 * Fetching an app's client metadata document, through a fetcher the plugin is
 * handed rather than one it makes.
 *
 * The address is the app's own choice, so the fetch is a request the site
 * makes to anywhere on the app's say-so. What keeps that from reaching the
 * site's own network is the fetcher, not this module, and the fetcher it is
 * handed must: refuse private, loopback, link-local and cloud metadata
 * addresses after resolving the name, connect to the address it checked,
 * follow no redirect, speak https only, send `Accept` as its only header, and
 * stop at the size and time it is given. This module asks for at most 5 KB
 * in 5 seconds, takes a 200 that says it is JSON alone as an answer, and
 * reads what came back with `client-document.ts`.
 *
 * {@link ClientDocumentFetcher} is the whole of what this plugin needs from
 * such a fetcher, so core's outbound helper can be handed in production and a
 * stand-in in a test. No plugin option can set it, so a site cannot point the
 * fetch at anything looser.
 *
 * @module oauth/document-fetch
 */
import {
  DOCUMENT_MAX_BYTES,
  documentLifetimeMs,
  readClientDocument,
  type ClientDocument,
  type DocumentRefusal,
} from "./client-document";

/** What the fetcher is asked for, beside the address. */
export interface DocumentRequest {
  /** The one header sent. */
  readonly accept: "application/json";
  /** The most of the body read, in bytes; more is refused as too large. */
  readonly maxBytes: number;
  /** How long the whole fetch may take, from resolving the name to the last byte. */
  readonly timeoutMs: number;
}

/**
 * What a fetch came to, as the fetcher reports it.
 *
 * - `answered`: the server replied, with its status. A fetcher may report a
 *   redirect here as its 3xx status; it is never followed either way.
 * - `refused`: the fetcher would not send it, or the answer was a redirect,
 *   which it did not follow. `reason` says which: `redirect`, or `url`,
 *   `scheme`, `port` or `address` for a request it would not send (the
 *   address resolved to a network the site may not reach, say).
 * - `too-large`: the body went past `maxBytes`.
 * - `timed-out`: `timeoutMs` passed first.
 * - `unreachable`: the name did not resolve, or no connection was made.
 */
export type DocumentAnswer =
  | {
      readonly outcome: "answered";
      readonly status: number;
      /** The response's `Content-Type`, or null without one. */
      readonly contentType: string | null;
      /** The response's `Cache-Control`, or null without one. */
      readonly cacheControl: string | null;
      readonly body: string;
    }
  | {
      readonly outcome: "refused";
      readonly reason: "url" | "scheme" | "port" | "address" | "redirect";
    }
  | { readonly outcome: "too-large" }
  | { readonly outcome: "timed-out" }
  | { readonly outcome: "unreachable" };

/** Fetches one client metadata document. */
export type ClientDocumentFetcher = (
  url: string,
  request: DocumentRequest
) => Promise<DocumentAnswer>;

/** What every document fetch asks for. */
export const DOCUMENT_REQUEST: DocumentRequest = Object.freeze({
  accept: "application/json",
  maxBytes: DOCUMENT_MAX_BYTES,
  timeoutMs: 5_000,
});

/**
 * Why a fetch gave no document.
 *
 * Temporary, where a good copy the site already holds may stand in for a
 * while: `timed-out`, `unreachable`, `server-error` (a 5xx).
 * Refused, where no copy may: `address` (the fetcher would not send it),
 * `redirect` (a 3xx, not followed, however the fetcher reported it),
 * `status` (anything else but a 200), `content-type` (a 200 that does not
 * say it is JSON), and every reason a document itself is refused for.
 */
export type DocumentFetchFailure =
  | {
      readonly temporary: true;
      readonly reason: "timed-out" | "unreachable" | "server-error";
    }
  | {
      readonly temporary: false;
      readonly reason:
        | "address"
        | "redirect"
        | "status"
        | "content-type"
        | DocumentRefusal;
    };

/** What fetching a document came to. */
export type DocumentFetchOutcome =
  | {
      readonly ok: true;
      readonly document: ClientDocument;
      /** How long to keep it without fetching again. */
      readonly lifetimeMs: number;
    }
  | { readonly ok: false; readonly failure: DocumentFetchFailure };

/** A fetch that gave no document, for `failure`. */
function failed(failure: DocumentFetchFailure): DocumentFetchOutcome {
  return { ok: false, failure };
}

/**
 * Fetch and read the document at `clientId`, a client ID `client-id.ts`
 * accepted as a document address.
 *
 * A fetcher that throws is taken as unreachable rather than let through, so
 * whatever went wrong in it leaves the client refused.
 */
export async function fetchClientDocument(
  fetcher: ClientDocumentFetcher,
  clientId: string
): Promise<DocumentFetchOutcome> {
  let answer: DocumentAnswer;
  try {
    answer = await fetcher(clientId, DOCUMENT_REQUEST);
  } catch {
    return failed({ temporary: true, reason: "unreachable" });
  }

  switch (answer.outcome) {
    case "refused":
      // A redirect is named as one, whichever way the fetcher reports it.
      return failed({
        temporary: false,
        reason: answer.reason === "redirect" ? "redirect" : "address",
      });
    case "too-large":
      return failed({ temporary: false, reason: "too-large" });
    case "timed-out":
    case "unreachable":
      return failed({ temporary: true, reason: answer.outcome });
    case "answered":
      break;
  }

  if (answer.status >= 300 && answer.status < 400) {
    return failed({ temporary: false, reason: "redirect" });
  }
  if (answer.status >= 500 && answer.status < 600) {
    return failed({ temporary: true, reason: "server-error" });
  }
  if (answer.status !== 200) {
    return failed({ temporary: false, reason: "status" });
  }
  if (!isJsonMediaType(answer.contentType)) {
    return failed({ temporary: false, reason: "content-type" });
  }

  const read = readClientDocument(answer.body, clientId);
  if (!read.ok) return failed({ temporary: false, reason: read.reason });
  return {
    ok: true,
    document: read.document,
    lifetimeMs: documentLifetimeMs(answer.cacheControl),
  };
}

/**
 * Whether `contentType` says the body is JSON: `application/json`, or a type
 * of the form `application/<name>+json`, the more specific types the draft
 * lets a client serve its document as. Parameters such as `charset` are
 * ignored; a missing header is not JSON.
 */
function isJsonMediaType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const essence = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return (
    essence === "application/json" ||
    /^application\/[a-z0-9!#$&^_.-]+\+json$/.test(essence)
  );
}

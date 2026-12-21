/**
 * The command line's calls to a site's sign-in routes, and the site's
 * address as the person gave it.
 *
 * One way to call the site, so no call can put a token in an error: a
 * failed call reports the step, the status and the site's own public
 * message, never a request or response body, and never a header.
 *
 * @module cli/commands/login-site
 */
import { signInSiteRedirected } from "../errors/areas/sign-in";

/** Where a site serves its API, under its own origin. */
const SITE_API_PATH = "/admin/api";

/**
 * The narrow view of `fetch` the command line uses. `redirect` is always
 * "manual": every call carries a sign-in's secret, and a followed redirect
 * would send it again to wherever the answer points.
 */
export type SiteFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    redirect: "manual";
    /** Ends the call, reading its answer included, after its time limit. */
    signal: AbortSignal;
  }
) => Promise<{
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

/** A site's answer: its status, and its JSON body when it had one. */
export interface SiteAnswer {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Whether the site refused a call because the sign-in it carried has ended:
 * revoked, past its end, or its account refused. The site answers that, and
 * only that, as 401 with its own AUTH_REQUIRED envelope; a bare 401 is a
 * proxy's, and says nothing about the sign-in.
 */
export function endedBySite(answer: SiteAnswer): boolean {
  if (answer.status !== 401) return false;
  const error = answer.body.error;
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "AUTH_REQUIRED"
  );
}

/**
 * How long one call to the site may take, its answer read included, before
 * it is given up as unreachable: a site that sends its headers and never
 * finishes its body would otherwise hold the command past every deadline.
 */
const SITE_CALL_TIMEOUT_MS = 30_000;

/** The longest message from a site the command line prints. */
const LONGEST_SITE_MESSAGE = 300;

/** The message a site's error carried, if it was one the site meant to show. */
export function siteMessage(answer: SiteAnswer): string | null {
  const error = answer.body.error;
  if (typeof error !== "object" || error === null) return null;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== "string") return null;
  const text = terminalText(message);
  return text === "" ? null : text.slice(0, LONGEST_SITE_MESSAGE);
}

/**
 * Text from the site, made safe to print in the terminal: every control
 * character (an escape sequence, a line break, a bell) becomes a space, so
 * nothing the site sends can rewrite what the person reads.
 */
export function terminalText(text: string): string {
  return withoutControls(text).trim();
}

/**
 * `text` with every control character a space, its spacing otherwise kept:
 * for a line whose indent is part of what it shows.
 */
export function withoutControls(text: string): string {
  let safe = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    safe += code < 0x20 || (code >= 0x7f && code < 0xa0) ? " " : character;
  }
  return safe;
}

/**
 * The origin a redirect's `Location` points to, resolved against the address
 * that answered it, or null when it names none. Only the origin: a path or
 * query a site put in it is never printed.
 */
function redirectOrigin(
  location: string | null | undefined,
  from: string
): string | null {
  if (!location) return null;
  try {
    const origin = new URL(location, from).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Call one of the site's routes: its answer, or null when the site could not
 * be reached, which the caller reports in its own words. A redirect is never
 * followed: it ends the command with SIGN_IN_SITE_REDIRECTED, naming where
 * it pointed, and the call's secret goes nowhere else.
 */
export async function callSite(
  fetcher: SiteFetch,
  site: string,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    bearer?: string;
    /** Headers of the call's own, such as the command door's protocol version. */
    headers?: Readonly<Record<string, string>>;
    /** The call's time limit, for a test; one shared limit otherwise. */
    timeoutMs?: number;
    /** Ends the call early, as its time limit would, such as when a person stops waiting. */
    signal?: AbortSignal;
  }
): Promise<SiteAnswer | null> {
  const headers: Record<string, string> = {
    ...options.headers,
    accept: "application/json",
  };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.bearer !== undefined) {
    headers.authorization = `Bearer ${options.bearer}`;
  }
  const url = `${site}${SITE_API_PATH}${path}`;
  const timeout = AbortSignal.timeout(
    options.timeoutMs ?? SITE_CALL_TIMEOUT_MS
  );
  const signal =
    options.signal === undefined
      ? timeout
      : AbortSignal.any([timeout, options.signal]);
  let status: number;
  let body: unknown;
  let location: string | null | undefined;
  try {
    const response = await fetcher(url, {
      method: options.method ?? "POST",
      headers,
      redirect: "manual",
      signal,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
    status = response.status;
    location = response.headers?.get("location");
    // A body that is not JSON is read as empty; one cut off by the time
    // limit is no answer at all.
    body =
      status >= 300 && status < 400
        ? {}
        : await response.json().catch((error: unknown) => {
            if (signal.aborted) throw error;
            return {};
          });
  } catch {
    return null;
  }
  if (status >= 300 && status < 400) {
    throw signInSiteRedirected(site, status, redirectOrigin(location, url));
  }
  return {
    status,
    body:
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {},
  };
}

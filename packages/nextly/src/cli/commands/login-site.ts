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
/** Where a site serves its API, under its own origin. */
export const SITE_API_PATH = "/admin/api";

/** The narrow view of `fetch` the command line uses. */
export type SiteFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string }
) => Promise<{ status: number; json(): Promise<unknown> }>;

/** A site's answer: its status, and its JSON body when it had one. */
export interface SiteAnswer {
  status: number;
  body: Record<string, unknown>;
}

/**
 * The site the person named, as its origin: `https` only, with no user name,
 * path, query or fragment kept. Null when it is not such an address.
 */
export function siteOrigin(given: string): string | null {
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return null;
  }
  return url.origin;
}

/** The message a site's error carried, if it was one the site meant to show. */
export function siteMessage(answer: SiteAnswer): string | null {
  const error = answer.body.error;
  if (typeof error !== "object" || error === null) return null;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : null;
}

/**
 * Call one of the site's routes: its answer, or null when the site could not
 * be reached, which the caller reports in its own words.
 */
export async function callSite(
  fetcher: SiteFetch,
  site: string,
  path: string,
  options: { method?: string; body?: unknown; bearer?: string }
): Promise<SiteAnswer | null> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.bearer !== undefined) {
    headers.authorization = `Bearer ${options.bearer}`;
  }
  let status: number;
  let body: unknown;
  try {
    const response = await fetcher(`${site}${SITE_API_PATH}${path}`, {
      method: options.method ?? "POST",
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
    status = response.status;
    body = await response.json().catch(() => ({}));
  } catch {
    return null;
  }
  return {
    status,
    body:
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {},
  };
}

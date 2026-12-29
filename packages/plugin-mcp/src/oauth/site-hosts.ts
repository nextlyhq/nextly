/**
 * The hostnames that are this site's own, on which no AI app's client ID
 * may be.
 *
 * Two sources, both already the site's statements about itself: the address
 * core resolves as the site's origin while a request is handled, and the
 * hostnames the MCP endpoint answers on (`allowedHosts`, or what it derives
 * from `NEXT_PUBLIC_APP_URL`, `NEXTLY_ALLOWED_ORIGINS` and the deployment's
 * addresses when none are named). Media kept on the site's own disk is served
 * from its origin, so it is covered by the first.
 *
 * @module oauth/site-hosts
 */

/**
 * The lower-case hostnames of `origin` (the site's origin, or null when none
 * is known) and of `allowedHosts`, each without a port or a trailing dot.
 */
export function siteHostsOf(
  origin: string | null,
  allowedHosts: readonly string[]
): ReadonlySet<string> {
  const hosts = new Set<string>();
  const add = (hostname: string): void => {
    const name = hostname.toLowerCase().replace(/\.$/, "");
    if (name !== "") hosts.add(name);
  };
  if (origin !== null) {
    try {
      add(new URL(origin).hostname);
    } catch {
      // An origin that is not a URL names no host; the allowed hosts still do.
    }
  }
  for (const host of allowedHosts) add(host);
  return hosts;
}

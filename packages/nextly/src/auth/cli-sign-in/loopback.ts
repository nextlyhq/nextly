/**
 * Where a browser sign-in may send the person's browser back to: the command
 * line's own listener on this machine, and nowhere else (RFC 8252 §7.3).
 *
 * Only the two loopback literals the command line binds, `127.0.0.1` and
 * `[::1]`, over `http`, on an unprivileged port it chose, with no user name,
 * query or fragment of its own. Never `localhost`: a name can be made to
 * resolve to another machine, and the code would travel there.
 *
 * Checked on the string as given, before the URL parser tidies it: the
 * parser reads `http://2130706433/` as `127.0.0.1`, and an address the
 * parser had to rewrite is not one the command line sent.
 *
 * @module auth/cli-sign-in/loopback
 */

/** The loopback hosts the command line listens on, as the URL parser spells them. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]"]);

/** The lowest port the command line listens on: above the privileged range. */
const LOWEST_PORT = 1024;

/** The redirect as a URL, or null when it does not lead back to this machine. */
export function loopbackRedirect(address: string): URL | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.href !== address) return null;
  if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (url.search !== "" || url.hash !== "") return null;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < LOWEST_PORT) return null;
  return url;
}

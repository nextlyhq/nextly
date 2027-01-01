/**
 * Where a login lands when the caller asked for nowhere in particular.
 *
 * The admin root rather than the login page, so a user who arrives at a
 * sign-in route directly still ends up somewhere useful.
 *
 * @module auth/redirect/sanitize-admin-path
 * @since 1.0.0
 */
export const DEFAULT_ADMIN_PATH = "/admin";

/**
 * Reduce a caller-supplied destination to a safe same-origin admin path.
 *
 * An endpoint that echoes an arbitrary destination back into a redirect is an
 * open redirect, and an open redirect on a login route is worth more to an
 * attacker than on any other: it lends the site's own domain to a phishing
 * page reached immediately after a real login prompt.
 *
 * Allowing only a path — never a URL — is what makes this decidable. A filter
 * that tries to recognise hostile absolute URLs has to keep pace with every
 * encoding a browser will accept (`//evil.com`, `/\evil.com`, `https:/\evil`,
 * percent-encoded separators, a `javascript:` scheme, a backslash Windows and
 * some parsers fold to a slash). Requiring a single leading `/` followed by a
 * character that cannot begin an authority rejects all of them by
 * construction, including the ones not yet invented.
 *
 * The result must also be inside the admin panel, which is the only place a
 * finished login belongs. `/adminx` is a different path than `/admin` and is
 * refused; `/admin` and `/admin/...` are kept.
 *
 * Anything rejected returns {@link DEFAULT_ADMIN_PATH} rather than raising: a
 * bad destination is a reason to ignore it, not a reason to fail a login the
 * user legitimately started.
 *
 * Nothing is decoded. Decoding before parsing changed what a valid
 * destination meant — `?search=a%26b` became two parameters, `%23` became a
 * fragment, a lone `%` was refused — and a second pass decoded again, so
 * sanitizing twice gave a different answer from sanitizing once. The URL
 * parser is the only thing that interprets the destination, here and in the
 * browser, so the result is judged exactly as it will be followed, and
 * sanitizing it again returns it unchanged.
 */
export function sanitizeAdminPath(next: string | null | undefined): string {
  const destination = sameOriginPath(next);
  if (destination === null) return DEFAULT_ADMIN_PATH;

  // Judged on the path alone so a query or fragment cannot smuggle the
  // decision. `/adminx` shares a prefix with `/admin` and is a different place
  // entirely.
  const { path } = destination;
  if (
    path !== DEFAULT_ADMIN_PATH &&
    !path.startsWith(`${DEFAULT_ADMIN_PATH}/`)
  ) {
    return DEFAULT_ADMIN_PATH;
  }
  return destination.address;
}

/**
 * Reduce a caller-supplied destination to a safe path on this site, the
 * admin or any other page, or `null` where it is not one.
 *
 * The same rule {@link sanitizeAdminPath} holds a destination to, without
 * requiring the admin panel: a path on this origin, never a URL, normalized as
 * the browser will follow it. Only the sign-in page's return address reads
 * it, so a page outside the admin (a staff-only page of the site) can send a
 * signed-out browser to sign in and back. Every other caller keeps the admin
 * rule.
 *
 * `null` rather than a default: a return address that isn't one is dropped,
 * and the sign-in lands where it would with none.
 */
export function sanitizeSitePath(
  next: string | null | undefined
): string | null {
  return sameOriginPath(next)?.address ?? null;
}

/**
 * `next` as a path on this origin, normalized, with its path apart from its
 * query and fragment; `null` where it is not one. What both rules above share.
 */
function sameOriginPath(
  next: string | null | undefined
): { path: string; address: string } | null {
  if (typeof next !== "string" || next.length === 0) return null;

  // A control character (NUL, CR, LF, tab, DEL) can truncate a Location header
  // or split it into a second one, and the URL parser strips tab, CR and LF
  // silently — so `/\t/evil` would parse as `//evil`. Judged on the raw input
  // for that reason. Nothing legitimate carries one.
  //
  // Compared by code point rather than matched by pattern: a literal control
  // character inside a regular expression is invisible in review and easily
  // lost to an editor or a copy, and the comparison says what it means.
  for (let i = 0; i < next.length; i++) {
    const code = next.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }

  // Must be a rooted path.
  if (!next.startsWith("/")) return null;

  // `//host` and `/\host` are both authority-relative: the browser reads them
  // as another origin, so neither is a path however much it looks like one.
  if (next.length > 1) {
    const second = next[1];
    if (second === "/" || second === "\\") return null;
  }

  // NORMALIZED before it is judged, by the parser the browser uses. It
  // resolves `.`, `..` and their percent-encoded spellings, and folds a
  // backslash to a slash, so `/admin/%2e%2e/public` and `/admin\..\public`
  // are judged as the `/public` they reach rather than by how they look.
  const base = "http://nextly.invalid";
  let parsed: URL;
  try {
    parsed = new URL(next, base);
  } catch {
    return null;
  }
  // Checked rather than assumed: the checks above are what make another
  // origin impossible, and this is what notices if one of them is wrong.
  if (parsed.origin !== base) return null;

  // Checked again after it is normalized: a path has one leading slash there
  // too, so what is returned is an address this function keeps as it is.
  if (parsed.pathname.startsWith("//")) return null;

  // The normalized form, not the input: returning the original would hand the
  // browser a string it still has to resolve, which is where the gap was.
  return {
    path: parsed.pathname,
    address: `${parsed.pathname}${parsed.search}${parsed.hash}`,
  };
}

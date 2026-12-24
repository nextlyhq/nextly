/**
 * A database connection string is a secret: its user name, password and
 * query parameters (a `password=` or `sslpassword=` among them) are written
 * to the project's ignored `.env` and printed nowhere. These helpers find
 * those parts, and `scrubbed`, the one function every place that prints
 * calls, masks them in any text the scaffold prints.
 */

const MASK = "***";
// A query value shorter than this is masked only as `key=value`: alone, it
// would match ordinary words in a message (`ssl=1` and "exit code 1"). The
// user name and password are masked at any length, being the credentials.
const SHORTEST_BARE_QUERY_VALUE = 3;

/**
 * The connection string's parts, read by hand rather than by `URL`, which
 * refuses a password holding an unencoded `#`, `/` or `?`: the credentials run
 * from `//` to the last `@` before the query, and the query from there on.
 * `ambiguous` when an `@` also follows the query's start, as in a password
 * holding both `@` and `?`: where the credentials end cannot then be told.
 */
function splitConnection(url: string) {
  const slashes = url.indexOf("//");
  const hasAuthority = slashes >= 0;
  const rest = hasAuthority ? url.slice(slashes + 2) : url;
  const parts = authorityParts(rest);
  return {
    scheme: hasAuthority ? url.slice(0, slashes) : "",
    rest,
    ...parts,
    // An `@` after the query's start, a `?` before the first `@` (a query
    // value holding `@` reads like a password holding `?` and `@`), or a host
    // that is no `host[:port]` (`alice:swordfish` with the `@` left out), may
    // hold credentials.
    ambiguous:
      parts.atAfterQuery ||
      parts.queryBeforeAt ||
      (hasAuthority && !PLAIN_HOST.test(parts.host)),
  };
}

/** What follows `//`: credentials, host, path and query, read by position. */
function authorityParts(rest: string) {
  const firstAt = rest.indexOf("@");
  const queryFrom = rest.indexOf("?", Math.max(firstAt, 0));
  const authorityEnd = queryFrom < 0 ? rest.length : queryFrom;
  const at = firstAt < 0 ? -1 : rest.lastIndexOf("@", authorityEnd);
  const hostAndPath = rest.slice(at + 1, authorityEnd);
  return {
    userinfo: at > 0 ? rest.slice(0, at) : "",
    host: hostAndPath.split("/")[0] ?? "",
    hostAndPath,
    query: queryFrom < 0 ? "" : rest.slice(queryFrom + 1),
    atAfterQuery: rest.lastIndexOf("@") > authorityEnd,
    queryBeforeAt: firstAt >= 0 && rest.slice(0, firstAt).includes("?"),
  };
}

/** `host`, `host:5432`, `[::1]:5432`, or nothing (`file:` and a socket path). */
const PLAIN_HOST = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._~%-]*)(?::\d*)?$/;

/** The parts of `url` that must never be printed, longest first. */
export function connectionSecrets(url: string | undefined): string[] {
  if (!url) return [];
  const { rest, userinfo, host, query, ambiguous } = splitConnection(url);
  // Where the credentials' end is ambiguous, every reading is secret,
  // a host that may be `user:password` with its `@` left out among them.
  const userinfos = ambiguous
    ? [userinfo, rest.slice(0, rest.lastIndexOf("@")), host]
    : [userinfo];
  // Read too as a query from the first `?`, whose values may hold an `@`.
  const firstQuery = rest.indexOf("?");
  const queries =
    ambiguous && firstQuery >= 0
      ? [query, rest.slice(firstQuery + 1)]
      : [query];
  const secrets = new Set<string>([
    url,
    ...userinfos.flatMap(credentialSecrets),
    ...queries.flatMap(querySecrets),
  ]);
  return [...secrets]
    .filter(secret => secret.length > 0)
    .sort((a, b) => b.length - a.length);
}

/**
 * `user:password` whole, and each half as written, decoded, and as `URL`
 * writes it back (`fake pass` as `fake%20pass`): node-postgres and mysql2
 * read the string with `URL`, so a URL they or the project's CLI print
 * carries that spelling.
 */
function credentialSecrets(userinfo: string): string[] {
  if (!userinfo) return [];
  const colon = userinfo.indexOf(":");
  const parts =
    colon < 0
      ? [userinfo]
      : [userinfo.slice(0, colon), userinfo.slice(colon + 1)];
  return [
    userinfo,
    ...parts.flatMap(part => {
      const decoded = safeDecode(part);
      return [part, decoded, urlSpelling(decoded)];
    }),
  ];
}

/**
 * Query keys whose value is a credential, masked wherever it stands at any
 * length, as the password is: `password` and `sslpassword` (libpq's, and
 * node-postgres copies every query key into its settings, so `?password=`
 * sets the password), mysql2's `password1` to `password3` and `passwordSha1`,
 * a TLS key's `passphrase`, the `pass` and `pwd` shorthands, and the
 * token-style keys hosts hand out (`authToken`, `access_token`, `secret`,
 * `api_key`). Every other value is masked too, as `key=value` and, once
 * long enough to stand alone, by itself.
 */
const SECRET_QUERY_KEY = /pass|pwd|secret|token|key$/i;

/** The query whole, each `key=value`, and each value long enough to stand alone. */
function querySecrets(query: string): string[] {
  if (!query) return [];
  return [
    query,
    ...query.split("&").flatMap(pair => {
      const equals = pair.indexOf("=");
      const key = safeDecode(equals < 0 ? pair : pair.slice(0, equals));
      const value = equals < 0 ? "" : pair.slice(equals + 1);
      const shortest = SECRET_QUERY_KEY.test(key)
        ? 1
        : SHORTEST_BARE_QUERY_VALUE;
      // As written, percent-decoded, form-decoded (`+` read as a space), and
      // as `URLSearchParams` writes it back, since a driver's query parser
      // may report the value in any of them.
      const formDecoded = formDecode(value);
      const bare = [
        value,
        safeDecode(value),
        formDecoded,
        formSpelling(formDecoded),
      ].filter(form => form.length >= shortest);
      return [pair, ...bare];
    }),
  ];
}

// A safe form held aside while fragments and other URLs are masked, written
// in private-use characters that no word boundary or fragment reaches.
const HELD = "\uE000";
const HELD_INDEX = "\uE001";
const HELD_FORM = /\uE000(\uE001+)\uE000/g;

/**
 * `text` with every secret part of `url` masked, and each whole `url` held
 * aside in `held` as its safe form, which keeps the scheme, host, port and
 * database so a message still says which server it is about. A fragment is
 * masked only where it stands as a word of its own, so a user named
 * `postgres` does not turn `postgresql` into `***ql`, nor a `sslmode=require`
 * value `required`.
 */
function maskConnection(text: string, url: string, held: string[]): string {
  held.push(safeConnection(url));
  let out = text.split(url).join(HELD + HELD_INDEX.repeat(held.length) + HELD);
  for (const secret of connectionSecrets(url)) {
    if (secret === url) continue;
    out = out.replace(standingAlone(secret), MASK);
  }
  return out;
}

/**
 * `postgresql://***@db.example.com:5432/app?***`: no user, password or query.
 * An ambiguous URL keeps its scheme only, since what reads as its host may be
 * the end of the password.
 */
export function safeConnection(url: string): string {
  const { scheme, userinfo, hostAndPath, query, ambiguous } =
    splitConnection(url);
  // Not even the scheme is known to be one when there is no `//`.
  if (!scheme) return MASK;
  if (ambiguous) return `${scheme}//${MASK}`;
  return `${scheme}//${userinfo ? `${MASK}@` : ""}${hostAndPath}${query ? `?${MASK}` : ""}`;
}

/** Where a URL starts in a message: its scheme and `//`. */
const URL_START = /[a-z][a-z0-9+.-]*:\/\//gi;

/**
 * `text` with every URL in it reduced to its safe form. For a URL the run
 * was not handed, such as a `DATABASE_URL` the project's own CLI read, or a
 * parse error quoting a misspelt `--database-urll=postgresql://user:pw@host/db`.
 */
function redactUrlsIn(text: string): string {
  let out = "";
  let from = 0;
  for (const match of text.matchAll(URL_START)) {
    if (match.index < from) continue;
    const end = urlEnd(text, match.index + match[0].length);
    out +=
      text.slice(from, match.index) +
      safeConnection(text.slice(match.index, end));
    from = end;
  }
  return out + text.slice(from);
}

/**
 * Where the URL whose authority starts at `authority` ends. A space or a
 * quote ends one, unless it may be part of a secret: when what precedes it
 * holds no `@`, `/` or `?`, it may be a login whose password holds the space
 * or quote, so the URL runs to the last `@` on its line; and a space after
 * its query has started may sit inside a query value, so it runs to the end
 * of the line (a quote there is the message's own, closing the URL it
 * quotes). A line ends at a line break, a held safe form, and a URL that
 * starts a new word, after a space or a quote. A scheme inside this URL's
 * login or query, as in `?password=https://…`, is part of this URL's secret,
 * never the start of another URL shown in its own safe form.
 */
function urlEnd(text: string, authority: number): number {
  const rest = text.slice(authority);
  const next = rest.search(/[\r\n\uE000]|(?<=[\s'"`])[a-z][a-z0-9+.-]*:\/\//i);
  const lineEnd = next < 0 ? text.length : authority + next;
  const tokenEnd = (from: number) => {
    const space = text.slice(from, lineEnd).search(/[\s'"`]/);
    return space < 0 ? lineEnd : from + space;
  };
  let hostFrom = authority;
  if (!/[@/?]/.test(text.slice(authority, tokenEnd(authority)))) {
    const at = text.lastIndexOf("@", lineEnd - 1);
    if (at >= authority) hostFrom = at + 1;
  }
  const end = tokenEnd(hostFrom);
  const cutInQuery =
    text.slice(hostFrom, end).includes("?") && /\s/.test(text.charAt(end));
  return cutInQuery ? lineEnd : end;
}

function standingAlone(fragment: string): RegExp {
  const escaped = fragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, "g");
}

/** Whether `url` holds a user name, a password or query parameters. */
export function holdsCredentials(url: string): boolean {
  try {
    const parsed = new URL(url);
    return Boolean(parsed.username || parsed.password || parsed.search);
  } catch {
    // Unreadable as a URL, so it may hold anything: treat it as a secret.
    return true;
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // A malformed escape (`%ZZ`) beside valid ones: decode each run of valid
    // escapes on its own, so `secret%20word%ZZ` still reads `secret word%ZZ`.
    return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  }
}

/** `value` decoded as an `application/x-www-form-urlencoded` query value. */
function formDecode(value: string): string {
  return safeDecode(value.replace(/\+/g, " "));
}

/** `value` as `URLSearchParams` writes a query value, a space as `+`. */
function formSpelling(value: string): string {
  return new URLSearchParams([["", value]]).toString().slice(1);
}

/** `value` as `URL` writes a user name or password, a space as `%20`. */
function urlSpelling(value: string): string {
  try {
    const url = new URL("http://host");
    url.password = value;
    return url.password;
  } catch {
    return value;
  }
}

/**
 * The argument values that may be a connection string: any holding `://`
 * (whole, and after `=` in `--flag=value`), and the value given to any flag
 * spelt like `--database-url`, misspelt or not. Masked whole wherever a
 * message quotes them, since a fragment cut at a quote or a space would
 * otherwise slip through a URL pattern.
 */
function secretArguments(args: readonly string[]): string[] {
  const secrets: string[] = [];
  args.forEach((arg, index) => {
    const equals = arg.indexOf("=");
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    const value = equals < 0 ? arg : arg.slice(equals + 1);
    if (flag.startsWith("--database-url")) {
      if (equals >= 0) secrets.push(value);
      else if (args[index + 1] !== undefined) secrets.push(args[index + 1]);
    }
    if (arg.includes("://")) secrets.push(arg, value);
  });
  return secrets.filter(secret => secret.length > 0 && secret !== "-");
}

/**
 * `text` as the installer may print it: every connection string it knows of
 * (`connections`, such as the run's own, and any in the arguments, `args`)
 * masked to its safe form with each of its secret parts, then every other URL
 * reduced to its safe form. The one way any message, log line or error is
 * made safe to print, so no place that prints can mask less than another.
 * A connection string that is no URL is masked whole; nothing here throws.
 */
export function scrubbed(
  text: string,
  args: readonly string[],
  ...connections: (string | undefined)[]
): string {
  const held: string[] = [];
  let out = text;
  for (const url of [...connections, ...secretArguments(args)]) {
    if (url) out = maskConnection(out, url, held);
  }
  return redactUrlsIn(out).replace(
    HELD_FORM,
    (_, index: string) => held[index.length - 1] ?? MASK
  );
}

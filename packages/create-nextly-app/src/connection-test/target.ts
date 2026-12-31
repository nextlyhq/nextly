/**
 * What a connection string points at, in words that are safe to print: the
 * server's host and port and the database's name. Never the user name, the
 * password or the query, which `lib/connection-string.ts` keeps out of every
 * message.
 *
 * The server is read as the driver will read it, since it decides where a
 * missing database may be created: node-postgres lets a `host` (and `port`)
 * query parameter win over the URL's host, and mysql2 does not.
 */
import { safeConnection } from "../lib/connection-string";

import type { ServerDialect } from "./types";

export interface Target {
  /** `localhost:5432`, `a socket on this machine`, or a description when unnamed. */
  server: string;
  /** The database the string names, or undefined when it names none. */
  database: string | undefined;
  /** Whether the server is on this machine, where a missing database may be created. */
  onThisMachine: boolean;
}

/** The names a server on this machine is reached by, besides a socket. */
const LOCAL_HOSTS = new Set(["localhost", "host.docker.internal"]);

/**
 * Whether `host` is this machine: `localhost`, `host.docker.internal`, or a
 * loopback address (`127.0.0.0/8`, `::1`). Any other address is a live server,
 * where the installer creates nothing.
 */
export function isLocalHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (LOCAL_HOSTS.has(bare)) return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(bare)) return true;
  return bare === "::1" || bare === "0:0:0:0:0:0:0:1";
}

/** The default port a dialect's driver uses when the string names none. */
const DEFAULT_PORTS: Record<ServerDialect, string> = {
  postgresql: "5432",
  mysql: "3306",
};

/** A server the string does not name in a way that can be read safely. */
const UNNAMED: Target = {
  server: "the address in the connection string",
  database: undefined,
  onThisMachine: false,
};

/** The database's name, decoded as the dialect's driver decodes it. */
function databaseName(
  pathname: string,
  dialect: ServerDialect
): string | undefined {
  const raw = pathname.replace(/^\//, "");
  if (!raw) return undefined;
  try {
    return dialect === "postgresql" ? decodeURI(raw) : decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** A host as the driver reads it from the URL: percent-decoded, a socket path included. */
function decodedHost(hostname: string): string {
  try {
    return decodeURIComponent(hostname);
  } catch {
    return hostname;
  }
}

/**
 * Whether a `socketPath` query value names a socket, read as mysql2 reads
 * a query value: as JSON where it parses (so `false` and `0` name none), as
 * text otherwise.
 */
function mysqlSocketPath(value: string | null): boolean {
  if (!value) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" && parsed !== "";
  } catch {
    return true;
  }
}

/** The target for `host`, or a socket when the host is a path. */
function hostTarget(
  host: string,
  port: string,
  database: string | undefined
): Target {
  if (host.startsWith("/")) {
    return {
      server: "a socket on this machine",
      database,
      onThisMachine: true,
    };
  }
  return {
    server: `${host}:${port}`,
    database,
    onThisMachine: isLocalHost(host),
  };
}

/**
 * Reads `url`'s server and database. A string whose credentials cannot be
 * told from its host (a password holding an unencoded `/`, `?` or `#`) is
 * left unnamed and is never on this machine: what reads as its host may be
 * part of the password, and nothing is created for it.
 */
export function readTarget(url: string, dialect: ServerDialect): Target {
  const safe = safeConnection(url);
  if (safe.endsWith("//***")) return UNNAMED;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return UNNAMED;
  }
  // `URL`, as the drivers do, can read the user name as the host when the
  // password holds a `/` or `#`; the safe form reads the credentials by
  // position and leaves them out. A host the safe form does not show is
  // part of the credentials.
  if (!safe.toLowerCase().includes(parsed.hostname.toLowerCase())) {
    return UNNAMED;
  }
  const database = databaseName(parsed.pathname, dialect);
  const host = decodedHost(parsed.hostname);
  const port = parsed.port || DEFAULT_PORTS[dialect];

  if (dialect === "postgresql") {
    // node-postgres copies the query into its settings first, so the last
    // `host` and `port` there win over the URL's own.
    const queryHost = parsed.searchParams.getAll("host").at(-1);
    const queryPort = parsed.searchParams.getAll("port").at(-1);
    if (queryHost) return hostTarget(queryHost, queryPort || port, database);
    // No host at all: node-postgres asks PGHOST, then the default socket,
    // which this string does not say. Named, but nothing is created there.
    if (!host) {
      return {
        server: "the server your PostgreSQL settings name",
        database,
        onThisMachine: false,
      };
    }
    return hostTarget(host, queryPort || port, database);
  }

  // mysql2 opens a `socketPath` from the query instead of the host: a Unix
  // socket or a Windows pipe, either of them on this machine.
  if (mysqlSocketPath(parsed.searchParams.get("socketPath"))) {
    return {
      server: "a socket on this machine",
      database,
      onThisMachine: true,
    };
  }
  // mysql2 connects to localhost when the string names no host.
  return hostTarget(host || "localhost", port, database);
}

/**
 * `text` with its control characters (a newline, an escape sequence) shown
 * as `\xNN`, for a name a server or a string gives that is printed: a quoted
 * PostgreSQL identifier may hold any of them, and printed as they are they
 * could forge a line of output or drive the terminal.
 */
export function printable(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out +=
      code < 0x20 || (code >= 0x7f && code <= 0x9f)
        ? `\\x${code.toString(16).padStart(2, "0")}`
        : char;
  }
  return out;
}

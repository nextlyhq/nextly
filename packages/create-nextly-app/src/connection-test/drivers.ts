/**
 * The PostgreSQL and MySQL drivers the installer carries for the connection
 * test, the versions the adapters use. Loaded only when a test runs, so a
 * SQLite project, `--help` and every other run start without them.
 */
import type { QueryConfig } from "pg";

import type { Connect, OpenConnection } from "./types";

/** How long a connection or a query may take before the server counts as unreachable. */
const CONNECT_TIMEOUT_MS = 10_000;

/** How long closing may take before the connection is dropped instead. */
const CLOSE_TIMEOUT_MS = 2_000;

/**
 * mysql2 query options the test sets itself. `debug` would print every
 * packet, the login's among them; the others change the shape of the rows
 * the test reads by column name. mysql2 lets a URL's value win over a falsy
 * one passed beside it, so they are taken out of the URL.
 */
const MYSQL_KEYS_THE_TEST_SETS = [
  "debug",
  "trace",
  "rowsAsArray",
  "nestTables",
  "typeCast",
] as const;

/**
 * Runs `build` with `console.error` silenced. mysql2 prints each query key
 * it does not know (and a timezone it cannot read) straight to standard
 * error while it builds a connection from a URL, which would put a part of
 * the string on screen past the installer's redaction. The build is
 * synchronous, so only its own warnings are dropped; the keys it ignores
 * change nothing about the connection.
 */
function withoutDriverWarnings<T>(build: () => T): T {
  const original = console.error;
  console.error = () => {};
  try {
    return build();
  } finally {
    console.error = original;
  }
}

/** `work`, or a rejection with `code` once `ms` have passed. */
function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  code: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("deadline passed"), { code })),
      ms
    );
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** `url` without the mysql2 options the test sets itself. */
export function mysqlProbeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of MYSQL_KEYS_THE_TEST_SETS) parsed.searchParams.delete(key);
    return parsed.toString();
  } catch {
    // mysql2 refuses it the same way, which is the test's answer.
    return url;
  }
}

async function connectToPostgres(url: string): Promise<OpenConnection> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // An error after connecting (the server going away) must not be an
  // unhandled event that ends the process.
  client.on("error", () => {});
  // A `connectionTimeoutMillis` in the string replaces the one given here
  // (node-postgres merges the parsed URL over it), so connecting has a
  // deadline of its own.
  await withDeadline(client.connect(), CONNECT_TIMEOUT_MS, "ETIMEDOUT").catch(
    (error: unknown) => {
      client.end().catch(() => {});
      throw error;
    }
  );
  return {
    async rows(sql) {
      // Per query, where a `query_timeout` in the string cannot lift it:
      // a server that stops answering mid-test must not hold the run.
      // node-postgres reads it from a query's config; its type declarations
      // leave it out.
      const config: QueryConfig & { query_timeout: number } = {
        text: sql,
        query_timeout: CONNECT_TIMEOUT_MS,
      };
      const result = await client.query(config);
      return result.rows as Record<string, unknown>[];
    },
    async close() {
      await withDeadline(client.end(), CLOSE_TIMEOUT_MS, "ETIMEDOUT").catch(
        () => {}
      );
    },
  };
}

async function connectToMysql(url: string): Promise<OpenConnection> {
  const mysql = await import("mysql2/promise");
  const pending = withoutDriverWarnings(() =>
    mysql.createConnection({
      uri: mysqlProbeUrl(url),
      connectTimeout: CONNECT_TIMEOUT_MS,
    })
  );
  // mysql2's connect timeout stops at the server's first packet; a server
  // that then goes quiet during the login would hold the run, so the whole
  // handshake has a deadline, and a connection made after it is dropped.
  const connection = await withDeadline(
    pending,
    CONNECT_TIMEOUT_MS,
    "ETIMEDOUT"
  ).catch(error => {
    pending.then(late => late.destroy()).catch(() => {});
    throw error;
  });
  // As for PostgreSQL: a connection lost between queries must not be an
  // unhandled error event that ends the process.
  connection.on("error", () => {});
  return {
    async rows(sql) {
      const [rows] = await connection.query({
        sql,
        timeout: CONNECT_TIMEOUT_MS,
        rowsAsArray: false,
        nestTables: false,
      });
      return rows as Record<string, unknown>[];
    },
    async close() {
      // A query that timed out stays queued in mysql2, and a graceful end
      // waits behind it: past the deadline, the connection is dropped.
      await withDeadline(connection.end(), CLOSE_TIMEOUT_MS, "ETIMEDOUT").catch(
        () => connection.destroy()
      );
    },
  };
}

export const connectWithDriver: Connect = (dialect, url) =>
  dialect === "postgresql" ? connectToPostgres(url) : connectToMysql(url);

/**
 * The PostgreSQL and MySQL drivers the installer carries for the connection
 * test, the versions the adapters use. Loaded only when a test runs, so a
 * SQLite project, `--help` and every other run start without them.
 */
import type { QueryConfig } from "pg";

import type { Connect, OpenConnection } from "./types";

/** How long a connection or a query may take before the server counts as unreachable. */
const CONNECT_TIMEOUT_MS = 10_000;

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

export const connectWithDriver: Connect = async (dialect, url) => {
  if (dialect === "postgresql") {
    const { default: pg } = await import("pg");
    const client = new pg.Client({
      connectionString: url,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    // An error after connecting (the server going away) must not be an
    // unhandled event that ends the process.
    client.on("error", () => {});
    await client.connect();
    return {
      async rows(sql) {
        // Per query, where a `query_timeout` in the string cannot lift it:
        // a server that stops answering mid-test must not hold the run.
        // node-postgres reads `query_timeout` from a query's config; its
        // type declarations leave it out.
        const config: QueryConfig & { query_timeout: number } = {
          text: sql,
          query_timeout: CONNECT_TIMEOUT_MS,
        };
        const result = await client.query(config);
        return result.rows as Record<string, unknown>[];
      },
      async close() {
        await client.end().catch(() => {});
      },
    } satisfies OpenConnection;
  }

  const mysql = await import("mysql2/promise");
  const pending = withoutDriverWarnings(() =>
    mysql.createConnection({ uri: url, connectTimeout: CONNECT_TIMEOUT_MS })
  );
  const connection = await pending;
  // As for PostgreSQL: a connection lost between queries must not be an
  // unhandled error event that ends the process.
  connection.on("error", () => {});
  return {
    async rows(sql) {
      const [rows] = await connection.query({
        sql,
        timeout: CONNECT_TIMEOUT_MS,
      });
      return rows as Record<string, unknown>[];
    },
    async close() {
      await connection.end().catch(() => {});
    },
  } satisfies OpenConnection;
};

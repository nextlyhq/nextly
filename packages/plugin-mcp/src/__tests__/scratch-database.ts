/**
 * A database of a test's own that outlives a start, for the suites that start a
 * site twice or run a command against it: a file for SQLite, and for PostgreSQL
 * and MySQL a database made on the server `TEST_POSTGRES_URL` or
 * `TEST_MYSQL_URL` names, and dropped.
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import type { TestDialect } from "@nextlyhq/plugin-sdk/testing";
import { createAdapter } from "nextly/database";

/**
 * A database for one test on `dialect`: its URL, and how to give it back.
 * SQLite gets a file in the directory `scratch`.
 */
export async function scratchDatabase(
  dialect: TestDialect,
  scratch: string
): Promise<{ url: string; drop: () => Promise<void> }> {
  if (dialect === "sqlite") {
    return {
      url: `file:${join(scratch, "site.sqlite")}`,
      drop: async () => {},
    };
  }
  const serverUrl =
    dialect === "postgresql"
      ? process.env.TEST_POSTGRES_URL
      : process.env.TEST_MYSQL_URL;
  if (serverUrl === undefined) throw new Error(`${dialect} is not configured`);
  // Random, so two runs on one server can never name the same database.
  const name = `nextly_mcp_mig_${randomBytes(8).toString("hex")}`;
  const server = await createAdapter({ type: dialect, url: serverUrl });
  await server.executeQuery(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      try {
        await server.executeQuery(`DROP DATABASE IF EXISTS ${name}`);
      } finally {
        await server.disconnect();
      }
    },
  };
}

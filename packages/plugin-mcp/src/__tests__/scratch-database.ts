/**
 * A database of a test's own that outlives a start, for the suites that start a
 * site twice or run a command against it: a file for SQLite, and for PostgreSQL
 * and MySQL a database made on the server `TEST_POSTGRES_URL` or
 * `TEST_MYSQL_URL` names, and dropped. Also for a test that breaks a table, or
 * needs a pool of its own.
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import {
  createTestNextly,
  type CreateTestNextlyOptions,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { createAdapter } from "nextly/database";
import { vi } from "vitest";

/** A database that outlives a start, and where the start writes its files. */
export type KeptSite = Required<
  Pick<CreateTestNextlyOptions, "adapter" | "basePath">
>;

/**
 * The site on the database at `url`, for one start, which closes its adapter;
 * with at most `connections` at once where given. Stubs the environment.
 */
export async function siteAt(
  dialect: TestDialect,
  url: string,
  basePath: string,
  connections?: number
): Promise<KeptSite> {
  // A start on an adapter it is given reads the dialect from the environment,
  // which is kept from the first time it is read: a start on a database of its
  // own puts that back.
  await (await createTestNextly()).destroy();
  vi.stubEnv("DB_DIALECT", dialect);
  vi.stubEnv("DATABASE_URL", url);
  const adapter = await createAdapter({
    type: dialect,
    url,
    ...(connections === undefined ? {} : { pool: { max: connections } }),
  });
  return { adapter: adapter as KeptSite["adapter"], basePath };
}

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

/**
 * Processes that start together with a configured schema the database does not have yet all
 * connect.
 *
 * Each adapter looks the schema up and creates it when it is missing. `CREATE SCHEMA IF NOT
 * EXISTS` is not safe against itself on PostgreSQL: two sessions can both pass its check, and the
 * one that commits second fails with a unique violation on `pg_namespace_nspname_index` (or
 * `duplicate_schema`). Before the creation was serialized, that failure failed the connect, and
 * with it the boot. Each round drops the schema and connects several adapters at once, each with
 * a pool of its own as a separate process has, so one lucky interleaving cannot pass the case.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_POSTGRES_URL;

/** Per run, so two runs against one server never share it. */
const SCHEMA = `nx_schema_race_${String(process.pid)}`;
/** How many processes connect together: enough that, unprotected, most rounds collide. */
const PROCESSES = 8;
const ROUNDS = 5;

describe.skipIf(!TEST_DB_URL)(
  "connect with a missing schema, several at once",
  () => {
    const admin = new pg.Client({ connectionString: TEST_DB_URL });

    beforeAll(async () => {
      await admin.connect();
    });

    afterAll(async () => {
      await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA}`);
      await admin.end();
    });

    it("every adapter connects, and the schema is created once", async () => {
      await connectTogetherEachRound(TEST_DB_URL);
    }, 60_000);

    // A database or role whose default isolation is stricter than read
    // committed fixes a transaction's snapshot at its first statement, the
    // lock wait, so a lookup after the wait could not see the schema the
    // first process committed meanwhile. The creation pins its own level.
    it("every adapter connects when the session default is serializable", async () => {
      const url = withSessionOption(
        TEST_DB_URL,
        "default_transaction_isolation=serializable"
      );
      // The setting reaches the session, or this case would only repeat the
      // one above.
      const probe = new pg.Client({ connectionString: url });
      await probe.connect();
      try {
        const { rows } = await probe.query<{ level: string }>(
          "SELECT current_setting('default_transaction_isolation') AS level"
        );
        expect(rows[0]?.level).toBe("serializable");
      } finally {
        await probe.end();
      }
      await connectTogetherEachRound(url);
    }, 60_000);

    async function connectTogetherEachRound(url: string | undefined) {
      for (let round = 1; round <= ROUNDS; round++) {
        await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA}`);
        const adapters = Array.from(
          { length: PROCESSES },
          () => new PostgresAdapter({ url, schema: SCHEMA })
        );
        try {
          const results = await Promise.allSettled(
            adapters.map(adapter => adapter.connect())
          );
          const failures = results.flatMap(result =>
            result.status === "rejected" ? [String(result.reason)] : []
          );
          expect(failures, `round ${round}`).toEqual([]);
        } finally {
          await Promise.all(adapters.map(adapter => adapter.disconnect()));
        }
        const { rows } = await admin.query(
          "SELECT 1 FROM pg_namespace WHERE nspname = $1",
          [SCHEMA]
        );
        expect(rows).toHaveLength(1);
      }
    }
  }
);

/**
 * The URL with a server setting every session it opens starts with, as a
 * database's or role's own default would set it. node-postgres lets a URL's
 * `options` replace the adapter's own, and with them the configured schema's
 * `search_path`, which connect then finds missing; so the schema is named here
 * too, as the adapter names it.
 */
function withSessionOption(url: string | undefined, setting: string): string {
  const parsed = new URL(url ?? "");
  parsed.searchParams.set("options", `-c ${setting} -c search_path=${SCHEMA}`);
  return parsed.toString();
}

/**
 * Connecting through a transaction-mode PgBouncer that takes startup parameters as a strict pooler
 * does: one it does not track is refused (`statement_timeout`), and `search_path` is dropped
 * without a word (`pgbouncer-test` in docker-compose.test.yml).
 *
 * What separates an adapter that is safe there from the plausible broken ones:
 * - one that sends a statement timeout of its own choosing at connect is refused by the pooler,
 *   whatever the operator configured, so the default connect fails;
 * - one that trusts its startup `search_path` connects with the schema dropped and creates every
 *   table in `public`, where the check on `current_schema()` fails the connect instead;
 * - an explicit `statementTimeout` the pooler refuses must surface as an error that says what to
 *   do, not PgBouncer's bare "unsupported startup parameter".
 * And the documented fix, a setting the server applies itself, must work through the same pooler:
 * here on the database rather than the role, since the pooler's login is shared.
 *
 * Runs where `TEST_PGBOUNCER_URL` names such a pooler in front of the server `TEST_POSTGRES_URL`
 * names, and is skipped elsewhere. The suite makes a database of its own, reached both ways.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdapter } from "../index";

const DIRECT_URL = process.env.TEST_POSTGRES_URL;
const POOLER_URL = process.env.TEST_PGBOUNCER_URL;

/** Per run, so two runs against one server never share them. */
const DATABASE = `nx_pooler_${String(process.pid)}`;
const SCHEMA = "nx_pooled_cms";

/** `url` pointed at database `name`. */
function onDatabase(url: string, name: string): string {
  const pointed = new URL(url);
  pointed.pathname = `/${name}`;
  return pointed.toString();
}

describe.skipIf(!DIRECT_URL || !POOLER_URL)(
  "connect through a transaction-mode PgBouncer",
  () => {
    const admin = new pg.Client({ connectionString: DIRECT_URL });
    // Read in `beforeAll`, not here: Vitest runs a skipped suite's body while
    // it collects the file, and an absent URL does not parse.
    let pooledUrl = "";
    let direct: pg.Client;
    const opened: PostgresAdapter[] = [];

    /** An adapter on the suite's database through the pooler, ended after the suite. */
    function pooled(
      config: Omit<ConstructorParameters<typeof PostgresAdapter>[0], "url"> = {}
    ): PostgresAdapter {
      const adapter = new PostgresAdapter({
        url: pooledUrl,
        pool: { max: 2, connectionTimeoutMs: 10_000 },
        ...config,
      });
      opened.push(adapter);
      return adapter;
    }

    /** Where a table of this name is, read on a direct connection. */
    async function schemasHolding(table: string): Promise<string[]> {
      const { rows } = await direct.query<{ schema: string }>(
        "SELECT table_schema AS schema FROM information_schema.tables WHERE table_name = $1",
        [table]
      );
      return rows.map(row => row.schema);
    }

    /**
     * Closes the server connections the pooler holds to the suite's database. A setting the
     * database applies reaches a server connection when it opens, so the pooler's open ones keep
     * the old value until they close.
     */
    async function closePoolersServerConnections(): Promise<void> {
      await direct.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()"
      );
    }

    beforeAll(async () => {
      pooledUrl = onDatabase(POOLER_URL ?? "", DATABASE);
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${DATABASE}`);
      direct = new pg.Client({
        connectionString: onDatabase(DIRECT_URL ?? "", DATABASE),
      });
      await direct.connect();
    });

    afterAll(async () => {
      for (const adapter of opened.splice(0)) {
        await adapter.disconnect().catch(() => undefined);
      }
      await direct?.end().catch(() => undefined);
      // The pooler keeps its server connections to the database open after its clients have gone.
      await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
      await admin.end();
    });

    it("connects with the adapter's defaults, and reads, writes and commits", async () => {
      const adapter = pooled();

      await adapter.connect();

      await adapter.executeQuery("CREATE TABLE pooled_note (body text)");
      await adapter.transaction(async tx => {
        await tx.execute("INSERT INTO pooled_note (body) VALUES ($1)", [
          "kept",
        ]);
      });
      expect(
        await adapter.executeQuery<{ body: string }>(
          "SELECT body FROM pooled_note"
        )
      ).toEqual([{ body: "kept" }]);
    });

    it("refuses an explicit statementTimeout with an error naming it and both fixes", async () => {
      const adapter = pooled({ statementTimeout: 15_000 });

      const error: unknown = await adapter.connect().catch(e => e);

      expect(error).toMatchObject({
        kind: "connection",
        code: "08P01",
        detail: "unsupported startup parameter: statement_timeout",
      });
      const message = (error as Error).message;
      expect(message).toContain('"statement_timeout"');
      expect(message).toContain("ALTER ROLE <role> SET statement_timeout");
      expect(message).toContain("track_extra_parameters = statement_timeout");
      expect(adapter.isConnected()).toBe(false);
    });

    it("fails the connect when the pooler drops the configured schema's search_path", async () => {
      const adapter = pooled({ schema: SCHEMA });

      await expect(adapter.connect()).rejects.toThrow(
        `The connection's current schema is "public", not the configured schema "${SCHEMA}"`
      );
      expect(adapter.isConnected()).toBe(false);
    });

    it("connects with the schema and a statement timeout the database sets itself", async () => {
      await direct.query(
        `ALTER DATABASE ${DATABASE} SET search_path = ${SCHEMA}`
      );
      await direct.query(
        `ALTER DATABASE ${DATABASE} SET statement_timeout = '15s'`
      );
      await closePoolersServerConnections();
      const adapter = pooled({ schema: SCHEMA });

      await adapter.connect();

      await adapter.executeQuery("CREATE TABLE schema_note (body text)");
      expect(await schemasHolding("schema_note")).toEqual([SCHEMA]);
      expect(
        await adapter.executeQuery<{ timeout: string }>(
          "SELECT current_setting('statement_timeout') AS timeout"
        )
      ).toEqual([{ timeout: "15s" }]);
    });
  }
);

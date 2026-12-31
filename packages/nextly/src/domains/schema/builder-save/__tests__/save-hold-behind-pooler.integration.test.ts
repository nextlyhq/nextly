/**
 * A deleting save's hold on PostgreSQL behind a transaction-mode pooler (PgBouncer here; Supavisor's
 * transaction mode and Neon's pooled URL pool the same way): taken, asked about and let go on the
 * one server connection that holds it, however the pooler hands out its others.
 *
 * Such a pooler gives each statement run outside a transaction to whichever server connection is
 * free, and PgBouncer hands out the one it was given back last. So a statement another client sends
 * in a transaction of its own, just after the save took its hold, lands on the server connection
 * the hold was taken on, and the save's next statement goes to another.
 *
 * What separates a hold that holds there from the plausible broken one, a session advisory lock
 * taken, asked about and let go each in a statement of its own:
 * - the broken one, asked whether it is kept from another server connection, answers no, and the
 *   save stops though nothing took its hold;
 * - its unlock, sent from another server connection, lets nothing go, and the lock stays on the
 *   pooled connection it was taken on: an entry write after the save waits for it and is refused
 *   (`COLLECTION_BEING_CHANGED`);
 * - a whole Builder save that removes a field is refused as the first does.
 * And what separates it from a hold kept in a transaction that holds more than its lock: that
 * transaction keeping a snapshot (its isolation, or a statement's portal left open) holds back a
 * concurrent index build until the save ends.
 * Every case reads the locks on a direct connection, beside the pooler, where what it sees does not
 * depend on which server connection the pooler picks.
 *
 * Runs where `TEST_PGBOUNCER_URL` names a transaction-mode PgBouncer in front of the server
 * `TEST_POSTGRES_URL` names (`pgbouncer-test` in docker-compose.test.yml), and is skipped
 * elsewhere. Each case makes a database of its own, reached both ways.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import { readDialectUrl } from "../../../../database/__tests__/integration/helpers/test-db";
import { createAdapter } from "../../../../database/factory";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../../errors/nextly-error";
import { createTestNextly } from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import { _resetEnvCache } from "../../../../shared/lib/env";
import {
  type EntityRef,
  shareEntityOnPostgres,
} from "../../../dynamic-collections/services/entity-hold";
import {
  assertSaveHoldKept,
  isSaveHoldLost,
} from "../../pipeline/save-hold-check";
import { saveHoldScope } from "../save-hold";

const POOLER_URL = process.env.TEST_PGBOUNCER_URL;
const DIRECT_URL = readDialectUrl("postgresql");

const ENTITY: EntityRef = { kind: "collection", slug: "pooled_notes" };

/** The hold's two advisory keys (`advisoryKeysOf`), as `pg_locks` shows them. */
const HOLD_LOCK = `locktype = 'advisory' AND objsubid = 2 AND classid = hashtext('nextly:entity')::oid AND objid = hashtext('collection:${ENTITY.slug}')::oid`;

/** A connection made with node-postgres's own client, outside any adapter. */
interface RawClient {
  query<T>(text: string): Promise<T[]>;
  end(): Promise<void>;
}

async function rawClient(url: string): Promise<RawClient> {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: url });
  // A connection the pooler or the server ends is reported as an event: heard, so it does not end
  // the test run.
  client.on("error", () => undefined);
  await client.connect();
  return {
    query: async <T>(text: string) => (await client.query(text)).rows as T[],
    end: () => client.end().catch(() => undefined),
  };
}

/** `url` pointed at database `name`. */
function onDatabase(url: string, name: string): string {
  const pointed = new URL(url);
  pointed.pathname = `/${name}`;
  return pointed.toString();
}

describe.runIf(POOLER_URL !== undefined && POOLER_URL !== "" && DIRECT_URL)(
  "a deleting save's hold on PostgreSQL behind a transaction-mode pooler",
  () => {
    let database = "";
    let pooledUrl = "";
    let directUrl = "";
    let direct: RawClient | undefined;
    const opened: Array<{ end(): Promise<unknown> }> = [];
    let dropScratch: (() => Promise<void>) | undefined;

    /** A database of the case's own, reached directly and through the pooler. */
    async function scratch(): Promise<void> {
      const made = await createScratchDatabase(
        "postgresql",
        "nextly_hold_pooler"
      );
      dropScratch = made.drop;
      directUrl = made.url;
      database = new URL(made.url).pathname.slice(1);
      pooledUrl = onDatabase(String(POOLER_URL), database);
      direct = await rawClient(directUrl);
    }

    afterEach(async () => {
      for (const connection of opened.splice(0).reverse()) {
        await connection.end();
      }
      await direct?.end();
      direct = undefined;
      if (dropScratch !== undefined) {
        // The pooler keeps server connections to the case's database open after its clients have
        // gone, which a plain DROP DATABASE refuses: FORCE ends them first.
        const admin = await rawClient(String(DIRECT_URL));
        await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
        await admin.end();
        await dropScratch();
        dropScratch = undefined;
      }
    });

    /** The product's adapter on the case's database through the pooler, its pool `max` large. */
    async function pooledAdapter(max: number): Promise<DrizzleAdapter> {
      const adapter = await createAdapter({
        type: "postgresql",
        url: pooledUrl,
        pool: { max, connectionTimeoutMs: 10_000 },
      });
      opened.push({ end: () => adapter.disconnect() });
      return adapter;
    }

    /** The product's adapter on the case's database directly, as another app instance's writes. */
    async function directAdapter(): Promise<DrizzleAdapter> {
      const adapter = await createAdapter({
        type: "postgresql",
        url: directUrl,
      });
      opened.push({ end: () => adapter.disconnect() });
      return adapter;
    }

    /** A client of the pooler, as another request's. */
    async function pooledClient(): Promise<RawClient> {
      const client = await rawClient(pooledUrl);
      opened.push(client);
      return client;
    }

    /**
     * Another client's transaction through the pooler, open until `end`: it keeps whichever server
     * connection the pooler hands it, the one given back last.
     */
    async function transactionElsewhere(): Promise<{
      pid: number;
      end: () => Promise<void>;
    }> {
      const client = await pooledClient();
      await client.query("BEGIN");
      const [row] = await client.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid"
      );
      return {
        pid: Number(row?.pid),
        end: async () => {
          await client.query("COMMIT");
        },
      };
    }

    /** The server connections holding the hold's lock in the case's database, read directly. */
    async function holders(): Promise<number[]> {
      const rows = await (direct as RawClient).query<{ pid: number }>(
        `SELECT pid FROM pg_locks WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database()) AND granted AND ${HOLD_LOCK} ORDER BY pid`
      );
      return rows.map(row => Number(row.pid));
    }

    /**
     * An entry write's share of the collection, as an entry write takes it in its transaction
     * (`holdEntityForWrite`), made directly, so on another server connection than any of the
     * pooler's: "written", or what refused it once it had waited `waitMs`.
     */
    async function entryWrite(
      writer: DrizzleAdapter,
      waitMs = 1_000
    ): Promise<unknown> {
      return writer
        .transaction(tx =>
          shareEntityOnPostgres(
            query => tx.queryStatement(query),
            ENTITY,
            waitMs
          )
        )
        .then(
          () => "written",
          (error: unknown) => error
        );
    }

    /**
     * A save's hold scope, ended after the case however it ended: a scope left holding keeps its
     * adapter's connection checked out, and the adapter's end would wait for it.
     */
    function holdScope(): ReturnType<typeof saveHoldScope> {
      const scope = saveHoldScope({ warn: () => undefined });
      opened.push({ end: () => scope.end() });
      return scope;
    }

    // The case's own instrument: the pooler does move one client's statements between server
    // connections, the way every case below counts on, and reaches the server `TEST_POSTGRES_URL`
    // names (the case's database exists there alone).
    it("hands a client's next statement to another server connection while its last one is in another client's transaction", async () => {
      await scratch();
      const client = await pooledClient();
      const [first] = await client.query<{ pid: number; db: string }>(
        "SELECT pg_backend_pid() AS pid, current_database() AS db"
      );
      expect(first?.db).toBe(database);
      const elsewhere = await transactionElsewhere();
      const [next] = await client.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid"
      );
      await elsewhere.end();
      expect(elsewhere.pid).toBe(Number(first?.pid));
      expect(Number(next?.pid)).not.toBe(Number(first?.pid));
    });

    // A pool of one opens the hold's connection beside the pool (`sessionBesidePool`); a larger one
    // keeps one of its own (`sessionKeptOpen`). Both go through the pooler.
    describe.each([
      { pool: "a pool that can spare a connection", max: 10 },
      { pool: "a pool of one connection", max: 1 },
    ])("on $pool", ({ max }) => {
      it("keeps its hold, and says so, while other clients' transactions take the pooler's other server connections", async () => {
        await scratch();
        const adapter = await pooledAdapter(max);
        const scope = holdScope();
        await scope.take(adapter, ENTITY);
        const [holder] = await holders();
        const elsewhere = await transactionElsewhere();
        try {
          // What the save asks before each of its statements.
          const asked = await scope
            .during(() => assertSaveHoldKept())
            .then(
              () => "kept",
              (error: unknown) => error
            );
          expect(asked).toBe("kept");
          expect(await holders()).toEqual([holder]);
          expect(await entryWrite(await directAdapter())).toMatchObject({
            code: "COLLECTION_BEING_CHANGED",
          });
        } finally {
          await elsewhere.end();
          await scope.end();
        }
      });

      it("lets its hold go at its end, so an entry write after the save goes ahead at once", async () => {
        await scratch();
        const adapter = await pooledAdapter(max);
        const scope = holdScope();
        await scope.take(adapter, ENTITY);
        expect(await holders()).toHaveLength(1);
        // Another request's transaction holds a server connection while the save ends.
        const elsewhere = await transactionElsewhere();
        await scope.end();
        await elsewhere.end();

        expect(await entryWrite(await directAdapter())).toBe("written");
        expect(await holders()).toEqual([]);
        // And through the pooler, on each of its server connections in turn.
        expect(await entryWrite(adapter)).toBe("written");
        const again = await transactionElsewhere();
        expect(await entryWrite(adapter)).toBe("written");
        await again.end();
      });

      // The server ends the hold's connection mid-save, as `idle_in_transaction_session_timeout` or
      // an operator's `pg_terminate_backend` does: its lock goes with it, entry writes go ahead, so
      // the save must send nothing more.
      it("stops the save before its next statement once the connection holding it is ended, and leaves no lock", async () => {
        await scratch();
        const adapter = await pooledAdapter(max);
        const scope = holdScope();
        await scope.take(adapter, ENTITY);
        const [holder] = await holders();
        expect(holder).toBeDefined();

        const sent: string[] = [];
        const outcome = await scope
          .during(async () => {
            await assertSaveHoldKept();
            sent.push("first");
            await (direct as RawClient).query(
              `SELECT pg_terminate_backend(${String(holder)})`
            );
            for (let tries = 0; tries < 50; tries += 1) {
              if ((await holders()).length === 0) break;
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            await assertSaveHoldKept();
            sent.push("second");
          })
          .then(
            () => "ran on",
            (error: unknown) => error
          );

        expect(sent).toEqual(["first"]);
        expect(isSaveHoldLost(outcome)).toBe(true);
        expect(NextlyError.isCode(outcome, "COLLECTION_BEING_CHANGED")).toBe(
          true
        );
        expect(await holders()).toEqual([]);
        // Its end lets go of nothing more, refuses nothing, and leaves the pool serving.
        await scope.end();
        expect(await entryWrite(await directAdapter())).toBe("written");
        expect(
          await adapter.executeQuery<{ one: number }>("SELECT 1 AS one")
        ).toEqual([{ one: 1 }]);
      });
    });

    // While the save runs, the hold's connection holds nothing a site's other work could wait for:
    // no row or table lock, and no snapshot, even where the database's default isolation keeps
    // one for a whole transaction. A concurrent index build waits for every transaction that has
    // one, so it finishing while the hold stands shows there is none.
    it("holds nothing but its lock while the save runs, under a database whose transactions default to repeatable read", async () => {
      await scratch();
      const own = direct as RawClient;
      await own.query(
        `ALTER DATABASE "${database}" SET default_transaction_isolation = 'repeatable read'`
      );
      await own.query(`CREATE TABLE pooled_notes (id integer, note text)`);
      await own.query(`INSERT INTO pooled_notes VALUES (1, 'a'), (2, 'b')`);
      const adapter = await pooledAdapter(10);
      const scope = holdScope();
      await scope.take(adapter, ENTITY);
      try {
        // As the save asks before a statement, inside the hold's transaction.
        await scope.during(() => assertSaveHoldKept());
        const [holder] = await holders();
        expect(holder).toBeDefined();
        const [activity] = await own.query<{
          xid: string | null;
          xmin: string | null;
        }>(
          `SELECT backend_xid::text AS xid, backend_xmin::text AS xmin FROM pg_stat_activity WHERE pid = ${String(holder)}`
        );
        expect(activity).toEqual({ xid: null, xmin: null });
        const held = await own.query<{ lock: string }>(
          `SELECT l.locktype || ' ' || l.mode || COALESCE(' ' || c.relname, '') AS lock FROM pg_locks l LEFT JOIN pg_class c ON c.oid = l.relation WHERE l.pid = ${String(holder)} AND NOT (l.${HOLD_LOCK.replaceAll(" AND ", " AND l.")}) ORDER BY 1`
        );
        // Its own transaction's id, and the system view the save's ask reads.
        for (const { lock } of held) {
          expect([
            "virtualxid ExclusiveLock",
            "relation AccessShareLock pg_locks",
          ]).toContain(lock);
        }

        // The save's own change, through the pooler, and a concurrent index build beside it.
        await adapter.executeQuery(
          `ALTER TABLE pooled_notes ADD COLUMN memo text`
        );
        await own.query(`SET statement_timeout = 10000`);
        await own.query(
          `CREATE INDEX CONCURRENTLY pooled_notes_id ON pooled_notes (id)`
        );
        const [built] = await own.query<{ valid: boolean }>(
          `SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = 'pooled_notes_id'::regclass`
        );
        expect(built?.valid).toBe(true);
      } finally {
        await scope.end();
      }
    });

    // The whole of a Builder save that removes a field holding values, as the admin sends it, on
    // an app whose database URL is the pooler's: the save's own statements run on the pool's
    // connections, in transactions the pooler keeps on server connections of their own, while the
    // hold is asked about before each.
    it("applies a Builder save that removes a field, and an entry write after it goes ahead at once", async () => {
      await scratch();
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("DB_DIALECT", "postgresql");
      vi.stubEnv("DATABASE_URL", pooledUrl);
      _resetEnvCache();
      const app = await createTestNextly({
        adapter: await createAdapter({ type: "postgresql", url: pooledUrl }),
        db: {
          migrationsDir: "./database/history",
          uiSchemaFile: "./schema/builder.json",
        },
      });
      opened.push({
        end: async () => {
          await app.destroy();
          vi.unstubAllEnvs();
          _resetEnvCache();
        },
      });
      const slug = ENTITY.slug;
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name: slug,
          label: "Note",
          fields: [
            { name: "label", type: "text" },
            { name: "note", type: "text" },
          ],
        }
      );
      for (const note of ["a", "b"]) {
        await app.nextly.create({
          collection: slug,
          data: { label: "l", note },
        } as never);
      }
      const [registered] = await (direct as RawClient).query<{
        v: number | string | null;
      }>(
        `SELECT "schema_version" AS v FROM "dynamic_collections" WHERE "slug" = '${slug}'`
      );

      const saved = await dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: slug },
        {
          fields: [{ name: "label", type: "text" }],
          confirmed: true,
          schemaVersion: Number(registered?.v ?? 1),
          resolutions: { note: { action: "confirm_drop" } },
          confirmedDeletions: [{ field: "note", count: 2 }],
        }
      ).then(
        () => "applied",
        (error: unknown) => error
      );
      expect(saved).toBe("applied");
      expect(await holders()).toEqual([]);

      const written = await app.nextly
        .create({ collection: slug, data: { label: "after" } } as never)
        .then(
          () => "written",
          (error: unknown) => error
        );
      expect(written).toBe("written");
      const [count] = await (direct as RawClient).query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM "dc_${slug}"`
      );
      expect(Number(count?.n)).toBe(3);
    }, 60_000);
  }
);

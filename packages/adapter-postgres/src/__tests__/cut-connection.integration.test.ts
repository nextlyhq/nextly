// A PostgreSQL connection cut while a client is checked out fails, at most, the
// work using it, and never the process.
//
// node-postgres reports a cut socket twice: it fails the statement under way,
// and it emits `error` on the client. A client checked out of the pool has no
// listener of the pool's own, so an `error` nobody listens for is thrown from
// the socket's event handler and ends the process: a serverless instance lost
// to a reset connection.
//
// The cut is real: a TCP proxy between the adapter and the database resets
// the adapter's socket the moment it sends a statement carrying a marker, so
// the connection dies mid-statement, as a reset from the network does. Each
// kind of checkout is cut once, and each case finds the process still running,
// the failure on that work alone, and the next query answered on a pool of one
// connection, so no broken client went back into it.
//
// Self-skips when TEST_POSTGRES_URL is unset.
import net from "node:net";

import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createPostgresAdapter, type PostgresAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_POSTGRES_URL;

const canConnect = async (url: string): Promise<boolean> => {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
};

/** A proxy to the database that resets a connection when it sees a marker. */
interface CuttingProxy {
  /** The database URL, through the proxy. */
  url: string;
  /** Reset the next connection that sends a statement carrying `marker`. */
  cutOnStatement(marker: string): void;
  /** How many connections it has cut. */
  cuts(): number;
  close(): Promise<void>;
}

async function startCuttingProxy(target: string): Promise<CuttingProxy> {
  const upstreamUrl = new URL(target);
  const open = new Set<net.Socket>();
  let marker: string | undefined;
  let cut = 0;
  const proxy = net.createServer(client => {
    const upstream = net.connect(
      Number(upstreamUrl.port || "5432"),
      upstreamUrl.hostname
    );
    open.add(client);
    open.add(upstream);
    const close = () => {
      client.destroy();
      upstream.destroy();
      open.delete(client);
      open.delete(upstream);
    };
    client.on("data", (chunk: Buffer) => {
      if (marker !== undefined && chunk.includes(marker)) {
        marker = undefined;
        cut += 1;
        // A reset, as a network that drops the connection sends: the adapter
        // sees ECONNRESET with its statement under way.
        client.resetAndDestroy();
        upstream.destroy();
        return;
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk: Buffer) => client.write(chunk));
    client.on("error", close);
    upstream.on("error", close);
    client.on("close", close);
    upstream.on("close", close);
  });
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as net.AddressInfo;
  const through = new URL(target);
  through.hostname = "127.0.0.1";
  through.port = String(port);
  return {
    url: through.toString(),
    cutOnStatement: next => {
      marker = next;
    },
    cuts: () => cut,
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>(resolve => proxy.close(() => resolve()));
    },
  };
}

/** The error a promise rejected with, or undefined if it resolved. */
async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (error: unknown) => error
  );
}

// Without a reachable PostgreSQL (TEST_POSTGRES_URL unset or down), every
// case below is reported skipped rather than failed.
const available = TEST_DB_URL ? await canConnect(TEST_DB_URL) : false;

describe.skipIf(!available)(
  "a PostgreSQL connection cut while it is checked out",
  () => {
    let proxy: CuttingProxy;
    const adapters: PostgresAdapter[] = [];
    /** Errors nobody handled while a case ran: a cut connection must add none. */
    const unhandled: unknown[] = [];
    const heard = (error: unknown) => unhandled.push(error);

    /** An adapter on the proxy, with ONE connection, so a broken one returned would be reused. */
    const adapterOnProxy = (): PostgresAdapter => {
      const adapter = createPostgresAdapter({
        url: proxy.url,
        pool: { max: 1 },
      });
      adapters.push(adapter);
      return adapter;
    };

    /** The case's own checks: the cut happened, the process heard nothing, the next query is answered. */
    const expectOneCutAndTheNextQueryAnswered = async (
      adapter: PostgresAdapter
    ) => {
      expect(proxy.cuts()).toBe(1);
      // Time for the driver to report the cut on every channel it uses.
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(unhandled).toEqual([]);
      await expect(adapter.executeQuery("SELECT 1 AS one")).resolves.toEqual([
        { one: 1 },
      ]);
    };

    beforeAll(async () => {
      proxy = await startCuttingProxy(TEST_DB_URL!);
      process.on("uncaughtException", heard);
    });

    // Each case gets a fresh proxy, so a cut it armed and never used cannot reach the next case.
    afterEach(async () => {
      unhandled.length = 0;
      for (const adapter of adapters.splice(0)) {
        await adapter.disconnect().catch(() => undefined);
      }
      await proxy.close();
      proxy = await startCuttingProxy(TEST_DB_URL!);
    });

    afterAll(async () => {
      process.off("uncaughtException", heard);
      await proxy.close();
    });

    it("fails a query, as a connection error, and nothing else", async () => {
      const adapter = adapterOnProxy();
      await adapter.connect();
      proxy.cutOnStatement("cut-a-query");

      const failure = await failureOf(
        adapter.executeQuery("SELECT 'cut-a-query' AS marker")
      );

      expect(failure).toMatchObject({ kind: "connection" });
      await expectOneCutAndTheNextQueryAnswered(adapter);
    });

    it("fails a session's statement, and nothing else", async () => {
      const adapter = adapterOnProxy();
      await adapter.connect();
      proxy.cutOnStatement("cut-a-session");

      const failure = await failureOf(
        adapter.withSession(session =>
          session.execute("SELECT 'cut-a-session' AS marker")
        )
      );

      expect(failure).toMatchObject({ kind: "connection" });
      await expectOneCutAndTheNextQueryAnswered(adapter);
    });

    it("fails a transaction, and nothing else", async () => {
      const adapter = adapterOnProxy();
      await adapter.connect();
      proxy.cutOnStatement("cut-a-transaction");

      const failure = await failureOf(
        adapter.transaction(tx =>
          tx.execute("SELECT 'cut-a-transaction' AS marker")
        )
      );

      expect(failure).toBeDefined();
      await expectOneCutAndTheNextQueryAnswered(adapter);
    });

    it("fails a Drizzle checkout's transaction, and nothing else", async () => {
      const adapter = adapterOnProxy();
      await adapter.connect();
      proxy.cutOnStatement("cut-a-drizzle-checkout");
      const db = adapter.getDrizzle<{
        transaction: <T>(
          work: (tx: {
            execute: (query: unknown) => Promise<unknown>;
          }) => Promise<T>
        ) => Promise<T>;
      }>();

      const failure = await failureOf(
        db.transaction(tx =>
          tx.execute(sql`SELECT 'cut-a-drizzle-checkout' AS marker`)
        )
      );

      expect(failure).toBeDefined();
      await expectOneCutAndTheNextQueryAnswered(adapter);
    });

    it("answers the connection check as unknown, and nothing else", async () => {
      const adapter = adapterOnProxy();
      await adapter.connect();
      // The connection check's own statement reads `pg_stat_ssl`.
      proxy.cutOnStatement("pg_stat_ssl");

      const inspection = await adapter.inspectConnection();

      expect(inspection.encryption).toBe("unknown");
      await expectOneCutAndTheNextQueryAnswered(adapter);
    });

    it("connects through a cut during its own first check, by trying again", async () => {
      const adapter = adapterOnProxy();
      // The first statement a connect sends is its smoke test, `SELECT 1`.
      proxy.cutOnStatement("SELECT 1");

      await adapter.connect();

      await expectOneCutAndTheNextQueryAnswered(adapter);
    }, 30_000);
  }
);

/**
 * The shared row lock each MySQL-compatible server is sent, read where the statement leaves for the
 * server: on the driver's connection, below the adapter, its handles and Drizzle.
 *
 * Every way a caller can ask for one is asked here: the adapter's `forShare`, Drizzle's
 * `.for("share")` on the pool and in a transaction, and a statement written as text, in a
 * transaction and in a session of its own. What separates a correct adapter from a plausible broken
 * one: one that puts right only its own `select` leaves the others a syntax error on MariaDB; one
 * that asks MariaDB for `FOR UPDATE` makes readers wait that the shared lock lets through; and one
 * that rewrites any text it finds changes a value or another lock.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";
import { mysqlTable, varchar } from "drizzle-orm/mysql-core";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMySqlAdapter } from "../index";
import { viewsInServersWords, withSharedLock } from "../for-share";

const posts = mysqlTable("posts", { id: varchar("id", { length: 36 }) });

/** What the stand-in server is, and every statement that reached it. */
const server = vi.hoisted(() => ({
  version: "8.0.40",
  sent: [] as string[],
  /** Called as the version is asked for, before it is known. */
  beforeVersion: undefined as undefined | (() => void),
  /** The driver's own pool, as it was made. */
  pool: undefined as undefined | { pool: object },
}));

// The rule as it is, and whether it was put before the driver at all.
vi.mock("../for-share", async original => {
  const real = await original<typeof import("../for-share")>();
  return { ...real, viewsInServersWords: vi.fn(real.viewsInServersWords) };
});

vi.mock("mysql2/promise", () => {
  /** A callback connection: what mysql2 sends its statements on. */
  class Connection {
    config = {};
    destroy = () => undefined;
    query(statement: string | { sql: string }, ...rest: unknown[]) {
      const text = typeof statement === "string" ? statement : statement.sql;
      server.sent.push(text);
      if (/version\(\)/i.test(text)) server.beforeVersion?.();
      const rows = /version\(\)/i.test(text)
        ? [{ version: server.version }]
        : [];
      const done = rest.find(each => typeof each === "function") as
        | ((error: unknown, rows: unknown[], fields: unknown[]) => void)
        | undefined;
      done?.(null, rows, []);
    }
    execute(statement: string, ...rest: unknown[]) {
      this.query(statement, ...rest);
    }
    /** The promise wrapper of this connection, as mysql2 gives it. */
    promise() {
      return {
        connection: this,
        config: this.config,
        release: () => undefined,
        destroy: () => undefined,
        query: (...args: unknown[]) =>
          new Promise(resolve =>
            this.query(
              ...(args as [string]),
              (_error: unknown, rows: unknown[], fields: unknown[]) =>
                resolve([rows, fields])
            )
          ),
      };
    }
  }
  const createPool = () => {
    const listeners: ((connection: Connection) => void)[] = [];
    let connection: Connection | undefined;
    /** The pool's one connection, announced when it opens, before anyone is handed it. */
    const opened = () => {
      if (connection === undefined) {
        connection = new Connection();
        for (const listen of listeners) listen(connection);
      }
      return connection;
    };
    const pool = {
      config: {},
      getConnection: async () => opened().promise(),
      query: (...args: unknown[]) =>
        opened()
          .promise()
          .query(...args),
      end: async () => undefined,
      pool: {
        config: {},
        _allConnections: { length: 0 },
        _freeConnections: { length: 0 },
        _connectionQueue: { length: 0 },
        getConnection: () => undefined,
        once: () => undefined,
        removeListener: () => undefined,
        on: (event: string, listen: (connection: Connection) => void) => {
          if (event === "connection") listeners.push(listen);
        },
        query: (statement: string, ...rest: unknown[]) =>
          opened().query(statement, ...rest),
        // Around what it is called on, as mysql2's is.
        promise(this: { query: (...args: unknown[]) => void }) {
          return {
            config: {},
            query: (...args: unknown[]) =>
              new Promise(resolve =>
                this.query(
                  ...args,
                  (_error: unknown, rows: unknown[], fields: unknown[]) =>
                    resolve([rows, fields])
                )
              ),
          };
        },
      },
    };
    server.pool = pool;
    return pool;
  };
  const createConnection = async () => new Connection().promise();
  return {
    default: { createPool, createConnection },
    createPool,
    createConnection,
  };
});

beforeEach(() => {
  server.version = "8.0.40";
  server.sent.length = 0;
  server.beforeVersion = undefined;
  vi.mocked(viewsInServersWords).mockClear();
});

async function connected(version: string) {
  server.version = version;
  const adapter = createMySqlAdapter({ url: "mysql://localhost:3306/test" });
  await adapter.connect();
  adapter.setTableResolver({ getTable: () => posts } as never);
  server.sent.length = 0;
  return adapter;
}

type Adapter = Awaited<ReturnType<typeof connected>>;
const inTransaction =
  (work: (tx: TransactionContext) => Promise<unknown>) => (adapter: Adapter) =>
    adapter.transaction(work);
const TEXT = "SELECT `id` FROM `posts` WHERE `id` = ? FOR SHARE";

/** Each way a caller asks for a shared lock. */
const WAYS: Record<string, (adapter: Adapter) => Promise<unknown>> = {
  "the adapter's `forShare`": inTransaction(tx =>
    tx.select("posts", { forShare: true, limit: 1 })
  ),
  "Drizzle's builder in a transaction": inTransaction(tx =>
    tx.getDrizzle<MySql2Database>().select().from(posts).for("share")
  ),
  "Drizzle's builder on the pool": async adapter =>
    adapter.getDrizzle<MySql2Database>().select().from(posts).for("share"),
  "a Drizzle statement written as text": inTransaction(tx =>
    tx.queryStatement(sql`SELECT ${posts.id} FROM ${posts} FOR SHARE
    `)
  ),
  "a statement sent as text": inTransaction(tx => tx.execute(TEXT, ["1"])),
  "a session of its own": adapter =>
    adapter.withSession(session => session.execute(TEXT, ["1"])),
};

/** The words the one read among the statements sent ends in, after its table and its conditions. */
function lockSent(): string {
  const reads = server.sent.filter(each => /from `posts`/i.test(each));
  expect(reads).toHaveLength(1);
  return (
    /\b(for share|for update|lock in share mode)\s*$/i
      .exec(reads[0]!)?.[1]
      ?.toUpperCase() ?? "none"
  );
}

describe.each([
  ["MySQL 8", "8.0.40", "FOR SHARE"],
  ["Aurora MySQL", "8.0.mysql_aurora.3.08.0", "FOR SHARE"],
  ["Vitess", "8.0.32-PlanetScale-Vitess-v18.0.0", "FOR SHARE"],
  ["MariaDB", "11.4.13-MariaDB-ubu2404", "LOCK IN SHARE MODE"],
  ["TiDB", "8.0.11-TiDB-v8.5.1", "FOR UPDATE"],
])("a shared lock asked of %s", (_server, version, clause) => {
  it.each(Object.entries(WAYS))(
    `is ${clause} through %s`,
    async (_way, ask) => {
      const adapter = await connected(version);
      await ask(adapter);
      expect(lockSent()).toBe(clause);
    }
  );

  it("leaves an exclusive lock, and a read with none, as they were asked", async () => {
    const adapter = await connected(version);
    await adapter.transaction(tx => tx.select("posts", { forUpdate: true }));
    expect(lockSent()).toBe("FOR UPDATE");
    server.sent.length = 0;
    await adapter.transaction(tx => tx.select("posts", {}));
    expect(lockSent()).toBe("none");
  });
});

/** The pool everything the adapter sends goes to, its Drizzle handle's statements among it. */
const poolOf = (adapter: Adapter) =>
  (adapter as unknown as { pool: { pool: object } }).pool;

describe.each([
  ["MySQL 8", "8.0.40"],
  ["Aurora MySQL", "8.0.mysql_aurora.3.08.0"],
  ["Vitess", "8.0.32-PlanetScale-Vitess-v18.0.0"],
])("%s, which takes `FOR SHARE`", (_server, version) => {
  it("is sent everything by the driver's own pool and connections", async () => {
    const adapter = await connected(version);
    for (const ask of Object.values(WAYS)) await ask(adapter);
    expect(poolOf(adapter)).toBe(server.pool);
    expect(poolOf(adapter).pool).toBe(server.pool?.pool);
    expect(viewsInServersWords).not.toHaveBeenCalled();
  });
});

describe("a Drizzle handle asked for while the version is being read", () => {
  const during = async (version: string) => {
    server.version = version;
    const adapter = createMySqlAdapter({ url: "mysql://localhost:3306/test" });
    let handle: MySql2Database | undefined;
    server.beforeVersion = () => {
      handle ??= adapter.getDrizzle<MySql2Database>();
    };
    await adapter.connect();
    server.sent.length = 0;
    return { adapter, handle };
  };

  it("is not handed out again on MariaDB, which it would ask for a lock it rejects", async () => {
    const { adapter, handle } = await during("11.4.13-MariaDB-ubu2404");
    const after = adapter.getDrizzle<MySql2Database>();
    expect(after).not.toBe(handle);
    await after.select().from(posts).for("share");
    expect(lockSent()).toBe("LOCK IN SHARE MODE");
  });

  it("is the one handed out on MySQL", async () => {
    const { adapter, handle } = await during("8.0.40");
    expect(adapter.getDrizzle<MySql2Database>()).toBe(handle);
  });
});

describe("a statement handed as an object", () => {
  /** What the connection was handed, asked of MariaDB. */
  function handed(statement: { sql: string }): { sql: string } {
    const got: { sql: string }[] = [];
    const connection = { query: (each: { sql: string }) => got.push(each) };
    viewsInServersWords("LOCK IN SHARE MODE")(connection).query(statement);
    return got[0]!;
  }

  it("is changed in place where the pool made it, which goes on listening to it", () => {
    class Command {
      sql = "SELECT 1 FOR SHARE";
    }
    const command = new Command();
    expect(handed(command)).toBe(command);
    expect(command.sql).toBe("SELECT 1 LOCK IN SHARE MODE");
  });

  it("is copied where a caller made it, and left alone with no such lock", () => {
    const options = { sql: "SELECT 1 FOR SHARE", timeout: 5 };
    expect(handed(options)).toEqual({
      sql: "SELECT 1 LOCK IN SHARE MODE",
      timeout: 5,
    });
    expect(options.sql).toBe("SELECT 1 FOR SHARE");
    const plain = { sql: "SELECT 1" };
    expect(handed(plain)).toBe(plain);
  });
});

describe("a view of the driver's pool", () => {
  const viewOf = viewsInServersWords("LOCK IN SHARE MODE");

  /** A connection as mysql2's is: its methods on its class, and its pool told of it by itself. */
  class Connection {
    static sent: string[] = [];
    released: unknown[] = [];
    query(text: string) {
      Connection.sent.push(text);
    }
    release() {
      this.released.push(this);
    }
  }

  it("gives a connection back as the one the pool knows", async () => {
    const connection = new Connection();
    const pool = { getConnection: () => Promise.resolve(connection) };
    const given = await viewOf(pool).getConnection();
    given.release();
    expect(connection.released[0]).toBe(connection);
  });

  it("gives its callback a connection that asks in the server's words too", () => {
    const pool = {
      getConnection: (done: (error: unknown, given: Connection) => void) =>
        done(null, new Connection()),
    };
    viewOf(pool).getConnection((_error, given) =>
      given.query("SELECT 1 FOR SHARE")
    );
    expect(Connection.sent.at(-1)).toBe("SELECT 1 LOCK IN SHARE MODE");
  });

  it("calls the driver's own method as it is at the time, with what the server is sent", () => {
    const view = viewOf(new Connection());
    const original = Connection.prototype.query;
    const seen: string[] = [];
    Connection.prototype.query = text => void seen.push(text);
    try {
      view.query("SELECT 1 FOR SHARE");
    } finally {
      Connection.prototype.query = original;
    }
    expect(seen).toEqual(["SELECT 1 LOCK IN SHARE MODE"]);
    expect(Object.hasOwn(view, "query")).toBe(false);
  });

  it("is one for each client", () => {
    const pool = { pool: {} };
    expect(viewOf(pool)).toBe(viewOf(pool));
    expect(viewOf(pool).pool).toBe(viewOf(pool).pool);
  });
});

describe("the text of a statement", () => {
  it.each([
    ["a value that ends in the words", "SELECT 'take it for share'"],
    ["a name that does", "SELECT 1 AS `for share`"],
    ["the words inside it", "SELECT 'for share' FROM `posts` WHERE `id` = ?"],
    ["a lock that skips what is held", "SELECT 1 FOR SHARE SKIP LOCKED"],
    ["a lock that doesn't wait", "SELECT 1 FOR SHARE NOWAIT"],
    ["a lock inside brackets", "SELECT * FROM (SELECT 1 FOR SHARE) AS x"],
    ["a word that only ends like it", "SELECT 1 FROM before share"],
  ])("is left as it is with %s", (_case, text) => {
    expect(withSharedLock(text, "LOCK IN SHARE MODE")).toBe(text);
  });

  it("keeps what follows the lock", () => {
    expect(withSharedLock("SELECT 1 for  share ;\n", "FOR UPDATE")).toBe(
      "SELECT 1 FOR UPDATE ;\n"
    );
  });
});

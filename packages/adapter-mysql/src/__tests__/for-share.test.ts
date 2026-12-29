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
  /** How many of the driver's pools were ended, which send nothing any more. */
  ended: 0,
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
    let ended = false;
    /** The pool's one connection, announced when it opens, before anyone is handed it. */
    const opened = () => {
      if (ended) throw new Error("Pool is closed.");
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
      end: async () => {
        ended = true;
        server.ended += 1;
      },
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
  server.ended = 0;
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

/**
 * An adapter that is connecting to a server of this `version`, and the Drizzle handle it gave as the
 * version was read, with a read begun on it there and then.
 */
function connecting(version: string) {
  server.version = version;
  const adapter = createMySqlAdapter({ url: "mysql://localhost:3306/test" });
  const early: { handle?: MySql2Database; read?: Promise<unknown> } = {};
  server.beforeVersion = () => {
    server.beforeVersion = undefined;
    early.handle = adapter.getDrizzle<MySql2Database>();
    early.read = early.handle.select().from(posts).execute();
  };
  return { adapter, early };
}

const readShared = (handle: MySql2Database) =>
  handle.select().from(posts).for("share");

describe.each([
  ["MySQL 8", "8.0.40"],
  ["Aurora MySQL", "8.0.mysql_aurora.3.08.0"],
  ["Vitess", "8.0.32-PlanetScale-Vitess-v18.0.0"],
])(
  "a Drizzle handle taken while the adapter connects to %s",
  (_server, version) => {
    it("is given at once, works from then on, and is the one handed out afterwards", async () => {
      const { adapter, early } = connecting(version);
      await adapter.connect();
      await expect(early.read).resolves.toEqual([]);
      server.sent.length = 0;
      await readShared(early.handle!);
      expect(lockSent()).toBe("FOR SHARE");
      expect(adapter.getDrizzle<MySql2Database>()).toBe(early.handle);
    });
  }
);

describe.each([
  ["MariaDB", "11.4.13-MariaDB-ubu2404", "LOCK IN SHARE MODE"],
  ["TiDB", "8.0.11-TiDB-v8.5.1", "FOR UPDATE"],
])(
  "a Drizzle handle taken while the adapter connects to %s",
  (_server, version, clause) => {
    it("is not handed out again, and the next asks in the server's words", async () => {
      const { adapter, early } = connecting(version);
      await adapter.connect();
      await expect(early.read).resolves.toEqual([]);
      server.sent.length = 0;
      const next = adapter.getDrizzle<MySql2Database>();
      expect(next).not.toBe(early.handle);
      await readShared(next);
      expect(lockSent()).toBe(clause);
    });
  }
);

describe.each([
  ["MySQL 8", "8.0.40", "FOR SHARE"],
  ["MariaDB", "11.4.13-MariaDB-ubu2404", "LOCK IN SHARE MODE"],
])("a connect to %s that does not come through", (_server, version, clause) => {
  it("leaves no handle on its closed pool to the connect made after it", async () => {
    const { adapter, early } = connecting("no version at all");
    await expect(adapter.connect()).rejects.toThrow();
    expect(early.handle).toBeDefined();
    expect(server.ended).toBe(1);
    server.version = version;
    await adapter.connect();
    server.sent.length = 0;
    await readShared(adapter.getDrizzle<MySql2Database>());
    expect(lockSent()).toBe(clause);
  });

  it("has its pool closed by a disconnect made meanwhile", async () => {
    server.version = version;
    const adapter = createMySqlAdapter({ url: "mysql://localhost:3306/test" });
    let closed: Promise<void> | undefined;
    server.beforeVersion = () => {
      server.beforeVersion = undefined;
      closed = adapter.disconnect();
    };
    await adapter.connect().catch(() => undefined);
    await closed;
    expect(server.ended).toBe(1);
    expect(adapter.isConnected()).toBe(false);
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
    ["a user variable named `for`", "SELECT @for share"],
    ["a system variable's name", "SELECT @@for share"],
    ["a name with a dollar sign", "SELECT * FROM foo$for share"],
    ["a name past ASCII", "SELECT * FROM caf\u00e9for share"],
    ["a column named `for`", "SELECT t.for share"],
    ["a column named `for`, apart from its table", "SELECT t . for share"],
    ["a column on the line after its table", "SELECT t.\nfor share"],
    ["a comment between a table and its column", "SELECT t./* the */for share"],
    ["a comment's line between them", "SELECT t. -- the\nfor share"],
    ["a space that is part of a name", "SELECT * FROM for\u00a0share"],
    ["a word that only ends like it", "SELECT 1 FROM before share"],
    ["a name that begins with a digit", "SELECT * FROM 1for share"],
    ["a value that ends in the words", "SELECT 'take it for share'"],
    ["a value in double quotes", 'SELECT "take it for share"'],
    ["a name in backticks", "SELECT 1 AS `for share`"],
    ["the words inside it", "SELECT 'for share' FROM `posts` WHERE `id` = ?"],
    ["a comment to the end of the line", "SELECT 1 -- for share"],
    ["a comment after a number sign", "SELECT 1 # not for share"],
    ["a comment in brackets", "SELECT 1 /* for share */"],
    [
      "a comment after a value that holds a quote",
      "SELECT 'it\\'s' -- for share",
    ],
    ["a value that holds a comment and the words", "SELECT '-- x\nfor share'"],
    ["a comment that is never closed", "SELECT 1 /* x\nfor share"],
    ["a value that is never closed", "SELECT 'x\nfor share"],
    ["a lock that skips what is held", "SELECT 1 FOR SHARE SKIP LOCKED"],
    ["a lock that doesn't wait", "SELECT 1 FOR SHARE NOWAIT"],
    ["a lock inside brackets", "SELECT * FROM (SELECT 1 FOR SHARE) AS x"],
  ])("is left as it is with %s", (_case, text) => {
    expect(withSharedLock(text, "LOCK IN SHARE MODE")).toBe(text);
  });

  it.each([
    ["at its end", "SELECT 1 ", "FOR SHARE", ""],
    ["in small letters", "SELECT 1 ", "for share", ""],
    ["over two lines", "SELECT 1\n", "FOR\n  SHARE", ""],
    ["with what follows it", "SELECT 1 ", "for  share", " ;\n"],
    ["after a subquery", "SELECT * FROM (SELECT 1) AS x ", "FOR SHARE", ""],
    ["beside a name in backticks", "SELECT * FROM `posts`", "FOR SHARE", ""],
    ["beside a value", "SELECT 1 FROM t WHERE a = 'b'", "FOR SHARE", ""],
    ["beside a bracket", "SELECT 1 FROM t WHERE (a = 1)", "FOR SHARE", ""],
    ["after a comment's line", "SELECT 1 -- don't wait\n", "FOR SHARE", ""],
    ["after a comment in brackets", "SELECT 1 /* it's */ ", "FOR SHARE", ""],
    [
      "after a value that looks like a comment",
      "SELECT '# -- ' ",
      "FOR SHARE",
      "",
    ],
    ["after a value over two lines", "SELECT 'a\n# b' ", "FOR SHARE", ""],
    ["after two minus signs", "SELECT 5--1 ", "FOR SHARE", ""],
    ["after a number that ends in its point", "SELECT 1. ", "FOR SHARE", ""],
    ["before a comment's line", "SELECT 1 ", "FOR SHARE", " -- and wait"],
    ["before a comment in brackets", "SELECT 1 ", "FOR SHARE", "/* x */;"],
    ["with a comment inside it", "SELECT 1 ", "FOR /* x */ SHARE", ""],
  ])("has its lock changed %s", (_case, before, lock, after) => {
    expect(withSharedLock(before + lock + after, "FOR UPDATE")).toBe(
      `${before}FOR UPDATE${after}`
    );
  });

  // What a comment, a value or a quoted name ends in is no piece of the statement.
  describe.each([".", "t.", "@", "$", "`", "'", '"', "/*", "--", "#", ";"])(
    "ending in %s",
    end => {
      it.each([
        ["a comment to the end of its line", `-- lock this row${end}\n`],
        ["a comment after a number sign", `# lock this row${end}\n`],
        ["a comment in brackets", `/* lock this row${end} */`],
        ["a comment beside the words", `/*${end}*/`],
        ["two comments", `/* it's${end}*/ -- a \`row${end}\n`],
      ])("has its lock changed after %s", (_case, comment) => {
        const before = `SELECT * FROM posts ${comment}`;
        expect(withSharedLock(`${before}FOR SHARE`, "FOR UPDATE")).toBe(
          `${before}FOR UPDATE`
        );
      });

      it.each(["'", '"', "`"])("has its lock changed after %s", quote => {
        // A quote inside its own kind is written twice.
        const held = end === quote ? quote + quote : end;
        const before = `SELECT ${quote}row${held}${quote} `;
        expect(withSharedLock(`${before}FOR SHARE`, "FOR UPDATE")).toBe(
          `${before}FOR UPDATE`
        );
      });
    }
  );

  it.each([
    ["blanks", " "],
    ["comments never closed", "/*"],
    ["comments", "/**/"],
    ["quotes", "'"],
    ["backslashes", "'\\"],
    ["digits", "1"],
    ["points", "1."],
  ])("is read once however long it is: %s", (_case, piece) => {
    const text = `SELECT 1 FOR SHARE ${piece.repeat(200_000)}x`;
    const started = performance.now();
    withSharedLock(text, "FOR UPDATE");
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

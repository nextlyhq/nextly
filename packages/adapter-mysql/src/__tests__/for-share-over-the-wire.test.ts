/**
 * A shared row lock as a server receives it, through the real driver.
 *
 * mysql2 can answer as a server too. One listens here on this machine, gives the version of the
 * server it stands for, and keeps each statement that arrives. So this reads what the driver puts on
 * the wire, and that its pool still knows its connections, which a stand-in for the driver can't
 * show: a view that hands its pool back something else than the pool's own connection would leave it
 * waiting, or count the connection twice.
 */
import type { AddressInfo } from "node:net";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { mysqlTable, varchar } from "drizzle-orm/mysql-core";
import type { MySql2Database } from "drizzle-orm/mysql2";
import mysql from "mysql2";
import { afterEach, describe, expect, it } from "vitest";

import { createMySqlAdapter, type MySqlAdapter } from "../index";

const posts = mysqlTable("posts", { id: varchar("id", { length: 36 }) });

/** What the server end of a mysql2 connection offers, which its types leave out. */
interface ServerConnection {
  serverHandshake(options: object): void;
  /** Where the last answer's packets were counted to; an answer starts again from 1. */
  sequenceId: number;
  on(event: "query" | "stmt_prepare", listener: (sql: string) => void): void;
  on(event: "error", listener: () => void): void;
  writeOk(): void;
  writeTextResult(rows: object[], columns: object[]): void;
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const column = (name: string) => ({
  catalog: "def",
  schema: "",
  table: "",
  orgTable: "",
  name,
  orgName: name,
  characterSet: 45,
  columnLength: 255,
  columnType: 253,
  flags: 0,
  decimals: 0,
});

/** An adapter connected to a server of this `version`, and each read of `posts` it received. */
async function connectedTo(
  version: string
): Promise<{ adapter: MySqlAdapter; received: string[] }> {
  const received: string[] = [];
  const server = mysql.createServer((raw: unknown) => {
    const connection = raw as ServerConnection;
    connection.on("error", () => undefined);
    // mysql2's server tells of a `SET` this way.
    connection.on("stmt_prepare", () => {
      connection.sequenceId = 1;
      connection.writeOk();
    });
    connection.on("query", sql => {
      connection.sequenceId = 1;
      if (/version\(\)/i.test(sql)) {
        connection.writeTextResult([{ version }], [column("version")]);
      } else if (/from `posts`/i.test(sql)) {
        received.push(sql);
        connection.writeTextResult([{ id: "1" }], [column("id")]);
      } else if (/^\s*select/i.test(sql)) {
        connection.writeTextResult([], [column("name")]);
      } else {
        connection.writeOk();
      }
    });
    connection.serverHandshake({
      protocolVersion: 10,
      serverVersion: version,
      connectionId: 1,
      statusFlags: 2,
      characterSet: 45,
      capabilityFlags: 0xffffff ^ 0x800,
      authCallback: (_parameters: unknown, done: (error: null) => void) =>
        done(null),
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = (
    server as unknown as { _server: { address(): AddressInfo } }
  )._server.address();
  const adapter = createMySqlAdapter({
    url: `mysql://someone@127.0.0.1:${port}/site`,
    pool: { max: 1 },
  });
  // Known before the connect, so a connect that fails leaves no server listening.
  close = async () => {
    try {
      await adapter.disconnect();
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
  await adapter.connect();
  adapter.setTableResolver({ getTable: () => posts } as never);
  return { adapter, received };
}

describe.each([
  ["MySQL 8", "8.0.40", /for share$/],
  ["MariaDB", "11.4.13-MariaDB-ubu2404", /LOCK IN SHARE MODE$/],
  ["TiDB", "8.0.11-TiDB-v8.5.1", /FOR UPDATE$/],
])("a shared lock that reaches %s", (_server, version, words) => {
  it("is in the server's words from the pool, a transaction and a session, on one connection given back each time", async () => {
    const { adapter, received } = await connectedTo(version);
    const read = (db: MySql2Database) => db.select().from(posts).for("share");

    // One connection in the pool: each of these waits for the one before to give it back.
    for (let round = 0; round < 3; round += 1) {
      expect(await read(adapter.getDrizzle<MySql2Database>())).toEqual([
        { id: "1" },
      ]);
      await adapter.transaction(async (tx: TransactionContext) => {
        await tx.select("posts", { forShare: true });
        await read(tx.getDrizzle<MySql2Database>());
      });
      await adapter
        .getDrizzle<MySql2Database>()
        .transaction(async tx => void (await read(tx as never)));
    }
    await adapter.withSession(session =>
      session.execute("SELECT `id` FROM `posts` for share")
    );

    expect(received).toHaveLength(13);
    for (const sql of received) expect(sql).toMatch(words);
    expect(adapter.getPoolStats()).toMatchObject({
      total: 1,
      idle: 1,
      waiting: 0,
    });
  });
});

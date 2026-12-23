/**
 * The connection test without a server: a stand-in driver answers each
 * query, or fails with the code a real server gives. What a real PostgreSQL
 * and MySQL say is in connection-test.integration.test.ts.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { classify } from "../connection-test/causes";
import {
  createDatabase,
  quoteIdentifier,
  serverUrl,
} from "../connection-test/create-database";
import {
  TESTED_BEFORE_CREATING,
  connectInteractively,
  type AfterFailure,
  type ConnectionPromptIO,
} from "../connection-test/prompt";
import { isLocalHost, readTarget } from "../connection-test/target";
import {
  NEXTLY_TABLES,
  connectedLine,
  testConnection,
} from "../connection-test/test-connection";
import type { Connect, ServerDialect } from "../connection-test/types";
import { judgeVersion } from "../connection-test/version";

/** A driver error with a code, as pg and mysql2 throw them. */
function failure(code: string, message = `failed for user "alice"`) {
  return Object.assign(new Error(message), { code });
}

interface FakeServer {
  version?: string;
  database?: string;
  tables?: string[];
  /** Fails `connect` with this, until `created` is set. */
  refuse?: Error;
  created?: string[];
  urls?: string[];
}

/** A stand-in driver for one server. */
function fakeConnect(server: FakeServer): Connect {
  server.created ??= [];
  server.urls ??= [];
  return async (_dialect, url) => {
    server.urls!.push(url);
    const toServer = /\/(postgres)?$/.test(new URL(url).pathname);
    if (server.refuse && !toServer && server.created!.length === 0) {
      throw server.refuse;
    }
    return {
      async rows(sql) {
        if (/^SELECT version\(\)|^SELECT VERSION\(\)/.test(sql)) {
          return [{ version: server.version ?? "PostgreSQL 17.2 on x86_64" }];
        }
        if (/current_database|DATABASE\(\) AS name/.test(sql)) {
          return [{ name: server.database ?? "site" }];
        }
        if (/information_schema\.tables/.test(sql)) {
          return (server.tables ?? []).map(name => ({ name }));
        }
        const create = /^CREATE DATABASE (.+)$/.exec(sql);
        if (create) {
          server.created!.push(create[1]);
          return [];
        }
        throw new Error(`unexpected query: ${sql}`);
      },
      async close() {},
    };
  };
}

const SECRET_URL =
  "postgresql://alice:s3cr3t-pw@localhost:5440/site?password=qparam-secret&sslmode=disable";
const SECRETS = ["alice", "s3cr3t-pw", "qparam-secret"];

function holdsNoSecret(text: string) {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
}

describe("the real-server tests", () => {
  // The integration run passes with no files (its CI shards may hold none),
  // so this is what fails when the file stops being one it finds.
  it("sit where the integration run finds them", async () => {
    const root = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../.."
    );
    const config = await readFile(
      path.join(root, "vitest.integration.config.ts"),
      "utf8"
    );
    expect(config).toContain('include: ["src/**/*.integration.test.ts"]');
    const found = (await readdir(path.join(root, "src/__tests__"))).filter(
      name => name.endsWith(".integration.test.ts")
    );
    expect(found).toContain("connection-test.integration.test.ts");
  });
});

describe("the tables that mark a Nextly site", () => {
  it("are tables Nextly itself makes, by the names its own schema gives them", async () => {
    const { CORE_TABLE_NAMES } = (await import(
      pathToFileURL(
        path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          "../../../nextly/src/schemas/core-table-names.ts"
        )
      ).href
    )) as { CORE_TABLE_NAMES: readonly string[] };
    // `nextly_migrations` is where releases before the schema events kept
    // their records: no longer made, still a Nextly site's.
    const current = NEXTLY_TABLES.filter(name => name !== "nextly_migrations");
    expect(current.length).toBeGreaterThan(0);
    for (const name of current) {
      expect(CORE_TABLE_NAMES, name).toContain(name);
    }
  });
});

describe("where the server is", () => {
  it("reads a socketPath of false or 0 as none, as mysql2 does, and keeps the URL's host", () => {
    for (const value of ["false", "0", ""]) {
      expect(
        readTarget(
          `mysql://root@db.example.com/new_site?socketPath=${value}`,
          "mysql"
        ),
        value
      ).toMatchObject({ server: "db.example.com:3306", onThisMachine: false });
    }
  });

  it("takes a MySQL socketPath for a socket on this machine, as mysql2 opens it", () => {
    expect(
      readTarget(
        "mysql://u@db.example.com/site?socketPath=%2Fvar%2Frun%2Fmysqld.sock",
        "mysql"
      )
    ).toEqual({
      server: "a socket on this machine",
      database: "site",
      onThisMachine: true,
    });
  });

  it("counts localhost, loopback addresses, host.docker.internal and a socket as this machine", () => {
    for (const host of [
      "localhost",
      "LOCALHOST",
      "127.0.0.1",
      "127.10.20.30",
      "[::1]",
      "::1",
      "host.docker.internal",
    ]) {
      expect(isLocalHost(host), host).toBe(true);
    }
    expect(
      readTarget("postgresql:///site?host=/var/run/postgresql", "postgresql")
        .onThisMachine
    ).toBe(true);
  });

  it("counts every other address as a live server", () => {
    for (const host of [
      "db.example.com",
      "10.0.0.5",
      "192.168.1.20",
      "localhost.example.com",
      "128.0.0.1",
    ]) {
      expect(isLocalHost(host), host).toBe(false);
    }
  });

  it("reads the server as each driver does: PostgreSQL's host query wins, MySQL's is ignored", () => {
    // node-postgres connects to the query's host, so that is the one judged.
    expect(
      readTarget("postgresql://u:p@localhost/newdb?host=10.0.0.5", "postgresql")
    ).toEqual({
      server: "10.0.0.5:5432",
      database: "newdb",
      onThisMachine: false,
    });
    expect(
      readTarget("postgresql:///newdb?host=prod.example.com", "postgresql")
        .onThisMachine
    ).toBe(false);
    expect(
      readTarget(
        "postgresql:///site?host=%2Fvar%2Frun%2Fpostgresql",
        "postgresql"
      )
    ).toMatchObject({
      server: "a socket on this machine",
      onThisMachine: true,
    });
    // No host at all: PGHOST may name any server, so nothing is created.
    expect(readTarget("postgresql:///newdb", "postgresql").onThisMachine).toBe(
      false
    );
    // mysql2 keeps the URL's host whatever the query says.
    expect(
      readTarget("mysql://root@db.example.com/x?host=localhost", "mysql")
        .onThisMachine
    ).toBe(false);
  });

  it("names no server for a string whose password hides where the host starts, and never throws", async () => {
    for (const url of [
      "postgresql://admin:/s3cret@prod.example.com/db",
      "postgresql://admin:1234#x@prod.example.com/db",
    ]) {
      expect(readTarget(url, "postgresql")).toMatchObject({
        server: "the address in the connection string",
        onThisMachine: false,
      });
      const result = await testConnection(
        "postgresql",
        url,
        fakeConnect({ refuse: failure("ENOTFOUND") })
      );
      expect(!result.ok && result.message).not.toMatch(/admin|s3cret|1234/);
    }
    expect(() =>
      readTarget("postgresql://localhost/%ZZ", "postgresql")
    ).not.toThrow();
  });

  it("names the server and database only, with the dialect's port when none is given", () => {
    expect(readTarget(SECRET_URL, "postgresql")).toEqual({
      server: "localhost:5440",
      database: "site",
      onThisMachine: true,
    });
    expect(readTarget("mysql://root@db.example.com/shop", "mysql")).toEqual({
      server: "db.example.com:3306",
      database: "shop",
      onThisMachine: false,
    });
  });
});

describe("the versions Nextly runs on", () => {
  it("accepts and refuses exactly the versions the adapters do at connect", async () => {
    // The adapters' own check, run on the same answers a server gives.
    const { checkDialectVersion } = (await import(
      pathToFileURL(
        path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          "../../../adapter-drizzle/src/version-check.ts"
        )
      ).href
    )) as {
      checkDialectVersion: (
        client: { query: (sql: string) => Promise<unknown> },
        dialect: ServerDialect
      ) => Promise<unknown>;
    };
    const answers: Record<ServerDialect, string[]> = {
      postgresql: [
        "PostgreSQL 17.2 on x86_64-pc-linux-gnu",
        "PostgreSQL 15.0",
        "PostgreSQL 14.11 on aarch64",
        "PostgreSQL 9.6.24",
        "EnterpriseDB 15.2",
      ],
      mysql: [
        "8.0.36",
        "8.4.3",
        "5.7.44-log",
        "11.2.2-MariaDB-1:11.2.2",
        "5.7.25-TiDB-v7.5.0",
        "8.0.mysql_aurora.3.04.0",
        "not a version",
      ],
    };
    let refused = 0;
    for (const dialect of ["postgresql", "mysql"] as const) {
      for (const version of answers[dialect]) {
        const client = {
          query: async () =>
            dialect === "postgresql"
              ? { rows: [{ version }] }
              : [[{ version }]],
        };
        const adapterAccepts = await checkDialectVersion(client, dialect).then(
          () => true,
          () => false
        );
        if (!adapterAccepts) refused += 1;
        expect(
          judgeVersion(dialect, version).supported,
          `${dialect} ${version}`
        ).toBe(adapterAccepts);
      }
    }
    // Both answers occur, so the comparison is not one-sided.
    expect(refused).toBeGreaterThan(0);
  });

  it("accepts PostgreSQL 15 and later, and refuses 14", () => {
    expect(judgeVersion("postgresql", "PostgreSQL 17.2 on x86_64")).toEqual({
      supported: true,
      server: "PostgreSQL 17.2",
    });
    expect(judgeVersion("postgresql", "PostgreSQL 15.0")).toMatchObject({
      supported: true,
    });
    expect(judgeVersion("postgresql", "PostgreSQL 14.11 on aarch64")).toEqual({
      supported: false,
      server: "PostgreSQL 14.11",
      required: "PostgreSQL 15.0 or later",
    });
  });

  it("accepts MySQL 8.0 and later, refuses 5.7, and warns for a MySQL-compatible server", () => {
    expect(judgeVersion("mysql", "8.0.36")).toEqual({
      supported: true,
      server: "MySQL 8.0.36",
    });
    expect(judgeVersion("mysql", "5.7.44-log")).toMatchObject({
      supported: false,
      required: "MySQL 8.0 or later",
    });
    const maria = judgeVersion("mysql", "11.2.2-MariaDB-1:11.2.2");
    expect(maria).toMatchObject({ supported: true, server: "MariaDB 11.2.2" });
    expect(maria.supported && maria.variantWarning).toMatch(
      /tested on MySQL 8\.0/
    );
  });
});

describe("why a connection failed", () => {
  it("reads each driver code as the cause the person is told", () => {
    expect(classify(failure("ECONNREFUSED"))).toBe("unreachable");
    expect(classify(failure("ENOTFOUND"))).toBe("unreachable");
    expect(
      classify(new Error("Connection terminated due to connection timeout"))
    ).toBe("unreachable");
    expect(classify(failure("28P01"))).toBe("login-refused");
    expect(classify(failure("ER_ACCESS_DENIED_ERROR"))).toBe("login-refused");
    expect(classify(failure("3D000"))).toBe("database-missing");
    expect(classify(failure("ER_BAD_DB_ERROR"))).toBe("database-missing");
    expect(classify(failure("XX000"))).toBe("other");
  });

  it("tells a server that let the test in and then went quiet from one it never reached", async () => {
    expect(classify(new Error("Query read timeout"))).toBe("no-answer");
    expect(classify(failure("PROTOCOL_SEQUENCE_TIMEOUT"))).toBe("no-answer");
    const result = await testConnection(
      "postgresql",
      SECRET_URL,
      fakeConnect({ refuse: failure("PROTOCOL_SEQUENCE_TIMEOUT") })
    );
    expect(!result.ok && result.message).toBe(
      "The PostgreSQL server at localhost:5440 let the installer in but did not answer in time. Check that it is not overloaded, and try again."
    );
  });

  it("says the login was refused over an unencrypted connection, giving both readings and naming no user or password", async () => {
    expect(classify(failure("PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED"))).toBe(
      "login-refused"
    );
    const result = await testConnection(
      "mysql",
      "mysql://alice:s3cret-pw@localhost:3307/site",
      fakeConnect({ refuse: failure("PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED") })
    );
    expect(result).toMatchObject({ ok: false, cause: "login-refused" });
    if (result.ok) return;
    expect(result.message).toBe(
      "The MySQL server at localhost:3307 refused the login over an unencrypted connection. Either the user name or password in the connection string is wrong, or this is the first login since the server started, which needs TLS (or allowPublicKeyRetrieval=true in the connection string, on a network you trust) until the server has cached it."
    );
    // Both readings, since the driver cannot tell them apart.
    expect(result.message).toContain(
      "the user name or password in the connection string is wrong"
    );
    expect(result.message).toContain(
      "the first login since the server started, which needs TLS"
    );
    expect(result.message).not.toMatch(/alice|s3cret-pw/);
  });

  it("does not blame the password when MySQL refuses the database to this login", async () => {
    const result = await testConnection(
      "mysql",
      "mysql://app@localhost:3307/site",
      fakeConnect({ refuse: failure("ER_DBACCESS_DENIED_ERROR") })
    );
    expect(!result.ok && result.message).toBe(
      'The MySQL server at localhost:3307 did not let this login use the database "site". Check that it exists and that the login may use it.'
    );
  });
});

describe("testing a connection", () => {
  it("says Connected with the server, its version and the database", async () => {
    const result = await testConnection(
      "postgresql",
      SECRET_URL,
      fakeConnect({})
    );
    expect(result).toEqual({
      ok: true,
      server: "PostgreSQL 17.2",
      database: "site",
    });
    expect(result.ok && connectedLine(result)).toBe(
      'Connected to PostgreSQL 17.2, database "site" (tested)'
    );
  });

  it("says whether tables already there look like a Nextly site", async () => {
    const other = await testConnection(
      "postgresql",
      SECRET_URL,
      fakeConnect({ tables: ["orders"] })
    );
    expect(other).toMatchObject({ ok: true, existingTables: "other" });
    const nextly = await testConnection(
      "mysql",
      "mysql://root@localhost:3307/site",
      fakeConnect({
        version: "8.4.3",
        tables: ["users", "nextly_schema_events"],
      })
    );
    expect(nextly).toMatchObject({ ok: true, existingTables: "nextly" });
  });

  it("gives each cause in plain words, naming no user, password or query", async () => {
    const cases: [Error, RegExp][] = [
      [
        failure("ECONNREFUSED"),
        /^Can't reach the PostgreSQL server at localhost:5440\./,
      ],
      [
        failure("28P01"),
        /^The PostgreSQL server at localhost:5440 refused the login\./,
      ],
      [
        failure("3D000"),
        /^The database "site" doesn't exist on the PostgreSQL server at localhost:5440\./,
      ],
      [failure("XX000", "internal error for alice s3cr3t-pw"), /\(XX000\)/],
    ];
    for (const [error, words] of cases) {
      const result = await testConnection(
        "postgresql",
        SECRET_URL,
        fakeConnect({ refuse: error })
      );
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.message).toMatch(words);
      holdsNoSecret(result.message);
    }
    const old = await testConnection(
      "postgresql",
      SECRET_URL,
      fakeConnect({ version: "PostgreSQL 14.11" })
    );
    expect(old).toMatchObject({
      ok: false,
      cause: "version-unsupported",
      message:
        "The server runs PostgreSQL 14.11; Nextly needs PostgreSQL 15.0 or later.",
    });
  });

  it("offers to create a missing database only on this machine", async () => {
    const here = await testConnection(
      "postgresql",
      "postgresql://postgres@127.0.0.1:5435/new_site",
      fakeConnect({ refuse: failure("3D000") })
    );
    expect(here).toMatchObject({
      ok: false,
      canCreate: true,
      database: "new_site",
    });
    const live = await testConnection(
      "postgresql",
      "postgresql://postgres@db.example.com:5432/new_site",
      fakeConnect({ refuse: failure("3D000") })
    );
    expect(live).toMatchObject({ ok: false, canCreate: false });
    const refused = await testConnection(
      "postgresql",
      "postgresql://postgres@localhost:5432/new_site",
      fakeConnect({ refuse: failure("28P01") })
    );
    expect(refused).toMatchObject({ ok: false, canCreate: false });
  });

  it("refuses a MySQL string that names no database", async () => {
    const result = await testConnection(
      "mysql",
      "mysql://root@localhost:3307/",
      fakeConnect({ version: "8.0.36", database: "" })
    );
    expect(result).toMatchObject({
      ok: false,
      cause: "database-missing",
      canCreate: false,
    });
    expect(!result.ok && result.message).toMatch(/names no database/);
  });
});

describe("creating a missing database", () => {
  it("quotes the name and connects to the server's own database", () => {
    expect(quoteIdentifier("postgresql", 'a"b')).toBe('"a""b"');
    expect(quoteIdentifier("mysql", "a`b")).toBe("`a``b`");
    expect(
      serverUrl(
        "postgresql",
        "postgresql://u:p@localhost:5432/site?sslmode=disable"
      )
    ).toBe("postgresql://u:p@localhost:5432/postgres?sslmode=disable");
    expect(serverUrl("mysql", "mysql://u:p@localhost:3306/site")).toBe(
      "mysql://u:p@localhost:3306/"
    );
  });

  it("creates nothing on a server that is not on this machine", async () => {
    const server: FakeServer = {};
    const problem = await createDatabase(
      "postgresql",
      "postgresql://postgres@db.example.com:5432/site",
      fakeConnect(server)
    );
    expect(problem).toMatch(/only on a server on this machine/);
    expect(server.urls).toEqual([]);
  });
});

/** A terminal that answers from a script and records what it was shown. */
function scriptedIO(answers: (AfterFailure | string | undefined)[]) {
  const shown: string[] = [];
  const offered: AfterFailure[][] = [];
  const io: ConnectionPromptIO = {
    async choose(_message, options) {
      offered.push(options.map(option => option.value));
      return answers.shift() as AfterFailure | undefined;
    },
    async askString(message) {
      shown.push(message);
      return answers.shift();
    },
    connected: line => shown.push(`ok: ${line}`),
    warn: line => shown.push(`warn: ${line}`),
    failed: line => shown.push(`error: ${line}`),
  };
  return { io, shown, offered };
}

describe("the connection test in a terminal", () => {
  it("gives the question the words the agreed prototype puts under it", () => {
    expect(TESTED_BEFORE_CREATING).toBe(
      "Continue tests the connection before anything is created."
    );
  });

  it("offers create, try again, change and back for a missing database here, and creates it", async () => {
    const server: FakeServer = { refuse: failure("3D000") };
    const { io, shown, offered } = scriptedIO(["create"]);
    const outcome = await connectInteractively(
      "postgresql",
      "postgresql://alice:s3cr3t-pw@localhost:5440/site?password=qparam-secret",
      { io, connect: fakeConnect(server) }
    );
    expect(offered).toEqual([["create", "retry", "change", "back"]]);
    expect(server.created).toEqual(['"site"']);
    expect(outcome).toMatchObject({ outcome: "connected" });
    expect(shown.at(-1)).toBe(
      'ok: Connected to PostgreSQL 17.2, database "site" (tested)'
    );
    holdsNoSecret(shown.join("\n"));
  });

  it("offers no create for a live server, and goes back when asked", async () => {
    const { io, offered } = scriptedIO(["back"]);
    const outcome = await connectInteractively(
      "postgresql",
      "postgresql://postgres@db.example.com:5432/site",
      { io, connect: fakeConnect({ refuse: failure("3D000") }) }
    );
    expect(offered).toEqual([["retry", "change", "back"]]);
    expect(outcome).toEqual({ outcome: "back" });
  });

  it("tests a changed string, asking for it masked, and stops on cancel", async () => {
    const urls: string[] = [];
    const connect: Connect = async (dialect: ServerDialect, url: string) => {
      urls.push(url);
      if (url.includes("wrong")) throw failure("28P01");
      return fakeConnect({})(dialect, url);
    };
    const { io, shown } = scriptedIO([
      "change",
      "postgresql://alice:right@localhost:5440/site",
    ]);
    const outcome = await connectInteractively(
      "postgresql",
      "postgresql://alice:wrong@localhost:5440/site",
      { io, connect }
    );
    expect(urls).toEqual([
      "postgresql://alice:wrong@localhost:5440/site",
      "postgresql://alice:right@localhost:5440/site",
    ]);
    expect(outcome).toMatchObject({
      outcome: "connected",
      url: "postgresql://alice:right@localhost:5440/site",
    });
    expect(shown).toContain("PostgreSQL connection string (hidden)");
    expect(shown.join("\n")).not.toMatch(/wrong|right/);

    const cancelled = await connectInteractively(
      "postgresql",
      "postgresql://alice:wrong@localhost:5440/site",
      { io: scriptedIO([undefined]).io, connect }
    );
    expect(cancelled).toEqual({ outcome: "cancel" });
  });

  it("masks the string in the choices too, where a database is named like the password", async () => {
    const labels: string[] = [];
    const io: ConnectionPromptIO = {
      ...scriptedIO([]).io,
      async choose(_message, options) {
        labels.push(...options.map(option => option.label));
        return "back";
      },
    };
    await connectInteractively(
      "postgresql",
      "postgresql://app:hunter2db@localhost:5440/hunter2db",
      { io, connect: fakeConnect({ refuse: failure("3D000") }) }
    );
    expect(labels[0]).toMatch(/^Create ".*" on this machine$/);
    expect(labels.join("\n")).not.toContain("hunter2db");
  });

  it("tries again with the same string", async () => {
    let calls = 0;
    const connect: Connect = async (dialect, url) => {
      calls += 1;
      if (calls === 1) throw failure("ECONNREFUSED");
      return fakeConnect({})(dialect, url);
    };
    const { io } = scriptedIO(["retry"]);
    const outcome = await connectInteractively("postgresql", SECRET_URL, {
      io,
      connect,
    });
    expect(calls).toBe(2);
    expect(outcome).toMatchObject({ outcome: "connected", url: SECRET_URL });
  });
});

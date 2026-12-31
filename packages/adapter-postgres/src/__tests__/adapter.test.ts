/**
 * @nextly/adapter-postgres - Unit Tests
 *
 * These tests verify the PostgresAdapter implementation without requiring
 * a real database connection. Integration tests with a real PostgreSQL
 * database are in Phase 5.
 */

import { defineRelations } from "drizzle-orm";
import { integer, pgTable } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  PostgresAdapter,
  createPostgresAdapter,
  isPostgresAdapter,
  VERSION,
} from "../index";
import type { PostgresAdapterConfig } from "../index";

/**
 * A resolver holding every table under a model that declares no columns, so
 * these cases assert how the raw statement binds its values, and the insert is
 * not refused as one to a table the resolver does not hold.
 */
const holdsEveryTable = { getTable: () => ({}) };

type PgErrorLike = Error & {
  code?: string;
  constraint?: string;
  table?: string;
  column?: string;
  detail?: string;
  hint?: string;
  severity?: string;
};

type MockPoolClass = {
  new (config: unknown): unknown;
  lastConfig: Record<string, unknown> | null;
  instanceCount: number;
  reset: () => void;
};

// Create mock objects
const mockClient = {
  query: vi.fn(),
  release: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
};

const mockPool = {
  connect: vi.fn().mockResolvedValue(mockClient),
  query: vi.fn(),
  end: vi.fn().mockResolvedValue(undefined),
  on: vi.fn(),
  totalCount: 5,
  idleCount: 3,
  waitingCount: 0,
};

// Mock pg module with class-based Pool
vi.mock("pg", () => {
  return {
    Pool: class MockPool {
      connect = mockPool.connect;
      query = mockPool.query;
      end = mockPool.end;
      on = mockPool.on;
      totalCount = mockPool.totalCount;
      idleCount = mockPool.idleCount;
      waitingCount = mockPool.waitingCount;

      constructor(public config: Record<string, unknown>) {
        // Store config for inspection
        MockPool.lastConfig = config;
        MockPool.instanceCount++;
      }

      static lastConfig: Record<string, unknown> | null = null;
      static instanceCount = 0;

      static reset() {
        MockPool.lastConfig = null;
        MockPool.instanceCount = 0;
      }
    },
  };
});

describe("PostgresAdapter", () => {
  let adapter: PostgresAdapter;
  let MockPool: MockPoolClass;

  const testConfig: PostgresAdapterConfig = {
    url: "postgres://user:pass@localhost:5432/testdb",
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    // Reset mock responses
    mockClient.query.mockReset();
    mockClient.release.mockReset();
    mockPool.connect.mockReset();
    mockPool.query.mockReset();
    mockPool.end.mockReset();
    mockPool.on.mockReset();

    // Setup default responses
    mockPool.connect.mockResolvedValue(mockClient);
    // Why: F17 added a SELECT version() call after the smoke-test SELECT 1.
    // Route by SQL so both queries return their expected shape.
    mockClient.query.mockImplementation((sql: string) => {
      if (typeof sql === "string" && sql.toLowerCase().includes("version()")) {
        return Promise.resolve({
          rows: [{ version: "PostgreSQL 16.1 on x86_64-pc-linux-gnu" }],
        });
      }
      // The server applies the `search_path` the pool's startup options set,
      // as PostgreSQL does on a direct connection.
      if (typeof sql === "string" && sql.includes("current_schema()")) {
        const options = MockPool?.lastConfig?.options;
        const schema =
          typeof options === "string"
            ? /search_path=(\w+)/.exec(options)?.[1]
            : undefined;
        return Promise.resolve({ rows: [{ schema: schema ?? "public" }] });
      }
      return Promise.resolve({ rows: [{ result: 1 }] });
    });
    // pg-pool's own `query`: a checkout, the statement on that client, and the
    // client handed back, destroyed after a failure. So a statement reaches
    // `mockClient.query` whether the adapter queries the pool or a client.
    mockPool.query.mockImplementation(
      async (sql: string, params?: unknown[]) => {
        const client = (await mockPool.connect()) as typeof mockClient;
        try {
          const result: unknown = await client.query(sql, params);
          client.release();
          return result;
        } catch (error) {
          client.release(error);
          throw error;
        }
      }
    );
    mockPool.end.mockResolvedValue(undefined);

    // Get mock class and reset
    const pgModule = await import("pg");
    MockPool = pgModule.Pool as unknown as MockPoolClass;
    MockPool.reset();

    adapter = new PostgresAdapter(testConfig);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("Module Exports", () => {
    it("should export VERSION constant", () => {
      expect(VERSION).toBe("0.1.0");
    });

    it("should export PostgresAdapter class", () => {
      expect(PostgresAdapter).toBeDefined();
      expect(typeof PostgresAdapter).toBe("function");
    });

    it("should export createPostgresAdapter factory", () => {
      expect(createPostgresAdapter).toBeDefined();
      expect(typeof createPostgresAdapter).toBe("function");
    });

    it("should export isPostgresAdapter type guard", () => {
      expect(isPostgresAdapter).toBeDefined();
      expect(typeof isPostgresAdapter).toBe("function");
    });
  });

  describe("createPostgresAdapter factory", () => {
    it("should create a PostgresAdapter instance", () => {
      const adapter = createPostgresAdapter(testConfig);
      expect(adapter).toBeInstanceOf(PostgresAdapter);
    });

    it("should pass config to adapter", () => {
      const config: PostgresAdapterConfig = {
        url: "postgres://custom:5432/db",
        pool: { max: 20 },
        applicationName: "test-app",
      };
      const adapter = createPostgresAdapter(config);
      expect(adapter.dialect).toBe("postgresql");
    });
  });

  describe("isPostgresAdapter type guard", () => {
    it("should return true for PostgresAdapter instance", () => {
      expect(isPostgresAdapter(adapter)).toBe(true);
    });

    it("should return false for non-PostgresAdapter values", () => {
      expect(isPostgresAdapter(null)).toBe(false);
      expect(isPostgresAdapter(undefined)).toBe(false);
      expect(isPostgresAdapter({})).toBe(false);
      expect(isPostgresAdapter("string")).toBe(false);
      expect(isPostgresAdapter(123)).toBe(false);
    });
  });

  describe("dialect property", () => {
    it('should return "postgresql" as dialect', () => {
      expect(adapter.dialect).toBe("postgresql");
    });
  });

  describe("getCapabilities()", () => {
    it("should return PostgreSQL capabilities", () => {
      const caps = adapter.getCapabilities();

      expect(caps.dialect).toBe("postgresql");
      expect(caps.supportsJsonb).toBe(true);
      expect(caps.supportsJson).toBe(true);
      expect(caps.supportsArrays).toBe(true);
      expect(caps.supportsGeneratedColumns).toBe(true);
      expect(caps.supportsFts).toBe(true);
      expect(caps.supportsIlike).toBe(true);
      expect(caps.supportsReturning).toBe(true);
      expect(caps.supportsSavepoints).toBe(true);
      expect(caps.supportsOnConflict).toBe(true);
      expect(caps.maxParamsPerQuery).toBe(65535);
      expect(caps.maxIdentifierLength).toBe(63);
    });
  });

  describe("getConfiguredSchema()", () => {
    // The report is only useful if it is the schema the connections actually
    // use, so each case reads it beside the `search_path` the pool was given.
    it.each([
      [{ schema: "cms" }, "cms", "-c search_path=cms"],
      [{}, undefined, undefined],
      [{ schema: "" }, undefined, undefined],
    ])(
      "reports %j as %s, matching the pool's search_path",
      async (extra, reported, options) => {
        const configured = new PostgresAdapter({ ...testConfig, ...extra });
        await configured.connect();

        expect(configured.getConfiguredSchema()).toBe(reported);
        expect(MockPool.lastConfig?.options).toBe(options);
      }
    );
  });

  describe("isConnected()", () => {
    it("should return false when not connected", () => {
      expect(adapter.isConnected()).toBe(false);
    });

    it("should return true after connect()", async () => {
      await adapter.connect();
      expect(adapter.isConnected()).toBe(true);
    });

    it("should return false after disconnect()", async () => {
      await adapter.connect();
      await adapter.disconnect();
      expect(adapter.isConnected()).toBe(false);
    });
  });

  describe("connect()", () => {
    it("should connect successfully", async () => {
      await expect(adapter.connect()).resolves.not.toThrow();
      expect(adapter.isConnected()).toBe(true);
    });

    it("should be idempotent - multiple calls should not create multiple pools", async () => {
      await adapter.connect();
      await adapter.connect();
      await adapter.connect();

      expect(MockPool.instanceCount).toBe(1);
    });

    it("should verify connection with smoke test query", async () => {
      await adapter.connect();
      expect(mockClient.query).toHaveBeenCalledWith("SELECT 1");
    });

    it("should release client after smoke test", async () => {
      await adapter.connect();
      expect(mockClient.release).toHaveBeenCalled();
    });

    it("should register error handler on pool", async () => {
      await adapter.connect();
      expect(mockPool.on).toHaveBeenCalledWith("error", expect.any(Function));
    });

    it("should throw DatabaseError on connection failure", async () => {
      mockPool.connect.mockRejectedValueOnce(new Error("Connection refused"));

      await expect(adapter.connect()).rejects.toMatchObject({
        kind: "unknown",
        message: expect.stringContaining("Connection refused"),
      });
    });
  });

  describe("disconnect()", () => {
    it("should disconnect successfully", async () => {
      await adapter.connect();
      await expect(adapter.disconnect()).resolves.not.toThrow();
      expect(adapter.isConnected()).toBe(false);
    });

    it("should be idempotent - multiple calls should not throw", async () => {
      await adapter.disconnect();
      await adapter.disconnect();
      // Should not throw
    });

    it("should call pool.end()", async () => {
      await adapter.connect();
      await adapter.disconnect();
      expect(mockPool.end).toHaveBeenCalled();
    });
  });

  describe("getDrizzle()", () => {
    it("hands its handles on the pool one $client, with relations or without", async () => {
      // Each handle is given a view of the pool that reports its queries; made once per pool, so
      // a caller holding both handles still sees one client, as it did when each held the pool.
      await adapter.connect();
      const notes = pgTable("notes", { id: integer("id").primaryKey() });
      type Handle = { $client: unknown };

      const bare = adapter.getDrizzle<Handle>();
      const relational = adapter.getDrizzle<Handle>(defineRelations({ notes }));

      expect(relational).not.toBe(bare);
      expect(relational.$client).toBe(bare.$client);
    });
  });

  describe("getPoolStats()", () => {
    it("should return null when not connected", () => {
      expect(adapter.getPoolStats()).toBeNull();
    });

    it("should return pool statistics when connected", async () => {
      await adapter.connect();
      const stats = adapter.getPoolStats();

      expect(stats).not.toBeNull();
      expect(stats!.total).toBe(5);
      expect(stats!.idle).toBe(3);
      expect(stats!.waiting).toBe(0);
      expect(stats!.active).toBe(2); // total - idle
    });
  });

  describe("executeQuery()", () => {
    beforeEach(async () => {
      await adapter.connect();
    });

    it("should throw when not connected", async () => {
      await adapter.disconnect();

      await expect(adapter.executeQuery("SELECT 1")).rejects.toMatchObject({
        kind: "connection",
        message: expect.stringContaining("not connected"),
      });
    });

    it("should execute query and return rows", async () => {
      mockClient.query.mockResolvedValueOnce({
        rows: [{ id: 1, name: "test" }],
      });

      const result = await adapter.executeQuery("SELECT * FROM users");
      expect(result).toEqual([{ id: 1, name: "test" }]);
    });

    it("should pass parameters to query", async () => {
      mockClient.query.mockResolvedValueOnce({ rows: [] });

      await adapter.executeQuery("SELECT * FROM users WHERE id = $1", [123]);
      expect(mockClient.query).toHaveBeenCalledWith(
        "SELECT * FROM users WHERE id = $1",
        [123]
      );
    });

    it("should classify query errors", async () => {
      const pgError = new Error("syntax error") as PgErrorLike;
      pgError.code = "42601"; // syntax_error
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(adapter.executeQuery("INVALID SQL")).rejects.toMatchObject({
        kind: "unknown", // 42601 is not in our map, falls back to unknown
        message: expect.stringContaining("syntax error"),
        code: "42601",
      });
    });
  });

  describe("Error Classification", () => {
    beforeEach(async () => {
      await adapter.connect();
    });

    it("should classify unique violation (23505)", async () => {
      const pgError = new Error("duplicate key") as PgErrorLike;
      pgError.code = "23505";
      pgError.constraint = "users_email_key";
      pgError.table = "users";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(
        adapter.executeQuery("INSERT INTO users VALUES (1)")
      ).rejects.toMatchObject({
        kind: "unique_violation",
        code: "23505",
        constraint: "users_email_key",
        table: "users",
      });
    });

    it("should classify foreign key violation (23503)", async () => {
      const pgError = new Error("foreign key violation") as PgErrorLike;
      pgError.code = "23503";
      pgError.constraint = "posts_user_id_fkey";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(
        adapter.executeQuery("INSERT INTO posts VALUES (1)")
      ).rejects.toMatchObject({
        kind: "foreign_key_violation",
        code: "23503",
      });
    });

    it("should classify not null violation (23502)", async () => {
      const pgError = new Error("null value not allowed") as PgErrorLike;
      pgError.code = "23502";
      pgError.column = "email";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(
        adapter.executeQuery("INSERT INTO users VALUES (1)")
      ).rejects.toMatchObject({
        kind: "not_null_violation",
        code: "23502",
        column: "email",
      });
    });

    it("should classify deadlock (40P01)", async () => {
      const pgError = new Error("deadlock detected") as PgErrorLike;
      pgError.code = "40P01";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(
        adapter.executeQuery("UPDATE users SET x = 1")
      ).rejects.toMatchObject({
        kind: "deadlock",
        code: "40P01",
      });
    });

    it("should classify serialization failure (40001)", async () => {
      const pgError = new Error("could not serialize access") as PgErrorLike;
      pgError.code = "40001";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(
        adapter.executeQuery("UPDATE users SET x = 1")
      ).rejects.toMatchObject({
        kind: "serialization_failure",
        code: "40001",
      });
    });

    it("should classify connection errors (08xxx)", async () => {
      const pgError = new Error("connection refused") as PgErrorLike;
      pgError.code = "08006";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(adapter.executeQuery("SELECT 1")).rejects.toMatchObject({
        kind: "connection",
        code: "08006",
      });
    });

    it("should classify timeout (57014)", async () => {
      const pgError = new Error("query cancelled") as PgErrorLike;
      pgError.code = "57014";
      mockClient.query.mockRejectedValueOnce(pgError);

      await expect(
        adapter.executeQuery("SELECT pg_sleep(1000)")
      ).rejects.toMatchObject({
        kind: "timeout",
        code: "57014",
      });
    });
  });

  describe("transaction()", () => {
    beforeEach(async () => {
      await adapter.connect();
      mockClient.query.mockResolvedValue({ rows: [], rowCount: 0 });
    });

    it("should execute callback in transaction", async () => {
      const callback = vi.fn().mockResolvedValue("result");

      const result = await adapter.transaction(callback);

      expect(result).toBe("result");
      expect(callback).toHaveBeenCalled();
    });

    it("should BEGIN transaction", async () => {
      await adapter.transaction(async () => {});

      expect(mockClient.query).toHaveBeenCalledWith("BEGIN");
    });

    it("should COMMIT on success", async () => {
      await adapter.transaction(async () => {});

      expect(mockClient.query).toHaveBeenCalledWith("COMMIT");
    });

    it("should ROLLBACK on error", async () => {
      await expect(
        adapter.transaction(async () => {
          throw new Error("test error");
        })
      ).rejects.toThrow();

      expect(mockClient.query).toHaveBeenCalledWith("ROLLBACK");
    });

    it("should release client after transaction", async () => {
      await adapter.transaction(async () => {});
      expect(mockClient.release).toHaveBeenCalled();
    });

    it("should release client even on error", async () => {
      await expect(
        adapter.transaction(async () => {
          throw new Error("test error");
        })
      ).rejects.toThrow();

      expect(mockClient.release).toHaveBeenCalled();
    });

    it("returns a rolled-back client to the pool for reuse", async () => {
      await expect(
        adapter.transaction(async () => {
          throw new Error("test error");
        })
      ).rejects.toThrow();

      // No error: node-postgres keeps the client and hands it out again.
      // The last release is the transaction's; connecting made one of its own.
      expect(mockClient.release).toHaveBeenCalled();
      expect(mockClient.release.mock.calls.at(-1)?.[0]).toBeUndefined();
    });

    it("discards a client whose ROLLBACK failed instead of pooling it", async () => {
      // A client the ROLLBACK did not reach may still be inside the
      // transaction; pooled, it would put the next request's statements in it.
      const rollbackFailure = new Error("connection terminated");
      mockClient.query.mockImplementation((statement: string) =>
        statement === "ROLLBACK"
          ? Promise.reject(rollbackFailure)
          : Promise.resolve({ rows: [], rowCount: 0 })
      );

      await expect(
        adapter.transaction(async () => {
          throw new Error("test error");
        })
      ).rejects.toThrow();

      // An argument: node-postgres destroys the client rather than reusing it.
      expect(mockClient.release).toHaveBeenCalledWith(rollbackFailure);
    });

    it("should support isolation level option", async () => {
      await adapter.transaction(async () => {}, {
        isolationLevel: "serializable",
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        "BEGIN ISOLATION LEVEL SERIALIZABLE"
      );
    });

    it("should support read-only option", async () => {
      await adapter.transaction(async () => {}, {
        readOnly: true,
      });

      expect(mockClient.query).toHaveBeenCalledWith("BEGIN READ ONLY");
    });

    it("should support isolation level with read-only", async () => {
      await adapter.transaction(async () => {}, {
        isolationLevel: "repeatable read",
        readOnly: true,
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
      );
    });

    it("should set statement timeout when specified", async () => {
      await adapter.transaction(async () => {}, {
        timeoutMs: 5000,
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        "SET LOCAL statement_timeout = 5000"
      );
    });

    describe("retry logic", () => {
      it("should retry on serialization failure (40001)", async () => {
        const serializationError = new Error(
          "serialization failure"
        ) as PgErrorLike;
        serializationError.code = "40001";

        let callCount = 0;
        const callback = vi.fn().mockImplementation(async () => {
          callCount++;
          if (callCount === 1) {
            throw serializationError;
          }
          return "success";
        });

        const result = await adapter.transaction(callback, { retryCount: 1 });

        expect(result).toBe("success");
        expect(callback).toHaveBeenCalledTimes(2);
      });

      it("should retry on deadlock (40P01)", async () => {
        const deadlockError = new Error("deadlock detected") as PgErrorLike;
        deadlockError.code = "40P01";

        let callCount = 0;
        const callback = vi.fn().mockImplementation(async () => {
          callCount++;
          if (callCount === 1) {
            throw deadlockError;
          }
          return "success";
        });

        const result = await adapter.transaction(callback, { retryCount: 1 });

        expect(result).toBe("success");
        expect(callback).toHaveBeenCalledTimes(2);
      });

      it("should not retry non-retryable errors", async () => {
        const uniqueError = new Error("unique violation") as PgErrorLike;
        uniqueError.code = "23505";

        const callback = vi.fn().mockRejectedValue(uniqueError);

        await expect(
          adapter.transaction(callback, { retryCount: 3 })
        ).rejects.toMatchObject({ code: "23505" });

        expect(callback).toHaveBeenCalledTimes(1);
      });

      it("should respect retryCount limit", async () => {
        const serializationError = new Error(
          "serialization failure"
        ) as PgErrorLike;
        serializationError.code = "40001";

        const callback = vi.fn().mockRejectedValue(serializationError);

        await expect(
          adapter.transaction(callback, { retryCount: 2 })
        ).rejects.toMatchObject({ code: "40001" });

        // 1 initial + 2 retries = 3 total attempts
        expect(callback).toHaveBeenCalledTimes(3);
      });
    });
  });

  describe("TransactionContext", () => {
    beforeEach(async () => {
      await adapter.connect();
      mockClient.query.mockResolvedValue({ rows: [], rowCount: 0 });
    });

    it("should provide execute method", async () => {
      mockClient.query
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 1 }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      await adapter.transaction(async ctx => {
        const result = await ctx.execute("SELECT * FROM users");
        expect(result).toEqual([{ id: 1 }]);
      });
    });

    it("should provide insert method with RETURNING", async () => {
      adapter.setTableResolver(holdsEveryTable);
      mockClient.query
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 1, name: "test" }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      await adapter.transaction(async ctx => {
        const result = await ctx.insert("users", { name: "test" });
        expect(result).toEqual({ id: 1, name: "test" });
      });
    });

    // TransactionContext CRUD methods delegate to the adapter which requires
    // a TableResolver (schema registry). Since mock adapters don't have one,
    // we verify the methods exist as functions on the context object instead.
    it("should provide CRUD methods on transaction context", async () => {
      await adapter.transaction(async ctx => {
        expect(typeof ctx.select).toBe("function");
        expect(typeof ctx.selectOne).toBe("function");
        expect(typeof ctx.update).toBe("function");
        expect(typeof ctx.delete).toBe("function");
        expect(typeof ctx.upsert).toBe("function");
        expect(typeof ctx.execute).toBe("function");
        expect(typeof ctx.insert).toBe("function");
      });
    });

    // `ctx.db.transaction` hands a plugin's `query` reads this handle. The
    // transaction's `getDrizzle()` has no relations, so its `query` namespace is
    // empty; the adapter's pooled `getDrizzle(relations)` is a different connection and
    // cannot see the transaction's uncommitted writes.
    it("getDrizzle and drizzleWithRelations run on the transaction's client, each memoized", async () => {
      const notes = pgTable("notes", { id: integer("id").primaryKey() });
      const first = defineRelations({ notes });
      const second = defineRelations({ notes });
      type Handle = { query: Record<string, unknown>; $client: unknown };

      await adapter.transaction(async ctx => {
        const bare = ctx.getDrizzle<Handle>();
        const relational = ctx.drizzleWithRelations<Handle>(first);

        expect(relational.query.notes).toBeDefined();
        expect(bare.query?.notes).toBeUndefined();
        // The leased client, not the pool.
        expect(relational.$client).toBe(mockClient);
        expect(relational.$client).toBe(bare.$client);

        expect(ctx.drizzleWithRelations(first)).toBe(relational);
        expect(ctx.drizzleWithRelations(second)).not.toBe(relational);
        // The bare instance the delegated CRUD uses is unchanged.
        expect(ctx.getDrizzle()).toBe(bare);
      });
    });

    it("should provide savepoint method", async () => {
      await adapter.transaction(async ctx => {
        await ctx.savepoint!("my_savepoint");
      });

      expect(mockClient.query).toHaveBeenCalledWith('SAVEPOINT "my_savepoint"');
    });

    it("should provide rollbackToSavepoint method", async () => {
      await adapter.transaction(async ctx => {
        await ctx.savepoint!("my_savepoint");
        await ctx.rollbackToSavepoint!("my_savepoint");
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        'ROLLBACK TO SAVEPOINT "my_savepoint"'
      );
    });

    it("should provide releaseSavepoint method", async () => {
      await adapter.transaction(async ctx => {
        await ctx.savepoint!("my_savepoint");
        await ctx.releaseSavepoint!("my_savepoint");
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        'RELEASE SAVEPOINT "my_savepoint"'
      );
    });
  });

  describe("insertMany() optimization", () => {
    beforeEach(async () => {
      await adapter.connect();
    });

    it("should return empty array for empty data", async () => {
      const result = await adapter.insertMany("users", []);
      expect(result).toEqual([]);
    });

    // insertMany delegates to insert which requires a TableResolver (schema
    // registry). With a mock adapter the table won't be found, so we expect
    // the schema registry error for a single-record insert.
    it("should reject single INSERT when no TableResolver is set", async () => {
      await expect(
        adapter.insertMany("users", [{ name: "test" }], { returning: "*" })
      ).rejects.toThrow(/not found in schema registry/);
    });

    it("should use multi-row INSERT for multiple records", async () => {
      adapter.setTableResolver(holdsEveryTable);
      mockClient.query.mockResolvedValueOnce({
        rows: [
          { id: 1, name: "a" },
          { id: 2, name: "b" },
          { id: 3, name: "c" },
        ],
      });

      await adapter.insertMany(
        "users",
        [{ name: "a" }, { name: "b" }, { name: "c" }],
        { returning: "*" }
      );

      // Should use multi-row VALUES clause
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringMatching(/VALUES \(\$1\), \(\$2\), \(\$3\)/),
        ["a", "b", "c"]
      );
    });

    it("should include RETURNING clause", async () => {
      adapter.setTableResolver(holdsEveryTable);
      mockClient.query.mockResolvedValueOnce({
        rows: [{ id: 1 }, { id: 2 }],
      });

      await adapter.insertMany("users", [{ name: "a" }, { name: "b" }], {
        returning: ["id"],
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('RETURNING "id"'),
        expect.any(Array)
      );
    });
  });

  describe("Pool Configuration", () => {
    it("should use URL connection string", async () => {
      const adapter = new PostgresAdapter({
        url: "postgres://user:pass@host:5432/db",
      });
      await adapter.connect();

      expect(MockPool.lastConfig).toMatchObject({
        connectionString: "postgres://user:pass@host:5432/db",
      });
    });

    it("should use explicit connection options", async () => {
      const adapter = new PostgresAdapter({
        host: "localhost",
        port: 5432,
        database: "testdb",
        user: "testuser",
        password: "testpass",
      });
      await adapter.connect();

      expect(MockPool.lastConfig).toMatchObject({
        host: "localhost",
        port: 5432,
        database: "testdb",
        user: "testuser",
        password: "testpass",
      });
    });

    it("should apply pool configuration", async () => {
      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        pool: {
          min: 5,
          max: 25,
          idleTimeoutMs: 60000,
          connectionTimeoutMs: 5000,
        },
      });
      await adapter.connect();

      expect(MockPool.lastConfig).toMatchObject({
        min: 5,
        max: 25,
        idleTimeoutMillis: 60000,
        connectionTimeoutMillis: 5000,
      });
    });

    it("should apply SSL configuration", async () => {
      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        ssl: {
          rejectUnauthorized: true,
          ca: "cert-content",
        },
      });
      await adapter.connect();

      expect(MockPool.lastConfig?.ssl).toMatchObject({
        rejectUnauthorized: true,
        ca: "cert-content",
      });
    });

    it("should apply PostgreSQL-specific options", async () => {
      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        applicationName: "my-app",
        statementTimeout: 30000,
        queryTimeout: 60000,
      });
      await adapter.connect();

      expect(MockPool.lastConfig).toMatchObject({
        application_name: "my-app",
        statement_timeout: 30000,
        query_timeout: 60000,
      });
    });
  });

  describe("statement timeout at connect", () => {
    // A statement timeout travels as a startup parameter, which a stock
    // transaction-mode pooler refuses, so the adapter sends one only when the
    // config asks for it.
    it.each([
      ["a standard server", "postgres://user:pass@localhost:5432/db"],
      ["Neon", "postgres://user:pass@ep-cool-x.us-east-2.aws.neon.tech/db"],
      [
        "Supabase",
        "postgres://postgres.ref:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ],
    ])("sends none of its own to %s", async (_provider, url) => {
      await new PostgresAdapter({ url }).connect();

      expect(MockPool.lastConfig).not.toHaveProperty("statement_timeout");
    });

    it("sends the one the config sets", async () => {
      await new PostgresAdapter({
        url: "postgres://user:pass@ep-cool-x.us-east-2.aws.neon.tech/db",
        statementTimeout: 5000,
      }).connect();

      expect(MockPool.lastConfig?.statement_timeout).toBe(5000);
    });

    it("sends none for statementTimeout: 0", async () => {
      await new PostgresAdapter({
        url: "postgres://user:pass@ep-cool-x.us-east-2.aws.neon.tech/db",
        statementTimeout: 0,
      }).connect();

      expect(MockPool.lastConfig).not.toHaveProperty("statement_timeout");
    });
  });

  describe("provider detection reads the host", () => {
    // Neon's and Supabase's defaults differ from a standard server's in the
    // pool size and in SSL, which is how each case tells them apart.
    const neonLike = { max: 5, ssl: { rejectUnauthorized: true } };

    it("ignores a provider's name in the user, the password or the database name", async () => {
      await new PostgresAdapter({
        url: "postgres://neon.reader:supabase.co@db.example.com:5432/neon.archive",
      }).connect();

      expect(MockPool.lastConfig).toMatchObject({ max: 10 });
      expect(MockPool.lastConfig).not.toHaveProperty("ssl");
    });

    it("detects Neon from the host option when no URL is given", async () => {
      await new PostgresAdapter({
        host: "ep-cool-x-pooler.us-east-2.aws.neon.tech",
        database: "neondb",
        user: "app",
        password: "secret",
      }).connect();

      expect(MockPool.lastConfig).toMatchObject(neonLike);
    });

    it("detects Neon from the URL's host", async () => {
      await new PostgresAdapter({
        url: "postgres://app:secret@ep-cool-x.us-east-2.aws.neon.tech/neondb",
      }).connect();

      expect(MockPool.lastConfig).toMatchObject(neonLike);
    });
  });

  describe("pool.maxLifetimeMs", () => {
    it("closes a connection once it is that old, as pg-pool's maxLifetimeSeconds", async () => {
      await new PostgresAdapter({
        url: "postgres://localhost/db",
        pool: { maxLifetimeMs: 1_800_000 },
      }).connect();

      expect(MockPool.lastConfig?.maxLifetimeSeconds).toBe(1800);
    });

    it("keeps a lifetime under a second, which pg-pool times in milliseconds", async () => {
      await new PostgresAdapter({
        url: "postgres://localhost/db",
        pool: { maxLifetimeMs: 1500 },
      }).connect();

      expect(MockPool.lastConfig?.maxLifetimeSeconds).toBe(1.5);
    });

    it.each([[undefined], [0]])(
      "leaves the lifetime unbounded for %s",
      async maxLifetimeMs => {
        await new PostgresAdapter({
          url: "postgres://localhost/db",
          pool: { maxLifetimeMs },
        }).connect();

        expect(MockPool.lastConfig).not.toHaveProperty("maxLifetimeSeconds");
      }
    );
  });

  describe("executeQuery() retries only before the statement is sent", () => {
    const insert = "INSERT INTO notes (body) VALUES ($1)";

    /** How many times `sql` reached a connection. */
    function sent(sql: string): number {
      return mockClient.query.mock.calls.filter(([text]) => text === sql)
        .length;
    }

    it("sends a statement once when its connection fails while it runs", async () => {
      await adapter.connect();
      const reset = Object.assign(new Error("read ECONNRESET"), {
        code: "ECONNRESET",
      });
      mockClient.query.mockRejectedValueOnce(reset);

      await expect(adapter.executeQuery(insert, ["a"])).rejects.toMatchObject({
        code: "ECONNRESET",
      });
      // A retry would write the row a second time if the first had committed
      // before the connection broke.
      expect(sent(insert)).toBe(1);
    });

    it("destroys the client a failed statement ran on, as pg-pool's own query does", async () => {
      await adapter.connect();
      const reset = Object.assign(new Error("read ECONNRESET"), {
        code: "ECONNRESET",
      });
      mockClient.query.mockRejectedValueOnce(reset);

      await expect(adapter.executeQuery(insert, ["a"])).rejects.toBeDefined();

      expect(mockClient.release).toHaveBeenLastCalledWith(reset);
    });

    it("retries a checkout that failed before anything was sent, and says so on the logger", async () => {
      const logger = { warn: vi.fn(), info: vi.fn(), query: vi.fn() };
      const logged = new PostgresAdapter({ ...testConfig, logger });
      await logged.connect();
      mockPool.connect.mockRejectedValueOnce(
        Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        })
      );
      mockClient.query.mockResolvedValueOnce({ rows: [{ id: 1 }] });

      await expect(logged.executeQuery(insert, ["a"])).resolves.toEqual([
        { id: 1 },
      ]);
      expect(sent(insert)).toBe(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("ECONNREFUSED")
      );
    });
  });

  describe("a startup parameter a pooler refused", () => {
    /** PgBouncer's answer to one it neither tracks nor ignores. */
    function refusal(message: string) {
      return Object.assign(new Error(message), {
        code: "08P01",
        severity: "FATAL",
      });
    }

    it("names statement_timeout, why it was sent, and both fixes", async () => {
      mockPool.connect.mockRejectedValueOnce(
        refusal("unsupported startup parameter: statement_timeout")
      );
      const timed = new PostgresAdapter({
        ...testConfig,
        statementTimeout: 15000,
      });

      const error: unknown = await timed.connect().catch(e => e);

      expect(error).toMatchObject({
        kind: "connection",
        code: "08P01",
        detail: "unsupported startup parameter: statement_timeout",
      });
      const message = (error as Error).message;
      expect(message).toContain('"statement_timeout"');
      expect(message).toContain("`statementTimeout` is set");
      expect(message).toContain("ALTER ROLE <role> SET statement_timeout");
      expect(message).toContain("track_extra_parameters = statement_timeout");
      expect(timed.isConnected()).toBe(false);
    });

    it("names search_path inside options, the configured schema, and both fixes", async () => {
      mockPool.connect.mockRejectedValueOnce(
        refusal("unsupported startup parameter in options: search_path")
      );
      const pathed = new PostgresAdapter({ ...testConfig, schema: "cms" });

      const message = String(
        ((await pathed.connect().catch(e => e)) as Error).message
      );

      expect(message).toContain('"search_path"');
      expect(message).toContain("`schema` is set");
      expect(message).toContain("ALTER ROLE <role> SET search_path = cms");
      expect(message).toContain("ignore_startup_parameters = options");
    });

    it("says a parameter the adapter does not send came from elsewhere", async () => {
      mockPool.connect.mockRejectedValueOnce(
        refusal("unsupported startup parameter in options: lock_timeout")
      );

      const message = String(
        ((await adapter.connect().catch(e => e)) as Error).message
      );

      expect(message).toContain('"lock_timeout"');
      expect(message).toContain("The adapter does not send it");
      expect(message).toContain("track_extra_parameters = lock_timeout");
    });
  });

  describe("connect checks the configured schema took effect", () => {
    /** The server answers `current_schema()` with `schema`, whatever was asked for. */
    function serverSchemaIs(schema: string | null) {
      const answer = mockClient.query.getMockImplementation();
      mockClient.query.mockImplementation((sql: string, params?: unknown[]) =>
        typeof sql === "string" && sql.includes("current_schema()")
          ? Promise.resolve({ rows: [{ schema }] })
          : answer?.(sql, params)
      );
    }

    it("fails, naming both schemas and the role-level fix, when search_path was dropped", async () => {
      serverSchemaIs("public");
      const pathed = new PostgresAdapter({ ...testConfig, schema: "cms" });

      const error: unknown = await pathed.connect().catch(e => e);

      expect(error).toMatchObject({ kind: "connection" });
      const message = (error as Error).message;
      expect(message).toContain('current schema is "public"');
      expect(message).toContain('configured schema "cms"');
      expect(message).toContain("ALTER ROLE <role> SET search_path = cms");
      expect(pathed.isConnected()).toBe(false);
      expect(mockPool.end).toHaveBeenCalled();
    });

    it("fails when no schema on the path is usable", async () => {
      serverSchemaIs(null);
      const pathed = new PostgresAdapter({ ...testConfig, schema: "cms" });

      await expect(pathed.connect()).rejects.toThrow(
        /current schema is none, not the configured schema "cms"/
      );
    });

    it("connects when the server uses the configured schema", async () => {
      const pathed = new PostgresAdapter({ ...testConfig, schema: "cms" });

      await expect(pathed.connect()).resolves.toBeUndefined();
      expect(mockClient.query).toHaveBeenCalledWith(
        "SELECT current_schema() AS schema"
      );
    });

    it("asks nothing when no schema is configured", async () => {
      await adapter.connect();

      expect(mockClient.query).not.toHaveBeenCalledWith(
        "SELECT current_schema() AS schema"
      );
    });
  });

  describe("Logger Integration", () => {
    it("should call logger.query on successful query", async () => {
      const logger = {
        query: vi.fn(),
      };

      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        logger,
      });

      await adapter.connect();
      mockClient.query.mockResolvedValueOnce({ rows: [] });

      await adapter.executeQuery("SELECT 1");

      expect(logger.query).toHaveBeenCalledWith(
        "SELECT 1",
        [],
        expect.any(Number)
      );
    });

    it("should call logger.info on connect", async () => {
      const logger = {
        info: vi.fn(),
      };

      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        logger,
      });

      await adapter.connect();

      expect(logger.info).toHaveBeenCalledWith(
        "PostgreSQL connection established",
        expect.any(Object)
      );
    });

    it("should call logger.info on disconnect", async () => {
      const logger = {
        info: vi.fn(),
      };

      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        logger,
      });

      await adapter.connect();
      await adapter.disconnect();

      expect(logger.info).toHaveBeenCalledWith("PostgreSQL connection closed");
    });

    it("should call logger.error on pool error", async () => {
      const logger = {
        error: vi.fn(),
      };

      const adapter = new PostgresAdapter({
        url: "postgres://localhost/db",
        logger,
      });

      await adapter.connect();

      // Simulate pool error event
      const errorHandler = mockPool.on.mock.calls.find(
        (call: unknown[]) => call[0] === "error"
      )?.[1];
      expect(errorHandler).toBeDefined();

      const testError = new Error("idle client error");
      errorHandler(testError);

      expect(logger.error).toHaveBeenCalledWith(testError, expect.any(Object));
    });
  });

  describe("Happy Eyeballs cross-region fix", () => {
    // Why: Node 20+ defaults net.setDefaultAutoSelectFamilyAttemptTimeout to
    // 250ms. For consumers >250ms RTT from their DB (transcontinental cloud
    // databases — e.g. Neon Singapore from Pakistan ~310ms) every TCP attempt
    // gets killed mid-handshake and pg surfaces ETIMEDOUT after exhausting
    // every resolved address. The adapter bumps the floor to 5000ms on first
    // connect() so the per-address budget fits a realistic transcontinental
    // RTT.
    //
    // We can't vi.spyOn(net.*) because Node ESM exports are frozen. Instead
    // we assert the observable global state: after connect(), the Happy
    // Eyeballs timeout is at least 5000ms.
    it("raises the Happy Eyeballs per-address timeout to at least 5000ms on first connect()", async () => {
      const net = await import("node:net");

      // Force the global back down so the patch must fire. Skip the test
      // entirely on Node versions that lack the API (< 20).
      if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout !== "function") {
        return;
      }
      net.setDefaultAutoSelectFamilyAttemptTimeout(250);

      // applyHappyEyeballsTimeoutOnce uses a module-scoped flag so the
      // patch fires once per worker. Reset modules so the next import
      // starts the flag at false.
      vi.resetModules();
      const { PostgresAdapter: FreshAdapter } = await import("../index");
      const adapter = new FreshAdapter({
        url: "postgres://user:pass@localhost:5432/db",
      });
      await adapter.connect();

      const current = net.getDefaultAutoSelectFamilyAttemptTimeout();
      expect(current).toBeGreaterThanOrEqual(5000);
    });

    it("does not lower an already-higher value set by another caller", async () => {
      const net = await import("node:net");
      if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout !== "function") {
        return;
      }
      // Pre-set a higher floor than our 5000ms — the patch must leave it.
      net.setDefaultAutoSelectFamilyAttemptTimeout(10000);

      vi.resetModules();
      const { PostgresAdapter: FreshAdapter } = await import("../index");
      const adapter = new FreshAdapter({
        url: "postgres://user:pass@localhost:5432/db",
      });
      await adapter.connect();

      const current = net.getDefaultAutoSelectFamilyAttemptTimeout();
      expect(current).toBe(10000);
    });
  });
});

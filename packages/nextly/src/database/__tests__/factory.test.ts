import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("createAdapter — env-driven pool config", () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    // Wipe any stray DB_POOL_* values from the host env that the env.ts
    // zod schema would otherwise pick up. The zod schema applies defaults
    // when keys are absent, so deleting is the right way to test "user
    // hasn't set them".
    delete process.env.DB_POOL_MAX;
    delete process.env.DB_POOL_MIN;
    delete process.env.DB_POOL_IDLE_TIMEOUT;
    delete process.env.DB_POOL_CONNECTION_TIMEOUT;
    delete process.env.DB_QUERY_TIMEOUT;
    delete process.env.DB_DIALECT;
    delete process.env.DATABASE_URL;
    vi.resetModules();
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("forwards DB_POOL_MAX/DB_POOL_MIN/DB_POOL_IDLE_TIMEOUT/DB_QUERY_TIMEOUT to adapter config", async () => {
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.DB_POOL_MAX = "17";
    process.env.DB_POOL_MIN = "3";
    process.env.DB_POOL_IDLE_TIMEOUT = "12345";
    process.env.DB_QUERY_TIMEOUT = "6789";

    const createPostgresAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockResolvedValue(undefined),
    });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));

    const { createAdapterFromEnv } = await import("../factory");
    await createAdapterFromEnv();

    expect(createPostgresAdapter).toHaveBeenCalledTimes(1);
    const cfg = createPostgresAdapter.mock.calls[0][0];
    expect(cfg.pool).toMatchObject({
      max: 17,
      min: 3,
      idleTimeoutMs: 12345,
    });
    expect(cfg.queryTimeout).toBe(6789);
  });

  it("explicit config.pool overrides env vars", async () => {
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.DB_POOL_MAX = "17";

    const createPostgresAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockResolvedValue(undefined),
    });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));

    const { createAdapter } = await import("../factory");
    await createAdapter({ type: "postgresql", pool: { max: 99 } });
    expect(createPostgresAdapter.mock.calls[0][0].pool.max).toBe(99);
  });

  it("gives the adapter made from the environment the pool a start asks for, over DB_POOL_*", async () => {
    // The Proxy's start in a serverless function asks for one connection,
    // whatever the app's functions are given.
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.DB_POOL_MAX = "17";
    process.env.DB_POOL_IDLE_TIMEOUT = "12345";

    const createPostgresAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockResolvedValue(undefined),
    });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));

    const { createAdapterFromEnv } = await import("../factory");
    await createAdapterFromEnv({ pool: { max: 1, idleTimeoutMs: 1000 } });

    expect(createPostgresAdapter.mock.calls[0][0].pool).toMatchObject({
      max: 1,
      idleTimeoutMs: 1000,
    });
  });

  it("falls through to undefined when env vars are unset, letting adapter defaults apply", async () => {
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    // No DB_POOL_* env vars set — they're optional schemas now.

    const createPostgresAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockResolvedValue(undefined),
    });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));

    const { createAdapterFromEnv } = await import("../factory");
    await createAdapterFromEnv();

    expect(createPostgresAdapter).toHaveBeenCalledTimes(1);
    const cfg = createPostgresAdapter.mock.calls[0][0];
    // The factory should pass `pool: { max: undefined, min: undefined, idleTimeoutMs: undefined }`
    // so the Postgres adapter's `??` cascade falls through to its own
    // provider defaults (min: 0 for Neon cold-start, etc.).
    expect(cfg.pool.max).toBeUndefined();
    expect(cfg.pool.min).toBeUndefined();
    expect(cfg.pool.idleTimeoutMs).toBeUndefined();
    expect(cfg.pool.connectionTimeoutMs).toBeUndefined();
    expect(cfg.queryTimeout).toBeUndefined();
  });

  it("forwards DB_POOL_CONNECTION_TIMEOUT as the pool's wait for a connection, under an explicit one", async () => {
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.DB_POOL_CONNECTION_TIMEOUT = "40000";

    const createPostgresAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockResolvedValue(undefined),
    });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));

    const { createAdapter, createAdapterFromEnv } = await import("../factory");
    await createAdapterFromEnv();
    expect(
      createPostgresAdapter.mock.calls[0][0].pool.connectionTimeoutMs
    ).toBe(40000);
    // Only its own field: the others stay unset for the adapter's defaults.
    expect(createPostgresAdapter.mock.calls[0][0].pool.max).toBeUndefined();

    await createAdapter({
      type: "postgresql",
      pool: { connectionTimeoutMs: 12345 },
    });
    expect(
      createPostgresAdapter.mock.calls[1][0].pool.connectionTimeoutMs
    ).toBe(12345);
  });

  it("refuses a DB_POOL_CONNECTION_TIMEOUT under one second", async () => {
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.DB_POOL_CONNECTION_TIMEOUT = "500";
    // An adapter that would connect, so only the setting can refuse.
    vi.doMock("@nextlyhq/adapter-postgres", () => ({
      createPostgresAdapter: vi.fn().mockReturnValue({
        connect: vi.fn().mockResolvedValue(undefined),
      }),
    }));

    const { createAdapterFromEnv } = await import("../factory");
    await expect(createAdapterFromEnv()).rejects.toThrow(
      "Invalid environment configuration"
    );
  });

  it("preserves caller-supplied pool fields not covered by env vars (e.g. connectionTimeoutMs)", async () => {
    process.env.DB_DIALECT = "postgresql";
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";

    const createPostgresAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockResolvedValue(undefined),
    });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));

    const { createAdapter } = await import("../factory");
    await createAdapter({
      type: "postgresql",
      pool: { connectionTimeoutMs: 12345 },
    });

    expect(createPostgresAdapter).toHaveBeenCalledTimes(1);
    expect(
      createPostgresAdapter.mock.calls[0][0].pool.connectionTimeoutMs
    ).toBe(12345);
  });
});

describe("createAdapter — a PostgreSQL schema other than public", () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    delete process.env.DB_DIALECT;
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    vi.resetModules();
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function mockPostgres() {
    const connect = vi.fn().mockResolvedValue(undefined);
    const createPostgresAdapter = vi.fn().mockReturnValue({ connect });
    vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));
    return { createPostgresAdapter, connect };
  }

  it("builds the adapter in a named schema", async () => {
    // The schema is honoured: the adapter is built with it, which sets it as
    // every connection's `search_path` and creates it when it is missing.
    const { createPostgresAdapter, connect } = mockPostgres();
    const { createAdapterFromEnv } = await import("../factory");

    await createAdapterFromEnv({ schema: "cms" });

    expect(createPostgresAdapter).toHaveBeenCalledWith(
      expect.objectContaining({ schema: "cms" })
    );
    expect(connect).toHaveBeenCalled();
  });

  it("refuses an unusable name before an adapter is built or connected", async () => {
    // Connecting with a schema runs CREATE SCHEMA, so a refusal after connect
    // would already have changed the database it is refusing to use.
    const { createPostgresAdapter, connect } = mockPostgres();
    const { createAdapterFromEnv } = await import("../factory");
    const { NextlyError } = await import("../../errors/nextly-error");

    const error = await createAdapterFromEnv({ schema: "Tenant-A" }).catch(
      (caught: unknown) => caught
    );

    expect(NextlyError.isCode(error, "VALIDATION_ERROR")).toBe(true);
    expect(createPostgresAdapter).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([["public"], [undefined]])(
    "still builds the adapter for %s",
    async schema => {
      // The control: the refusal is about the name, not about the option
      // being present at all.
      const { createPostgresAdapter } = mockPostgres();
      const { createAdapterFromEnv } = await import("../factory");

      await createAdapterFromEnv(schema === undefined ? undefined : { schema });

      expect(createPostgresAdapter).toHaveBeenCalledTimes(1);
    }
  );
});

describe("createAdapter — a SQLite driver that cannot be loaded", () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    delete process.env.DB_DIALECT;
    delete process.env.DATABASE_URL;
    vi.resetModules();
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  /** The adapter's `connect()` failing with `cause`, wrapped as the adapter wraps it. */
  function sqliteAdapterFailingWith(cause: Error) {
    const wrapped = new Error(cause.message, { cause });
    wrapped.name = "DatabaseError";
    const createSqliteAdapter = vi.fn().mockReturnValue({
      connect: vi.fn().mockRejectedValue(wrapped),
    });
    vi.doMock("@nextlyhq/adapter-sqlite", () => ({ createSqliteAdapter }));
    return wrapped;
  }

  it("says the driver was never built, with the command, instead of the bindings package's paths", async () => {
    sqliteAdapterFailingWith(
      new Error(
        "Could not locate the bindings file. Tried:\n → /app/node_modules/better-sqlite3/build/better_sqlite3.node"
      )
    );
    const { createAdapter } = await import("../factory");
    const { NextlyError } = await import("../../errors/nextly-error");

    const thrown = await createAdapter({
      type: "sqlite",
      url: "file:./data/test.db",
    }).catch((error: unknown) => error);

    expect(NextlyError.is(thrown)).toBe(true);
    expect(NextlyError.is(thrown) ? thrown.logMessage : thrown).toContain(
      "pnpm approve-builds better-sqlite3"
    );
  });

  it("throws any other SQLite connect failure as it was", async () => {
    const wrapped = sqliteAdapterFailingWith(
      new Error("unable to open database file")
    );
    const { createAdapter } = await import("../factory");

    await expect(
      createAdapter({ type: "sqlite", url: "file:./data/test.db" })
    ).rejects.toBe(wrapped);
  });
});

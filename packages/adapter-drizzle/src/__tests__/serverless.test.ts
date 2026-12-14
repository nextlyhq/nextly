// The pool defaults and the pool attaching both adapters use on Vercel. The
// adapters' own tests hold that each one wires these in; these hold what the
// shared pieces answer, the warning for a missing package included.
import { describe, expect, it, vi } from "vitest";

import {
  BUILD_POOL_CONNECTION_TIMEOUT_MS,
  SERVERLESS_POOL_DEFAULTS,
  currentPoolRuntime,
  isVercelFunction,
  loadVercelPoolAttacher,
  poolDefaultsFor,
} from "../serverless";

const onVercel = { VERCEL: "1" };

function recordingLogger() {
  return { warn: vi.fn(), info: vi.fn() };
}

describe("isVercelFunction", () => {
  it("is true when Vercel sets VERCEL", () => {
    expect(isVercelFunction({ VERCEL: "1" })).toBe(true);
  });

  it("is false when VERCEL is unset or empty", () => {
    expect(isVercelFunction({})).toBe(false);
    expect(isVercelFunction({ VERCEL: "" })).toBe(false);
  });
});

describe("SERVERLESS_POOL_DEFAULTS", () => {
  it("is a small pool that keeps no connection open, closes idle ones after 5 s, and waits 5 s for one", () => {
    expect(SERVERLESS_POOL_DEFAULTS).toEqual({
      max: 3,
      min: 0,
      idleTimeoutMs: 5000,
      connectionTimeoutMs: 5000,
    });
  });
});

describe("currentPoolRuntime", () => {
  it("reads Vercel from VERCEL and the build from NEXT_PHASE", () => {
    expect(currentPoolRuntime({})).toEqual({ vercel: false, build: false });
    expect(currentPoolRuntime(onVercel)).toEqual({
      vercel: true,
      build: false,
    });
    expect(
      currentPoolRuntime({ ...onVercel, NEXT_PHASE: "phase-production-build" })
    ).toEqual({ vercel: true, build: true });
    // Another phase, such as the production server's, is not the build.
    expect(
      currentPoolRuntime({ NEXT_PHASE: "phase-production-server" })
    ).toEqual({ vercel: false, build: false });
  });
});

describe("poolDefaultsFor", () => {
  const server = {
    max: 10,
    min: 0,
    idleTimeoutMs: 30000,
    connectionTimeoutMs: 15000,
  };

  it("gives a long-running server its own defaults", () => {
    expect(poolDefaultsFor(server, { vercel: false, build: false })).toEqual(
      server
    );
  });

  it("gives a Vercel function today's serverless pool, with its 5 s wait", () => {
    expect(poolDefaultsFor(server, { vercel: true, build: false })).toEqual(
      SERVERLESS_POOL_DEFAULTS
    );
  });

  it("waits 30 s or more and under 60 s inside next build, keeping the size of where it runs", () => {
    expect(BUILD_POOL_CONNECTION_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
    expect(BUILD_POOL_CONNECTION_TIMEOUT_MS).toBeLessThan(60_000);
    expect(poolDefaultsFor(server, { vercel: true, build: true })).toEqual({
      ...SERVERLESS_POOL_DEFAULTS,
      connectionTimeoutMs: BUILD_POOL_CONNECTION_TIMEOUT_MS,
    });
    expect(poolDefaultsFor(server, { vercel: false, build: true })).toEqual({
      ...server,
      connectionTimeoutMs: BUILD_POOL_CONNECTION_TIMEOUT_MS,
    });
  });

  it("never waits less than the floor a database needs to open a connection", () => {
    expect(
      poolDefaultsFor(server, { vercel: true, build: false }, 20000)
        .connectionTimeoutMs
    ).toBe(20000);
    // A floor below the build's wait leaves the build's.
    expect(
      poolDefaultsFor(server, { vercel: true, build: true }, 20000)
        .connectionTimeoutMs
    ).toBe(BUILD_POOL_CONNECTION_TIMEOUT_MS);
  });
});

describe("loadVercelPoolAttacher", () => {
  it("loads nothing and attaches nothing off Vercel", async () => {
    const load = vi.fn();
    const logger = recordingLogger();

    const attach = await loadVercelPoolAttacher({
      load,
      dialect: "PostgreSQL",
      logger,
      env: {},
    });

    expect(attach).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("hands the pool to attachDatabasePool on Vercel", async () => {
    const attachDatabasePool = vi.fn();
    const pool = { on: () => {} };

    const attach = await loadVercelPoolAttacher({
      load: () => Promise.resolve({ attachDatabasePool }),
      dialect: "PostgreSQL",
      env: onVercel,
    });
    attach?.(pool);

    expect(attachDatabasePool).toHaveBeenCalledTimes(1);
    expect(attachDatabasePool).toHaveBeenCalledWith(pool);
  });

  it("reads attachDatabasePool from a CommonJS default export", async () => {
    const attachDatabasePool = vi.fn();

    const attach = await loadVercelPoolAttacher({
      load: () => Promise.resolve({ default: { attachDatabasePool } }),
      dialect: "PostgreSQL",
      env: onVercel,
    });
    attach?.({});

    expect(attachDatabasePool).toHaveBeenCalledTimes(1);
  });

  it("warns once, naming the package to install, when it is not installed", async () => {
    const logger = recordingLogger();
    const missing = Object.assign(
      new Error("Cannot find package '@vercel/functions'"),
      { code: "ERR_MODULE_NOT_FOUND" }
    );

    const attach = await loadVercelPoolAttacher({
      load: () => Promise.reject(missing),
      dialect: "PostgreSQL",
      logger,
      env: onVercel,
    });

    expect(attach).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message] = logger.warn.mock.calls[0] ?? [];
    expect(message).toContain("@vercel/functions");
    expect(message).toContain("PostgreSQL");
    expect(message).toContain("Cannot find package '@vercel/functions'");
  });

  it("warns on the console when the adapter was given no logger", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const attach = await loadVercelPoolAttacher({
        load: () => Promise.reject(new Error("not installed")),
        dialect: "MySQL",
        env: onVercel,
      });

      expect(attach).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("@vercel/functions");
    } finally {
      warn.mockRestore();
    }
  });

  it("warns when the installed version has no attachDatabasePool", async () => {
    const logger = recordingLogger();

    const attach = await loadVercelPoolAttacher({
      load: () => Promise.resolve({ waitUntil: () => {} }),
      dialect: "PostgreSQL",
      logger,
      env: onVercel,
    });

    expect(attach).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toContain("attachDatabasePool");
  });

  it("warns rather than throws when attachDatabasePool refuses the pool", async () => {
    const logger = recordingLogger();
    const attach = await loadVercelPoolAttacher({
      load: () =>
        Promise.resolve({
          attachDatabasePool: () => {
            throw new Error("Unsupported database pool type");
          },
        }),
      dialect: "MySQL",
      logger,
      env: onVercel,
    });

    expect(() => attach?.({})).not.toThrow();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toContain(
      "Unsupported database pool type"
    );
  });
});

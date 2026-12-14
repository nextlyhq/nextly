/**
 * A SQLite driver whose compiled file is missing, or was built for another
 * Node.js, is said in plain words with the command that fixes it, rather than
 * as the `bindings` package's list of paths or Node's loader error.
 *
 * The fixtures are the driver's errors as they arrive: the `bindings`
 * package's message (copied from a real run), and Node's `ERR_DLOPEN_FAILED`
 * with its NODE_MODULE_VERSION wording, each wrapped in the SQLite adapter's
 * `DatabaseError` with the driver's error as the cause, as `connect()` throws
 * them. An unrelated SQLite failure, and a missing binding of some other
 * native package, must not be read as either.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import {
  sqliteDriverError,
  sqliteDriverFault,
  sqliteDriverMessage,
} from "../sqlite-driver-build";

const ROOT =
  "/app/node_modules/.pnpm/better-sqlite3@12.11.1/node_modules/better-sqlite3";

/** The `bindings` package's error when no compiled file exists. */
function bindingsNotFound(file = "better_sqlite3.node"): Error {
  const error = new Error(
    "Could not locate the bindings file. Tried:\n" +
      ` → ${ROOT}/build/${file}\n` +
      ` → ${ROOT}/build/Debug/${file}\n` +
      ` → ${ROOT}/build/Release/${file}\n` +
      ` → ${ROOT}/lib/binding/node-v137-darwin-arm64/${file}`
  );
  return error;
}

/** Node's refusal of a file built for another Node.js. */
function builtForOtherNode(): Error {
  const error = new Error(
    `The module '${ROOT}/build/Release/better_sqlite3.node'\n` +
      "was compiled against a different Node.js version using\n" +
      "NODE_MODULE_VERSION 115. This version of Node.js requires\n" +
      "NODE_MODULE_VERSION 137. Please try re-compiling or re-installing\n" +
      "the module (for instance, using `npm rebuild` or `npm install`)."
  ) as Error & { code: string };
  error.code = "ERR_DLOPEN_FAILED";
  return error;
}

/** As the SQLite adapter's `classifyError` wraps a driver error. */
function asAdapterError(cause: Error): Error {
  const error = new Error(cause.message, { cause }) as Error & {
    kind: string;
  };
  error.name = "DatabaseError";
  error.kind = "unknown";
  return error;
}

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sqliteDriverFault", () => {
  it("reads the bindings package's missing-file error as a driver never built", () => {
    expect(sqliteDriverFault(asAdapterError(bindingsNotFound()))).toBe(
      "not-built"
    );
  });

  it("reads Node's NODE_MODULE_VERSION refusal as a driver built for another Node.js", () => {
    expect(sqliteDriverFault(asAdapterError(builtForOtherNode()))).toBe(
      "other-build"
    );
  });

  it("reads an ERR_DLOPEN_FAILED of the driver's file without the version wording", () => {
    const error = new Error(
      `dlopen(${ROOT}/build/Release/better_sqlite3.node, 0x0001): tried: (mach-o file, but is an incompatible architecture)`
    ) as Error & { code: string };
    error.code = "ERR_DLOPEN_FAILED";
    expect(sqliteDriverFault(error)).toBe("other-build");
  });

  it("does not read an unrelated SQLite failure", () => {
    const cantOpen = new Error("unable to open database file") as Error & {
      code: string;
    };
    cantOpen.code = "SQLITE_CANTOPEN";
    expect(sqliteDriverFault(asAdapterError(cantOpen))).toBeUndefined();
    expect(sqliteDriverError(asAdapterError(cantOpen), undefined)).toBe(
      undefined
    );
  });

  it("does not read a missing binding of another native package", () => {
    expect(
      sqliteDriverFault(asAdapterError(bindingsNotFound("other_addon.node")))
    ).toBeUndefined();
  });
});

describe("sqliteDriverError", () => {
  it("names the cause and each manager's fix, pnpm first when none is detected, and keeps the driver's text out of it", () => {
    const error = sqliteDriverError(
      asAdapterError(bindingsNotFound()),
      undefined
    );

    expect(NextlyError.is(error)).toBe(true);
    expect(error?.code).toBe("SERVICE_UNAVAILABLE");
    expect(error?.statusCode).toBe(503);
    const message = error?.logMessage ?? "";
    expect(message).toContain("its driver, better-sqlite3, was never built");
    const lines = message.split("\n").filter(line => /^ {2}\w/.test(line));
    expect(lines.map(line => line.trim().split(":")[0])).toEqual([
      "pnpm",
      "npm",
      "yarn",
      "bun",
    ]);
    expect(message).toContain("pnpm approve-builds better-sqlite3");
    expect(message).toContain("`better-sqlite3: true` under `allowBuilds`");
    expect(message).toContain("npm rebuild better-sqlite3");
    expect(message).toContain("yarn rebuild better-sqlite3");
    expect(message).toContain("bun pm trust better-sqlite3");
    expect(message).not.toContain("Could not locate the bindings file");
    // The driver's own text is kept for the log.
    expect(error?.logContext?.driverError).toContain(
      "Could not locate the bindings file"
    );
    expect(error?.logContext?.reason).toBe("sqlite-driver-not-built");
  });

  it("names the rebuild for a driver built for another Node.js", () => {
    const error = sqliteDriverError(
      asAdapterError(builtForOtherNode()),
      undefined
    );
    const message = error?.logMessage ?? "";
    expect(message).toContain(
      "was built for a different Node.js version or platform"
    );
    expect(message).toContain("pnpm rebuild better-sqlite3");
    expect(message).toContain("npm rebuild better-sqlite3");
    expect(message).not.toContain("approve-builds");
  });

  it("lists the project's own manager first", () => {
    const lines = sqliteDriverMessage("not-built", "npm")
      .split("\n")
      .filter(line => /^ {2}\w/.test(line));
    expect(lines[0]).toBe("  npm (this project): npm rebuild better-sqlite3");
    expect(lines.slice(1).map(line => line.trim().split(":")[0])).toEqual([
      "pnpm",
      "yarn",
      "bun",
    ]);
  });

  it("outside production, answers with the cause and fix and names the start failure", () => {
    const error = sqliteDriverError(asAdapterError(bindingsNotFound()), "pnpm");
    const body = error?.toResponseJSON("req-1");
    expect(body?.message).toBe(error?.logMessage);
    expect(body?.data).toEqual({ startFailure: "sqlite-driver-not-built" });
    expect(body?.message).not.toContain(ROOT);
  });

  it("in production, answers as any unavailable server does, with no detail", () => {
    vi.stubEnv("NODE_ENV", "production");
    const error = sqliteDriverError(asAdapterError(bindingsNotFound()), "pnpm");
    const body = error?.toResponseJSON("req-1");
    expect(body).toEqual({
      code: "SERVICE_UNAVAILABLE",
      message: NextlyError.serviceUnavailable().publicMessage,
      requestId: "req-1",
    });
    // The log still says what to do.
    expect(error?.logMessage).toContain("pnpm approve-builds better-sqlite3");
  });
});

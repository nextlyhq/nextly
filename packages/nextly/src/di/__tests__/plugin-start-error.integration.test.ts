/**
 * A plugin whose `init` throws stops the start with an error that names the
 * plugin and holds the plugin's own error as its `cause`, through the public
 * entry (`getNextly()`) and the test harness alike.
 *
 * - A coded plugin error (a `NextlyError`, or any error with a string `code`)
 *   comes back inside core's error: a generic public message, the plugin's
 *   code and log context in the logged context, the detail in the logged
 *   message, and the plugin's error, with its own cause, under `cause`.
 * - A plain error keeps the message a failed start has always had,
 *   `Plugin "<name>" initialization failed: <message>`, now with the plugin's
 *   error as its `cause`.
 *
 * What separates a sound start from a plausible broken one: one that keeps
 * only the message (the code, the log context and the cause are lost), one
 * that hands the plugin's coded error back unwrapped (nothing says a plugin
 * failed, or which), and one that wraps a plain error too (its message
 * changes for every caller that reads it).
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../config";
import { createAdapter } from "../../database/factory";
import { NextlyError } from "../../errors/nextly-error";
import { getNextly, shutdownNextly } from "../../init";
import { definePlugin } from "../../plugins/plugin-context";
import { createTestNextly } from "../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../route-handler/auth-handler";
import { _resetEnvCache } from "../../shared/lib/env";
import { shutdownServices } from "../register";

/** The error a plugin's `init` throws: coded, with a log context and a cause of its own. */
function codedPluginError(): NextlyError {
  return new NextlyError({
    code: "ACCOUNTS_LIMITS_NOT_SHARED",
    publicMessage: "An unexpected error occurred.",
    logMessage:
      "Give the accounts plugin a rate-limit store every server shares.",
    logContext: { store: "memory" },
    cause: new Error("the limit store is this process's own"),
  });
}

/** A plugin whose `init` throws `error`. */
function failingPlugin(name: string, error: () => unknown) {
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    init() {
      throw error();
    },
  });
}

/** What a start rejected with. */
async function rejection(start: Promise<unknown>): Promise<unknown> {
  try {
    await start;
  } catch (error) {
    return error;
  }
  throw new Error("the start did not fail");
}

describe("a plugin's failed init, through getNextly()", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nextly-plugin-start-error-"));
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", `file:${join(dir, "start.db")}`);
    _resetEnvCache();
  });

  afterEach(async () => {
    await shutdownNextly();
    await shutdownServices();
    resetDispatcherForTests();
    vi.unstubAllEnvs();
    _resetEnvCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps a coded plugin error, its code, log context and cause readable, behind a generic message", async () => {
    const thrown = codedPluginError();
    const adapter = await createAdapter({
      type: "sqlite",
      url: `file:${join(dir, "start.db")}`,
    } as Parameters<typeof createAdapter>[0]);
    const config = defineConfig({
      plugins: [failingPlugin("@test/accounts-like", () => thrown)],
    });

    const error = await rejection(
      getNextly({ config: config as never, adapter: adapter as never })
    );

    expect(NextlyError.is(error)).toBe(true);
    const started = error as NextlyError;
    // Core's error, naming a plugin's failed start: generic to the public.
    expect(started.code).toBe("INTERNAL_ERROR");
    expect(started.publicMessage).toBe("An unexpected error occurred.");
    expect(started.message).toBe("An unexpected error occurred.");
    // The plugin's own error, untouched, with its cause underneath.
    expect(started.cause).toBe(thrown);
    expect((started.cause as NextlyError).code).toBe(
      "ACCOUNTS_LIMITS_NOT_SHARED"
    );
    expect(started.cause?.cause).toBeInstanceOf(Error);
    expect((started.cause?.cause as Error).message).toBe(
      "the limit store is this process's own"
    );
    // What is logged: the plugin, its code and log context, and the detail.
    const logged = started.toLogJSON("request-1");
    expect(logged.logContext).toEqual({
      reason: "plugin-init-failed",
      plugin: "@test/accounts-like",
      pluginCode: "ACCOUNTS_LIMITS_NOT_SHARED",
      pluginLogContext: { store: "memory" },
    });
    expect(logged.logMessage).toBe(
      'Plugin "@test/accounts-like" initialization failed: Give the accounts plugin a rate-limit store every server shares.'
    );
  }, 120_000);
});

describe("a plugin's failed init, through the test harness", () => {
  afterEach(async () => {
    await shutdownServices();
  });

  it("keeps a plain error's message as it was, with the plugin's error as its cause", async () => {
    const thrown = new Error("no");
    const error = await rejection(
      createTestNextly({
        plugins: [failingPlugin("@test/plain", () => thrown)],
      })
    );

    expect(NextlyError.is(error)).toBe(false);
    expect((error as Error).message).toBe(
      'Plugin "@test/plain" initialization failed: no'
    );
    expect((error as Error).cause).toBe(thrown);
  }, 120_000);

  it("wraps any error with a string code, reading its code into the logged context", async () => {
    const thrown = Object.assign(
      new Error("ENOENT: no such file, open 'keys.json'"),
      {
        code: "ENOENT",
      }
    );
    const error = await rejection(
      createTestNextly({
        plugins: [failingPlugin("@test/coded", () => thrown)],
      })
    );

    expect(NextlyError.is(error)).toBe(true);
    const started = error as NextlyError;
    expect(started.code).toBe("INTERNAL_ERROR");
    expect(started.cause).toBe(thrown);
    expect(started.logContext).toEqual({
      reason: "plugin-init-failed",
      plugin: "@test/coded",
      pluginCode: "ENOENT",
    });
    expect(started.logMessage).toBe(
      "Plugin \"@test/coded\" initialization failed: ENOENT: no such file, open 'keys.json'"
    );
  }, 120_000);
});

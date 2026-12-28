/**
 * A plugin whose digest key was sealed under another secret says, at start,
 * which setting to change.
 *
 * A plugin's digest key is kept in `nextly_meta`, sealed under the secret the
 * database was run with. Started with a different `NEXTLY_SECRET`, as a copy
 * of a site's database is on another machine, the key cannot be opened and
 * the plugin cannot start. What is logged names the plugin and the two
 * settings that let the key be opened again, and never the key or a secret.
 * The plugin's own error is the cause of the one that stops the start.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdapter } from "../../../database/factory";
import { NextlyError } from "../../../errors";
import { _resetEnvCache } from "../../../shared/lib/env";
import { definePlugin } from "../../plugin-context";
import { createTestNextly } from "../../test-nextly";

const FIRST = "first-secret-for-this-test-0123456789abcdef";
const OTHER = "other-secret-for-this-test-0123456789abcdef";

/** A plugin that makes and reads its digest key at start, as the form builder does. */
const keyed = definePlugin({
  name: "@test/keyed-at-start",
  version: "1.0.0",
  nextly: ">=0.0.0",
  async init(ctx) {
    await ctx.security.digests.prepare();
  },
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-digest-secret-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** A start on this test's database under `secret`. */
async function startUnder(secret: string) {
  vi.stubEnv("NEXTLY_SECRET", secret);
  _resetEnvCache();
  return createTestNextly({
    adapter: (await createAdapter({
      type: "sqlite",
      url: `file:${join(dir, "site.db")}`,
    } as Parameters<typeof createAdapter>[0])) as never,
    plugins: [keyed],
  });
}

/** What a start under another secret than the key was made with stops with. */
async function refusedUnderOtherSecret(): Promise<NextlyError> {
  // The premise: under the secret it was made with, the plugin starts.
  const made = await startUnder(FIRST);
  await made.destroy();

  const failure = await startUnder(OTHER).then(
    started => started.destroy().then(() => undefined),
    (error: unknown) => error
  );
  if (!NextlyError.is(failure)) {
    throw new Error("the start was not refused by core", { cause: failure });
  }
  return failure;
}

describe("a plugin's digest key sealed under another secret", () => {
  it("stops the start naming the plugin and the settings that open the key", async () => {
    // What the operator reads, in the log: whose key it is, and what opens it.
    const { logMessage } = await refusedUnderOtherSecret();
    expect(logMessage).toContain("@test/keyed-at-start");
    expect(logMessage).toMatch(/\bNEXTLY_SECRET\b/);
    expect(logMessage).toContain("NEXTLY_SECRET_PREVIOUS");
  }, 120_000);

  it("keeps the plugin's own error as the cause", async () => {
    const { cause } = await refusedUnderOtherSecret();
    expect(cause).toMatchObject({
      logContext: {
        reason: "plugin-digest-key-unreadable",
        owner: "@test/keyed-at-start",
      },
    });
  }, 120_000);

  it("says neither secret, in core's error or in the plugin's", async () => {
    const failure = await refusedUnderOtherSecret();
    const { cause } = failure;
    if (!NextlyError.is(cause)) {
      throw new Error("the plugin's error is not the cause", { cause });
    }
    for (const said of [failure, cause]) {
      const whole = `${said.message} ${JSON.stringify(said.toLogJSON("test"))}`;
      expect(whole).not.toContain(FIRST);
      expect(whole).not.toContain(OTHER);
    }
  }, 120_000);
});

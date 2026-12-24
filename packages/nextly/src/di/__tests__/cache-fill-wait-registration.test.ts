/**
 * The site's bound on a `use cache` read's wait for another request's fill
 * reaches the handler when the services register, and leaves with them: a
 * read during a fill that never settles answers a miss by the site's bound
 * while the services are registered, and by the default once they are
 * released, rather than keeping a released site's setting.
 *
 * Timed on the real clock against a real registration on SQLite, so what is
 * measured is the handler the boot configured, not a stand-in set by hand.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdapter } from "../../database/factory";
import { DEFAULT_FILL_WAIT_MS } from "../../runtime/cache/cache-config";
import useCacheHandler from "../../runtime/cache/use-cache-handler";

vi.mock("../../route-handler/handler-config", () => ({
  setBootedConfig: () => undefined,
}));

const { registerServices, shutdownServices } = await import("../register");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-cache-fill-wait-"));
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("DB_DIALECT", "sqlite");
});

afterEach(async () => {
  await shutdownServices();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** Registers the services on a fresh SQLite file, with `cache` as the site set it. */
async function register(cache?: { fillWaitMs: number }): Promise<void> {
  const adapter = await createAdapter({
    type: "sqlite",
    url: `file:${join(dir, "nextly.db")}`,
  } as Parameters<typeof createAdapter>[0]);
  await registerServices({
    adapter,
    ...(cache ? { cache } : {}),
  } as unknown as Parameters<typeof registerServices>[0]);
}

/** How long, in real milliseconds, a read waits during a fill of `key` that never settles. */
async function waitDuringHangingFill(key: string): Promise<number> {
  void useCacheHandler.set(key, new Promise(() => undefined));
  const started = performance.now();
  const found = await useCacheHandler.get(key, []);
  expect(found).toBeUndefined();
  return performance.now() - started;
}

describe("the bound on a read's wait for a fill", () => {
  it("is the site's while its services are registered, and the default once they are released", async () => {
    await register({ fillWaitMs: 200 });
    const waited = await waitDuringHangingFill("with-site-bound");
    expect(waited).toBeGreaterThanOrEqual(190);
    expect(waited).toBeLessThan(DEFAULT_FILL_WAIT_MS - 200);

    await shutdownServices();
    const afterRelease = await waitDuringHangingFill("after-release");
    expect(afterRelease).toBeGreaterThanOrEqual(DEFAULT_FILL_WAIT_MS - 10);
  }, 60_000);

  it("returns to the default for a registration whose config sets none", async () => {
    await register({ fillWaitMs: 200 });
    await shutdownServices();
    await register();
    const waited = await waitDuringHangingFill("unset");
    expect(waited).toBeGreaterThanOrEqual(DEFAULT_FILL_WAIT_MS - 10);
  }, 60_000);
});

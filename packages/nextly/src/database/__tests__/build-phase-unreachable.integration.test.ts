/**
 * Inside `next build` on Vercel the pool waits long for a connection, so that
 * pages queued on a small pool still prerender. A database that cannot be
 * reached must still fail the build, and fail it as Nextly unavailable, the
 * error a page render turns into a failed render rather than a page built
 * without its content.
 *
 * The database here is a port nothing listens on, so every connect is
 * refused. Each case opens the dialect's adapter through the factory an
 * app's start uses, with the build's `VERCEL` and `NEXT_PHASE` set and no
 * pool setting of its own, and asserts:
 *
 * - the open fails, and a page render that catches it fails as well
 *   (`failRenderWhenUnavailable`) with the service-unavailable error;
 * - it fails promptly: a refused connection is not a busy pool, so it does
 *   not wait out the build's wait for a connection.
 *
 * Needs no database server, so it runs on every leg.
 */
import { createServer } from "node:net";

import { BUILD_POOL_CONNECTION_TIMEOUT_MS } from "@nextlyhq/adapter-drizzle/serverless";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors";
import {
  failRenderWhenUnavailable,
  isNextlyUnavailable,
} from "../../errors/unavailable";
import { createAdapter } from "../factory";

/** A local port nothing listens on: one the system handed out, then closed. */
async function refusingPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (address === null || typeof address === "string") {
    throw new Error("the test server had no port");
  }
  return address.port;
}

// The type is named rather than read from `DB_DIALECT`: the factory reads
// the environment's dialect once per module load, so a second case would
// open the first case's dialect.
const DIALECTS = [
  {
    dialect: "postgresql",
    url: (port: number) => `postgres://u:p@127.0.0.1:${port}/app`,
  },
  {
    dialect: "mysql",
    url: (port: number) => `mysql://u:p@127.0.0.1:${port}/app`,
  },
] as const;

for (const { dialect, url } of DIALECTS) {
  describe(`opening ${dialect} from a refusing port inside next build on Vercel`, () => {
    beforeEach(() => {
      vi.stubEnv("VERCEL", "1");
      vi.stubEnv("NEXT_PHASE", "phase-production-build");
      vi.stubEnv("DB_PROVIDER", "");
      // The adapters log each refused attempt they retry.
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it("fails promptly, as Nextly unavailable, and fails the page render", async () => {
      const started = Date.now();
      const error = await createAdapter({
        type: dialect,
        url: url(await refusingPort()),
      }).then(
        () => undefined,
        (reason: unknown) => reason
      );
      const elapsed = Date.now() - started;

      expect(error).toBeDefined();
      expect(isNextlyUnavailable(error)).toBe(true);
      let rendered: unknown;
      try {
        failRenderWhenUnavailable(error);
      } catch (thrown) {
        rendered = thrown;
      }
      expect(NextlyError.is(rendered)).toBe(true);
      expect((rendered as NextlyError).code).toBe("SERVICE_UNAVAILABLE");
      // Refused at once on each attempt, so the only time spent is the
      // adapter's retries, well inside the build's wait for a connection.
      expect(elapsed).toBeLessThan(BUILD_POOL_CONNECTION_TIMEOUT_MS / 2);
    });
  });
}

// The pool `next build` gets on Vercel, against a real PostgreSQL server: eight pages prerendering
// at once on a pool of three, each reading twice in sequence, so reads queue for a connection
// longer than a Vercel function's 5 s wait.
//
// The separating condition is the queue, not the reads: with a free connection a read never
// waits, and a 5 s bound looks exactly like a 45 s one. Each read sleeps 3 s on the server, so
// with three connections the seventh and eighth pages wait about 6 s for their first. Inside the
// build every page completes; the same pages in a Vercel function, outside the build, fail with
// the pool-wait timeout as they did in production builds before the build had a wait of its own.
// The build's elapsed time also shows the pool stayed at three connections: a pool raised to
// eight would finish in about 6 s rather than 16.
//
// No pool setting is passed: what is tested is the default the adapter picks from `VERCEL` and
// `NEXT_PHASE`. Self-skips when TEST_POSTGRES_URL is unset or unreachable.

import { POOL_WAIT_TIMEOUT_CODE } from "@nextlyhq/adapter-drizzle/types";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPostgresAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_POSTGRES_URL;

/** Pages prerendering at once in one Next.js build worker. */
const PAGES = 8;
/** How long each read keeps its connection, in seconds. */
const READ_SECONDS = 3;

/** Whether the server answers at all, with a bounded connect. */
const reachable = async (url: string): Promise<boolean> => {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
};

/** Every `code` along an error's `cause` chain. */
function codesIn(error: unknown): string[] {
  const codes: string[] = [];
  let level: unknown = error;
  for (
    let depth = 0;
    depth < 10 && typeof level === "object" && level;
    depth++
  ) {
    const code: unknown = Reflect.get(level, "code");
    if (typeof code === "string") codes.push(code);
    level = Reflect.get(level, "cause");
  }
  return codes;
}

/** `pages` pages at once, each making `reads` reads one after another. */
async function prerender(
  adapter: ReturnType<typeof createPostgresAdapter>,
  pages: number,
  reads: number
): Promise<PromiseSettledResult<void>[]> {
  return Promise.allSettled(
    Array.from({ length: pages }, async () => {
      for (let read = 0; read < reads; read++) {
        await adapter.executeQuery(`SELECT pg_sleep(${READ_SECONDS})`);
      }
    })
  );
}

describe("PostgreSQL reads queued on a small pool", async () => {
  const url =
    TEST_DB_URL && (await reachable(TEST_DB_URL)) ? TEST_DB_URL : undefined;

  if (!url) {
    it.skip("Skipping: TEST_POSTGRES_URL not set or unreachable", () => {});
    return;
  }

  let adapter: ReturnType<typeof createPostgresAdapter> | undefined;

  beforeEach(() => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("DB_PROVIDER", "");
    // The adapter logs each pool-wait timeout; the cases read the errors.
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await adapter?.disconnect();
    adapter = undefined;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it(
    "completes every page inside next build, on a pool of three, though reads wait past 5 s",
    { timeout: 90_000 },
    async () => {
      vi.stubEnv("NEXT_PHASE", "phase-production-build");
      adapter = createPostgresAdapter({ url });
      await adapter.connect();

      const started = Date.now();
      const results = await prerender(adapter, PAGES, 2);
      const elapsed = Date.now() - started;

      expect(results.filter(result => result.status === "rejected")).toEqual(
        []
      );
      // 16 reads of 3 s, three at a time: about 16 s. Less than 15 s means
      // more than three connections served them, so the reads never queued.
      expect(elapsed).toBeGreaterThanOrEqual(15_000);
    }
  );

  it(
    "fails the same pages with the pool-wait timeout in a Vercel function, outside the build",
    { timeout: 60_000 },
    async () => {
      vi.stubEnv("NEXT_PHASE", "");
      adapter = createPostgresAdapter({ url });
      await adapter.connect();

      const results = await prerender(adapter, PAGES, 1);

      const rejected = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected"
      );
      // The seventh and eighth wait about 6 s for a connection.
      expect(rejected.length).toBeGreaterThan(0);
      for (const result of rejected) {
        expect(codesIn(result.reason)).toContain(POOL_WAIT_TIMEOUT_CODE);
      }
    }
  );
});

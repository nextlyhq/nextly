/**
 * The address store's start-up passes never hold a deploy, nor one another,
 * for longer than their bounds, on PostgreSQL, where those bounds are kept.
 *
 * A pass reconciles the claims inside a transaction per page or collection,
 * holding their rows locked while it runs. Unbounded, one stuck pass held its
 * locks for good, every other start's passes queued behind it, and a command
 * that booted the site for a hook waited for it at its teardown, so a deploy
 * never finished. What these cases hold:
 *
 * - a pass transaction left idle, or whose process stops running, is ended
 *   by the database within its idle bound, so its locks reach whoever waits
 *   for them, and a teardown waits for a pass no longer than its own bound;
 * - a command that boots the site for a plugin hook runs no passes at all;
 * - a build's pass waits for another build's pass that keeps working past
 *   the lock bound, and settles, rather than failing a build that only had
 *   to wait;
 * - a build whose passes fail twice fails with words saying so, rather than
 *   prerendering from a store that is not settled;
 * - the first serving start after such a deploy, on a server and as a
 *   serverless function, still settles every claim.
 *
 * What separates the cure from a plausibly broken one: a pass that waits
 * without a bound leaves the other connection waiting past 20 s; a teardown
 * that waits without one never returns; a build that only warns resolves its
 * listing from the unsettled store; a build bounded by the lock wait gives
 * up on a working holder at the bound; a start that skips the passes whenever
 * it is not a build leaves the serving start's pages unclaimed.
 *
 * @module __tests__/address-claims-bounded-passes.integration.test
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PASS_TRANSACTION_BOUNDS } from "../address-claims/start-run";
import { ADDRESS_CLAIMS_SLUG } from "../collections/address-claims";
import { pageBuilder } from "../plugin";

import {
  claimRows,
  held,
  postsCollection,
  savePage,
  startupSettled,
} from "./entry-page-claims-harness";
import {
  adapterOn,
  siteDatabase,
  type Adapter,
  type SiteDatabase,
} from "./site-database-harness";

/** The claims' table, as the store keeps it. */
const CLAIMS_TABLE = "dc_nx_pb_address_claims";

/** How long a case may take before it counts as held past the bounds. */
const WITHIN_MS = 20_000;

const sleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

/** How `work` settled and how long it took, never waiting past `capMs`. */
async function settledWithin(
  work: Promise<unknown>,
  capMs: number
): Promise<{
  outcome: "resolved" | "rejected" | "still waiting";
  ms: number;
  error?: unknown;
}> {
  const started = Date.now();
  let error: unknown;
  const outcome = await Promise.race([
    work.then(
      () => "resolved" as const,
      (failure: unknown) => {
        error = failure;
        return "rejected" as const;
      }
    ),
    sleep(capMs).then(() => "still waiting" as const),
  ]);
  return { outcome, ms: Date.now() - started, error };
}

/**
 * Claim deletes held while `hold` is set: the first one waits for it to be let
 * go, inside the pass's transaction, with the claims it gives up already
 * locked.
 * It stands for whatever a pass waits on while its transaction is open.
 */
let hold: {
  readonly released: Promise<void>;
  readonly reached: () => void;
} | null = null;

/**
 * Set to a site's database URL: the first claim delete then stops this
 * process's JavaScript altogether, as a serverless function frozen after its
 * response is, while a separate process asks for every claim row for update.
 * What that process saw lands in `frozenWaiter`: how long it waited for the
 * rows, or that it gave up after 25 s.
 */
let freezeOn: string | null = null;

/** Set, every claim delete fails, as a pass meeting an error each time does. */
let failClaimDeletes = false;
let frozenWaiter: string | null = null;

/** node-postgres, as the PostgreSQL adapter loads it. */
const PG_MODULE = createRequire(
  fileURLToPath(
    new URL("../../../adapter-postgres/package.json", import.meta.url)
  )
).resolve("pg");

/**
 * Run in a separate process while this one is frozen: wait for every claim
 * row, for update, at most 25 s, and print how long that took.
 */
const WAITER_SCRIPT = `
const { Client } = require(process.argv[1]);
const client = new Client({ connectionString: process.argv[2] });
const started = Date.now();
client.connect()
  .then(() => client.query("SET lock_timeout = '25s'"))
  .then(() => client.query("BEGIN"))
  .then(() => client.query("SELECT id FROM ${CLAIMS_TABLE} FOR UPDATE"))
  .then(() => console.log("got the rows after " + (Date.now() - started) + " ms"))
  .catch(error => console.log("gave up: " + error.message))
  .finally(() => client.end().catch(() => undefined));
`;

const holdingClaimWrites = definePlugin({
  name: "@t/holding-claim-writes",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.hooks.on("beforeDelete", ADDRESS_CLAIMS_SLUG, async hook => {
      const frozen = freezeOn;
      if (frozen !== null) {
        freezeOn = null;
        // Synchronous: no JavaScript of this process runs until it returns.
        frozenWaiter = execFileSync(
          process.execPath,
          ["-e", WAITER_SCRIPT, PG_MODULE, frozen],
          { encoding: "utf8", timeout: 60_000 }
        ).trim();
      }
      if (failClaimDeletes) {
        throw new Error("a claim delete refused by the test");
      }
      const current = hold;
      if (current !== null) {
        hold = null;
        current.reached();
        await current.released;
      }
      return (hook as { data?: unknown }).data;
    });
  },
});

/**
 * The longest any session on `database` has been idle inside a transaction,
 * in milliseconds, sampled every 250 ms for `forMs`.
 */
async function longestIdleInTransaction(
  watcher: Adapter,
  database: string,
  forMs: number
): Promise<number> {
  let longest = 0;
  const until = Date.now() + forMs;
  while (Date.now() < until) {
    const rows = await watcher.executeQuery<{ idle_ms: string | number }>(
      `SELECT COALESCE(MAX(EXTRACT(EPOCH FROM (now() - state_change)) * 1000), 0) AS idle_ms
         FROM pg_stat_activity
        WHERE datname = $1 AND state = 'idle in transaction'`,
      [database]
    );
    longest = Math.max(longest, Number(rows[0]?.idle_ms ?? 0));
    await sleep(250);
  }
  return longest;
}

/**
 * A connection of the test's own holding every claim row locked while it
 * keeps working, statement after statement, for `forMs`, then committing:
 * another build's pass that takes a while against a distant database.
 * Never idle for long, so no idle bound ends it.
 */
async function claimsHeldWhileWorking(
  on: SiteDatabase,
  forMs: number
): Promise<{ locked: Promise<void>; done: Promise<void> }> {
  const other = await adapterOn(on);
  let locked: () => void = () => undefined;
  const lockedNow = new Promise<void>(resolve => {
    locked = resolve;
  });
  const done = other
    .transaction(async tx => {
      await tx.execute(`SELECT id FROM ${CLAIMS_TABLE} FOR UPDATE`);
      locked();
      const until = Date.now() + forMs;
      while (Date.now() < until) await tx.execute("SELECT pg_sleep(0.2)");
    })
    .finally(() => other.disconnect().catch(() => undefined));
  return { locked: lockedNow, done };
}

describe("the address store's start-up passes within their bounds (postgresql)", () => {
  const url = process.env.TEST_POSTGRES_URL;
  if (url === undefined || url === "") {
    it.skip("Skipping: TEST_POSTGRES_URL not set", () => {});
    return;
  }

  let current: TestNextly | undefined;
  let database: SiteDatabase | undefined;
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    hold = null;
    freezeOn = null;
    frozenWaiter = null;
    failClaimDeletes = false;
    for (const cleanup of cleanups.splice(0)) await cleanup();
    await current?.destroy().catch(() => undefined);
    current = undefined;
    await database?.drop();
    database = undefined;
    vi.unstubAllEnvs();
  });

  /**
   * The site on `on`, booted as `startPurpose` says, its pages served at
   * `pagePreviewPath` where given, its warnings in `warned`.
   */
  async function boot(
    on: SiteDatabase,
    warned: string[] = [],
    startPurpose?: "plugin-hooks",
    pagePreviewPath?: string
  ): Promise<TestNextly> {
    await current?.destroy();
    current = await createTestNextly({
      adapter: await adapterOn(on),
      plugins: [
        pageBuilder(pagePreviewPath === undefined ? {} : { pagePreviewPath }),
        holdingClaimWrites,
      ],
      collections: [postsCollection()],
      ...(startPurpose === undefined ? {} : { startPurpose }),
      logger: {
        debug() {},
        info() {},
        warn(message: string) {
          warned.push(message);
        },
        error(message: string) {
          warned.push(message);
        },
      },
    } as Parameters<typeof createTestNextly>[0]);
    return current;
  }

  /**
   * A site with three published pages whose address claims were removed
   * behind the store's back, so the next start's pages' pass has all three
   * to claim again. Answers what a settled store holds.
   */
  async function siteWithPagesToClaim(on: SiteDatabase): Promise<string[]> {
    const t = await boot(on);
    await startupSettled(t);
    for (let n = 1; n <= 3; n += 1) {
      await savePage(t, `Page ${n}`, `page-${n}`);
    }
    const settled = await held(t);
    expect(settled.filter(row => row.includes("pages:"))).toHaveLength(3);
    for (const row of await claimRows(t)) {
      if (row.holderCollection !== "pages") continue;
      await t.nextly.delete({
        collection: ADDRESS_CLAIMS_SLUG,
        id: String(row.id),
        overrideAccess: true,
      });
    }
    await t.destroy();
    current = undefined;
    return settled;
  }

  it("lets another connection, and the start's own teardown, through within the bounds when a pass stalls inside its transaction", async () => {
    const on = await siteDatabase("postgresql", "pb_claims_bounded");
    database = on;
    // Three pages holding their addresses, which the next start moves: its
    // pages' pass locks each page's claims, then writes the new ones.
    const first = await boot(on);
    await startupSettled(first);
    for (let n = 1; n <= 3; n += 1) {
      await savePage(first, `Page ${n}`, `page-${n}`);
    }
    await startupSettled(first);
    await first.destroy();
    current = undefined;
    const MOVED = "/p/{slug}";

    // The next start's pages' pass stalls as it gives up a page's old claims,
    // inside its transaction, with those claims locked.
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const stalled = new Promise<void>(resolve => {
      reached = resolve;
    });
    hold = {
      released: new Promise<void>(resolve => {
        release = resolve;
      }),
      reached,
    };
    // Let go after a minute whatever happens, so a red run ends.
    const safety = setTimeout(() => release(), 60_000);
    cleanups.push(async () => {
      clearTimeout(safety);
      release();
    });
    const t = await boot(on, [], undefined, MOVED);
    await stalled;

    const watcher = await adapterOn(on);
    cleanups.push(() => watcher.disconnect().catch(() => undefined));
    const name = new URL(on.url).pathname.slice(1);

    // Another start's pass, wanting every claim row.
    const other = await adapterOn(on);
    cleanups.push(() => other.disconnect().catch(() => undefined));
    const waiter = other.transaction(async tx => {
      await tx.execute(`SELECT id FROM ${CLAIMS_TABLE} FOR UPDATE`);
    });
    // Watched for longer than the idle bound, whatever the waiter does.
    const idle = longestIdleInTransaction(watcher, name, 9_000);
    const waited = await settledWithin(waiter, WITHIN_MS);
    expect(waited.outcome).toBe("resolved");
    expect(await idle).toBeLessThan(7_000);

    // Torn down as a command booted for a hook is: it returns within the bound.
    const teardown = await settledWithin(t.destroy(), WITHIN_MS);
    current = undefined;
    expect(teardown.outcome).not.toBe("still waiting");
    release();

    // The next serving start moves every page to its new address.
    const next = await boot(on, [], undefined, MOVED);
    await startupSettled(next);
    expect(
      (await held(next)).filter(row => /^address \/p\/page-\d pages:/.test(row))
    ).toHaveLength(3);
  }, 180_000);

  it("ends a pass transaction whose process stops running JavaScript, by the database alone, so another process gets the claims within the bound", async () => {
    const on = await siteDatabase("postgresql", "pb_claims_frozen");
    database = on;
    const first = await boot(on);
    await startupSettled(first);
    for (let n = 1; n <= 3; n += 1) {
      await savePage(first, `Page ${n}`, `page-${n}`);
    }
    await startupSettled(first);
    await first.destroy();
    current = undefined;

    // The next start's pages' pass gives up a page's old claims, with them
    // locked, and its process freezes there: no timer of ours can fire.
    freezeOn = on.url;
    const t = await boot(on, [], undefined, "/p/{slug}");
    await startupSettled(t).catch(() => undefined);
    expect(frozenWaiter).toMatch(/^got the rows after \d+ ms$/);
    const waitedMs = Number(/(\d+) ms/.exec(frozenWaiter ?? "")?.[1]);
    // The idle bound is 5 s; well under the waiter's own 25 s.
    expect(waitedMs).toBeLessThan(10_000);
  }, 180_000);

  it("runs no passes in a start booted for a plugin hook, and the next serving start settles the claims", async () => {
    const on = await siteDatabase("postgresql", "pb_claims_hook_boot");
    database = on;
    const settled = await siteWithPagesToClaim(on);

    const t = await boot(on, [], "plugin-hooks");
    await startupSettled(t);
    expect((await held(t)).filter(row => row.includes("pages:"))).toEqual([]);
    const teardown = await settledWithin(t.destroy(), 5_000);
    current = undefined;
    expect(teardown.outcome).toBe("resolved");

    const next = await boot(on);
    await startupSettled(next);
    expect(await held(next)).toEqual(settled);
  }, 180_000);

  it("lets a build's passes wait for another build's pass that works past the lock bound, and settles", async () => {
    const on = await siteDatabase("postgresql", "pb_claims_build_waits");
    database = on;
    const settled = await siteWithPagesToClaim(on);

    // Another build's pass holds every claim row, working, for longer than
    // two waits of the lock bound.
    const elsewhere = await claimsHeldWhileWorking(on, 25_000);
    cleanups.push(() => elsewhere.done.catch(() => undefined));
    await elsewhere.locked;
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const t = await boot(on);
    const listing = await settledWithin(startupSettled(t), 60_000);
    expect(listing.outcome).toBe("resolved");
    // It waited for the holder rather than giving up at the lock bound.
    expect(listing.ms).toBeGreaterThan(PASS_TRANSACTION_BOUNDS.lockWaitMs);
    await elsewhere.done;
    expect(await held(t)).toEqual(settled);
  }, 180_000);

  it("fails a build whose passes fail twice, naming why, rather than prerendering from them", async () => {
    const on = await siteDatabase("postgresql", "pb_claims_build_fails");
    database = on;
    const first = await boot(on);
    await startupSettled(first);
    for (let n = 1; n <= 3; n += 1) {
      await savePage(first, `Page ${n}`, `page-${n}`);
    }
    await startupSettled(first);
    await first.destroy();
    current = undefined;

    // The build's pages' pass gives up the pages' old claims, and every try fails.
    failClaimDeletes = true;
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const t = await boot(on, [], undefined, "/p/{slug}");
    const listing = await settledWithin(startupSettled(t), 45_000);
    expect(listing.outcome).toBe("rejected");
    expect(String(listing.error)).toMatch(
      /could not settle the address claims/i
    );
    expect(String(listing.error)).toMatch(/pages/);
    expect(String(listing.error)).toMatch(/try the build again/i);
  }, 180_000);

  it.each([
    ["on a server", {}],
    ["as a serverless function", { VERCEL: "1" }],
  ])(
    "settles a store left unsettled at the first serving start %s",
    async (_, env: Record<string, string>) => {
      const on = await siteDatabase("postgresql", "pb_claims_first_start");
      database = on;
      const settled = await siteWithPagesToClaim(on);
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      const t = await boot(on);
      await startupSettled(t);
      expect(await held(t)).toEqual(settled);
    },
    180_000
  );
});

/**
 * Who sweeps the database limit store's expired entries, as `rateLimit.sweep`
 * says, on a booted instance of each dialect.
 *
 * A host that freezes an instance between requests never fires the store's
 * own timer, so a site there says the job runner sweeps (`"jobs"`) or the app
 * does (`"app"`). Each case writes entries that expire at once, and finds them
 * gone only by the way the setting names, with the store's timer never
 * started. The control keeps today's timer when nothing is set.
 *
 * @module domains/limits/__tests__/limit-store-sweep-setting.integration.test
 */
import { and, count, eq, notLike } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runJobsRoute } from "../../../api/jobs-run-route";
import { container } from "../../../di/container";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  LIMIT_STORE_COUNTER_PREFIX,
  limitStoreTables,
} from "../../../schemas/limit-store";
import { _resetEnvCache, env } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import { DATABASE_LIMIT_STORE_SWEEP_INTERVAL_MS } from "../database-limit-store";
import type { LimitStore } from "../limit-store";
import type { LimitStoreSweep } from "../limit-store-setting";
import { limitStoreGeneration } from "../store-generation";

/** The secret the job trigger's bearer token is checked against. */
const TRIGGER_SECRET = "s".repeat(32);

describeEachDialect("who sweeps the database limit store", dialect => {
  let booted: TestNextly | undefined;
  let interval: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env.CRON_SECRET = TRIGGER_SECRET;
    _resetEnvCache();
    // Every interval started, so a case can say the store's timer never was.
    interval = vi.spyOn(globalThis, "setInterval");
  });

  afterEach(async () => {
    interval.mockRestore();
    await booted?.destroy();
    booted = undefined;
    delete process.env.CRON_SECRET;
    _resetEnvCache();
  });

  /** A booted site counting in the database store, swept as `sweep` says. */
  async function boot(sweep?: LimitStoreSweep): Promise<TestNextly> {
    booted = await createTestNextly({
      dialect,
      rateLimit: sanitizeConfig({
        rateLimit: { store: "database", ...(sweep ? { sweep } : {}) },
      }).rateLimit,
    });
    return booted;
  }

  /**
   * Two entries counted in the site's store, then expired explicitly, once any
   * sweep the store started as it opened has settled: so only the entry point
   * a case calls can remove them, whatever that first sweep's timing.
   */
  async function writeExpired(site: TestNextly): Promise<void> {
    const store = container.get<LimitStore>("limitStore");
    // Joins the sweep the default timer starts as the store opens, if one is
    // still running, and returns once it has settled.
    await store.sweep();
    for (const key of ["sweep-setting-a", "sweep-setting-b"]) {
      await store.update([key], (_current, now) => ({
        write: new Map([[key, { value: { n: 1 }, expiresAt: now + 60_000 }]]),
        result: undefined,
      }));
    }
    await expireEntries(site);
  }

  /** Set the site's entry rows to have ended at the epoch's first millisecond. */
  async function expireEntries(site: TestNextly): Promise<void> {
    const table = limitStoreTables(dialect).nextlyLimitStore;
    const db = site.adapter.getDrizzle<{
      update(table: unknown): {
        set(values: object): { where(c: unknown): Promise<unknown> };
      };
    }>();
    await db
      .update(table)
      .set({ expiresAt: 1 })
      .where(
        and(
          eq(table.generation, limitStoreGeneration(env.NEXTLY_SECRET)),
          notLike(table.id, `${LIMIT_STORE_COUNTER_PREFIX}%`)
        )
      );
  }

  /** Entry rows of the site's own generation, expired or not. */
  async function entryRows(site: TestNextly): Promise<number> {
    const table = limitStoreTables(dialect).nextlyLimitStore;
    const db = site.adapter.getDrizzle<{
      select(fields: object): {
        from(table: unknown): {
          where(c: unknown): Promise<{ rows: number }[]>;
        };
      };
    }>();
    const [row] = await db
      .select({ rows: count() })
      .from(table)
      .where(
        and(
          eq(table.generation, limitStoreGeneration(env.NEXTLY_SECRET)),
          notLike(table.id, `${LIMIT_STORE_COUNTER_PREFIX}%`)
        )
      );
    return Number(row?.rows ?? 0);
  }

  /** Whether the store's own sweep timer was started. */
  const sweepTimerStarted = () =>
    interval.mock.calls.some(
      (call: readonly unknown[]) =>
        call[1] === DATABASE_LIMIT_STORE_SWEEP_INTERVAL_MS
    );

  it('with "app", starts no timer, and nextly.rateLimit.sweep() removes the expired entries', async () => {
    const site = await boot("app");
    await writeExpired(site);
    expect(await entryRows(site)).toBe(2);

    const removed = await site.nextly.rateLimit.sweep();

    // At least these two: a sweep removes every expired entry in the table.
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(await entryRows(site)).toBe(0);
    expect(sweepTimerStarted()).toBe(false);
  });

  it('with "jobs", starts no timer, and a pass of the job runner removes the expired entries', async () => {
    const site = await boot("jobs");
    await writeExpired(site);
    expect(await entryRows(site)).toBe(2);

    const response = await runJobsRoute(
      new Request("https://example.com/api/jobs/run", {
        method: "POST",
        headers: { authorization: `Bearer ${TRIGGER_SECRET}` },
      })
    );

    expect(response.status).toBe(200);
    expect(await entryRows(site)).toBe(0);
    expect(sweepTimerStarted()).toBe(false);
  });

  it('with "jobs", a pass the site runs itself, with runJobsPass, removes them too', async () => {
    const site = await boot("jobs");
    await writeExpired(site);
    expect(await entryRows(site)).toBe(2);

    await runJobsPass(site.adapter, container.get<JobRegistry>("jobRegistry"));

    expect(await entryRows(site)).toBe(0);
    expect(sweepTimerStarted()).toBe(false);
  });

  it("with nothing set, keeps the store's own timer, and a pass of the job runner sweeps nothing", async () => {
    // The control: the default is today's timer, and a pass leaves the
    // entries for it, so the two cases above are the setting's doing.
    const site = await boot();
    await writeExpired(site);

    await runJobsRoute(
      new Request("https://example.com/api/jobs/run", {
        method: "POST",
        headers: { authorization: `Bearer ${TRIGGER_SECRET}` },
      })
    );

    expect(sweepTimerStarted()).toBe(true);
    expect(await entryRows(site)).toBe(2);
  });
});

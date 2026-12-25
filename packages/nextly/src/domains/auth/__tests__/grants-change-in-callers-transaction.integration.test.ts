/**
 * A change to what a role grants, made inside a caller's own transaction (a
 * plugin's `ctx.db.transaction`), and the cached content reads it expires.
 *
 * Inside a transaction the change is not durable until the outermost commit,
 * and the caller can still roll it back. So the job that owes the expiry is
 * written on that transaction, before the grants write, and commits or rolls
 * back with it; the expiry itself, and the withdrawal of that job, wait for
 * the outermost commit and are dropped on a rollback. An expiry run before
 * the commit would let a read made in between cache what the old grants
 * allowed, with nothing left owed to expire it.
 *
 * PostgreSQL and MySQL are the evidence for what another connection sees: a
 * read through the pool while the caller's transaction holds its own
 * connection runs on another one, and sees only what has committed. SQLite has
 * one connection, so there the order is read from the caller's own flow: the
 * expiry ran after the transaction's work had returned, or during it.
 *
 * @module domains/auth/__tests__/grants-change-in-callers-transaction.integration.test
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { NextlyError } from "../../../errors/nextly-error";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../revalidation/types";
import { stopGrantsExpiryRetry } from "../../flush-content-change";
import type { JobRegistry } from "../../jobs/job-registry";
import type { JobRow } from "../../jobs/jobs-repository";
import { runJobsPass } from "../../jobs/jobs-runner";

/**
 * Whether the job insert made on a caller's transaction is refused, for the
 * case that shows a refused insert refusing the grants write with it. The
 * module's own function is kept for every other insert, and for this one
 * whenever the switch is off.
 */
const refuseInsert = vi.hoisted(() => ({ on: false }));
vi.mock("../../jobs/jobs-repository", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../jobs/jobs-repository")>();
  return {
    ...actual,
    enqueueInTransaction: async (
      ...args: Parameters<typeof actual.enqueueInTransaction>
    ): ReturnType<typeof actual.enqueueInTransaction> => {
      if (refuseInsert.on) throw new Error("jobs table locked");
      return actual.enqueueInTransaction(...args);
    },
  };
});

/** The slug the queued expiry carries, as stored. */
const GRANTS_EXPIRY_JOB = "nextly:grants-content-expiry";

const NOTES = "gct_notes";

/**
 * `work`, or a rejection once `ms` pass: a step that waits on a transaction
 * held open fails the case rather than hanging it.
 */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  const stop = new AbortController();
  const late = delay(ms, undefined, { signal: stop.signal }).then(() => {
    throw new Error(`did not settle within ${ms} ms`);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    stop.abort();
  }
}

/** What one flush saw when it ran. */
interface FlushSeen {
  /** Whether the caller's transaction work had already returned. */
  afterWork: boolean;
  /**
   * Whether the role was visible from another connection, which reads only
   * what has committed; `null` on SQLite, which has one connection.
   */
  roleCommitted: boolean | null;
}

/**
 * A revalidator that records what each flush saw, and can hold the next flush
 * until it is let go, as a process stopped at that point would be held.
 */
class RecordingRevalidator implements CacheRevalidator {
  readonly flushed: RevalidationIntent[] = [];
  readonly seen: FlushSeen[] = [];
  /** Read at each flush: what to record. */
  observe: () => Promise<FlushSeen> = async () => ({
    afterWork: false,
    roleCommitted: null,
  });
  private held: Promise<void> | undefined;
  private entered: (() => void) | undefined;

  /** Forgets what earlier flushes saw (the boot's own grants writes). */
  reset(): void {
    this.flushed.length = 0;
    this.seen.length = 0;
  }

  /**
   * Holds the next flush until the returned `release` runs; `entered`
   * resolves once that flush has started.
   */
  holdNext(): { entered: Promise<void>; release: () => void } {
    let release = (): void => undefined;
    this.held = new Promise<void>(resolve => {
      release = resolve;
    });
    const entered = new Promise<void>(resolve => {
      this.entered = resolve;
    });
    return { entered, release };
  }

  async flush(intents: RevalidationIntent[]): Promise<void> {
    this.flushed.push(...intents);
    this.seen.push(await this.observe());
    const held = this.held;
    if (held === undefined) return;
    this.held = undefined;
    this.entered?.();
    await held;
  }
}

/** The Direct API surface these cases use, as the plugin would reach it. */
interface RolesApi {
  permissions: {
    find(a: {
      limit: number;
    }): Promise<{ items: { id: string; slug: string }[] }>;
    create(a: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
  roles: {
    create(a: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
}

describe.each(getConfiguredTestDialects())(
  "a grants change inside a caller's transaction (integration, %s)",
  dialect => {
    let t: TestNextly | undefined;
    let spy: RecordingRevalidator;

    beforeEach(() => {
      refuseInsert.on = false;
      spy = new RecordingRevalidator();
      // Registered first, so the harness keeps it rather than the no-op default.
      container.registerSingleton<CacheRevalidator>(
        "cacheRevalidator",
        () => spy
      );
    });

    afterEach(async () => {
      refuseInsert.on = false;
      // No retry this process owes outlives its case.
      stopGrantsExpiryRetry();
      await t?.destroy();
      t = undefined;
    });

    /** A site with one collection, the plugin context it started, and the API. */
    async function boot(): Promise<{
      site: TestNextly;
      ctx: PluginContext;
      api: RolesApi;
    }> {
      let ctx: PluginContext | undefined;
      t = await createTestNextly({
        dialect,
        plugins: [
          definePlugin({
            name: "@test/grants-change-in-callers-transaction",
            version: "1.0.0",
            nextly: ">=0.0.0",
            init(captured) {
              ctx = captured;
            },
          }),
        ],
        collections: [
          defineCollection({
            slug: NOTES,
            access: { read: () => true },
            fields: [text({ name: "title" })],
          }),
        ],
      });
      if (!ctx) throw new Error("the plugin never started");
      return { site: t, ctx, api: t.nextly as unknown as RolesApi };
    }

    /** The id of the permission to read notes, made where boot made none. */
    async function readNotesPermission(api: RolesApi): Promise<string> {
      const slug = `read-${NOTES}`;
      const seeded = await api.permissions.find({ limit: 1000 });
      return (
        seeded.items.find(each => each.slug === slug)?.id ??
        (
          await api.permissions.create({
            data: { action: "read", resource: NOTES, name: slug, slug },
          })
        ).item.id
      );
    }

    /**
     * Whether a role with `slug` is visible through the pool, which on
     * PostgreSQL and MySQL is another connection than an open transaction's
     * and sees only what has committed; `null` on SQLite, whose one
     * connection cannot tell committed from not.
     */
    async function roleCommitted(slug: string): Promise<boolean | null> {
      return dialect === "sqlite" ? null : roleExists(slug);
    }

    /** The grants expiry jobs, whatever their state, read through the pool. */
    async function committedExpiryJobs(): Promise<JobRow[]> {
      if (!t) throw new Error("no site booted");
      return t.adapter.select<JobRow>("nextly_jobs", {
        where: {
          and: [{ column: "slug", op: "=", value: GRANTS_EXPIRY_JOB }],
        },
      });
    }

    /** Whether the role exists, read through the pool. */
    async function roleExists(slug: string): Promise<boolean> {
      if (!t) throw new Error("no site booted");
      const rows = await t.adapter.select<{ id: string }>("roles", {
        columns: ["id"],
        where: { and: [{ column: "slug", op: "=", value: slug }] },
      });
      return rows.length > 0;
    }

    /** A role that may read notes, as the plugin creates it. */
    function roleData(
      slug: string,
      permission: string
    ): Record<string, unknown> {
      return { name: `Reads notes ${slug}`, slug, permissionIds: [permission] };
    }

    function uniqueSlug(): string {
      return `gct-${randomUUID().slice(0, 8)}`;
    }

    it("expires the cached reads only once the caller's transaction has committed", async () => {
      const { ctx, api } = await boot();
      const permission = await readNotesPermission(api);
      const slug = uniqueSlug();
      spy.reset();
      let workReturned = false;
      spy.observe = async () => ({
        afterWork: workReturned,
        roleCommitted: await roleCommitted(slug),
      });

      await ctx.db.transaction(async () => {
        await api.roles.create({ data: roleData(slug, permission) });
        workReturned = true;
      });

      // One expiry, run after the work returned and, where another
      // connection can tell, after the role committed.
      expect(spy.seen).toEqual([
        { afterWork: true, roleCommitted: dialect === "sqlite" ? null : true },
      ]);
      expect(spy.flushed.flatMap(intent => intent.tags)).toContain(
        `nextly:${NOTES}`
      );
    });

    it("leaves no job and expires nothing when the caller rolls back", async () => {
      const { ctx, api } = await boot();
      const permission = await readNotesPermission(api);
      const slug = uniqueSlug();
      spy.reset();
      const givesUp = new Error("the plugin gives up");

      const outcome = await ctx.db
        .transaction(async () => {
          await api.roles.create({ data: roleData(slug, permission) });
          throw givesUp;
        })
        .then(
          () => "committed",
          (error: unknown) => error
        );

      expect(outcome).toBe(givesUp);
      expect(await roleExists(slug)).toBe(false);
      expect(spy.flushed).toEqual([]);
      expect(await committedExpiryJobs()).toEqual([]);
    });

    it("commits one job due at once with the change, expires once, and withdraws it", async () => {
      const { ctx, api } = await boot();
      const permission = await readNotesPermission(api);
      const slug = uniqueSlug();
      spy.reset();
      let atFlush: JobRow[] = [];
      spy.observe = async () => {
        atFlush = await committedExpiryJobs();
        return { afterWork: true, roleCommitted: null };
      };

      await ctx.db.transaction(async () => {
        await api.roles.create({ data: roleData(slug, permission) });
      });

      // Durable before the expiry ran: one row, committed with the change,
      // due at once, carrying no write-ahead chain.
      expect(
        atFlush.map(job => ({
          state: job.state,
          runAt: job.runAt,
          dedupeKey: job.dedupeKey,
        }))
      ).toEqual([{ state: "pending", runAt: null, dedupeKey: null }]);
      expect(spy.seen).toHaveLength(1);
      // The expiry landed, so the row is withdrawn.
      expect(await committedExpiryJobs()).toEqual([]);
      expect(await roleExists(slug)).toBe(true);
    });

    it("leaves the committed job for a jobs run when the step after the commit is held", async () => {
      const { site, ctx, api } = await boot();
      const permission = await readNotesPermission(api);
      const slug = uniqueSlug();
      spy.reset();
      const { entered, release } = spy.holdNext();

      const transaction = ctx.db.transaction(async () => {
        await api.roles.create({ data: roleData(slug, permission) });
      });
      try {
        // The expiry after the change has started, and is held there, as a
        // process stopped at that point would be.
        await within(entered, 10_000);

        expect((await committedExpiryJobs()).map(job => job.state)).toEqual([
          "pending",
        ]);

        // A jobs run now performs it: the row is due at once, and it
        // committed with the change it follows.
        await within(
          runJobsPass(site.adapter, container.get<JobRegistry>("jobRegistry")),
          10_000
        );
        expect(spy.seen).toHaveLength(2);
        expect((await committedExpiryJobs()).map(job => job.state)).toEqual([
          "done",
        ]);
      } finally {
        // Let go whatever the case found, so a failed one ends rather than
        // holding the transaction past the case.
        release();
        await transaction.catch(() => undefined);
      }

      // The held expiry lands too; the row it would withdraw has already run.
      expect((await committedExpiryJobs()).map(job => job.state)).toEqual([
        "done",
      ]);
    });

    it("refuses the grants write when its job cannot be written on the transaction", async () => {
      const { ctx, api } = await boot();
      const permission = await readNotesPermission(api);
      const slug = uniqueSlug();
      spy.reset();
      refuseInsert.on = true;

      const outcome = await ctx.db
        .transaction(async () => {
          await api.roles.create({ data: roleData(slug, permission) });
        })
        .then(
          () => "committed",
          (error: unknown) => error
        );

      expect(NextlyError.is(outcome) ? outcome.code : outcome).toBe(
        "SERVICE_UNAVAILABLE"
      );
      expect(await roleExists(slug)).toBe(false);
      expect(spy.flushed).toEqual([]);
      expect(await committedExpiryJobs()).toEqual([]);
    });

    it("keeps the caller's transaction usable after the refusal where the dialect joins with a savepoint", async () => {
      const { ctx, api } = await boot();
      const permission = await readNotesPermission(api);
      const slug = uniqueSlug();
      const kept = uniqueSlug();
      refuseInsert.on = true;

      const outcome = await ctx.db
        .transaction(async () => {
          await api.roles
            .create({ data: roleData(slug, permission) })
            .catch(() => undefined);
          refuseInsert.on = false;
          // A grants change of the caller's own, after it caught the refusal.
          await api.roles.create({ data: roleData(kept, permission) });
        })
        .then(
          () => "committed",
          (error: unknown) => error
        );

      expect(await roleExists(slug)).toBe(false);
      if (dialect === "mysql") {
        // MySQL joins flat, with no savepoint to undo the refused part alone,
        // so the refusal dooms the whole transaction.
        expect(outcome).not.toBe("committed");
        expect(await roleExists(kept)).toBe(false);
      } else {
        expect(outcome).toBe("committed");
        expect(await roleExists(kept)).toBe(true);
      }
    });
  }
);

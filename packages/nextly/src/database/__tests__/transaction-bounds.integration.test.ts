/**
 * A save whose work stops inside its transaction never keeps holding what it
 * locked, on PostgreSQL, where the bounds are kept.
 *
 * A save writes its entry's row inside a transaction, and an in-transaction
 * handler runs before the commit. Here that handler stands for work that
 * stopped going on (a process paused part way): it awaits a promise that never
 * settles, so the transaction sits open and idle with the row locked. Without
 * a bound, every later save of that entry waits for good. With the site's
 * transaction bounds (`db.transactionBounds`, small here so the test is quick):
 *
 * - the database ends the stuck save's transaction at its idle bound and rolls
 *   it back, and the next save of the entry goes through, its value kept and
 *   the stuck one's not, through the Direct API and through REST alike;
 * - a save behind one that keeps working past the lock-wait bound is answered
 *   busy (DATABASE_BUSY, with a retry hint), not left waiting;
 * - a slow save that keeps sending statements is never cut by the idle bound;
 * - a script's Direct API writes commit, however long the script runs between
 *   them: the bounds are on each transaction, not on the caller;
 * - a save whose own in-transaction work idles past the idle bound commits
 *   when it runs inside `withTransactionBounds({ idleMs: 0 }, …)`, the public
 *   opt-out, and is ended without it;
 * - the Schema Builder's save hold, taken from inside a bounded request, stays
 *   kept past the idle bound: it is held on a session of its own, which the
 *   bounds do not reach;
 * - a request that starts the services itself (a cold worker) has the
 *   transactions it opens after that bounded too;
 * - reading the started instance from inside a transaction is not refused
 *   when the start is done, even where it was made without `getNextly` and
 *   no instance was cached yet: only waiting for a start not finished is.
 *
 * Self-skips without TEST_POSTGRES_URL.
 *
 * @module database/__tests__/transaction-bounds.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { sql } from "drizzle-orm";

import { withErrorHandler } from "../../api/with-error-handler";
import { defineCollection, text } from "../../config";
import { saveHoldScope } from "../../domains/schema/builder-save/save-hold";
import { assertSaveHoldKept } from "../../domains/schema/pipeline/save-hold-check";
import { getCachedNextly } from "../../init";
import { definePlugin } from "../../plugins/plugin-context";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { BaseService } from "../../shared/base-service";
import { withTransactionBounds } from "../index";
import { withTransactionBoundsDefault } from "../transaction-bounds";

/** Suite-local slug: integration files share fixed system-table names. */
const POSTS = "txbound_posts";
/** The handler's own collection, which a working save reads inside its transaction. */
const NOTES = "txbound_notes";

/** The bounds the site sets here: short, so a case takes seconds. */
const IDLE_MS = 2_000;
const LOCK_WAIT_MS = 4_000;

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
 * What the in-transaction handler does with the next update of a post: nothing
 * (unset), stop for good ("stuck"), keep sending statements for `forMs`
 * ("working"), or wait `forMs` with none running and then send one ("idle",
 * a hook awaiting a slow service). Each setting is taken by the next update
 * only.
 */
let next:
  | { kind: "stuck"; reached: () => void }
  | {
      kind: "working" | "idle" | "idle-opted-out";
      forMs: number;
      reached: () => void;
    }
  | null = null;

/**
 * The plugin's own context, kept from its `init`, so a case can open a
 * transaction through `ctx.db.raw` as a plugin does.
 */
let pluginContext:
  | {
      db: {
        raw: {
          transaction<T>(
            work: (tx: {
              execute(query: unknown): Promise<unknown>;
            }) => Promise<T>
          ): Promise<T>;
        };
      };
    }
  | undefined;

/** A timer a start's plugin sets, as a plugin's recheck does: its outcome. */
let scheduledDuringStart: Promise<unknown> | undefined;
/** Set by a case to have the next start's plugin schedule that timer. */
let scheduleDuringStart: (() => Promise<unknown>) | undefined;

/** Statements a working save sends, every 150 ms, inside its transaction. */
type ListInTransaction = (
  tx: unknown,
  slug: string,
  options: Record<string, unknown>
) => Promise<unknown>;

const handler = definePlugin({
  name: "@test/stalling-saves",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [
      defineCollection({ slug: NOTES, fields: [text({ name: "title" })] }),
    ],
  },
  init(ctx) {
    pluginContext = ctx as unknown as typeof pluginContext;
    const schedule = scheduleDuringStart;
    scheduleDuringStart = undefined;
    if (schedule !== undefined) {
      scheduledDuringStart = new Promise(resolve => {
        setTimeout(() => {
          schedule().then(
            () => resolve("committed"),
            (error: unknown) => resolve(error)
          );
        }, 50);
      });
    }
    ctx.hooks.onInTransaction(POSTS, async write => {
      if (write.operation !== "update") return;
      const taken = next;
      if (taken === null) return;
      next = null;
      taken.reached();
      if (taken.kind === "stuck") {
        await new Promise<void>(() => undefined);
        return;
      }
      const list = ctx.services.ownCollections
        .listEntriesInTransaction as unknown as ListInTransaction;
      if (taken.kind === "idle") {
        await sleep(taken.forMs);
        await list(write.transaction, NOTES, { pagination: { limit: 1 } });
        return;
      }
      if (taken.kind === "idle-opted-out") {
        // The opt-out the docs give a hook that waits on a slow service:
        // entered inside the save's open transaction.
        await ctx.db.withTransactionBounds({ idleMs: 0 }, async () => {
          await sleep(taken.forMs);
          await list(write.transaction, NOTES, { pagination: { limit: 1 } });
        });
        return;
      }
      const until = Date.now() + taken.forMs;
      while (Date.now() < until) {
        await list(write.transaction, NOTES, { pagination: { limit: 1 } });
        await sleep(150);
      }
    });
  },
});

describe("transactions through REST and the Direct API keep the site's bounds (postgresql)", () => {
  if (!process.env.TEST_POSTGRES_URL) {
    it.skip("Skipping: TEST_POSTGRES_URL not set", () => {});
    return;
  }

  let current: TestNextly | undefined;
  afterEach(async () => {
    next = null;
    await current?.destroy().catch(() => undefined);
    current = undefined;
  });

  type Direct = {
    create(a: Record<string, unknown>): Promise<{ item: { id: string } }>;
    update(a: Record<string, unknown>): Promise<unknown>;
    findByID(a: Record<string, unknown>): Promise<{ title?: unknown } | null>;
  };

  async function boot(): Promise<{
    t: TestNextly;
    direct: Direct;
    id: string;
  }> {
    const t = await createTestNextly({
      dialect: "postgresql",
      collections: [
        defineCollection({ slug: POSTS, fields: [text({ name: "title" })] }),
      ],
      plugins: [handler],
      db: { transactionBounds: { idleMs: IDLE_MS, lockWaitMs: LOCK_WAIT_MS } },
    });
    current = t;
    const direct = t.nextly as unknown as Direct;
    const made = await direct.create({
      collection: POSTS,
      data: { title: "first" },
      overrideAccess: true,
    });
    return { t, direct, id: made.item.id };
  }

  /** Arm the next update and wait until its handler is reached. */
  function arm(
    setting:
      | { kind: "stuck" }
      | { kind: "working" | "idle" | "idle-opted-out"; forMs: number }
  ): Promise<void> {
    return new Promise<void>(resolve => {
      next = { ...setting, reached: resolve };
    });
  }

  it("ends a stuck Direct API save at the idle bound, and the next save of the entry goes through", async () => {
    const { direct, id } = await boot();
    const reached = arm({ kind: "stuck" });
    const stuck = direct.update({
      collection: POSTS,
      id,
      data: { title: "stuck", _overwrite: true },
      overrideAccess: true,
    });
    stuck.catch(() => undefined);
    await reached;

    const after = direct.update({
      collection: POSTS,
      id,
      data: { title: "after", _overwrite: true },
      overrideAccess: true,
    });
    const waited = await settledWithin(after, 20_000);
    expect(waited.outcome).toBe("resolved");
    // Through once the database ended the stuck one, well before the cap.
    expect(waited.ms).toBeLessThan(IDLE_MS + 5_000);
    const row = await direct.findByID({
      collection: POSTS,
      id,
      overrideAccess: true,
    });
    // The stuck save was rolled back whole: only the later value is kept.
    expect(row?.title).toBe("after");
  }, 60_000);

  it("ends a stuck REST save at the idle bound too, so a later save of the entry goes through", async () => {
    const { t, direct, id } = await boot();
    // A REST caller allowed to write the posts, by an API key.
    const people = t.nextly as unknown as {
      users: {
        create(a: Record<string, unknown>): Promise<{ item: { id: string } }>;
      };
      permissions: {
        find(
          a: Record<string, unknown>
        ): Promise<{ items: { id: string; slug: string }[] }>;
      };
      roles: {
        create(a: Record<string, unknown>): Promise<{ item: { id: string } }>;
      };
    };
    const owner = await people.users.create({
      data: {
        email: "txbound@example.com",
        password: "Password123!",
        name: "W",
        isActive: true,
      },
    });
    const seeded = await people.permissions.find({ limit: 1000 });
    const role = await people.roles.create({
      data: {
        name: "Post writer",
        slug: "txbound-writer",
        permissionIds: seeded.items
          .filter(item => item.slug.endsWith(`-${POSTS}`))
          .map(item => item.id),
      },
    });
    const keys = t.getService("apiKeyService") as unknown as {
      createApiKey(
        user: string,
        input: Record<string, unknown>
      ): Promise<{ key: string }>;
    };
    const { key } = await keys.createApiKey(owner.item.id, {
      name: "writer",
      tokenType: "role-based",
      roleId: role.item.id,
      expiresIn: "unlimited",
    });
    const path = ["collections", POSTS, "entries", id];
    const handlers = createDynamicHandlers() as unknown as {
      PATCH(request: Request, context: unknown): Promise<Response>;
    };

    // The REST save stops inside its transaction, holding the entry's row.
    const reached = arm({ kind: "stuck" });
    const stuck = handlers.PATCH(
      new Request(`http://localhost/api/${path.join("/")}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ title: "stuck over REST", _overwrite: true }),
      }),
      { params: Promise.resolve({ params: path }) }
    );
    stuck.catch(() => undefined);
    await reached;

    // Bounded only by the route handler: without its scope the stuck save
    // would hold the row past this save's lock wait, which would then fail.
    const after = direct.update({
      collection: POSTS,
      id,
      data: { title: "after REST", _overwrite: true },
      overrideAccess: true,
    });
    const waited = await settledWithin(after, 20_000);
    expect(waited.outcome).toBe("resolved");
    expect(waited.ms).toBeLessThan(LOCK_WAIT_MS);
    const row = await direct.findByID({
      collection: POSTS,
      id,
      overrideAccess: true,
    });
    expect(row?.title).toBe("after REST");
  }, 60_000);

  it("answers a save behind one that keeps working past the lock-wait bound as busy", async () => {
    const { direct, id } = await boot();
    const reached = arm({ kind: "working", forMs: LOCK_WAIT_MS * 2 });
    const working = direct.update({
      collection: POSTS,
      id,
      data: { title: "working", _overwrite: true },
      overrideAccess: true,
    });
    await reached;

    const behind = direct.update({
      collection: POSTS,
      id,
      data: { title: "behind", _overwrite: true },
      overrideAccess: true,
    });
    const waited = await settledWithin(behind, 20_000);
    expect(waited.outcome).toBe("rejected");
    expect(waited.error).toMatchObject({
      code: "DATABASE_BUSY",
      statusCode: 503,
    });
    // At the lock-wait bound, not when the working save finished.
    expect(waited.ms).toBeLessThan(LOCK_WAIT_MS * 2);
    // The working save itself was never cut, and committed.
    await expect(working).resolves.toBeDefined();
  }, 60_000);

  it("never cuts a slow save that keeps sending statements", async () => {
    const { direct, id } = await boot();
    const reached = arm({ kind: "working", forMs: IDLE_MS * 3 });
    const slow = direct.update({
      collection: POSTS,
      id,
      data: { title: "slow", _overwrite: true },
      overrideAccess: true,
    });
    await reached;
    await expect(slow).resolves.toBeDefined();
    const row = await direct.findByID({
      collection: POSTS,
      id,
      overrideAccess: true,
    });
    expect(row?.title).toBe("slow");
  }, 60_000);

  // (a) A script's writes: each Direct API call is bounded on its own, so a
  // script that runs longer than the bounds between its calls commits each.
  it("commits a script's Direct API writes, however long it runs between them", async () => {
    const { direct, id } = await boot();
    await sleep(IDLE_MS * 2);
    await direct.update({
      collection: POSTS,
      id,
      data: { title: "from a script", _overwrite: true },
      overrideAccess: true,
    });
    const made = await direct.create({
      collection: POSTS,
      data: { title: "a second" },
      overrideAccess: true,
    });
    const row = await direct.findByID({
      collection: POSTS,
      id,
      overrideAccess: true,
    });
    expect(row?.title).toBe("from a script");
    expect(made.item.id).toEqual(expect.any(String));
  }, 60_000);

  // (b) The public opt-out: a save whose own hook idles past the idle bound
  // commits inside `withTransactionBounds({ idleMs: 0 }, …)`, and is ended
  // without it.
  it("commits a save that idles past the bound inside withTransactionBounds({ idleMs: 0 }), and ends it without", async () => {
    const { direct, id } = await boot();

    const bounded = arm({ kind: "idle", forMs: IDLE_MS * 2 });
    const ended = direct.update({
      collection: POSTS,
      id,
      data: { title: "ended", _overwrite: true },
      overrideAccess: true,
    });
    ended.catch(() => undefined);
    await bounded;
    const endedOutcome = await settledWithin(ended, 20_000);
    expect(endedOutcome.outcome).toBe("rejected");
    expect(endedOutcome.error).toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    const reached = arm({ kind: "idle", forMs: IDLE_MS * 2 });
    const optedOut = withTransactionBounds({ idleMs: 0 }, () =>
      direct.update({
        collection: POSTS,
        id,
        data: { title: "opted out", _overwrite: true },
        overrideAccess: true,
      })
    );
    await reached;
    const outcome = await settledWithin(optedOut, 20_000);
    expect(outcome.outcome).toBe("resolved");
    const row = await direct.findByID({
      collection: POSTS,
      id,
      overrideAccess: true,
    });
    expect(row?.title).toBe("opted out");
  }, 60_000);

  // (c) The Schema Builder's save hold, taken inside a bounded request (as a
  // field delete's save takes it), is held on a session of its own: it stays
  // kept past the idle bound, and is let go at its end.
  it("keeps the Schema Builder's save hold past the idle bound when a bounded request takes it", async () => {
    const { t } = await boot();
    const adapter = t.getService("adapter") as unknown as DrizzleAdapter;
    const scope = saveHoldScope({ warn: () => undefined });
    try {
      await withTransactionBoundsDefault(async () => {
        await scope.take(adapter, { kind: "collection", slug: POSTS });
        await sleep(IDLE_MS * 2);
        const asked = await scope
          .during(() => assertSaveHoldKept())
          .then(
            () => "kept",
            (error: unknown) => error
          );
        expect(asked).toBe("kept");
      });
    } finally {
      await scope.end();
    }
  }, 60_000);

  it("reads the started instance inside a transaction when the start is done, though none was cached", async () => {
    const { t } = await boot();
    // Started through registerServices, as a route's request-path start is:
    // no instance cached yet, and nothing left to wait for.
    const adapter = t.getService("adapter") as unknown as {
      transaction<T>(work: () => Promise<T>): Promise<T>;
    };
    const read = await adapter.transaction(async () => getCachedNextly());
    expect(read).toBeDefined();
  }, 60_000);

  // A cold worker: the route handler enters its scope before the services
  // exist, and the request starts them itself. The transactions it opens
  // once they are registered are bounded all the same.
  it("bounds the transactions a request opens after it started the services itself", async () => {
    const outcome = await withTransactionBoundsDefault(async () => {
      const { t } = await boot();
      const adapter = t.getService("adapter") as unknown as {
        transaction<T>(
          work: (tx: { execute(sql: string): Promise<unknown> }) => Promise<T>
        ): Promise<T>;
      };
      const idle = adapter.transaction(async tx => {
        await tx.execute("SELECT 1");
        await sleep(IDLE_MS * 2);
        await tx.execute("SELECT 1");
        return "committed";
      });
      return settledWithin(idle, 20_000);
    });
    expect(outcome.outcome).toBe("rejected");
  }, 60_000);

  /** A service built on the core base, as the users, auth and API-key services are. */
  class ProbeService extends BaseService {
    run<T>(work: (tx: never) => Promise<T>): Promise<T> {
      return this.withTransaction(work as never);
    }
  }

  /**
   * The statements PostgreSQL is sent while `work` runs, from node-postgres's
   * own client: the statement log, as the server would record it.
   */
  async function statementsDuring(
    work: () => Promise<unknown>
  ): Promise<string[]> {
    const sent = vi.spyOn(pg.Client.prototype, "query");
    try {
      await work();
      return sent.mock.calls.flatMap(([query]) => {
        const text =
          typeof query === "string"
            ? query
            : (query as { text?: unknown } | undefined)?.text;
        return typeof text === "string" ? [text] : [];
      });
    } finally {
      sent.mockRestore();
    }
  }

  /** The bounds statements among `statements`, as the site's bounds send them. */
  const boundsSent = (statements: readonly string[]) =>
    statements.filter(text => text.startsWith("SET LOCAL"));
  const SITE_BOUNDS_SENT = [
    `SET LOCAL lock_timeout = ${LOCK_WAIT_MS}`,
    `SET LOCAL idle_in_transaction_session_timeout = ${IDLE_MS}`,
  ];

  // Every outermost transaction takes the bounds where it begins, whichever
  // way it is opened: the pooled Drizzle handle core's repositories use, a
  // service on the core base (users, auth, API keys), and a plugin's raw
  // handle.
  it("holds a transaction opened through the Drizzle handle, a core service and a plugin's raw handle to the bounds", async () => {
    const { t } = await boot();
    const adapter = t.getService("adapter") as unknown as DrizzleAdapter;
    const drizzleHandle = adapter.getDrizzle<{
      transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T>;
    }>();
    const service = new ProbeService(adapter, {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    } as never);
    const raw = pluginContext?.db.raw;
    expect(raw).toBeDefined();
    const inRequest = (work: () => Promise<unknown>) =>
      statementsDuring(() => withTransactionBoundsDefault(work));
    expect(
      boundsSent(
        await inRequest(() => drizzleHandle.transaction(async () => 1))
      )
    ).toEqual(SITE_BOUNDS_SENT);
    expect(
      boundsSent(await inRequest(() => service.run(async () => 1)))
    ).toEqual(SITE_BOUNDS_SENT);
    expect(
      boundsSent(
        await inRequest(() =>
          (raw as NonNullable<typeof raw>).transaction(async () => 1)
        )
      )
    ).toEqual(SITE_BOUNDS_SENT);
    // Outside any request, as the CLI's paths open theirs: none.
    expect(
      boundsSent(await statementsDuring(() => service.run(async () => 1)))
    ).toEqual([]);
  }, 60_000);

  // A pinned transaction (a service on the core base) left frozen in a
  // request: the database ends it at the idle bound, the process stays up,
  // its client is destroyed rather than pooled again, the request is told
  // the save was cancelled, and the next request goes through.
  it("ends a frozen transaction of a core service at the idle bound, destroys its client and answers the request as cancelled", async () => {
    const { t } = await boot();
    const adapter = t.getService("adapter") as unknown as DrizzleAdapter & {
      getPoolStats(): { total: number; idle: number; active: number } | null;
    };
    const service = new ProbeService(adapter, {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    } as never);
    // The client the frozen transaction runs on, as node-postgres sends its
    // bounds on it.
    let frozenClient: { _ending?: boolean } | undefined;
    const sent = vi.spyOn(pg.Client.prototype, "query");
    let failure: unknown;
    const route = withErrorHandler(async (_request: Request) => {
      await withTransactionBoundsDefault(() =>
        service.run(async tx => {
          const execute = (tx as { execute(q: unknown): Promise<unknown> })
            .execute;
          await execute.call(tx, sql.raw("SELECT 1"));
          frozenClient = sent.mock.contexts.find((_, index) =>
            String(sent.mock.calls[index]?.[0]).startsWith(
              "SET LOCAL idle_in_transaction_session_timeout"
            )
          ) as { _ending?: boolean } | undefined;
          await sleep(IDLE_MS * 2);
          await execute.call(tx, sql.raw("SELECT 1"));
        })
      ).catch((error: unknown) => {
        failure = error;
        throw error;
      });
      return new Response("saved");
    });
    let response: Response;
    try {
      response = await route(new Request("http://localhost/api/frozen"));
    } finally {
      sent.mockRestore();
    }
    // The server's own error, not node-postgres's "not queryable" one.
    expect(failure).toMatchObject({ code: "25P03" });
    expect(response.status).toBe(503);
    expect(
      ((await response.json()) as { error: { code: string } }).error.code
    ).toBe("SERVICE_UNAVAILABLE");
    // Its client destroyed, not handed out again, and none left checked out.
    expect(frozenClient?._ending).toBe(true);
    const stats = adapter.getPoolStats();
    expect(stats?.active).toBe(0);
    // The next request goes through.
    await expect(
      withTransactionBoundsDefault(() => service.run(async () => "next"))
    ).resolves.toBe("next");
  }, 60_000);

  // A standalone handler (`nextly/api/...`, the media routes among them)
  // goes through `withErrorHandler`, not `createDynamicHandlers`: its
  // transactions are bounded all the same, by that wrapper alone.
  it("bounds a transaction a standalone handler opens, through withErrorHandler alone", async () => {
    const { t } = await boot();
    const adapter = t.getService("adapter") as unknown as DrizzleAdapter;
    const service = new ProbeService(adapter, {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    } as never);
    // No scope of the test's own around it: what bounds it is the wrapper's.
    const route = withErrorHandler(async (_request: Request) => {
      await service.run(async tx => {
        const execute = (tx as { execute(q: unknown): Promise<unknown> })
          .execute;
        await execute.call(tx, sql.raw("SELECT 1"));
        await sleep(IDLE_MS * 2);
        await execute.call(tx, sql.raw("SELECT 1"));
      });
      return new Response("saved");
    });
    const response = await route(new Request("http://localhost/api/media/m1"));
    expect(response.status).toBe(503);
    expect(
      ((await response.json()) as { error: { code: string } }).error.code
    ).toBe("SERVICE_UNAVAILABLE");
  }, 60_000);

  // The opt-out the docs give an in-transaction hook, entered inside the
  // save's transaction, holds that transaction from then on.
  it("commits a save whose hook opts out inside the save's own transaction", async () => {
    const { direct, id } = await boot();
    const reached = arm({ kind: "idle-opted-out", forMs: IDLE_MS * 2 });
    const save = direct.update({
      collection: POSTS,
      id,
      data: { title: "hook opted out", _overwrite: true },
      overrideAccess: true,
    });
    await reached;
    expect((await settledWithin(save, 20_000)).outcome).toBe("resolved");
    const row = await direct.findByID({
      collection: POSTS,
      id,
      overrideAccess: true,
    });
    expect(row?.title).toBe("hook opted out");
  }, 60_000);

  // A start one caller triggers belongs to none: a plugin's timer set during
  // it takes the site's bounds, not the first caller's opt-out.
  it("keeps a first caller's opt-out from a timer a plugin sets during the start", async () => {
    scheduleDuringStart = async () => {
      // The start finishes first: the timer is set during it.
      while (current === undefined) await sleep(20);
      const adapter = (current as TestNextly).getService(
        "adapter"
      ) as unknown as {
        transaction<T>(
          work: (tx: { execute(q: string): Promise<unknown> }) => Promise<T>
        ): Promise<T>;
      };
      // Its own Direct API-style work, under the default scope it enters.
      return await withTransactionBoundsDefault(() =>
        adapter.transaction(async tx => {
          await tx.execute("SELECT 1");
          await sleep(IDLE_MS * 2);
          await tx.execute("SELECT 1");
        })
      );
    };
    await withTransactionBounds({ idleMs: 0 }, async () => {
      await boot();
    });
    // The timer was set, and its transaction was ended by the site's idle
    // bound: the server's own error, not any other failure.
    expect(scheduledDuringStart).toBeDefined();
    const outcome = await settledWithin(
      scheduledDuringStart as Promise<unknown>,
      20_000
    );
    expect(outcome.outcome).toBe("resolved");
    expect(await scheduledDuringStart).toMatchObject({ code: "25P03" });
  }, 60_000);
});

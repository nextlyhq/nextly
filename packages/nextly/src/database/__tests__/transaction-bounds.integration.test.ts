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
 * - a transaction opened outside REST and the Direct API (straight on the
 *   adapter, as the CLI's paths do) is not held to them.
 *
 * Self-skips without TEST_POSTGRES_URL.
 *
 * @module database/__tests__/transaction-bounds.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import { createDynamicHandlers } from "../../routeHandler";
import { definePlugin } from "../../plugins/plugin-context";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";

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
 * (unset), stop for good ("stuck"), or keep sending statements for `forMs`
 * ("working"). Each setting is taken by the next update only.
 */
let next:
  | { kind: "stuck"; reached: () => void }
  | { kind: "working"; forMs: number; reached: () => void }
  | null = null;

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
    setting: { kind: "stuck" } | { kind: "working"; forMs: number }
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

  it("holds a transaction opened straight on the adapter, as the CLI's paths do, to no bound", async () => {
    const { t } = await boot();
    const adapter = t.getService("adapter") as unknown as {
      transaction<T>(
        work: (tx: { execute(sql: string): Promise<unknown> }) => Promise<T>
      ): Promise<T>;
    };
    const idleThenCommit = adapter.transaction(async tx => {
      await tx.execute("SELECT 1");
      await sleep(IDLE_MS * 2);
      await tx.execute("SELECT 1");
      return "committed";
    });
    await expect(idleThenCommit).resolves.toBe("committed");
  }, 60_000);
});

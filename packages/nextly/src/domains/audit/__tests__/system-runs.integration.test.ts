/**
 * System work is recorded as one row per run, on every configured dialect.
 *
 * - A run that writes 500 entries (sample content, loaded by a person) is one
 *   row, the person's, with the counts, and no row per entry.
 * - A plugin's start-up writes are one row naming the plugin, with the counts;
 *   a plugin whose start-up writes nothing gets none.
 * - The bootstrap seed is one row when it creates something, none when it
 *   finds everything there.
 * - A person's own write, made while a run is going on in another request, is
 *   still their own row and not counted into the run.
 * - The site's own write outside any run is one System row per place it is
 *   made from, per start.
 * - While a run is going on nothing is written for it. A run whose process is
 *   killed is recorded as stopped by the next start, once; another
 *   instance's run, still renewing its lease, is left alone.
 * - A run whose row cannot be written still ends, and says so in the log.
 * - A live run renews its lease, so a start leaves it alone, and a run that
 *   ends while a renewal is in flight leaves no marker behind. Two starts
 *   sweeping at once record a dead run once.
 * - A run counts only the writes that committed, and an unpublish only where
 *   a write changed the status. A place whose first System row went back with
 *   its transaction is recorded by its next write.
 *
 * A database upgrade's and a schema sync's rows are held with the commands
 * that write them (`migrations-at-start-do-what-migrate-does`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { seedAll, startSampleContent } from "../../../database/seeders";
import { recordSiteFirstStartAtStart } from "../../../init/post-init-tasks";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ActivityLogService } from "../../../services/dashboard/activity-log-service";
import { MetaService } from "../../meta/services/meta-service";
import { sqliteSchemaTransaction } from "../../schema/migrate/sqlite-foreign-keys";
import { recordSettingsActivity } from "../record-settings-activity";
import {
  finishSystemRun,
  forgetRecordedSystemWrites,
  openSystemRun,
  recordStoppedRuns as sweep,
  recordSystemRun,
  recordSystemWriteOnce,
  runInSystemRun,
  systemRunTargetFor,
  type SystemRunTarget,
} from "../system-run";

/** An `activity_log` row as read back. */
interface ActivityRow {
  actorType: string | null;
  userId: string;
  action: string;
  collection: string;
  entryId: string | null;
  entryTitle: string | null;
  subjectKind: string | null;
  metadata: string | null;
}

const PERSON = { id: "run-person", name: "Ada Run", email: "ada@run.test" };
const POSTS = defineCollection({
  slug: "posts",
  fields: [text({ name: "title" })],
});
const ENTRIES = 500;

let current: TestNextly | undefined;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  forgetRecordedSystemWrites();
  await current?.destroy();
  current = undefined;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function rows(t: TestNextly): Promise<ActivityRow[]> {
  return t.adapter.select<ActivityRow>("activity_log");
}

function runRows(all: ActivityRow[]): ActivityRow[] {
  return all.filter(row => row.action === "run");
}

function factsOf(row: ActivityRow): Record<string, unknown> {
  return row.metadata === null
    ? {}
    : (JSON.parse(row.metadata) as Record<string, unknown>);
}

async function boot(
  dialect: TestDialect,
  options: Parameters<typeof createTestNextly>[0] = {}
): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    collections: [POSTS],
    ...options,
  });
  await t.adapter.insert("users", {
    id: PERSON.id,
    name: PERSON.name,
    email: PERSON.email,
    is_active: true,
  });
  current = t;
  return t;
}

function targetOf(t: TestNextly): SystemRunTarget {
  const target = systemRunTargetFor(t.adapter);
  if (target === undefined) throw new Error("the harness adapter holds no run");
  return target;
}

/** One post as the site writes it, naming no person. */
async function writeAsSite(t: TestNextly, title: string): Promise<void> {
  await t
    .getService("collectionsHandler")
    .createEntry({ collectionName: "posts", overrideAccess: true }, { title });
}

/**
 * One post as the site writes it inside a transaction the caller holds, as a
 * plugin's own transaction hands its writes theirs.
 */
async function writeAsSiteIn(
  t: TestNextly,
  tx: unknown,
  title: string
): Promise<void> {
  const entries = (
    t.getService("collectionsHandler") as unknown as {
      getEntryService(): {
        createEntryInTransaction(
          tx: unknown,
          params: Record<string, unknown>,
          data: Record<string, unknown>
        ): Promise<{ success: boolean }>;
      };
    }
  ).getEntryService();
  const created = await entries.createEntryInTransaction(
    tx,
    { collectionName: "posts", overrideAccess: true },
    { title }
  );
  expect(created.success).toBe(true);
}

/**
 * The savepoint methods of a transaction's context, which every dialect's
 * test server offers; a context without them fails the test that needs them.
 */
function contextSavepoints(
  tx: TransactionContext
): Required<
  Pick<
    TransactionContext,
    "savepoint" | "rollbackToSavepoint" | "releaseSavepoint"
  >
> {
  const { savepoint, rollbackToSavepoint, releaseSavepoint } = tx;
  if (!savepoint || !rollbackToSavepoint || !releaseSavepoint) {
    throw new Error("This transaction's context sets no savepoints.");
  }
  return {
    savepoint: name => savepoint.call(tx, name),
    rollbackToSavepoint: name => rollbackToSavepoint.call(tx, name),
    releaseSavepoint: name => releaseSavepoint.call(tx, name),
  };
}

/** One post as the person writes it. */
async function writeAsPerson(t: TestNextly, title: string): Promise<void> {
  await t.getService("collectionsHandler").createEntry(
    {
      collectionName: "posts",
      overrideAccess: true,
      user: { id: PERSON.id, email: PERSON.email },
      actor: { type: "user", id: PERSON.id },
    },
    { title }
  );
}

describe.each(getConfiguredTestDialects())("system runs (%s)", dialect => {
  it("records a person's sample content load of 500 entries as one row, theirs, with the counts", async () => {
    const t = await boot(dialect);
    const started = await startSampleContent(t.getService("metaService"), {
      by: PERSON.id,
      load: async () => {
        for (let n = 0; n < ENTRIES; n += 1) {
          await writeAsPerson(t, `Sample ${n}`);
        }
        return ENTRIES;
      },
    });
    expect(started.outcome).toBe("loaded");

    const all = await rows(t);
    // No row per entry: the run's row is the only one.
    expect(all).toHaveLength(1);
    const [row] = all;
    expect(row).toMatchObject({
      action: "run",
      collection: "system-runs",
      subjectKind: "settings",
      actorType: "user",
      userId: PERSON.id,
      entryTitle: "Sample content",
      entryId: "sample-content-1",
    });
    expect(factsOf(row)).toMatchObject({
      run: "seed",
      outcome: "finished",
      counts: { created: ENTRIES },
      collections: { posts: { created: ENTRIES } },
    });
    expect(typeof factsOf(row).durationMs).toBe("number");
    expect(typeof factsOf(row).startedAt).toBe("string");
    // And every entry is there: counted, not lost.
    expect((await t.nextly.count({ collection: "posts" })).total).toBe(ENTRIES);
  }, 300_000);

  it("records a plugin's start-up writes as one row naming the plugin, and none for a plugin that wrote nothing", async () => {
    const writer = definePlugin({
      name: "@test/starts-with-posts",
      version: "1.0.0",
      nextly: ">=0.0.0",
      async init(ctx) {
        // Start-up work acts for the site, so it bypasses access rules.
        for (const title of ["one", "two"]) {
          await ctx.services.collections.createEntry(
            "posts",
            { title },
            { as: "system" }
          );
        }
      },
      async onReady(ctx) {
        await ctx.services.collections.createEntry(
          "posts",
          { title: "three" },
          { as: "system" }
        );
      },
    });
    const quiet = definePlugin({
      name: "@test/starts-quietly",
      version: "1.0.0",
      nextly: ">=0.0.0",
      init() {
        return undefined;
      },
    });
    const t = await boot(dialect, { plugins: [writer, quiet] });

    const all = await rows(t);
    expect(all).toHaveLength(1);
    const [row] = all;
    expect(row).toMatchObject({
      action: "run",
      collection: "system-runs",
      actorType: "plugin",
      userId: "@test/starts-with-posts",
      entryTitle: "@test/starts-with-posts",
    });
    expect(factsOf(row)).toMatchObject({
      run: "plugin-start",
      outcome: "finished",
      counts: { created: 3 },
    });
    expect((await t.nextly.count({ collection: "posts" })).total).toBe(3);
  }, 120_000);

  it("records the bootstrap seed when it creates something, and nothing when it finds everything there", async () => {
    const t = await boot(dialect);
    const seed = () =>
      seedAll(t.adapter, { silent: true, skipSuperAdmin: true });

    const first = await seed();
    expect(first.created).toBeGreaterThan(0);
    const afterFirst = runRows(await rows(t));
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({
      actorType: "system",
      userId: "system",
      entryTitle: "Permissions and first account",
    });
    // Its own kind of run, which the log words apart from sample content.
    expect(factsOf(afterFirst[0])).toMatchObject({
      run: "site-setup",
      outcome: "finished",
      counts: { created: first.created },
    });

    const again = await seed();
    expect(again.created).toBe(0);
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

  it("counts only the grants a seed adds to the Super Admin role: none when run again, one when one was missing", async () => {
    const t = await boot(dialect);
    const seed = () =>
      seedAll(t.adapter, {
        silent: true,
        superAdminEmail: "root@seed.test",
        superAdminPassword: "Seed-password-123!",
      });

    expect((await seed()).success).toBe(true);
    const afterFirst = runRows(await rows(t));
    expect(afterFirst).toHaveLength(1);

    // Everything there: no grant added, no row.
    const again = await seed();
    expect(again.created).toBe(0);
    expect(runRows(await rows(t))).toHaveLength(1);

    // One grant taken from the role: the next seed adds that one alone.
    const [role] = await t.adapter.select<{ id: unknown }>("roles", {
      columns: ["id"],
      where: { and: [{ column: "slug", op: "=", value: "super-admin" }] },
    });
    const [grant] = await t.adapter.select<{ id: unknown }>(
      "role_permissions",
      {
        columns: ["id"],
        where: { and: [{ column: "roleId", op: "=", value: String(role.id) }] },
        limit: 1,
      }
    );
    await t.adapter.delete("role_permissions", {
      and: [{ column: "id", op: "=", value: String(grant.id) }],
    });
    const third = await seed();
    expect(third.created).toBe(1);
    const recorded = runRows(await rows(t));
    expect(recorded).toHaveLength(2);
    expect(recorded.map(row => factsOf(row).counts)).toEqual(
      expect.arrayContaining([{ created: 1 }])
    );
  }, 180_000);

  it("keeps a person's own write, made while a run goes on in another request, their own row", async () => {
    const t = await boot(dialect);
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const running = recordSystemRun(
      { kind: "import", title: "Posts import", actor: { kind: "system" } },
      targetOf(t),
      async () => {
        await writeAsSite(t, "imported 1");
        await held;
        await writeAsSite(t, "imported 2");
      },
      { marker: "none" }
    );
    // Served while the run is open, from outside its flow.
    await writeAsPerson(t, "by hand");
    release();
    await running;

    const all = await rows(t);
    const own = all.filter(row => row.action === "create");
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ userId: PERSON.id, entryTitle: "by hand" });
    const run = runRows(all);
    expect(run).toHaveLength(1);
    expect(factsOf(run[0])).toMatchObject({
      run: "import",
      counts: { created: 2 },
    });
  }, 120_000);

  it("records the site's own write outside any run once per place per start", async () => {
    const t = await boot(dialect);
    await writeAsSite(t, "first");
    await writeAsSite(t, "second");
    expect(runRows(await rows(t))).toHaveLength(1);

    // A new start records the place again.
    forgetRecordedSystemWrites();
    await writeAsSite(t, "third");

    const run = runRows(await rows(t));
    expect(run).toHaveLength(2);
    for (const row of run) {
      expect(row).toMatchObject({
        actorType: "system",
        userId: "system",
        collection: "system-runs",
        entryId: "collection:posts:created",
      });
      expect(factsOf(row)).toMatchObject({
        run: "system-write",
        counts: { created: 1 },
      });
    }
    // Nothing else: no row per write.
    expect(await rows(t)).toHaveLength(2);
  }, 120_000);

  it("ends a run whose row cannot be written, and says so in the log", async () => {
    const t = await boot(dialect);
    const errors: string[] = [];
    const target: SystemRunTarget = {
      adapter: t.adapter,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: message => errors.push(message),
      },
    };
    vi.spyOn(ActivityLogService.prototype, "logActivityInTx").mockRejectedValue(
      new Error("activity log is down")
    );
    const result = await recordSystemRun(
      { kind: "import", title: "Posts import", actor: { kind: "system" } },
      target,
      async () => {
        await writeAsSite(t, "imported");
        return "done";
      }
    );
    expect(result).toBe("done");
    expect(errors).toEqual(["A system run's row could not be written."]);
    vi.restoreAllMocks();
    // Its marker went with it: a later start records no stop for a run that ended.
    await recordStoppedRuns(t, new Date(Date.now() + 10 * 60_000));
    expect(runRows(await rows(t))).toHaveLength(0);
  }, 120_000);

  it("writes nothing while a run goes on, and records a killed run as stopped at the next start, once", async () => {
    const { url, drop } = await sharedDatabase(dialect);
    cleanups.push(drop);
    const t = await createTestNextly({
      adapter: (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as never,
      collections: [POSTS],
    });
    current = t;

    const LEASE_MS = 1_500;
    const child = startRunLeftRunning(dialect, url, LEASE_MS);
    cleanups.push(async () => {
      if (child.process.exitCode === null) child.process.kill("SIGKILL");
    });
    const id = await child.ready;

    // Going on: its marker is kept, and nothing is written for it.
    const marker = await t
      .getService("metaService")
      .getEntry(`activity.run.${id}`);
    expect(marker.present).toBe(true);
    expect(runRows(await rows(t))).toHaveLength(0);

    // Another instance's run, still renewing a long lease.
    const live = await openSystemRun(
      { kind: "schema-sync", title: "Schema sync", actor: { kind: "system" } },
      targetOf(t),
      { leaseMs: 10 * 60_000 }
    );

    // The process dies without ending its run.
    await child.kill();
    // Its lease runs out with nobody renewing it.
    await new Promise(resolve => setTimeout(resolve, LEASE_MS + 500));

    // The next start records it as stopped.
    await recordSiteFirstStartAtStart(false);
    const stopped = runRows(await rows(t));
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({
      actorType: "system",
      userId: "system",
      collection: "system-runs",
      entryId: id,
      entryTitle: "Database upgrade",
    });
    expect(factsOf(stopped[0])).toMatchObject({
      run: "database-upgrade",
      outcome: "stopped",
    });
    // When it started, from its marker; no counts, as none were kept.
    expect(Date.parse(String(factsOf(stopped[0]).startedAt))).not.toBeNaN();
    expect(factsOf(stopped[0]).counts).toBeUndefined();

    // A second start records it no second time, and the live run is left alone.
    await recordSiteFirstStartAtStart(false);
    expect(runRows(await rows(t))).toHaveLength(1);
    expect(
      (await t.getService("metaService").getEntry(`activity.run.${live.id}`))
        .present
    ).toBe(true);

    await finishSystemRun(live, "finished", { record: "never" });
    expect(
      (await t.getService("metaService").getEntry(`activity.run.${live.id}`))
        .present
    ).toBe(false);
  }, 120_000);

  it("leaves no marker when a run ends while a renewal of its lease is in flight", async () => {
    const t = await boot(dialect);
    // The renewal lands in the database, then holds its answer until let go:
    // the run ends inside that window.
    const renew = MetaService.prototype.compareAndSet;
    let landed: () => void = () => undefined;
    const renewalLanded = new Promise<void>(resolve => {
      landed = resolve;
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    vi.spyOn(MetaService.prototype, "compareAndSet").mockImplementationOnce(
      async function (this: MetaService, ...args) {
        const moved = await renew.apply(this, args);
        landed();
        await held;
        return moved;
      }
    );
    const run = await openSystemRun(
      { kind: "seed", title: "Seed", actor: { kind: "system" } },
      targetOf(t),
      { leaseMs: 300 }
    );
    await renewalLanded;
    const ending = finishSystemRun(run, "finished");
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    await ending;

    expect(await markers(t)).toEqual([]);
    // No later start takes the finished run for a stopped one.
    await recordStoppedRuns(t, new Date(Date.now() + 10 * 60_000));
    const recorded = runRows(await rows(t));
    expect(recorded.map(row => factsOf(row).outcome)).toEqual(["finished"]);
  }, 120_000);

  it("renews a live run's lease, so a start leaves it alone and writes nothing for it", async () => {
    const t = await boot(dialect);
    const run = await openSystemRun(
      { kind: "schema-sync", title: "Schema sync", actor: { kind: "system" } },
      targetOf(t),
      { leaseMs: 600 }
    );
    const [first] = await markers(t);
    expect(first).toBeDefined();
    // Long enough for the first lease to run out and for several renewals.
    await new Promise(resolve => setTimeout(resolve, 2_000));

    // A start now, with the real clock.
    await recordStoppedRuns(t, new Date());
    const [renewed] = await markers(t);
    expect(renewed).toBeDefined();
    expect(Date.parse(String(renewed?.leaseUntil))).toBeGreaterThan(
      Date.parse(String(first?.leaseUntil))
    );
    expect(Date.parse(String(renewed?.leaseUntil))).toBeGreaterThan(Date.now());
    expect(runRows(await rows(t))).toEqual([]);

    await finishSystemRun(run, "finished", { record: "never" });
    expect(await markers(t)).toEqual([]);
  }, 120_000);

  // SQLite only: its one connection runs a plain statement inside whatever
  // transaction another flow holds open on it. PostgreSQL and MySQL give a
  // renewal a pooled connection of its own.
  it.skipIf(dialect !== "sqlite")(
    "keeps a lease renewed while another flow's transaction rolls back",
    async () => {
      const t = await boot(dialect);
      const run = await openSystemRun(
        { kind: "seed", title: "Seed", actor: { kind: "system" } },
        targetOf(t),
        { leaseMs: 300 }
      );
      // Another flow's transaction, held open across several renewals and
      // then rolled back.
      await t.adapter
        .transaction(async () => {
          await new Promise(resolve => setTimeout(resolve, 450));
          throw new Error("another flow's transaction rolls back");
        })
        .catch(() => undefined);
      // Long enough for the lease as stored to have run out, had the
      // renewals gone back with that transaction.
      await new Promise(resolve => setTimeout(resolve, 600));

      await recordStoppedRuns(t, new Date());
      expect(await markers(t)).toHaveLength(1);
      expect(runRows(await rows(t))).toEqual([]);
      await finishSystemRun(run, "finished", { record: "never" });
    },
    120_000
  );

  // SQLite only: a renewal on the one connection must not hold a
  // transaction open that an upgrade's unqueued statements fall into.
  it.skipIf(dialect !== "sqlite")(
    "lets an upgrade's foreign-key switch take effect while a renewal waits its turn",
    async () => {
      const t = await boot(dialect);
      const renew = MetaService.prototype.compareAndSet;
      let started: () => void = () => undefined;
      const renewalStarted = new Promise<void>(resolve => {
        started = resolve;
      });
      let release: () => void = () => undefined;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      // The renewal has its turn on the connection, and holds it.
      vi.spyOn(MetaService.prototype, "compareAndSet").mockImplementationOnce(
        async function (this: MetaService, ...args) {
          started();
          await held;
          return renew.apply(this, args);
        }
      );
      const run = await openSystemRun(
        {
          kind: "schema-sync",
          title: "Schema sync",
          actor: { kind: "system" },
        },
        targetOf(t),
        { leaseMs: 300 }
      );
      await renewalStarted;
      const foreignKeysOn = async () =>
        Number(
          (
            await t.adapter.executeQuery<{ foreign_keys: number }>(
              "PRAGMA foreign_keys"
            )
          )[0]?.foreign_keys
        ) !== 0;
      expect(await foreignKeysOn()).toBe(true);

      // An upgrade's schema change meanwhile: the switch runs now, outside
      // the queue, and the change waits for the renewal's turn to end.
      const change = sqliteSchemaTransaction(t.adapter, async () => "changed", {
        subject: "this migration",
        dangling: count => `${count} dangling`,
      });
      await new Promise(resolve => setTimeout(resolve, 50));
      release();

      // The switch took effect, so the change is not refused, and the
      // setting is restored after it.
      await expect(change).resolves.toBe("changed");
      expect(await foreignKeysOn()).toBe(true);
      await finishSystemRun(run, "finished", { record: "never" });
    },
    120_000
  );

  it("ends a run without a marker in the caller's transaction, with it or not at all", async () => {
    const t = await boot(dialect);
    const end = async (outcome: "finished" | "failed", rollBack: boolean) => {
      const run = await openSystemRun(
        {
          kind: "job",
          title: "Import posts",
          actor: { kind: "automation", userId: PERSON.id },
        },
        targetOf(t),
        { marker: "none" }
      );
      await t.adapter
        .transaction(async tx => {
          await finishSystemRun(run, outcome, {
            tx: tx.getDrizzle() as never,
            facts: { attempts: 1 },
          });
          if (rollBack) throw new Error("the caller's transaction refuses");
        })
        .catch(() => undefined);
    };
    await end("failed", true);
    await end("finished", false);

    const recorded = runRows(await rows(t));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      collection: "background-jobs",
      actorType: "automation",
      userId: PERSON.id,
    });
    expect(factsOf(recorded[0])).toMatchObject({
      outcome: "finished",
      attempts: 1,
    });
  }, 120_000);

  it("writes a change that must be recorded as its own row inside a run, not as a count", async () => {
    const t = await boot(dialect);
    await recordSystemRun(
      { kind: "import", title: "Posts import", actor: { kind: "system" } },
      targetOf(t),
      async () => {
        await recordSettingsActivity({ ...SETTINGS_CHANGE, required: true });
      },
      { marker: "none" }
    );
    const all = await rows(t);
    expect(
      all
        .filter(row => row.action === "update")
        .map(row => ({ userId: row.userId, collection: row.collection }))
    ).toEqual([{ userId: PERSON.id, collection: "email-providers" }]);
    // The run's own row does not count it as well.
    const [run] = runRows(all);
    expect(factsOf(run)).not.toHaveProperty("counts.updated");
  }, 120_000);

  it("refuses a change that must be recorded inside a run when its row cannot be written", async () => {
    const t = await boot(dialect);
    vi.spyOn(
      ActivityLogService.prototype,
      "logActivityOrThrow"
    ).mockRejectedValueOnce(new Error("activity_log unavailable"));
    const run = await openSystemRun(
      { kind: "import", title: "Posts import", actor: { kind: "system" } },
      targetOf(t),
      { marker: "none" }
    );
    await expect(
      runInSystemRun(run, () =>
        recordSettingsActivity({ ...SETTINGS_CHANGE, required: true })
      )
    ).rejects.toThrow("activity_log unavailable");
    await finishSystemRun(run, "finished");
  }, 120_000);

  // One connection, so a write made outside any transaction is sent into
  // whichever transaction another flow holds open on it.
  it.runIf(dialect === "sqlite")(
    "records a settings place made outside any transaction once another flow's transaction on the connection has ended, not inside it",
    async () => {
      const t = await boot(dialect);
      const bySite = { ...SETTINGS_CHANGE, actor: { type: "system" as const } };
      let opened!: () => void;
      const open = new Promise<void>(resolve => {
        opened = resolve;
      });
      let end!: () => void;
      const ending = new Promise<void>(resolve => {
        end = resolve;
      });
      const other = t.adapter
        .transaction(async () => {
          opened();
          await ending;
          throw new Error("the other flow's transaction refuses");
        })
        .catch(() => undefined);
      await open;
      // From outside that flow, while its transaction is open.
      const change = recordSettingsActivity(bySite);
      await new Promise(resolve => setTimeout(resolve, 300));
      end();
      await other;
      await change;
      await recordSettingsActivity(bySite);

      // The first change's row stood, so it is the place's one row.
      expect(runRows(await rows(t)).map(row => row.entryId)).toEqual([
        "settings:email-providers:updated",
      ]);
    },
    120_000
  );

  it("records a settings place once when the transaction around its change rolls back", async () => {
    const t = await boot(dialect);
    const bySite = { ...SETTINGS_CHANGE, actor: { type: "system" as const } };
    // The site's settings change, made while a transaction around it is open,
    // which then rolls back. Its row's own transaction joined that one and
    // went back with it, so its place is handed back.
    await t.adapter
      .transaction(async () => {
        await recordSettingsActivity(bySite);
        throw new Error("the transaction around the change refuses");
      })
      .catch(() => undefined);
    await recordSettingsActivity(bySite);

    // One row for the place: the second change's.
    const recorded = runRows(await rows(t));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      entryId: "settings:email-providers:updated",
    });
  }, 120_000);

  it("keeps a settings place taken when its change runs after a transaction rolled back", async () => {
    const t = await boot(dialect);
    const bySite = { ...SETTINGS_CHANGE, actor: { type: "system" as const } };
    // Work a transaction started and left running past its rollback: the
    // change's row is written once the transaction has ended, outside it,
    // and stands.
    let leftRunning: Promise<void> = Promise.resolve();
    let ended: () => void = () => undefined;
    const transactionEnded = new Promise<void>(resolve => {
      ended = resolve;
    });
    await t.adapter
      .transaction(async () => {
        leftRunning = (async () => {
          await transactionEnded;
          await recordSettingsActivity(bySite);
        })();
        throw new Error("the transaction refuses");
      })
      .catch(() => undefined);
    ended();
    await leftRunning;
    expect(runRows(await rows(t))).toHaveLength(1);
    // A second change from the place adds no row.
    await recordSettingsActivity(bySite);
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

  it("records a dead run once when two starts sweep at the same moment", async () => {
    const t = await boot(dialect);
    // A marker as a process that died left it: its lease long run out.
    const past = new Date(Date.now() - 60 * 60_000).toISOString();
    await t.getService("metaService").insertIfAbsent("activity.run.dead-1", {
      kind: "database-upgrade",
      id: "dead-1",
      title: "Database upgrade",
      actor: { kind: "system" },
      startedAt: past,
      leaseUntil: past,
    });
    const target = targetOf(t);
    const [one, two] = await Promise.all([
      sweep(target, {}),
      sweep(target, {}),
    ]);

    expect(one + two).toBe(1);
    const stopped = runRows(await rows(t));
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ entryId: "dead-1" });
    expect(factsOf(stopped[0])).toMatchObject({ outcome: "stopped" });
    expect(await markers(t)).toEqual([]);
  }, 120_000);

  it("counts only the writes a run made that committed, content and settings alike", async () => {
    const t = await boot(dialect);
    await recordSystemRun(
      { kind: "import", title: "Posts import", actor: { kind: "system" } },
      targetOf(t),
      async () => {
        await writeAsSite(t, "kept");
        await recordSettingsActivity(SETTINGS_CHANGE);
        // An enclosing transaction that writes, then throws: both go back.
        await t.adapter
          .transaction(async tx => {
            await writeAsSiteIn(t, tx, "undone");
            await recordSettingsActivity(SETTINGS_CHANGE);
            throw new Error("the enclosing transaction refuses");
          })
          .catch(() => undefined);
      },
      { marker: "none" }
    );

    expect(
      (await t.nextly.find({ collection: "posts" })).items.map(
        item => (item as { title?: unknown }).title
      )
    ).toEqual(["kept"]);
    const [row] = runRows(await rows(t));
    expect(factsOf(row)).toMatchObject({
      counts: { created: 1, updated: 1 },
      collections: { posts: { created: 1 }, "email-providers": { updated: 1 } },
    });
  }, 120_000);

  it("records the site's write from a place whose first row went back with its transaction", async () => {
    const t = await boot(dialect);
    // The place's first write, in a transaction that then throws: its System
    // row goes back with it.
    await t.adapter
      .transaction(async tx => {
        await writeAsSiteIn(t, tx, "undone");
        throw new Error("the plugin refuses");
      })
      .catch(() => undefined);
    expect(runRows(await rows(t))).toEqual([]);

    await writeAsSite(t, "kept");

    const recorded = runRows(await rows(t));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      entryId: "collection:posts:created",
    });
  }, 120_000);

  it("records a place once when its first transaction is retried, the retry's row the one kept", async () => {
    const t = await boot(dialect);
    let attempt = 0;
    await t.adapter.transaction(
      async tx => {
        attempt += 1;
        await writeAsSiteIn(t, tx, `attempt ${attempt}`);
        if (attempt === 1) throw new Error("retry this attempt");
      },
      {
        retryCount: 1,
        retryWhen: error =>
          error instanceof Error && error.message === "retry this attempt",
      }
    );
    expect(attempt).toBe(2);
    // The control: the first attempt's write went back, the retry's stood.
    expect(
      (await t.nextly.find({ collection: "posts" })).items.map(
        item => (item as { title?: unknown }).title
      )
    ).toEqual(["attempt 2"]);
    expect(runRows(await rows(t))).toHaveLength(1);

    // The place is taken now: a later write from it adds no row this start.
    await writeAsSite(t, "later");
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

  // MySQL joins a nested transaction flat, with no savepoint of its own, so a
  // part that throws there fails the whole transaction: the case below takes
  // its savepoint through the transaction's context instead, on every dialect.
  it.skipIf(dialect === "mysql")(
    "records a place again when a savepoint rolls back over its row inside a transaction that commits",
    async () => {
      const t = await boot(dialect);
      await t.adapter.transaction(async tx => {
        // A part of the transaction, its own savepoint, writes from the place
        // and rolls back: its row goes with it.
        await t.adapter
          .transaction(async inner => {
            await writeAsSiteIn(t, inner, "undone");
            throw new Error("the part refuses");
          })
          .catch(() => undefined);
        // The transaction writes from the place again, and commits.
        await writeAsSiteIn(t, tx, "kept");
      });
      // The control: the part's write went back, the transaction's stood.
      expect(
        (await t.nextly.find({ collection: "posts" })).items.map(
          item => (item as { title?: unknown }).title
        )
      ).toEqual(["kept"]);
      expect(runRows(await rows(t))).toHaveLength(1);
    },
    120_000
  );

  it("records a place again when the transaction's context rolls back to a savepoint set before its row", async () => {
    const t = await boot(dialect);
    await t.adapter.transaction(async tx => {
      const savepoints = contextSavepoints(tx);
      await savepoints.savepoint("part");
      await writeAsSiteIn(t, tx, "undone");
      // The rollback takes the row with the write.
      await savepoints.rollbackToSavepoint("part");
      await savepoints.releaseSavepoint("part");
      await writeAsSiteIn(t, tx, "kept");
    });
    // The control: the rollback took the first write, and the second stood.
    expect(
      (await t.nextly.find({ collection: "posts" })).items.map(
        item => (item as { title?: unknown }).title
      )
    ).toEqual(["kept"]);
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

  it("keeps a place held when the transaction's context rolls back to a savepoint set after its row", async () => {
    const t = await boot(dialect);
    await t.adapter.transaction(async tx => {
      const savepoints = contextSavepoints(tx);
      await writeAsSiteIn(t, tx, "kept");
      // Set after the row, so the rollback leaves the row standing.
      await savepoints.savepoint("later");
      await savepoints.rollbackToSavepoint("later");
      await savepoints.releaseSavepoint("later");
      await writeAsSiteIn(t, tx, "again");
    });
    expect(
      (await t.nextly.find({ collection: "posts" })).items
        .map(item => (item as { title?: unknown }).title)
        .sort()
    ).toEqual(["again", "kept"]);
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

  it("records a place again when the context rolls back to a savepoint set while its row was being written", async () => {
    const t = await boot(dialect);
    const service = t.getService("activityLogService") as ActivityLogService;
    const place = "collection:posts:created";
    const write = { verb: "created", collection: "posts" } as const;
    await t.adapter.transaction(async tx => {
      const savepoints = contextSavepoints(tx);
      await recordSystemWriteOnce(place, write, async row => {
        // Set after the place was checked and before its row is written, as
        // a concurrent branch of the same work could.
        await savepoints.savepoint("racing");
        await service.logActivityOrThrow(row);
      });
      // Takes the row the savepoint holds.
      await savepoints.rollbackToSavepoint("racing");
      await savepoints.releaseSavepoint("racing");
      await recordSystemWriteOnce(place, write, row =>
        service.logActivityOrThrow(row)
      );
    });
    expect(runRows(await rows(t)).map(row => row.entryId)).toEqual([place]);
  }, 120_000);

  it("records a place once when one transaction writes from it twice", async () => {
    const t = await boot(dialect);
    await t.adapter.transaction(async tx => {
      await writeAsSiteIn(t, tx, "first");
      await writeAsSiteIn(t, tx, "second");
    });
    expect(runRows(await rows(t))).toHaveLength(1);
    await writeAsSite(t, "later");
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

  it("counts a content edit to a published entry as an update, and only a status change as an unpublish", async () => {
    const t = await boot(dialect, {
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler = t.getService("collectionsHandler");
    const asPerson = {
      collectionName: "posts",
      overrideAccess: true as const,
      user: { id: PERSON.id, email: PERSON.email },
      actor: { type: "user" as const, id: PERSON.id },
    };
    const created = await handler.createEntry(asPerson, {
      title: "live",
      status: "published",
    });
    const entryId = (created.data as { id: string }).id;

    await recordSystemRun(
      { kind: "import", title: "Posts import", actor: { kind: "system" } },
      targetOf(t),
      async () => {
        // The content only: the status is left as it is.
        await handler.updateEntry(
          { ...asPerson, entryId },
          { title: "edited", _overwrite: true }
        );
        // And a status change that takes it out of live.
        await handler.updateEntry(
          { ...asPerson, entryId },
          { status: "draft", _overwrite: true }
        );
      },
      { marker: "none" }
    );

    const [row] = runRows(await rows(t));
    expect(factsOf(row)).toMatchObject({
      counts: { updated: 1, unpublished: 1 },
    });
  }, 120_000);
});

/** A settings change a run makes, by the person, as a recorder is handed it. */
const SETTINGS_CHANGE = {
  action: "update" as const,
  collection: "email-providers" as const,
  entityId: "p1",
  entityTitle: "Main SMTP",
  changedFields: ["host"],
  actor: { type: "user" as const, id: PERSON.id },
};

/** The leases of every run marker kept, with their values. */
async function markers(t: TestNextly): Promise<{ leaseUntil?: unknown }[]> {
  return (
    await t.getService("metaService").entriesWithPrefix("activity.run.")
  ).map(entry => entry.value as { leaseUntil?: unknown });
}

/** A start's sweep of stopped runs, as at `now`. */
async function recordStoppedRuns(t: TestNextly, now: Date): Promise<void> {
  await sweep(targetOf(t), { now });
}

/** A database two processes reach by URL: a file on SQLite, a scratch database elsewhere. */
async function sharedDatabase(
  dialect: TestDialect
): Promise<{ url: string; drop: () => Promise<void> }> {
  if (dialect === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), "nextly-system-runs-"));
    return {
      url: `file:${join(dir, "site.db")}`,
      drop: async () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  return createScratchDatabase(dialect, "nextly_system_runs");
}

/** The run left running, in its own process: its id once ready, and its kill. */
function startRunLeftRunning(
  dialect: TestDialect,
  url: string,
  leaseMs: number
): {
  process: ChildProcess;
  ready: Promise<string>;
  kill: () => Promise<void>;
} {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      join(__dirname, "helpers", "run-left-running.ts"),
      dialect,
      url,
      String(leaseMs),
    ],
    {
      cwd: join(__dirname, "..", "..", "..", ".."),
      env: { ...process.env, DB_DIALECT: dialect, DATABASE_URL: url },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const ready = new Promise<string>((resolve, reject) => {
    let pending = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = pending + chunk.toString();
      const lines = text.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^@run ready (\S+)$/.exec(line);
        if (match) resolve(String(match[1]));
      }
    });
    child.once("exit", code =>
      reject(new Error(`the run's process ended early (${code}): ${stderr}`))
    );
  });
  const exited = new Promise<void>(resolve => {
    child.once("exit", () => resolve());
  });
  return {
    process: child,
    ready,
    kill: async () => {
      child.kill("SIGKILL");
      await exited;
    },
  };
}

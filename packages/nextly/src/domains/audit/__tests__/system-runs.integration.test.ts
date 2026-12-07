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
 *
 * A database upgrade's and a schema sync's rows are held with the commands
 * that write them (`migrations-at-start-do-what-migrate-does`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
import {
  finishSystemRun,
  forgetRecordedSystemWrites,
  openSystemRun,
  recordSystemRun,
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
        for (const title of ["one", "two"]) {
          await ctx.services.collections.createEntry("posts", { title });
        }
      },
      async onReady(ctx) {
        await ctx.services.collections.createEntry("posts", { title: "three" });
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
    expect(factsOf(afterFirst[0])).toMatchObject({
      run: "seed",
      outcome: "finished",
      counts: { created: first.created },
    });

    const again = await seed();
    expect(again.created).toBe(0);
    expect(runRows(await rows(t))).toHaveLength(1);
  }, 120_000);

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
});

/** A start's sweep of stopped runs, as at `now`. */
async function recordStoppedRuns(t: TestNextly, now: Date): Promise<void> {
  const { recordStoppedRuns: sweep } = await import("../system-run");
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

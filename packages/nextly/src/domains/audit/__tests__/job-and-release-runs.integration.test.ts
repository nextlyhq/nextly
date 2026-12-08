/**
 * A background job and a scheduled release are each recorded as one row, on
 * every configured dialect.
 *
 * - A job that writes 500 entries is one `background-jobs` row, the person it
 *   runs as behind it, with the counts, and no row per entry.
 * - A job whose first attempt fails and is retried is still one row, its
 *   counts every attempt's; a job that fails for good is one row, `failed`,
 *   with the attempts it took and a code, never the error's text; a job a
 *   claim finds cancelled, or one cancelled between its claim and its
 *   handler, is one row, `cancelled`.
 * - The row is written in the transaction that ends the job: a row that
 *   cannot be written leaves the job unfinished rather than ended unrecorded.
 * - A sweep gets no row.
 * - A due release publishing its documents is one `content-releases` row,
 *   recorded as the release for the person who last scheduled it, with the
 *   counts; each document keeps its own History event, and gets no activity
 *   row of its own.
 * - A release applied over two passes is one row when it settles, counting
 *   both; a release stopped because it can never run is one row, `failed`,
 *   with why.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import { ActivityLogService } from "../../../services/dashboard/activity-log-service";
import { createJobContentApi } from "../../jobs/job-content-api";
import { JobRegistry, defineJob } from "../../jobs/job-registry";
import { openJobRun } from "../../jobs/job-run-row";
import { JobsRepository } from "../../jobs/jobs-repository";
import { runJobNow, runSweepNow } from "../../jobs/jobs-runner";
import { applyDueReleases } from "../../releases/apply-due-releases";
import { createReleaseMutations } from "../../releases/release-mutations";
import { createReleasesDrainJob } from "../../releases/releases-drain-job";
import { ReleasesRepository } from "../../releases/releases-repository";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
} from "../../releases/__tests__/helpers/release-writes";
import { RELEASE_SCHEDULABLE_FROM } from "../../../schemas/releases/types";
import { recordStoppedRuns, systemRunTargetFor } from "../system-run";

/** An `activity_log` row as read back. */
interface ActivityRow {
  actorType: string | null;
  userId: string;
  action: string;
  collection: string;
  entryId: string | null;
  entryTitle: string | null;
  metadata: string | null;
}

const PERSON = { id: "job-person", name: "Ada Job", email: "ada@job.test" };
const POSTS = "posts";
const ENTRIES = 500;
const NOW = new Date("2026-01-01T00:00:00.000Z");
/** Past every retry's backoff, so a retried job is due again. */
const LATER = new Date("2026-01-08T00:00:00.000Z");

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  current = t;
  return t;
}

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

/** One post, written as `person` would write it, so it is recorded as theirs. */
async function writeAs(
  t: TestNextly,
  person: { id: string; email: string },
  title: string
): Promise<string> {
  const created = await t.getService("collectionsHandler").createEntry(
    {
      collectionName: POSTS,
      overrideAccess: true,
      user: { id: person.id, email: person.email },
      actor: { type: "user", id: person.id },
    },
    { title, status: "draft" }
  );
  const id = (created.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") throw new Error("no id from create");
  return id;
}

/** A job queued to run as the person, or as nobody. */
async function enqueue(
  t: TestNextly,
  slug: string,
  runAsUserId: string | null
): Promise<string> {
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug,
    input: {},
    runAt: null,
    runAsUserId,
    dedupeKey: null,
    now: NOW,
  });
  return id;
}

async function addPerson(t: TestNextly): Promise<void> {
  await t.adapter.insert("users", {
    id: PERSON.id,
    name: PERSON.name,
    email: PERSON.email,
    is_active: true,
  });
}

describe.each(getConfiguredTestDialects())("job runs (%s)", dialect => {
  it("records a job that writes 500 entries as one row, as the person it runs as, with the counts", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:import",
        handler: async () => {
          for (let n = 0; n < ENTRIES; n += 1) {
            await writeAs(t, PERSON, `Imported ${n}`);
          }
        },
      })
    );
    const id = await enqueue(t, "test:import", PERSON.id);

    expect(await runJobNow(t.adapter, registry, id)).toMatchObject({
      done: 1,
    });

    const all = await rows(t);
    // No row per entry: the job's row is the only one.
    expect(all).toHaveLength(1);
    const [row] = all;
    expect(row).toMatchObject({
      action: "run",
      collection: "background-jobs",
      actorType: "automation",
      userId: PERSON.id,
      entryId: id,
      entryTitle: "test:import",
    });
    expect(factsOf(row)).toMatchObject({
      run: "job",
      outcome: "finished",
      attempts: 1,
      counts: { created: ENTRIES },
      collections: { posts: { created: ENTRIES } },
    });
    expect((await t.nextly.count({ collection: POSTS })).total).toBe(ENTRIES);
  }, 300_000);

  it("records a job whose first attempt failed and was retried as one row, its counts both attempts'", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:flaky",
        retry: { maxAttempts: 3 },
        handler: async (_input, context) => {
          if (context.attempt === 1) {
            await writeAs(t, PERSON, "First 1");
            await writeAs(t, PERSON, "First 2");
            throw new Error("the remote service said no at secret.example");
          }
          for (let n = 0; n < 3; n += 1) {
            await writeAs(t, PERSON, `Second ${n}`);
          }
        },
      })
    );
    const id = await enqueue(t, "test:flaky", null);

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => NOW })
    ).toMatchObject({ retried: 1 });
    // The attempt that will be retried writes nothing yet.
    expect(runRows(await rows(t))).toEqual([]);

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ done: 1 });

    const all = await rows(t);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      collection: "background-jobs",
      actorType: "system",
      userId: "system",
      entryId: id,
    });
    expect(factsOf(all[0])).toMatchObject({
      outcome: "finished",
      attempts: 2,
      counts: { created: 5 },
      collections: { posts: { created: 5 } },
    });
    // The first attempt's start: the run spans both.
    expect(Date.parse(String(factsOf(all[0]).startedAt))).toBeLessThanOrEqual(
      Date.now()
    );
    // Nothing kept for it is left behind.
    expect(
      await t.getService("metaService").entriesWithPrefix("activity.run.")
    ).toEqual([]);
  }, 120_000);

  it("records a job that fails for good as one row, failed, with its attempts and a code but no message", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:broken",
        retry: { maxAttempts: 2 },
        handler: async () => {
          await writeAs(t, PERSON, "Half done");
          throw new TypeError("password=hunter2 at db.internal");
        },
      })
    );
    const id = await enqueue(t, "test:broken", null);

    await runJobNow(t.adapter, registry, id, { now: () => NOW });
    expect(runRows(await rows(t))).toEqual([]);
    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ failed: 1 });

    const all = runRows(await rows(t));
    expect(all).toHaveLength(1);
    expect(factsOf(all[0])).toMatchObject({
      outcome: "failed",
      attempts: 2,
      failedReason: "TypeError",
      counts: { created: 2 },
    });
    expect(all[0].metadata).not.toContain("hunter2");
    expect(all[0].metadata).not.toContain("db.internal");
  }, 120_000);

  it("records a job a claim finds cancelled as one row, cancelled", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    registry.register(
      defineJob({ slug: "test:stopped", handler: async () => undefined })
    );
    const id = await enqueue(t, "test:stopped", null);
    // A person cancelled it while an attempt ran, and that runner stopped:
    // its lease lapsed with the cancel mark set.
    await t.adapter.update(
      "nextly_jobs",
      {
        attempt_count: 1,
        cancel_requested_at: NOW,
        locked_by: "gone-runner",
        locked_until: NOW,
      },
      { and: [{ column: "id", op: "=", value: id }] }
    );

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ cancelled: 1 });

    const all = runRows(await rows(t));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      collection: "background-jobs",
      entryId: id,
      actorType: "system",
    });
    expect(factsOf(all[0])).toMatchObject({
      outcome: "cancelled",
      attempts: 1,
    });
  });

  it("records a job cancelled after its claim and before its handler started as one row, cancelled", async () => {
    const t = await boot(dialect);
    const id = await enqueue(t, "test:late-cancel", PERSON.id);
    const repo = new JobsRepository(t.adapter);
    const job = await repo.claim(id, "runner-1", NOW, 30_000);
    if (job === null) throw new Error("the job was not claimed");
    const target = systemRunTargetFor(t.adapter);
    if (target === undefined) throw new Error("the harness holds no run");
    const run = await openJobRun(target, job);

    expect(
      await repo.cancelBeforeStart({
        id,
        runnerId: "runner-1",
        attemptCount: 0,
        now: NOW,
        run: { run, attempts: 0 },
      })
    ).toBe(true);

    const all = runRows(await rows(t));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      collection: "background-jobs",
      entryId: id,
      actorType: "automation",
      userId: PERSON.id,
    });
    expect(factsOf(all[0])).toMatchObject({
      outcome: "cancelled",
      attempts: 0,
    });
    expect((await repo.findById(id))?.state).toBe("cancelled");
  });

  it("leaves a job unfinished, not ended unrecorded, when its row cannot be written", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    registry.register(
      defineJob({ slug: "test:quiet", handler: async () => undefined })
    );
    const id = await enqueue(t, "test:quiet", null);
    vi.spyOn(ActivityLogService.prototype, "logActivityInTx").mockRejectedValue(
      new Error("activity_log is unwritable")
    );

    await expect(
      runJobNow(t.adapter, registry, id, { now: () => NOW })
    ).rejects.toThrow("activity_log is unwritable");

    // The job's end went back with its row: still pending, its lease held,
    // so the runner's next claim after the lease finishes it.
    const job = await new JobsRepository(t.adapter).findById(id);
    expect(job?.state).toBe("pending");
    expect(job?.lockedBy).not.toBeNull();
  });

  it("records no row for a sweep", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:sweep",
        sweep: true,
        handler: async () => {
          await writeAs(t, PERSON, "Swept");
        },
      })
    );

    expect(await runSweepNow(t.adapter, registry, "test:sweep")).toMatchObject({
      done: 1,
    });

    // The sweep's write is recorded as it was made, as the person's own row;
    // the sweep itself gets none.
    const all = await rows(t);
    expect(runRows(all)).toEqual([]);
    expect(all.filter(row => row.collection === POSTS)).toHaveLength(1);
  });
});

const CREATOR = "release-creator";
const SCHEDULER = "release-scheduler";
const AUTHOR = "release-author";
/** The most documents one release holds. */
const MEMBERS = 200;
const PAST = new Date("2020-01-01T00:00:00Z");

/** Each id's author is active, unless `away` names them. */
function runAs(away: ReadonlySet<string> = new Set()) {
  return {
    findUser: async (id: string) => {
      if (away.has(id)) throw new Error("the users table did not answer");
      return { id, isActive: true };
    },
    listRoleSlugs: async () => [],
  };
}

/** A release of `count` drafts, each by AUTHOR unless `authorOf` says. */
async function dueRelease(
  t: TestNextly,
  count: number,
  options: {
    scheduledBy?: string;
    authorOf?: (n: number) => string | null;
  } = {}
): Promise<{ releaseId: string; entries: string[] }> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({
    title: "Spring launch",
    createdBy: CREATOR,
  });
  const entries: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const id = await writeAs(
      t,
      { id: AUTHOR, email: `${AUTHOR}@example.test` },
      `Spring ${n}`
    );
    entries.push(id);
    await repo.addMember(
      {
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: POSTS,
        entryId: id,
        locale: null,
        action: "publish",
        createdBy: options.authorOf ? options.authorOf(n) : AUTHOR,
      },
      ANY_EDITABLE_STATE
    );
  }
  const [row] = await repo.findReleases({ ids: [release.id] });
  await repo.scheduleRelease(
    release.id,
    PAST,
    "UTC",
    RELEASE_SCHEDULABLE_FROM,
    row.revision,
    options.scheduledBy === undefined
      ? undefined
      : { kind: "person", userId: options.scheduledBy }
  );
  return { releaseId: release.id, entries };
}

/** One pass of the release drain over `t`, recording each release's run. */
function pass(t: TestNextly, away?: ReadonlySet<string>) {
  return applyDueReleases({
    repository: new ReleasesRepository(t.adapter),
    mutations: createReleaseMutations({
      contentApi: t.nextly,
      lockServer: lockServerOf(t),
    }),
    runAs: runAs(away),
    runTarget: systemRunTargetFor(t.adapter),
  });
}

async function authorMayPublish(t: TestNextly): Promise<void> {
  await userWhoMay(t, AUTHOR, "read", [POSTS]);
  await grantTo(t, AUTHOR, "update", [POSTS]);
  await grantTo(t, AUTHOR, "publish", [POSTS]);
}

/**
 * How many activity rows the documents themselves have. Counted rather than
 * picked by position: an unordered read returns rows in the order the
 * database keeps them, which MySQL takes from the random id.
 */
async function documentRowCount(t: TestNextly): Promise<number> {
  return (await rows(t)).filter(row => row.collection === POSTS).length;
}

async function publishEvents(
  t: TestNextly,
  entries: readonly string[]
): Promise<number> {
  const events = await t.adapter.select<{ subjectId: string; kind: string }>(
    CONTENT_EVENTS_TABLE,
    {
      where: {
        and: [
          { column: "kind", op: "=", value: "published" },
          { column: "subjectSlug", op: "=", value: POSTS },
        ],
      },
    }
  );
  return events.filter(event => entries.includes(event.subjectId)).length;
}

describe.each(getConfiguredTestDialects())("release runs (%s)", dialect => {
  it("records a due release publishing its documents as one row, the release for who scheduled it, through the drain", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId, entries } = await dueRelease(t, MEMBERS, {
      scheduledBy: SCHEDULER,
    });
    const before = await documentRowCount(t);

    let outcome: { published: number } | undefined;
    const drain = createReleasesDrainJob({
      db: t.adapter,
      contentApi: t.nextly,
      runAs: runAs(),
      onOutcome: result => {
        outcome = result;
      },
    });
    const now = new Date();
    await drain.handler(null, {
      jobId: "drain",
      attempt: 1,
      user: null,
      now,
      content: createJobContentApi(null, t.nextly),
      deadline: new Date(now.getTime() + 600_000),
    });
    expect(outcome).toMatchObject({ published: 1 });

    const all = await rows(t);
    // Each document has its History, as before; none has a row of its own.
    expect(await publishEvents(t, entries)).toBe(MEMBERS);
    expect(await documentRowCount(t)).toBe(before);
    const runs = runRows(all);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      collection: "content-releases",
      actorType: "release",
      userId: SCHEDULER,
      entryId: releaseId,
      entryTitle: "Spring launch",
    });
    expect(factsOf(runs[0])).toMatchObject({
      run: "scheduled-run",
      outcome: "finished",
      counts: { published: MEMBERS },
      collections: { posts: { published: MEMBERS } },
    });
  }, 300_000);

  it("records a release scheduled by the site for its creator", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2);

    await pass(t);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      entryId: releaseId,
      actorType: "release",
      userId: CREATOR,
    });
  });

  it("records a release applied over two passes once, when it settles, counting both", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    await userWhoMay(t, "second-author", "read", [POSTS]);
    await grantTo(t, "second-author", "update", [POSTS]);
    await grantTo(t, "second-author", "publish", [POSTS]);
    const { releaseId } = await dueRelease(t, 4, {
      authorOf: n => (n < 3 ? AUTHOR : "second-author"),
    });
    const before = await documentRowCount(t);

    // The second author cannot be looked up this pass: their document waits,
    // and the release stays scheduled.
    const first = await pass(t, new Set(["second-author"]));
    expect(first).toMatchObject({ applied: 3, failed: 1, published: 0 });
    expect(runRows(await rows(t))).toEqual([]);

    const second = await pass(t);
    expect(second).toMatchObject({ published: 1 });

    const all = await rows(t);
    expect(await documentRowCount(t)).toBe(before);
    const runs = runRows(all);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: releaseId });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "finished",
      counts: { published: 4 },
    });
    expect(
      await t.getService("metaService").entriesWithPrefix("activity.run.")
    ).toEqual([]);
  }, 120_000);

  it("records a release stopped because it can never run as one row, failed, with why", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    // A document with no recorded author: nobody to publish it as, ever.
    const { releaseId } = await dueRelease(t, 1, { authorOf: () => null });

    const result = await pass(t);
    expect(result).toMatchObject({ blocked: 1 });

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      collection: "content-releases",
      entryId: releaseId,
    });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "failed",
      failedReason: "document-problem",
    });
  });

  it("records a release left part-applied as stopped, with what it changed, once its wait runs out", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2, {
      authorOf: n => (n === 0 ? AUTHOR : "second-author"),
    });

    await pass(t, new Set(["second-author"]));
    expect(runRows(await rows(t))).toEqual([]);

    // The release is never settled (cancelled by a person, say). A start a
    // week on records what its pass changed.
    const target = systemRunTargetFor(t.adapter);
    if (target === undefined) throw new Error("the harness holds no run");
    expect(
      await recordStoppedRuns(target, {
        now: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
      })
    ).toBe(1);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: releaseId, userId: CREATOR });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "stopped",
      counts: { published: 1 },
    });
  });
});

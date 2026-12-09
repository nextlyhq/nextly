/**
 * A person's Retry and Cancel of a background job, and a person's changes to
 * a release, each write one activity row in the change's own transaction, on
 * every configured dialect.
 *
 * - A Retry or Cancel that took effect is one `background-jobs` row, the
 *   person's, naming the job by its id and type, the action and the attempts
 *   the job had made; a repeat writes none, and the site's own trusted code
 *   writes none. A Cancel of a job waiting for its retry writes the person's
 *   row beside the job's run row, which says what the attempts changed.
 * - A release made, given a document, scheduled, rescheduled, published now,
 *   set to unpublish a document, cleared of one or cancelled is one
 *   `content-releases` row each, naming the release by its id and title and a
 *   document by its collection and id, never what it holds.
 * - A row the database refuses fails the change, which leaves nothing; a log
 *   behind the code keeps the change, loses the row and says so.
 * - A row is shown to a reader of what it is about: a job's to who may manage
 *   the jobs, a release's to a reader of releases, and one naming a document
 *   only to a reader who may also read that document.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  getNextlyLogger,
  setNextlyLogger,
} from "../../../observability/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  cancelJob,
  installedJobPersonActionDeps,
  retryJob,
} from "../../jobs/job-person-actions";
import { JobRegistry, defineJob } from "../../jobs/job-registry";
import { JobsRepository, type JobRow } from "../../jobs/jobs-repository";
import { runJobNow } from "../../jobs/jobs-runner";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { ReleasesRepository } from "../../releases/releases-repository";
import {
  resolveActivityViewer,
  visibleActivityRows,
} from "../activity-log-access";

import { getDashboardActivity } from "../../../api/dashboard";

import { readerOf, session } from "./activity-log-viewers";
import { sessionCookie } from "./security-rows-fixture";

const POSTS = "posts";
/** A collection whose entries only who holds `read-secrets` may read. */
const SECRETS = "secrets";
const LATER = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
const LATER_STILL = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

/** An `activity_log` row as read back. */
interface ActivityRow {
  id: string;
  actorType: string | null;
  userId: string | null;
  action: string;
  collection: string;
  entryId: string | null;
  entryTitle: string | null;
  metadata: unknown;
  subjectKind: string | null;
}

let current: TestNextly | undefined;
let seq = 0;
const savedLogger = getNextlyLogger();

afterEach(async () => {
  vi.restoreAllMocks();
  setNextlyLogger(savedLogger);
  await current?.destroy();
  current = undefined;
});

/** The install, and its first account, which is its super-admin. */
async function boot(
  dialect: TestDialect
): Promise<{ t: TestNextly; founder: string }> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
      defineCollection({
        slug: SECRETS,
        status: true,
        fields: [text({ name: "title" })],
      }),
    ],
  });
  current = t;
  await seedPermissionsAndRolePresets();
  return { t, founder: await seedLiveAuthor(t) };
}

function factsOf(row: ActivityRow): Record<string, unknown> {
  const { metadata } = row;
  if (metadata === null || metadata === undefined) return {};
  return typeof metadata === "string"
    ? (JSON.parse(metadata) as Record<string, unknown>)
    : (metadata as Record<string, unknown>);
}

async function activity(t: TestNextly): Promise<ActivityRow[]> {
  return t.adapter.select<ActivityRow>("activity_log");
}

/** A person's rows about jobs: every row but a job's run. */
async function jobRows(t: TestNextly): Promise<ActivityRow[]> {
  return (await activity(t)).filter(
    row => row.collection === "background-jobs" && row.action !== "run"
  );
}

/** A person's rows about releases: every row but a release's run. */
async function releaseRows(t: TestNextly): Promise<ActivityRow[]> {
  return (await activity(t)).filter(
    row => row.collection === "content-releases" && row.action !== "run"
  );
}

/**
 * Each row's operation, or `create` for a release made, sorted: rows keyed
 * by uuid come back in no set order on MySQL.
 */
function operations(rows: readonly ActivityRow[]): string[] {
  return rows
    .map(row =>
      row.action === "create"
        ? "create"
        : String(factsOf(row).operation ?? row.action)
    )
    .sort();
}

/** Every warning the Nextly logger is given from now on. */
function captureWarnings(): object[] {
  const warnings: object[] = [];
  setNextlyLogger({
    error: () => {},
    warn: payload => warnings.push(payload as object),
    info: () => {},
    debug: () => {},
  });
  return warnings;
}

/**
 * Run `work` with `activity_log` out of reach, as a database that refuses the
 * row would leave it: renamed away for the call, then back. The row's insert
 * then fails with a real error of the database's own, one that is not a
 * missing column.
 */
async function withLogUnwritable<T>(
  t: TestNextly,
  work: () => Promise<T>
): Promise<T> {
  await t.adapter.executeQuery(
    "ALTER TABLE activity_log RENAME TO activity_log_away"
  );
  try {
    return await work();
  } finally {
    await t.adapter.executeQuery(
      "ALTER TABLE activity_log_away RENAME TO activity_log"
    );
  }
}

/**
 * Leave `activity_log` behind the code, as an install that has not run
 * `nextly migrate` is: a column this code writes is not there.
 */
async function logBehindTheCode(t: TestNextly): Promise<void> {
  const quote = (name: string) =>
    t.adapter.getCapabilities().dialect === "mysql"
      ? `\`${name}\``
      : `"${name}"`;
  await t.adapter.executeQuery(
    `ALTER TABLE ${quote("activity_log")} DROP COLUMN ${quote("entry_title")}`
  );
}

/** How many of `rows` `userId` is shown by the Activity log. */
async function shownTo(
  userId: string,
  rows: readonly ActivityRow[]
): Promise<number> {
  const { rows: shown } = await visibleActivityRows(
    rows.map(row => ({
      source: "activity" as const,
      row: row as unknown as Record<string, unknown>,
    })),
    await resolveActivityViewer(session(userId), readerOf(userId))
  );
  return shown.length;
}

// ---------------------------------------------------------------- jobs

/** The installed registry, which the actions and the runner both read. */
function registry(): JobRegistry {
  return container.get<JobRegistry>("jobRegistry");
}

/**
 * A job type of this test's own: it fails while `control.fail` is true, waits
 * for `control.gate` when one is set, and writes a post first when
 * `control.writes` is set.
 */
function kind(t: TestNextly, maxAttempts = 1) {
  seq += 1;
  const slug = `test:person-rows-${seq}`;
  const control: {
    fail: boolean;
    writes?: boolean;
    gate?: Promise<void>;
    started?: () => void;
  } = { fail: true };
  registry().register(
    defineJob({
      slug,
      retry: { maxAttempts },
      handler: async () => {
        if (control.writes) {
          await t
            .getService("collectionsHandler")
            .createEntry(
              { collectionName: POSTS, overrideAccess: true },
              { title: "Written by the job", status: "draft" }
            );
        }
        control.started?.();
        if (control.gate) await control.gate;
        if (control.fail) throw new Error("the provider refused it");
      },
    })
  );
  return { slug, control };
}

async function queue(
  t: TestNextly,
  slug: string,
  runAt: Date | null = null
): Promise<string> {
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug,
    input: { n: 1 },
    runAt,
    runAsUserId: null,
    dedupeKey: null,
    now: new Date(),
  });
  return id;
}

async function stored(t: TestNextly, id: string): Promise<JobRow> {
  const job = await new JobsRepository(t.adapter).findById(id);
  if (job === null) throw new Error(`job ${id} is gone`);
  return job;
}

/** A job that ran once and failed for good. */
async function failedJob(t: TestNextly): Promise<{ id: string; slug: string }> {
  const { slug } = kind(t, 1);
  const id = await queue(t, slug);
  await runJobNow(t.adapter, registry(), id);
  expect((await stored(t, id)).state).toBe("failed");
  return { id, slug };
}

/** Checked as a person is. */
const as = (userId: string) => ({
  user: { id: userId },
  overrideAccess: false as const,
});

/** Who may manage background jobs. */
async function operatorOf(t: TestNextly): Promise<string> {
  seq += 1;
  return userWhoMay(t, `operator-${seq}`, "manage", ["background-jobs"]);
}

describe.each(getConfiguredTestDialects())(
  "a person's Retry and Cancel of a job (%s)",
  dialect => {
    it("records a Retry as one row, the person's, naming the job, the action and its attempts; a repeat records none", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { id, slug } = await failedJob(t);

      await t.nextly.jobs.retry({ id, ...as(operator) });
      await t.nextly.jobs.retry({ id, ...as(operator) });

      const rows = await jobRows(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorType: "user",
        userId: operator,
        action: "update",
        entryId: id,
        entryTitle: slug,
        subjectKind: "settings",
      });
      expect(factsOf(rows[0])).toEqual({ operation: "retried", attempts: 1 });
    });

    it("records a Cancel of a waiting job as one row; a repeat records none, and the job never ran so it has no run row", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { slug } = kind(t);
      const id = await queue(t, slug, LATER);

      await t.nextly.jobs.cancel({ id, ...as(operator) });
      await t.nextly.jobs.cancel({ id, ...as(operator) });

      const rows = await jobRows(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: operator,
        entryId: id,
        entryTitle: slug,
      });
      expect(factsOf(rows[0])).toEqual({ operation: "cancelled", attempts: 0 });
      expect(
        (await activity(t)).filter(row => row.action === "run")
      ).toHaveLength(0);
    });

    it("records a Cancel of a job waiting for its retry beside the job's run row: who cancelled it, and what its attempt changed", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { slug, control } = kind(t, 3);
      control.writes = true;
      const id = await queue(t, slug);
      await runJobNow(t.adapter, registry(), id);
      expect((await stored(t, id)).state).toBe("pending");

      await t.nextly.jobs.cancel({ id, ...as(operator) });

      const all = (await activity(t)).filter(
        row => row.collection === "background-jobs" && row.entryId === id
      );
      const run = all.filter(row => row.action === "run");
      const person = all.filter(row => row.action === "update");
      expect(run).toHaveLength(1);
      expect(run[0]).toMatchObject({ actorType: "system" });
      expect(factsOf(run[0])).toMatchObject({
        outcome: "cancelled",
        counts: { created: 1 },
      });
      expect(person).toHaveLength(1);
      expect(person[0]).toMatchObject({ actorType: "user", userId: operator });
      expect(factsOf(person[0])).toEqual({
        operation: "cancelled",
        attempts: 1,
      });
    });

    it("records a Cancel of a running job as the request it is, once, whatever the attempt then does", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { slug, control } = kind(t, 3);
      control.fail = false;
      let release = () => {};
      control.gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const started = new Promise<void>(resolve => {
        control.started = resolve;
      });
      const id = await queue(t, slug);
      const running = runJobNow(t.adapter, registry(), id);
      await started;

      await t.nextly.jobs.cancel({ id, ...as(operator) });
      await t.nextly.jobs.cancel({ id, ...as(operator) });
      release();
      await running;

      const rows = await jobRows(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ userId: operator, entryId: id });
      expect(factsOf(rows[0])).toEqual({
        operation: "cancel-requested",
        attempts: 1,
      });
    });

    it("refuses a Cancel of a finished job, and a Retry of one that is done or running, and writes no row for any", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const done = kind(t);
      done.control.fail = false;
      const finished = await queue(t, done.slug);
      await runJobNow(t.adapter, registry(), finished);
      expect((await stored(t, finished)).state).toBe("done");

      await expect(
        t.nextly.jobs.cancel({ id: finished, ...as(operator) })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        publicData: { reason: "finished" },
      });
      await expect(
        t.nextly.jobs.retry({ id: finished, ...as(operator) })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        publicData: { reason: "not-failed" },
      });

      // A job a runner has claimed and is running.
      const { slug, control } = kind(t, 3);
      control.fail = false;
      let release = () => {};
      control.gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const started = new Promise<void>(resolve => {
        control.started = resolve;
      });
      const claimed = await queue(t, slug);
      const running = runJobNow(t.adapter, registry(), claimed);
      await started;
      await expect(
        t.nextly.jobs.retry({ id: claimed, ...as(operator) })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        publicData: { reason: "not-failed" },
      });
      release();
      await running;

      expect(await jobRows(t)).toHaveLength(0);
      // The control: the refusals were read from the jobs' state, which a
      // landed action would have moved.
      expect((await stored(t, finished)).state).toBe("done");
      expect((await stored(t, claimed)).state).toBe("done");
    });

    it("records the attempts a job had made when the Cancel landed, not when it was read", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { slug } = kind(t, 3);
      const id = await queue(t, slug, LATER);
      const deps = installedJobPersonActionDeps();
      // A runner's attempt lands between the read the Cancel is judged on
      // and its write: the job is waiting again, two attempts on.
      let first = true;
      const db = deps.db;
      const landing: typeof db = new Proxy(db, {
        get(target, property, receiver) {
          if (property !== "transaction") {
            const value: unknown = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (work: Parameters<typeof db.transaction>[0]) => {
            if (first) {
              first = false;
              await t.adapter.update(
                "nextly_jobs",
                { attempt_count: 2 },
                { and: [{ column: "id", op: "=", value: id }] }
              );
            }
            return target.transaction(work);
          };
        },
      });
      const cancelled = await cancelJob(
        { ...deps, db: landing },
        { id, caller: null, actor: { type: "user", id: operator } }
      );

      expect(cancelled.job.state).toBe("cancelled");
      const rows = await jobRows(t);
      expect(rows).toHaveLength(1);
      expect(factsOf(rows[0])).toEqual({ operation: "cancelled", attempts: 2 });
    });

    it("records nothing for the site's own trusted code", async () => {
      const { t } = await boot(dialect);
      const { id } = await failedJob(t);

      await retryJob(installedJobPersonActionDeps(), {
        id,
        caller: null,
        actor: undefined,
      });

      expect((await stored(t, id)).state).toBe("pending");
      expect(await jobRows(t)).toHaveLength(0);
    });

    it("refuses a Retry whose row the database refuses, and leaves the job failed", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { id } = await failedJob(t);

      await expect(
        withLogUnwritable(t, () => t.nextly.jobs.retry({ id, ...as(operator) }))
      ).rejects.toThrow();

      const job = await stored(t, id);
      expect(job.state).toBe("failed");
      expect(job.personActions).toBeNull();
      expect(await jobRows(t)).toHaveLength(0);
    });

    it("refuses a Cancel whose row the database refuses, and leaves the job waiting", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { slug } = kind(t);
      const id = await queue(t, slug, LATER);

      await expect(
        withLogUnwritable(t, () =>
          t.nextly.jobs.cancel({ id, ...as(operator) })
        )
      ).rejects.toThrow();

      expect((await stored(t, id)).state).toBe("pending");
      expect(await jobRows(t)).toHaveLength(0);
    });

    it("keeps a Retry made while the log is behind the code, without its row, and says so", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { id } = await failedJob(t);
      await logBehindTheCode(t);
      const warnings = captureWarnings();

      await t.nextly.jobs.retry({ id, ...as(operator) });

      expect((await stored(t, id)).state).toBe("pending");
      const lost = warnings.filter(
        w => (w as { kind?: unknown }).kind === "activity-row-lost"
      );
      expect(lost).toHaveLength(1);
      expect(lost[0]).toMatchObject({
        collection: "background-jobs",
        entityId: id,
      });
      expect(JSON.stringify(lost[0])).not.toContain("entry_title");
    });

    it("shows a person's row to who may manage the jobs, and not to a reader of the log alone", async () => {
      const { t } = await boot(dialect);
      const operator = await operatorOf(t);
      const { id } = await failedJob(t);
      await t.nextly.jobs.retry({ id, ...as(operator) });
      const rows = await jobRows(t);
      expect(rows).toHaveLength(1);

      const jobsReader = await userWhoMay(t, "jobs-reader", "read", [
        "activity-log",
      ]);
      await grantTo(t, jobsReader, "manage", ["background-jobs"]);
      const logOnly = await userWhoMay(t, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(jobsReader, rows)).toBe(1);
      expect(await shownTo(logOnly, rows)).toBe(0);
    });
  }
);

// ------------------------------------------------------------- releases

/** A post, as trusted code writes it. */
async function create(
  t: TestNextly,
  collection: string,
  title: string
): Promise<string> {
  const created = (await t.nextly.create({
    collection: collection as never,
    data: { title, status: "draft" } as never,
  })) as unknown as { item?: { id?: string }; id?: string };
  const id = created.item?.id ?? created.id;
  if (typeof id !== "string") throw new Error("no id from create");
  return id;
}

/** Checked as the person `userId` is. */
const person = (userId: string) => ({
  userId,
  overrideAccess: false as const,
});

/** A document of `collection` to add to a release. */
const doc = (collection: string, entryId: string) => ({
  scopeKind: "collection" as const,
  scopeSlug: collection,
  entryId,
  locale: null,
  action: "publish" as const,
});

describe.each(getConfiguredTestDialects())(
  "a person's changes to a release (%s)",
  dialect => {
    it("records each change a person makes as one row of its own, naming the release and the document by id", async () => {
      const { t, founder } = await boot(dialect);
      const post = await create(t, POSTS, "Spring menu");

      const release = await t.nextly.releases.create({
        title: "Spring launch",
        ...person(founder),
      });
      const member = await t.nextly.releases.addMember({
        releaseId: release.id,
        ...doc(POSTS, post),
        ...person(founder),
      });
      await t.nextly.releases.changeMemberAction({
        releaseId: release.id,
        memberId: member.id,
        action: "unpublish",
        ...person(founder),
      });
      await t.nextly.releases.changeMemberAction({
        releaseId: release.id,
        memberId: member.id,
        action: "publish",
        ...person(founder),
      });
      await t.nextly.releases.schedule({
        id: release.id,
        at: LATER,
        timezone: "UTC",
        ...person(founder),
      });
      await t.nextly.releases.schedule({
        id: release.id,
        at: LATER_STILL,
        timezone: "UTC",
        ...person(founder),
      });
      await t.nextly.releases.removeMember({
        releaseId: release.id,
        memberId: member.id,
        ...person(founder),
      });
      await t.nextly.releases.cancel({ id: release.id, ...person(founder) });

      const rows = await releaseRows(t);
      expect(operations(rows)).toEqual(
        [
          "create",
          "member-added",
          "member-action-changed",
          "member-action-changed",
          "scheduled",
          "rescheduled",
          "cancelled",
          "member-removed",
        ].sort()
      );
      for (const row of rows) {
        expect(row).toMatchObject({
          actorType: "user",
          userId: founder,
          collection: "content-releases",
          entryId: release.id,
          entryTitle: "Spring launch",
          subjectKind: "settings",
        });
      }
      const created = rows.find(row => row.action === "create")!;
      expect(factsOf(created)).toEqual({ state: "draft" });
      const added = rows.find(
        row => factsOf(row).operation === "member-added"
      )!;
      expect(factsOf(added)).toEqual({
        state: "draft",
        operation: "member-added",
        member: {
          scopeKind: "collection",
          scopeSlug: POSTS,
          entryId: post,
          locale: null,
          action: "publish",
        },
      });
      const toUnpublish = rows.filter(
        row => factsOf(row).operation === "member-action-changed"
      );
      expect(
        toUnpublish
          .map(row => factsOf(row).member as Record<string, unknown>)
          .map(named => `${String(named.from)}>${String(named.action)}`)
          .sort()
      ).toEqual(["publish>unpublish", "unpublish>publish"]);
      const scheduled = rows.find(
        row => factsOf(row).operation === "scheduled"
      );
      expect(factsOf(scheduled!)).toEqual({
        state: "scheduled",
        operation: "scheduled",
      });
    });

    it("records a rename and a deletion in their own transaction, a rename as one row naming the details that moved", async () => {
      const { t, founder } = await boot(dialect);
      const kept = await t.nextly.releases.create({
        title: "Spring launch",
        description: "Old notes",
        ...person(founder),
      });
      const dropped = await t.nextly.releases.create({
        title: "Dropped",
        ...person(founder),
      });

      await t.nextly.releases.update({
        id: kept.id,
        title: "Summer launch",
        description: "New notes",
        ...person(founder),
      });
      // Saved again as it stands: nothing moved, no row.
      await t.nextly.releases.update({
        id: kept.id,
        title: "Summer launch",
        ...person(founder),
      });
      await t.nextly.releases.delete({ id: dropped.id, ...person(founder) });

      const rows = await releaseRows(t);
      const renamed = rows.filter(
        row => row.entryId === kept.id && row.action === "update"
      );
      expect(renamed).toHaveLength(1);
      expect(renamed[0]).toMatchObject({
        userId: founder,
        entryTitle: "Summer launch",
      });
      expect(factsOf(renamed[0])).toEqual({
        state: "draft",
        changedFields: ["title", "description"],
      });
      const deleted = rows.filter(row => row.action === "delete");
      expect(deleted).toHaveLength(1);
      expect(deleted[0]).toMatchObject({
        userId: founder,
        entryId: dropped.id,
        entryTitle: "Dropped",
      });
      expect(factsOf(deleted[0])).toEqual({ state: "draft" });
    });

    it("refuses a rename and a deletion whose row the database refuses, and keeps both while the log is behind the code", async () => {
      const { t, founder } = await boot(dialect);
      const release = await t.nextly.releases.create({
        title: "Spring launch",
        ...person(founder),
      });

      await expect(
        withLogUnwritable(t, () =>
          t.nextly.releases.update({
            id: release.id,
            title: "Refused",
            ...person(founder),
          })
        )
      ).rejects.toThrow();
      await expect(
        withLogUnwritable(t, () =>
          t.nextly.releases.delete({ id: release.id, ...person(founder) })
        )
      ).rejects.toThrow();
      expect(
        await t.nextly.releases.findByID({ id: release.id })
      ).toMatchObject({ title: "Spring launch", revision: 0 });

      await logBehindTheCode(t);
      const warnings = captureWarnings();
      await t.nextly.releases.update({
        id: release.id,
        title: "Renamed anyway",
        ...person(founder),
      });
      await t.nextly.releases.delete({ id: release.id, ...person(founder) });
      expect(await t.nextly.releases.findByID({ id: release.id })).toBeNull();
      expect(
        warnings
          .filter(w => (w as { kind?: unknown }).kind === "activity-row-lost")
          .map(w => (w as { action?: unknown }).action)
      ).toEqual(["update", "delete"]);
    });

    it("records a document scheduled on its own as the release made, the document added and the release scheduled", async () => {
      const { t, founder } = await boot(dialect);
      const post = await create(t, POSTS, "On its own");

      const { release } = await t.nextly.releases.scheduleDocument({
        into: "own",
        title: "One post",
        at: LATER,
        timezone: "UTC",
        document: doc(POSTS, post),
        ...person(founder),
      });

      const rows = await releaseRows(t);
      expect(operations(rows)).toEqual(
        ["create", "member-added", "scheduled"].sort()
      );
      expect(rows.every(row => row.entryId === release.id)).toBe(true);
    });

    it("records a Publish now as the person's", async () => {
      const { t, founder } = await boot(dialect);
      const post = await create(t, POSTS, "Now");
      const release = await t.nextly.releases.create({
        title: "Right away",
        ...person(founder),
      });
      await t.nextly.releases.addMember({
        releaseId: release.id,
        ...doc(POSTS, post),
        ...person(founder),
      });
      await t.nextly.releases.schedule({
        id: release.id,
        at: LATER,
        timezone: "UTC",
        ...person(founder),
      });

      await t.nextly.releases.publishNow({
        id: release.id,
        ...person(founder),
      });

      const now = (await releaseRows(t)).filter(
        row => factsOf(row).operation === "publish-now"
      );
      expect(now).toHaveLength(1);
      expect(now[0]).toMatchObject({ userId: founder, entryId: release.id });
    });

    it("records a change made with an API key as the key's, and none for the site's own trusted code", async () => {
      const { t } = await boot(dialect);
      const repository = new ReleasesRepository(t.adapter);

      const byKey = await repository.createRelease(
        { title: "By a key" },
        { kind: "apiKey", keyId: "key-1" }
      );
      await t.nextly.releases.create({ title: "By the site" });

      const rows = await releaseRows(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorType: "apiKey",
        userId: "key-1",
        entryId: byKey.id,
      });
    });

    it("refuses a change whose row the database refuses, and leaves nothing of it", async () => {
      const { t, founder } = await boot(dialect);
      const post = await create(t, POSTS, "Kept out");
      const release = await t.nextly.releases.create({
        title: "Kept",
        ...person(founder),
      });

      await expect(
        withLogUnwritable(t, () =>
          t.nextly.releases.create({ title: "Refused", ...person(founder) })
        )
      ).rejects.toThrow();
      await expect(
        withLogUnwritable(t, () =>
          t.nextly.releases.addMember({
            releaseId: release.id,
            ...doc(POSTS, post),
            ...person(founder),
          })
        )
      ).rejects.toThrow();

      const titles = (
        await t.adapter.select<{ title: string }>("nextly_releases")
      ).map(row => row.title);
      expect(titles).toEqual(["Kept"]);
      expect(
        await t.nextly.releases.listMembers({ releaseId: release.id })
      ).toHaveLength(0);
      expect(await releaseRows(t)).toHaveLength(1);
    });

    it("keeps a change made while the log is behind the code, without its row, and says so", async () => {
      const { t, founder } = await boot(dialect);
      await logBehindTheCode(t);
      const warnings = captureWarnings();

      const release = await t.nextly.releases.create({
        title: "Made anyway",
        ...person(founder),
      });

      expect(
        await t.nextly.releases.findByID({ id: release.id })
      ).toMatchObject({ title: "Made anyway" });
      const lost = warnings.filter(
        w => (w as { kind?: unknown }).kind === "activity-row-lost"
      );
      expect(lost).toHaveLength(1);
      expect(lost[0]).toMatchObject({
        collection: "content-releases",
        entityId: release.id,
      });
    });

    it("shows a row naming a document only to a reader of releases who may read that document", async () => {
      const { t, founder } = await boot(dialect);
      const post = await create(t, POSTS, "Open");
      const secret = await create(t, SECRETS, "Closed");
      const release = await t.nextly.releases.create({
        title: "Mixed",
        ...person(founder),
      });
      for (const [collection, id] of [
        [POSTS, post],
        [SECRETS, secret],
      ] as const) {
        await t.nextly.releases.addMember({
          releaseId: release.id,
          ...doc(collection, id),
          ...person(founder),
        });
      }
      const rows = await releaseRows(t);
      expect(rows).toHaveLength(3);
      const made = rows.filter(row => row.action === "create");
      const ofPost = rows.filter(
        row =>
          (factsOf(row).member as { entryId?: string } | undefined)?.entryId ===
          post
      );
      const ofSecret = rows.filter(
        row =>
          (factsOf(row).member as { entryId?: string } | undefined)?.entryId ===
          secret
      );

      const readsPosts = await userWhoMay(t, "posts-reader", "read", [
        "activity-log",
        "content-releases",
        POSTS,
      ]);
      const readsReleases = await userWhoMay(t, "releases-reader", "read", [
        "activity-log",
        "content-releases",
      ]);
      const readsPostsOnly = await userWhoMay(t, "posts-only", "read", [
        "activity-log",
        POSTS,
      ]);

      expect(await shownTo(readsPosts, made)).toBe(1);
      expect(await shownTo(readsPosts, ofPost)).toBe(1);
      expect(await shownTo(readsPosts, ofSecret)).toBe(0);
      expect(await shownTo(readsReleases, made)).toBe(1);
      expect(await shownTo(readsReleases, ofPost)).toBe(0);
      expect(await shownTo(readsPostsOnly, rows)).toBe(0);
      expect(await shownTo(founder, rows)).toBe(3);
    });

    it("gives the dashboard's feed a member's row only for a reader who may read that document too", async () => {
      const { t, founder } = await boot(dialect);
      const post = await create(t, POSTS, "Open");
      const secret = await create(t, SECRETS, "Closed");
      const release = await t.nextly.releases.create({
        title: "Mixed",
        ...person(founder),
      });
      for (const [collection, id] of [
        [POSTS, post],
        [SECRETS, secret],
      ] as const) {
        await t.nextly.releases.addMember({
          releaseId: release.id,
          ...doc(collection, id),
          ...person(founder),
        });
      }
      const readsPosts = await userWhoMay(t, "feed-posts-reader", "read", [
        "content-releases",
        POSTS,
      ]);
      const readsReleases = await userWhoMay(
        t,
        "feed-releases-reader",
        "read",
        ["content-releases"]
      );

      /** The release's rows the feed gives `userId`, as the dashboard asks. */
      const feed = async (userId: string) => {
        const response = await getDashboardActivity(
          new Request("http://localhost/api/dashboard/activity?limit=50", {
            headers: { cookie: await sessionCookie(userId) },
          })
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          activities: Array<{ entryId: string | null; metadata: unknown }>;
        };
        return body.activities.filter(row => row.entryId === release.id);
      };
      const memberOf = (row: { metadata: unknown }) =>
        (row.metadata as { member?: { entryId?: string } } | null)?.member
          ?.entryId;

      const forPosts = await feed(readsPosts);
      expect(forPosts.map(memberOf).sort()).toEqual([post, undefined].sort());
      const forReleases = await feed(readsReleases);
      // The release made, and no member: neither row nor what it names.
      expect(forReleases.map(memberOf)).toEqual([undefined]);
      expect(JSON.stringify(forReleases)).not.toContain(secret);
      expect(JSON.stringify(forReleases)).not.toContain(post);
    });
  }
);

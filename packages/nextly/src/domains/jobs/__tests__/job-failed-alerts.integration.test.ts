/**
 * The failed job alert as the real runner raises it, and the two things that
 * close it.
 *
 * A job that fails for good alerts the super admin and everyone who may
 * manage background jobs, and nobody else; one that will be retried alerts
 * nobody. Its words keep the first line of the job's error with credentials
 * taken out, and its link is the jobs screen filtered to the job's kind.
 * Failures of one kind read as one row.
 *
 * Later work under the same dedupe key finishing closes the earlier failure,
 * while a failure of other work stays open. Once retention removes a failed
 * job, the next read of the Inbox finds its work gone and closes the alert;
 * before the removal, the same read leaves it open.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { isSuperAdmin } from "../../../services/lib/permissions";
import type { NoticesService } from "../../notices/notices-service";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  JOB_FAILED_NOTICE,
  failedJobsPath,
  jobOfOccurrence,
} from "../job-failed-notice";
import { JobRegistry, defineJob } from "../job-registry";
import { JobsRepository } from "../jobs-repository";
import { runJobNow } from "../jobs-runner";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const SLUG = "test:send";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  return current;
}

function noticesOf(): NoticesService {
  return container.get<NoticesService>("noticesService");
}

function directOf(t: TestNextly) {
  return t.nextly as unknown as {
    roles: {
      create: (args: {
        data: Record<string, unknown>;
      }) => Promise<{ item: { id: string } }>;
    };
    users: {
      update: (args: {
        id: string;
        data: Record<string, unknown>;
      }) => Promise<unknown>;
    };
  };
}

/**
 * The people of one site: its super admin (the first account), a person
 * whose role receives system alerts and may manage background jobs, and an
 * editor whose role may do neither.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const keeper = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  // The permissions a start seeds, as the site would have them.
  await seedPermissionsAndRolePresets();
  const granted = await t.adapter.select<{ id: unknown }>("permissions", {
    columns: ["id"],
    where: {
      and: [
        {
          column: "slug",
          op: "IN",
          value: ["manage-background-jobs", "receive-system-alerts"],
        },
      ],
    },
  });
  // Positive control: both permissions the alert asks exist, so an alert
  // missing for the keeper is the alert's doing, not the fixture's.
  expect(granted).toHaveLength(2);
  const role = await directOf(t).roles.create({
    data: {
      name: "Jobs keeper",
      slug: "jobs-keeper",
      permissionIds: granted.map(row => String(row.id)),
    },
  });
  await directOf(t).users.update({
    id: keeper,
    data: { roles: [role.item.id] },
  });
  expect(await isSuperAdmin(admin)).toBe(true);
  expect(await isSuperAdmin(keeper)).toBe(false);
  expect(await isSuperAdmin(editor)).toBe(false);
  return { admin, keeper, editor };
}

/**
 * A registry with one kind of job, failing while `failing.now` is true. Its
 * error names a credential in a URL and carries a second line, so the alert
 * is seen keeping neither.
 */
function sendRegistry(maxAttempts = 1) {
  const failing = { now: true };
  const registry = new JobRegistry();
  registry.register(
    defineJob({
      slug: SLUG,
      handler: async () => {
        if (failing.now) {
          throw new Error(
            "POST https://mailer:hunter2@smtp.example.com/send refused\n    at send (mailer.ts:10)"
          );
        }
      },
      retry: { maxAttempts },
    })
  );
  return { registry, failing };
}

/** Queue one job of the kind, under `dedupeKey`, and run it now. */
async function queueAndRun(
  t: TestNextly,
  registry: JobRegistry,
  dedupeKey: string | null
): Promise<string> {
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug: SLUG,
    input: {},
    runAt: null,
    runAsUserId: null,
    dedupeKey,
    now: NOW,
  });
  await runJobNow(t.adapter, registry, id, { now: () => NOW });
  return id;
}

/** A stored JSON value: text on SQLite, a value elsewhere. */
function parsed(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

/** Every failed job alert, straight from the table. */
async function stored(t: TestNextly) {
  const rows = await t.adapter.select<{
    userId: unknown;
    occurrence: unknown;
    data: unknown;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["userId", "occurrence", "data", "resolvedAt"],
    where: { and: [{ column: "kind", op: "=", value: JOB_FAILED_NOTICE.key }] },
  });
  return rows.map(row => ({
    userId: String(row.userId),
    jobId: jobOfOccurrence(String(row.occurrence)),
    data: parsed(row.data) as { slug: string; error: string },
    open: row.resolvedAt === null || row.resolvedAt === undefined,
  }));
}

/** Who holds an open alert about this job. */
async function openFor(t: TestNextly, jobId: string): Promise<string[]> {
  return (await stored(t))
    .filter(row => row.jobId === jobId && row.open)
    .map(row => row.userId)
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "the failed job alert (%s)",
  dialect => {
    it("alerts the super admin and who may manage jobs, and nobody else", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const { registry } = sendRegistry();

      const job = await queueAndRun(t, registry, null);

      expect(await openFor(t, job)).toEqual([admin, keeper].sort());
    });

    it("keeps the error's first line without its credential, and links to the kind's failed jobs", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const { registry } = sendRegistry();
      const job = await queueAndRun(t, registry, null);

      const [row] = (await stored(t)).filter(r => r.jobId === job);
      expect(row?.data.slug).toBe(SLUG);
      expect(row?.data.error).toContain("smtp.example.com");
      expect(row?.data.error).not.toContain("hunter2");
      expect(row?.data.error).not.toContain("mailer.ts");

      const page = await noticesOf().find({ userId: keeper });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]?.title).toBe(
        `Job '${SLUG}' failed: ${row?.data.error}`
      );
      expect(page.rows[0]?.subject.link).toBe(failedJobsPath(SLUG));
    });

    it("alerts nobody for a failure that will be retried", async () => {
      const t = await boot(dialect);
      await people(t);
      const { registry } = sendRegistry(3);

      await queueAndRun(t, registry, null);

      expect(await stored(t)).toEqual([]);
    });

    it("reads three failures of one kind as one row", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const { registry } = sendRegistry();
      for (let n = 0; n < 3; n += 1) await queueAndRun(t, registry, null);

      const page = await noticesOf().find({ userId: keeper });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]?.title).toBe(`3 '${SLUG}' jobs failed`);
      expect(page.rows[0]?.group?.count).toBe(3);
    });

    it("closes when later work under the same key finishes, and leaves other work's open", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const { registry, failing } = sendRegistry();
      const first = await queueAndRun(t, registry, "order-1");
      const other = await queueAndRun(t, registry, "order-2");
      const keyless = await queueAndRun(t, registry, null);
      expect(await openFor(t, first)).toEqual([admin, keeper].sort());

      failing.now = false;
      await queueAndRun(t, registry, "order-1");

      expect(await openFor(t, first)).toEqual([]);
      // The control: a key that finished closes its own work alone.
      expect(await openFor(t, other)).toEqual([admin, keeper].sort());
      expect(await openFor(t, keyless)).toEqual([admin, keeper].sort());
    });

    it("closes at the next read once retention removes the failed job, and not before", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const { registry } = sendRegistry();
      const job = await queueAndRun(t, registry, null);

      // The control: a read while the failed job is still on the jobs
      // screen leaves the alert open.
      await noticesOf().find({ userId: keeper });
      expect(await openFor(t, job)).toEqual([admin, keeper].sort());

      const removed = await new JobsRepository(t.adapter).pruneTerminal(
        new Date(Date.now() + 8 * DAY),
        100
      );
      expect(removed).toBe(1);
      await noticesOf().find({ userId: keeper });

      expect(await openFor(t, job)).toEqual([]);
    });

    it("keeps leading to the kind's failed jobs once it is fixed", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const { registry, failing } = sendRegistry();
      await queueAndRun(t, registry, "order-1");
      failing.now = false;
      await queueAndRun(t, registry, "order-1");

      const page = await noticesOf().find({ userId: keeper });
      expect(page.rows).toHaveLength(1);
      // The control: the alert is fixed, so what is asserted is a fixed one.
      expect(page.rows[0]?.resolvedAt).not.toBeNull();
      expect(page.rows[0]?.subject.link).toBe(failedJobsPath(SLUG));
      expect(page.rows[0]?.subject.gone).toBe(false);
    });
  }
);

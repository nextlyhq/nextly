/**
 * The failed job alert's email as the real runner and the real jobs pass
 * send it: summed up once an hour, never one email per failure.
 *
 * Three background jobs fail for good inside one UTC clock hour, each raising
 * the alert for the super admin and the person who may manage background
 * jobs. Each of those two has one summary job queued for the hour, set to run
 * a minute after the hour ends; a jobs pass before then sends nothing, and the
 * pass after it sends each of them exactly one email naming the three
 * failures. The editor, who may not manage jobs, holds no alert and is sent
 * nothing.
 *
 * The clock is held (`Date` only) at chosen instants inside an hour that has
 * not begun yet, so the three failures cannot straddle a real hour boundary
 * and every row the test writes is newer than those its fixtures wrote.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { isSuperAdmin } from "../../../services/lib/permissions";
import { defineEmailProvider } from "../../email/provider-definition";
import type { EmailProviderAdapter } from "../../email/types";
import {
  NOTICE_SUMMARY_EMAIL_JOB,
  NOTICE_SUMMARY_SEND_DELAY_MS,
  type NoticeSummaryJobInput,
} from "../../notices/notice-summary-queue";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { JOB_FAILED_NOTICE } from "../job-failed-notice";
import { JobRegistry, defineJob } from "../job-registry";
import { JobsRepository } from "../jobs-repository";
import { runJobNow, runJobsPass } from "../jobs-runner";

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const SLUG = "test:send";

const sent: Array<Parameters<EmailProviderAdapter["send"]>[0]> = [];
let current: TestNextly | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await current?.destroy();
  current = undefined;
  sent.length = 0;
});

/** A provider that keeps what it is handed, so what a person would receive is read as sent. */
const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-job-failed-summary",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: async options => {
      sent.push(options);
      return { success: true, messageId: "captured" };
    },
  }),
});

/** A site whose email goes through the capturing provider. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    plugins: [
      definePlugin({
        name: "mailer",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: { emailProviders: [capturing] },
      } as never),
    ],
  });
  return current;
}

/** Makes the capturing provider the site's default, so the site sends email. */
async function sendEmail(t: TestNextly): Promise<void> {
  await t.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "capturing-job-failed-summary",
      fromEmail: "provider@example.com",
      configuration: {},
      isDefault: true,
    },
  });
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
 * whose role may manage background jobs, and an editor whose role may not.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const keeper = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  await seedPermissionsAndRolePresets();
  const [manage] = await t.adapter.select<{ id: unknown }>("permissions", {
    columns: ["id"],
    where: {
      and: [{ column: "slug", op: "=", value: "manage-background-jobs" }],
    },
  });
  // Positive control: the permission the audience names exists, so an
  // email missing for the keeper is the email's doing, not the fixture's.
  expect(manage).toBeDefined();
  const role = await directOf(t).roles.create({
    data: {
      name: "Jobs keeper",
      slug: "jobs-keeper",
      permissionIds: [String(manage?.id)],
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

/** Each person's address, by id. */
async function addresses(t: TestNextly): Promise<Map<string, string>> {
  const rows = await t.adapter.select<{ id: unknown; email: unknown }>(
    "users",
    { columns: ["id", "email"] }
  );
  return new Map(rows.map(row => [String(row.id), String(row.email)]));
}

/** A registry with one kind of job, which always fails and is never retried. */
function failingRegistry(): JobRegistry {
  const registry = new JobRegistry();
  registry.register(
    defineJob({
      slug: SLUG,
      handler: async () => {
        throw new Error("The mail server refused the message.");
      },
      retry: { maxAttempts: 1 },
    })
  );
  return registry;
}

/** Queue one job of the failing kind at the held clock, and run it now, so it fails for good. */
async function failOne(t: TestNextly, registry: JobRegistry): Promise<void> {
  const now = new Date();
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug: SLUG,
    input: {},
    runAt: null,
    runAsUserId: null,
    dedupeKey: null,
    now,
  });
  const result = await runJobNow(t.adapter, registry, id, { now: () => now });
  // Positive control: the job really failed for good, which is what raises the alert.
  expect(result).toMatchObject({ claimed: 1, failed: 1 });
}

/** A stored value as each dialect hands it back: JSON text, or the value. */
function parsed(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

/** A stored instant as each dialect hands it back: a Date, epoch milliseconds, or text. */
function instant(value: unknown): Date {
  if (value instanceof Date) return value;
  return new Date(typeof value === "number" ? value : String(value));
}

/** Every queued summary job of the failed job alert: whose, which window, when, and its state. */
async function summaryJobs(t: TestNextly) {
  const rows = await t.adapter.select<Record<string, unknown>>("nextly_jobs", {
    where: {
      and: [{ column: "slug", op: "=", value: NOTICE_SUMMARY_EMAIL_JOB }],
    },
  });
  return rows
    .map(row => ({
      input: parsed(row.input) as NoticeSummaryJobInput,
      runAt: instant(row.runAt ?? row.run_at),
      state: String(row.state),
    }))
    .filter(job => job.input.kind === JOB_FAILED_NOTICE.key);
}

/** How many open failed job alerts each person holds. */
async function openAlerts(t: TestNextly): Promise<Map<string, number>> {
  const rows = await t.adapter.select<{ userId: unknown; resolvedAt: unknown }>(
    NOTICES_TABLE,
    {
      columns: ["userId", "resolvedAt"],
      where: {
        and: [{ column: "kind", op: "=", value: JOB_FAILED_NOTICE.key }],
      },
    }
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.resolvedAt !== null && row.resolvedAt !== undefined) continue;
    const userId = String(row.userId);
    counts.set(userId, (counts.get(userId) ?? 0) + 1);
  }
  return counts;
}

/** The summary emails of this kind the provider was handed, by address, sorted. */
function summaryEmailsTo(): string[] {
  return sent
    .filter(message =>
      String(message.subject).startsWith(`${JOB_FAILED_NOTICE.label}:`)
    )
    .map(message => String(message.to))
    .sort();
}

/** One jobs pass of the site's own registry, at the held clock. */
async function jobsPass(t: TestNextly) {
  return runJobsPass(t.adapter, container.get<JobRegistry>("jobRegistry"), {
    now: () => new Date(),
    retentionMs: null,
  });
}

describe.each(getConfiguredTestDialects())(
  "the failed job alert's email (%s)",
  dialect => {
    it("sends each person who receives the alert one summary for three failures in one hour, once the hour has ended", async () => {
      const t = await boot(dialect);
      const { admin, keeper, editor } = await people(t);
      await sendEmail(t);
      const to = await addresses(t);
      // Read before the clock is held: an hour that has not begun yet.
      const windowStart = (Math.floor(Date.now() / HOUR) + 2) * HOUR;
      const windowEnd = windowStart + HOUR;
      sent.length = 0;

      vi.useFakeTimers({ toFake: ["Date"], now: windowStart + 5 * MINUTE });
      const registry = failingRegistry();
      for (const minute of [5, 25, 45]) {
        vi.setSystemTime(windowStart + minute * MINUTE);
        await failOne(t, registry);
      }

      // Positive control: three open alerts each for the two who receive it,
      // none for the editor, so what follows is about the email alone.
      const alerts = await openAlerts(t);
      expect(alerts.get(admin)).toBe(3);
      expect(alerts.get(keeper)).toBe(3);
      expect(alerts.has(editor)).toBe(false);

      // One summary job per person for the hour, not one per failure, set to
      // run a minute after the hour ends.
      const queued = await summaryJobs(t);
      expect(queued.map(job => job.input.userId).sort()).toEqual(
        [admin, keeper].sort()
      );
      for (const job of queued) {
        expect(job.input.windowStart).toBe(new Date(windowStart).toISOString());
        expect(job.input.windowEnd).toBe(new Date(windowEnd).toISOString());
        expect(job.runAt.getTime()).toBe(
          windowEnd + NOTICE_SUMMARY_SEND_DELAY_MS
        );
      }

      // A pass inside the hour sends nothing: the summaries wait for its end.
      vi.setSystemTime(windowEnd - 1000);
      await jobsPass(t);
      expect(summaryEmailsTo()).toEqual([]);
      expect((await summaryJobs(t)).map(job => job.state)).toEqual([
        "pending",
        "pending",
      ]);

      // Once the hour has ended: exactly one email to each, naming all three.
      vi.setSystemTime(windowEnd + NOTICE_SUMMARY_SEND_DELAY_MS + 1000);
      await jobsPass(t);
      expect(summaryEmailsTo()).toEqual([to.get(admin), to.get(keeper)].sort());
      expect(summaryEmailsTo()).not.toContain(to.get(editor));
      for (const message of sent.filter(each =>
        String(each.subject).startsWith(`${JOB_FAILED_NOTICE.label}:`)
      )) {
        expect(message.subject).toBe(
          `${JOB_FAILED_NOTICE.label}: 3 new between ${new Date(windowStart).toISOString().slice(11, 16)} and ${new Date(windowEnd).toISOString().slice(11, 16)} UTC`
        );
      }
      expect((await summaryJobs(t)).map(job => job.state)).toEqual([
        "done",
        "done",
      ]);
    });
  }
);

/**
 * The failed job alert's email as the real runner and the real jobs pass
 * send it: summed up once an hour, never one email per failure.
 *
 * Three background jobs fail for good inside one UTC clock hour, each raising
 * the alert, a system alert, for the super admin and the person whose role
 * receives system alerts and may manage background jobs. Each of those two
 * has one summary job queued for the hour, set to run a minute after the hour
 * ends; a jobs pass before then sends nothing, and the pass after it sends
 * each of them exactly one email naming the three failures. Nobody else holds
 * an alert or is sent anything: not a person with the built-in Admin role,
 * which may manage background jobs but was never given "Receive system
 * alerts", not a person given that permission alone, who may not open the
 * jobs screen, and not an editor.
 *
 * With the site's "Email system alerts" off, or `NEXTLY_SYSTEM_ALERT_EMAILS`
 * set to `off` while the setting is on, the same failures are still recorded
 * for both, and no summary is sent.
 *
 * Who may see an alert is asked again at read time, so an item already
 * stored is hidden from a person who may not see it now: one written for a
 * person with the Admin role as the earlier release wrote it, and one whose
 * person has since lost `manage-background-jobs`. Each is left out of their
 * Inbox's list and counts, and their queued summary sends nothing.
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
import { MetaService } from "../../meta/services/meta-service";
import { consoleLogger } from "../../../shared/types";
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
import type { NoticesService } from "../../notices/notices-service";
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
  vi.unstubAllEnvs();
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

/** The ids of these permissions, by slug. */
async function permissionIds(
  t: TestNextly,
  slugs: readonly string[]
): Promise<Map<string, string>> {
  const rows = await t.adapter.select<{ id: unknown; slug: unknown }>(
    "permissions",
    {
      columns: ["id", "slug"],
      where: { and: [{ column: "slug", op: "IN", value: [...slugs] }] },
    }
  );
  return new Map(rows.map(row => [String(row.slug), String(row.id)]));
}

/** A role holding exactly these permissions, given to `userId`. */
async function giveRole(
  t: TestNextly,
  userId: string,
  name: string,
  permissionIds: readonly string[]
): Promise<void> {
  const role = await directOf(t).roles.create({
    data: {
      name,
      slug: name.toLowerCase().replace(/\s+/g, "-"),
      permissionIds: [...permissionIds],
    },
  });
  await directOf(t).users.update({
    id: userId,
    data: { roles: [role.item.id] },
  });
}

/**
 * The people of one site: its super admin (the first account), a person
 * whose role receives system alerts and may manage background jobs, a person
 * with the built-in Admin role, a person given "Receive system alerts" alone,
 * and an editor whose role may do none of it.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const keeper = await seedLiveAuthor(t);
  const adminRole = await seedLiveAuthor(t);
  const receiveOnly = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  await seedPermissionsAndRolePresets();
  const ids = await permissionIds(t, [
    "manage-background-jobs",
    "receive-system-alerts",
  ]);
  // Positive control: both permissions the alert asks exist, so an email
  // missing for the keeper is the email's doing, not the fixture's.
  expect(ids.size).toBe(2);
  await giveRole(t, keeper, "Jobs keeper", [...ids.values()]);
  await giveRole(t, receiveOnly, "Alerts only", [
    String(ids.get("receive-system-alerts")),
  ]);
  // The built-in Admin role, as the preset seeding left it.
  const [preset] = await t.adapter.select<{ id: unknown }>("roles", {
    columns: ["id"],
    where: { and: [{ column: "slug", op: "=", value: "admin" }] },
  });
  expect(preset).toBeDefined();
  await directOf(t).users.update({
    id: adminRole,
    data: { roles: [String(preset?.id)] },
  });
  expect(await isSuperAdmin(admin)).toBe(true);
  for (const other of [keeper, adminRole, receiveOnly, editor]) {
    expect(await isSuperAdmin(other)).toBe(false);
  }
  return { admin, keeper, adminRole, receiveOnly, editor };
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

/** One person's failed job alerts as stored: what each was recorded about. */
async function alertRowsOf(t: TestNextly, userId: string) {
  const rows = await t.adapter.select<Record<string, unknown>>(NOTICES_TABLE, {
    columns: ["subjectId", "occurrence", "data"],
    where: {
      and: [
        { column: "kind", op: "=", value: JOB_FAILED_NOTICE.key },
        { column: "userId", op: "=", value: userId },
      ],
    },
  });
  return rows.map(row => ({
    subjectId: String(row.subjectId),
    occurrence: String(row.occurrence),
    data: parsed(row.data) as { slug: string; error: string },
  }));
}

/**
 * What `userId`'s Inbox shows of the failed job alert now, as its screens
 * read it: the Alerts tab's rows and total, and the tab's count, each of
 * this kind only, so another alert the held clock may raise is not counted.
 * A kind the person may not see reads as empty: the read-time check.
 */
async function inboxOf(userId: string) {
  const notices = container.get<NoticesService>("noticesService");
  const scope = { userId, tab: "alerts" as const, kind: JOB_FAILED_NOTICE.key };
  const page = await notices.find(scope);
  return {
    rows: page.rows.length,
    total: page.total,
    counted: await notices.count(scope),
  };
}

/** The open alerts the Inbox's button counts for `userId`, of every kind. */
async function buttonAlerts(userId: string): Promise<number> {
  return (await container.get<NoticesService>("noticesService").counts(userId))
    .alerts;
}

const SHOWN_ONE = { rows: 1, total: 1, counted: 1 };
const SHOWN_NONE = { rows: 0, total: 0, counted: 0 };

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

/** Store the site's "Email system alerts" setting as a person's change would. */
async function storeAlertEmails(t: TestNextly, enabled: boolean) {
  await new MetaService(t.adapter, consoleLogger).set("system-alerts.emails", {
    changeId: `test-${String(enabled)}`,
    enabled,
    changedAt: new Date().toISOString(),
    changedBy: null,
  });
}

/**
 * Three failures in an hour that has not begun (`hoursAhead` from now), then
 * a jobs pass after it ends: the alerts each person holds, and the summary
 * emails sent to whom.
 */
async function failThreeAndSend(t: TestNextly, hoursAhead = 2) {
  const windowStart = (Math.floor(Date.now() / HOUR) + hoursAhead) * HOUR;
  const windowEnd = windowStart + HOUR;
  sent.length = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: windowStart + 5 * MINUTE });
  const registry = failingRegistry();
  for (const minute of [5, 25, 45]) {
    vi.setSystemTime(windowStart + minute * MINUTE);
    await failOne(t, registry);
  }
  const alerts = await openAlerts(t);
  vi.setSystemTime(windowEnd + NOTICE_SUMMARY_SEND_DELAY_MS + 1000);
  await jobsPass(t);
  return { alerts, emailed: summaryEmailsTo() };
}

describe.each(getConfiguredTestDialects())(
  "the failed job alert's email (%s)",
  dialect => {
    it("sends each person who receives the alert one summary for three failures in one hour, once the hour has ended", async () => {
      const t = await boot(dialect);
      const { admin, keeper, adminRole, receiveOnly, editor } = await people(t);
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

      // Three open alerts each for the two who receive it, and none for
      // anyone else: the Admin role and the permission alone included.
      const alerts = await openAlerts(t);
      expect(alerts.get(admin)).toBe(3);
      expect(alerts.get(keeper)).toBe(3);
      expect(alerts.has(adminRole)).toBe(false);
      expect(alerts.has(receiveOnly)).toBe(false);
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
      for (const other of [adminRole, receiveOnly, editor]) {
        expect(summaryEmailsTo()).not.toContain(to.get(other));
      }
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

    it("records the alerts and sends no summary while Email system alerts is off", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      await sendEmail(t);
      await storeAlertEmails(t, false);
      const { alerts, emailed } = await failThreeAndSend(t);
      // The Inbox items stay: only the email stops.
      expect(alerts.get(admin)).toBe(3);
      expect(alerts.get(keeper)).toBe(3);
      expect(emailed).toEqual([]);
    });

    it("sends no summary under NEXTLY_SYSTEM_ALERT_EMAILS=off though the setting is on", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      await sendEmail(t);
      await storeAlertEmails(t, true);
      vi.stubEnv("NEXTLY_SYSTEM_ALERT_EMAILS", "off");
      const { alerts, emailed } = await failThreeAndSend(t);
      expect(alerts.get(admin)).toBe(3);
      expect(alerts.get(keeper)).toBe(3);
      expect(emailed).toEqual([]);
      // The control: the same site with the variable removed sends both, for
      // a later hour of its own.
      vi.unstubAllEnvs();
      vi.useRealTimers();
      const again = await failThreeAndSend(t, 5);
      expect(again.emailed).toHaveLength(2);
    });

    it("hides an alert written for an Admin-role user the earlier way: their Inbox lists and counts none, and their summary sends nothing", async () => {
      const t = await boot(dialect);
      const { admin, keeper, adminRole } = await people(t);
      await sendEmail(t);
      const to = await addresses(t);
      const windowStart = (Math.floor(Date.now() / HOUR) + 2) * HOUR;
      const windowEnd = windowStart + HOUR;
      sent.length = 0;
      vi.useFakeTimers({ toFake: ["Date"], now: windowStart + 5 * MINUTE });
      await failOne(t, failingRegistry());

      // The same alert written for the Admin-role user as the earlier
      // release wrote it, for every holder of manage-background-jobs, its
      // summary queued with it: what an upgraded site's database holds.
      const [stored] = await alertRowsOf(t, admin);
      expect(stored).toBeDefined();
      const written = await container
        .get<NoticesService>("noticesService")
        .record({
          kind: JOB_FAILED_NOTICE,
          userId: adminRole,
          subjectId: String(stored?.subjectId),
          occurrence: String(stored?.occurrence),
          data: stored?.data ?? { slug: SLUG, error: "" },
          actor: null,
        });
      // Positive controls: the item and its summary job stand.
      expect(written.created).toBe(true);
      expect((await openAlerts(t)).get(adminRole)).toBe(1);
      expect((await summaryJobs(t)).map(job => job.input.userId)).toContain(
        adminRole
      );

      expect(await inboxOf(adminRole)).toEqual(SHOWN_NONE);
      expect(await buttonAlerts(adminRole)).toBe(0);
      expect(await inboxOf(admin)).toEqual(SHOWN_ONE);

      vi.setSystemTime(windowEnd + NOTICE_SUMMARY_SEND_DELAY_MS + 1000);
      await jobsPass(t);
      expect(summaryEmailsTo()).toEqual([to.get(admin), to.get(keeper)].sort());
    });

    it("hides an alert from a person who loses manage-background-jobs: their Inbox lists and counts none, and their summary sends nothing", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      await sendEmail(t);
      const to = await addresses(t);
      const windowStart = (Math.floor(Date.now() / HOUR) + 2) * HOUR;
      const windowEnd = windowStart + HOUR;
      sent.length = 0;
      vi.useFakeTimers({ toFake: ["Date"], now: windowStart + 5 * MINUTE });
      await failOne(t, failingRegistry());
      // Positive controls: the keeper holds both, sees it, and has a summary
      // queued for the hour.
      expect(await inboxOf(keeper)).toEqual(SHOWN_ONE);
      expect(
        (await summaryJobs(t)).map(job => job.input.userId).sort()
      ).toEqual([admin, keeper].sort());

      // The keeper's role is changed to Receive system alerts alone.
      const ids = await permissionIds(t, ["receive-system-alerts"]);
      await giveRole(t, keeper, "Alerts kept", [
        String(ids.get("receive-system-alerts")),
      ]);

      expect(await inboxOf(keeper)).toEqual(SHOWN_NONE);
      expect(await buttonAlerts(keeper)).toBe(0);
      expect(await inboxOf(admin)).toEqual(SHOWN_ONE);
      // Hidden as it is read, not removed: the item still stands.
      expect((await openAlerts(t)).get(keeper)).toBe(1);

      vi.setSystemTime(windowEnd + NOTICE_SUMMARY_SEND_DELAY_MS + 1000);
      await jobsPass(t);
      expect(summaryEmailsTo()).toEqual([to.get(admin)]);
    });
  }
);

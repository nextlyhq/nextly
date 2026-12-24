/**
 * The "Scheduled work isn't running" alert, against a real database, on
 * every configured dialect, with no runner at all.
 *
 * - Late, it is one warning alert for the super admin and the people who
 *   receive system alerts and may manage background jobs, and nobody else
 *   (not someone who may only manage background jobs, as the built-in Admin
 *   role may), however often it is read; once
 *   a scheduled release is missed it is the same alert, critical, unread
 *   again.
 * - Opening it marks it read and leaves it open; it cannot be marked Done
 *   while it is open; it clears itself once a pass runs and nothing due is
 *   left over.
 * - Reads overlap: a healthy answer that lands after a newer read recorded
 *   the alert leaves it open, and one that closes the alert while its
 *   problem stands has it opened again by the next read.
 * - Queued email waiting on the stopped queue is told in this one alert, not
 *   a second: the email check, which runs at boot and after each attempt,
 *   opens no "Email isn't sending" alert for it, and closes one it opened
 *   before work stopped. A provider that fails is still its own alert, and
 *   email still stuck once work runs again is reported by the email check
 *   again.
 * - Its email is off by default. A person who turns it on is sent one,
 *   straight through the email provider with no job queued, once for the
 *   incident however often it is read.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { env } from "../../../lib/env";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { consoleLogger } from "../../../shared/types";
import { rowLockServer } from "../../audit/audit-log-writer";
import {
  checkEmailSending,
  EMAIL_NOT_SENDING_NOTICE,
  installedSendingDeps,
} from "../../email/email-not-sending";
import { defineEmailProvider } from "../../email/provider-definition";
import { storeQueuedEmail } from "../../email/queued-send";
import type { EmailProviderAdapter } from "../../email/types";
import { JobRegistry, defineJob } from "../../jobs/job-registry";
import { JobsRepository } from "../../jobs/jobs-repository";
import { runJobsPass } from "../../jobs/jobs-runner";
import { MetaService } from "../../meta/services/meta-service";
import {
  checkAlertsOnEveryReadForTests,
  type NoticesService,
} from "../../notices/notices-service";
import { pluginSettingsSecrets } from "../../plugins/settings-service";
import { SCHEDULED_WORK_NOTICE } from "../../notices/scheduled-work-notice";
import { ReleasesRepository } from "../../releases/releases-repository";
import { scheduleAsItStands } from "../../releases/__tests__/helpers/release-writes";
import type { ScheduledWorkHealth } from "../health-types";
import {
  recordScheduledWorkAlert,
  scheduledWorkAlertsBefore,
} from "../scheduled-work-alert";
import { JOBS_LAST_PASS_STARTED_AT_KEY } from "../scheduled-work-times";

const sent: Array<Parameters<EmailProviderAdapter["send"]>[0]> = [];
/** How many of the next sends the provider refuses, as a wrong key would. */
const refusing = { next: 0 };
let current: TestNextly | undefined;

// Each test changes what the alert's check finds and reads the Inbox again at
// once, so every read here checks, as a read half a minute later would: the
// Inbox's own interval between checks is held by
// `inbox-read-checks.integration.test.ts`.
beforeAll(() => checkAlertsOnEveryReadForTests(true));
afterAll(() => checkAlertsOnEveryReadForTests(false));

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  sent.length = 0;
  refusing.next = 0;
});

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-scheduled-work",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: async options => {
      if (refusing.next > 0) {
        refusing.next -= 1;
        // Refused for good: the provider's failure, which no retry fixes.
        throw Object.assign(new Error("unauthorized"), {
          emailFailure: { retryable: false, reason: "Refused." },
        });
      }
      sent.push(options);
      return { success: true, messageId: "captured" };
    },
  }),
});

/** An instance that sends email through the capturing provider. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
    ],
    plugins: [
      definePlugin({
        name: "mailer",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: { emailProviders: [capturing] },
      } as never),
    ],
  });
  current = t;
  await t.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "capturing-scheduled-work",
      fromEmail: "provider@example.com",
      configuration: {},
      isDefault: true,
    },
  });
  return t;
}

const minutes = (n: number): number => n * 60_000;
const TASK = "test:scheduled-work-alert";

function noticesOf(t: TestNextly): NoticesService {
  return t.getService("noticesService") as unknown as NoticesService;
}

/** A registry with one job that does nothing, as a real one would succeed. */
function registry(): JobRegistry {
  const jobs = new JobRegistry();
  jobs.register(defineJob({ slug: TASK, handler: async () => {} }));
  return jobs;
}

/** A job of `slug`, queued at `at`, due from then on. */
function queueJob(t: TestNextly, at: Date, slug = TASK) {
  return new JobsRepository(t.adapter).enqueue({
    slug,
    input: {},
    runAt: null,
    runAsUserId: null,
    dedupeKey: null,
    now: at,
  });
}

/** An empty release scheduled for `at`. */
async function scheduledRelease(t: TestNextly, at: Date): Promise<void> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({
    title: "Launch",
    kind: "release",
  });
  expect(await scheduleAsItStands(repo, release.id, at, "UTC")).toBe(true);
}

/**
 * The people of one site: a super admin, a person who receives system alerts
 * and may manage background jobs, a person who may only manage background
 * jobs, and an editor who may do neither.
 */
async function people(t: TestNextly) {
  const admin = await superAdminUser(t, "admin");
  const operator = await userWhoMay(t, "operator", "manage", [
    "background-jobs",
  ]);
  await grantTo(t, operator, "receive", ["system-alerts"]);
  return {
    admin,
    operator,
    jobsOnly: await userWhoMay(t, "jobs-only", "manage", ["background-jobs"]),
    editor: await userWhoMay(t, "editor", "read", ["posts"]),
  };
}

/** Every scheduled work alert, straight from the table. */
async function stored(t: TestNextly) {
  const rows = await t.adapter.select<{
    id: string;
    userId: unknown;
    critical: unknown;
    readAt: unknown;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["id", "userId", "critical", "readAt", "resolvedAt"],
    where: {
      and: [{ column: "kind", op: "=", value: SCHEDULED_WORK_NOTICE.key }],
    },
  });
  return rows.map(row => ({
    id: String(row.id),
    userId: String(row.userId),
    critical: row.critical === true || row.critical === 1,
    read: row.readAt !== null && row.readAt !== undefined,
    open: row.resolvedAt === null || row.resolvedAt === undefined,
  }));
}

/** An answer that scheduled work is running, as an older read had it. */
const HEALTHY: ScheduledWorkHealth = {
  level: "none",
  lastPassStartedAt: null,
  missedReleases: 0,
};

/** This person's open alerts, as their Inbox lists them. */
async function openAlerts(t: TestNextly, userId: string) {
  const page = await noticesOf(t).find({
    userId,
    tab: "alerts",
    open: true,
  });
  return page.rows;
}

/** The queue last ran an hour ago, and a job has waited 20 minutes since. */
async function stoppedWithWorkWaiting(t: TestNextly): Promise<void> {
  const now = Date.now();
  await new MetaService(t.adapter, consoleLogger).set(
    JOBS_LAST_PASS_STARTED_AT_KEY,
    new Date(now - minutes(60)).toISOString()
  );
  await queueJob(t, new Date(now - minutes(20)));
}

/** The last pass started `ago` ms before now. */
async function lastPassAgo(t: TestNextly, ago: number): Promise<void> {
  await new MetaService(t.adapter, consoleLogger).set(
    JOBS_LAST_PASS_STARTED_AT_KEY,
    new Date(Date.now() - ago).toISOString()
  );
}

/**
 * One real queued email, stored by the queue's own write half an hour ago
 * and never attempted, its job dated back with it: waiting, 15 minutes late.
 */
async function waitingEmail(t: TestNextly): Promise<void> {
  const dialect = t.adapter.getCapabilities().dialect;
  const at = new Date(Date.now() - minutes(30));
  const stored = await t.adapter.transaction(ctx =>
    storeQueuedEmail(ctx, {
      scope: "site",
      message: {
        kind: "message",
        send: { subject: "Welcome", html: "<p>Hi</p>", to: "ada@x.test" },
      },
      person: null,
      secrets: pluginSettingsSecrets(env),
      lockServer: rowLockServer(t.adapter, dialect),
      dialect,
      now: at,
    })
  );
  if (stored.state !== "waiting") throw new Error("no job was queued");
  await t.adapter.updateCount(
    "nextly_jobs",
    { createdAt: at },
    { and: [{ column: "id", op: "=", value: stored.jobId }] }
  );
}

/** The email check, as boot, each attempt and every jobs run make it. */
async function checkEmail(): Promise<void> {
  const deps = installedSendingDeps();
  if (deps === null) throw new Error("the email service is not registered");
  await checkEmailSending({
    ...deps,
    notices: container.get<NoticesService>("noticesService"),
  });
}

/** The kinds of this person's open alerts, read as their Inbox reads them. */
async function openKinds(t: TestNextly, userId: string): Promise<string[]> {
  await noticesOf(t).counts(userId);
  return (await openAlerts(t, userId)).map(notice => notice.kind).sort();
}

describe.each(getConfiguredTestDialects())(
  "the scheduled work alert (%s)",
  (dialect: TestDialect) => {
    it("is one warning for super admins and job managers who receive system alerts, whoever reads, and only them", async () => {
      const t = await boot(dialect);
      const { admin, operator, jobsOnly, editor } = await people(t);
      await stoppedWithWorkWaiting(t);

      // Read four times, by four people: one alert each, never more, and
      // none for someone who may only manage background jobs.
      await noticesOf(t).counts(editor);
      await noticesOf(t).counts(jobsOnly);
      await noticesOf(t).counts(admin);
      await noticesOf(t).counts(operator);

      const rows = await stored(t);
      expect(rows.map(row => row.userId).sort()).toEqual(
        [admin, operator].sort()
      );
      expect(rows.every(row => row.open && !row.critical)).toBe(true);
      const [shown] = await openAlerts(t, operator);
      expect(shown).toMatchObject({
        kind: "jobs.not-running",
        title: "Scheduled work is late",
        critical: false,
        subject: { link: "/admin/settings/background-jobs", gone: false },
      });
      expect(shown?.body).toContain("Last ran 1 hour ago.");
      expect(await openAlerts(t, editor)).toEqual([]);
    });

    it("turns critical, unread again, once a scheduled release is missed: still one alert", async () => {
      const t = await boot(dialect);
      const { operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      const [late] = await stored(t).then(rows =>
        rows.filter(row => row.userId === operator)
      );
      await noticesOf(t).markRead({ userId: operator, ids: [late!.id] });

      await scheduledRelease(t, new Date(Date.now() - minutes(30)));
      await noticesOf(t).counts(operator);

      const mine = (await stored(t)).filter(row => row.userId === operator);
      expect(mine).toEqual([
        {
          id: late!.id,
          userId: operator,
          critical: true,
          read: false,
          open: true,
        },
      ]);
      const [shown] = await openAlerts(t, operator);
      expect(shown?.title).toBe(
        "Scheduled work isn't running: a scheduled release was missed"
      );
      expect(shown?.body).toContain(
        "1 scheduled release or publish is overdue."
      );
      expect((await noticesOf(t).counts(operator)).critical).toBe(1);
    });

    it("is marked read when opened, stays open, and cannot be marked Done", async () => {
      const t = await boot(dialect);
      const { operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      const [row] = await stored(t).then(rows =>
        rows.filter(each => each.userId === operator)
      );

      await noticesOf(t).markRead({ userId: operator, ids: [row!.id] });
      await expect(
        noticesOf(t).markDone({ userId: operator, ids: [row!.id] })
      ).rejects.toMatchObject({ code: "CONFLICT" });

      const [after] = (await stored(t)).filter(
        each => each.userId === operator
      );
      expect(after).toMatchObject({ read: true, open: true });
    });

    it("clears itself once a pass runs and nothing due is left over", async () => {
      const t = await boot(dialect);
      const { admin, operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      expect((await stored(t)).filter(row => row.open)).toHaveLength(2);

      await runJobsPass(t.adapter, registry());
      // The next read by anyone fixes it for everyone.
      expect((await noticesOf(t).counts(operator)).alerts).toBe(0);
      expect((await stored(t)).filter(row => row.open)).toEqual([]);
      expect(await openAlerts(t, admin)).toEqual([]);
    });

    it("stays open when an older read's healthy answer lands after a newer read recorded it", async () => {
      const t = await boot(dialect);
      const { operator } = await people(t);
      // The older read: the alerts as they stood (none), then its answer.
      const before = await scheduledWorkAlertsBefore();
      // Work stops, and a newer read records the alert first.
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      const recorded = (await stored(t)).filter(row => row.userId === operator);
      // The control: the newer read did record it.
      expect(recorded).toMatchObject([{ open: true }]);

      // The older answer lands last.
      await recordScheduledWorkAlert(t.adapter, HEALTHY, before);

      expect((await stored(t)).filter(row => row.userId === operator)).toEqual(
        recorded
      );
      expect((await noticesOf(t).counts(operator)).alerts).toBe(1);
    });

    it("opens again on the next read when an older healthy answer closed it while its problem stood", async () => {
      const t = await boot(dialect);
      const { operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      // The older read: the alert as it stood (open), then its answer.
      const before = await scheduledWorkAlertsBefore();
      expect(before.length).toBeGreaterThan(0);
      // Between that answer and its close, a newer read finds the same
      // problem: the alert as it stands, written again unchanged.
      const notices = noticesOf(t);
      const close = notices.resolveIfUnchanged.bind(notices);
      vi.spyOn(notices, "resolveIfUnchanged").mockImplementationOnce(
        async alerts => {
          await notices.counts(operator);
          return close(alerts);
        }
      );

      await recordScheduledWorkAlert(t.adapter, HEALTHY, before);
      // The control: the older answer's close did land, as nothing moved
      // the alert's write time.
      expect(
        (await stored(t)).filter(row => row.userId === operator && row.open)
      ).toEqual([]);

      // The next read, minutes inside the newer one's: open again.
      expect((await notices.counts(operator)).alerts).toBe(1);
      expect(
        (await stored(t)).filter(row => row.userId === operator)
      ).toMatchObject([{ open: true }]);
    });

    it("opens again when due work comes back with no pass between", async () => {
      const t = await boot(dialect);
      const { operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      // The waiting job goes without a pass: nothing is due, so it is fixed.
      await t.adapter.delete("nextly_jobs", {
        and: [{ column: "slug", op: "=", value: TASK }],
      });
      expect((await noticesOf(t).counts(operator)).alerts).toBe(0);

      // Work waits again, the queue still stopped since the same pass.
      await queueJob(t, new Date(Date.now() - minutes(20)));
      expect((await noticesOf(t).counts(operator)).alerts).toBe(1);
      expect(
        (await stored(t)).filter(row => row.userId === operator)
      ).toMatchObject([{ open: true }]);
    });

    it("stays one alert when work stops again after a pass no read saw", async () => {
      const t = await boot(dialect);
      const { operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(operator);
      // A pass ran 20 minutes ago, nobody read in between, and work has
      // waited past it since: a new incident, never two alerts.
      await new MetaService(t.adapter, consoleLogger).set(
        JOBS_LAST_PASS_STARTED_AT_KEY,
        new Date(Date.now() - minutes(20)).toISOString()
      );
      await queueJob(t, new Date(Date.now() - minutes(16)));

      expect((await noticesOf(t).counts(operator)).alerts).toBe(1);
      const mine = (await stored(t)).filter(row => row.userId === operator);
      expect(mine.filter(row => row.open)).toHaveLength(1);
      expect(mine).toHaveLength(2);
    });

    it("tells of email waiting on the stopped queue in this one alert, not a second", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      await lastPassAgo(t, minutes(60));
      await waitingEmail(t);

      // The email check runs first, as at boot, and again after the read.
      await checkEmail();
      expect(await openKinds(t, admin)).toEqual(["jobs.not-running"]);
      await checkEmail();
      expect(await openKinds(t, admin)).toEqual(["jobs.not-running"]);
      const [shown] = await openAlerts(t, admin);
      expect(shown?.body).toContain("1 email is waiting to be sent.");
    });

    it("leaves stuck email to the email alert while scheduled work runs", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      // A pass a minute ago: the runner works, yet the email still waits.
      await lastPassAgo(t, minutes(1));
      await waitingEmail(t);

      await checkEmail();
      expect(await openKinds(t, admin)).toEqual([EMAIL_NOT_SENDING_NOTICE.key]);
    });

    it("still alerts on a provider that refuses email while scheduled work is stopped", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      await lastPassAgo(t, minutes(60));
      await waitingEmail(t);
      // Two problems: the queue stopped, and the provider refuses the site.
      refusing.next = 1;
      await t.nextly.email.queue({
        subject: "Welcome",
        html: "<p>Hi</p>",
        to: "bo@x.test",
      });

      await checkEmail();
      expect(await openKinds(t, admin)).toEqual(
        [EMAIL_NOT_SENDING_NOTICE.key, "jobs.not-running"].sort()
      );
    });

    it("takes over a stuck-email alert when work stops, and hands email back once work runs and it still waits", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      await lastPassAgo(t, minutes(1));
      await waitingEmail(t);
      await checkEmail();
      const [before] = await openAlerts(t, admin);
      expect(before?.kind).toBe(EMAIL_NOT_SENDING_NOTICE.key);

      // Work stops: one alert, the scheduled work one, whichever runs first.
      await lastPassAgo(t, minutes(60));
      expect(await openKinds(t, admin)).toEqual(["jobs.not-running"]);
      await checkEmail();
      expect(await openKinds(t, admin)).toEqual(["jobs.not-running"]);

      // Work runs again and the email still waits: reported anew, unread.
      await lastPassAgo(t, minutes(1));
      await checkEmail();
      expect(await openKinds(t, admin)).toEqual([EMAIL_NOT_SENDING_NOTICE.key]);
      const [after] = await openAlerts(t, admin);
      expect(after?.id).not.toBe(before?.id);
      expect(after?.readAt).toBeNull();
    });

    it("sends no email by default", async () => {
      const t = await boot(dialect);
      const { admin, operator } = await people(t);
      await stoppedWithWorkWaiting(t);
      await noticesOf(t).counts(admin);
      // The control: the alert reached both, so no email is the setting's.
      expect((await stored(t)).map(row => row.userId).sort()).toEqual(
        [admin, operator].sort()
      );
      expect(sent).toEqual([]);
    });

    it("turned on, sends one email straight through the provider, no job queued, once per incident", async () => {
      const t = await boot(dialect);
      const { admin, operator } = await people(t);
      await noticesOf(t).updateSetting(operator, SCHEDULED_WORK_NOTICE.key, {
        email: true,
      });
      await stoppedWithWorkWaiting(t);
      const jobsBefore = await t.adapter.count("nextly_jobs");

      await noticesOf(t).counts(admin);
      await noticesOf(t).counts(operator);
      await noticesOf(t).counts(admin);

      expect(sent.map(message => message.to)).toEqual([
        "operator@example.test",
      ]);
      expect(sent[0]?.subject).toBe("Scheduled work is late");
      expect(await t.adapter.count("nextly_jobs")).toBe(jobsBefore);
    });
  }
);

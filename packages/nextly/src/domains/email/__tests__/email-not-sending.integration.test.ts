/**
 * "Email isn't sending" on every dialect: while queued email is not going
 * out, super admins and the people who may change the email settings have one
 * open alert, and the dashboard's Needs attention lists the same problem;
 * once email goes out again, both say so.
 *
 * The provider is a real one that refuses, cannot be reached, or sends, as
 * each test asks. The checks are the ones the site makes: after each queued
 * email's attempt, and the rule asked directly where a test needs a moment
 * the site would reach only later (an email 15 minutes past due).
 */
// Read through the env proxy by the seal and the digests: set before it is
// imported. A throwaway value, made for this file.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { container } from "../../../di/container";
import { env } from "../../../lib/env";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { EMAIL_QUEUE_TABLE } from "../../../schemas/email-queue/table-name";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { consoleLogger } from "../../../shared/types";
import { rowLockServer } from "../../audit/audit-log-writer";
import { recordSiteFirstStarted } from "../../health/scheduled-work-times";
import type { JobContext, JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import { MetaService } from "../../meta/services/meta-service";
import type { NoticesService } from "../../notices/notices-service";
import { pluginSettingsSecrets } from "../../plugins/settings-service";
import type { AttentionDigestItem } from "../../widgets/attention/digest-item";
import type { WidgetQuery } from "../../widgets/query";
import { sourceResolver } from "../../widgets/resolved-sources";
import { ATTENTION_SOURCE_ID } from "../../widgets/system-source-ids";
import {
  checkEmailSending,
  EMAIL_NOT_SENDING_NOTICE,
  EMAIL_SENDING_CHECK_JOB,
  installedSendingDeps,
} from "../email-not-sending";
import { type EmailFailure, httpFailure, smtpFailure } from "../failure";
import { defineEmailProvider } from "../provider-definition";
import { pruneQueuedEmails } from "../prune";
import {
  QUEUED_EMAIL_JOB,
  QUEUED_EMAIL_MAX_ATTEMPTS,
} from "../queued-email-job";
import { storeQueuedEmail } from "../queued-send";
import { onQueuedEmailChange } from "../queued-send-changes";
import type { EmailProviderAdapter } from "../types";

type SentOptions = Parameters<EmailProviderAdapter["send"]>[0];

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const message = { subject: "Welcome", html: "<p>Hi</p>", to: "ada@x.test" };

/** Every call the provider was handed, in order. */
const calls: SentOptions[] = [];

/** What the provider does next. */
const behaviour: {
  refusals: number;
  unreachable: number;
  /** Thrown once each, in order, before any other behaviour. */
  failures: EmailFailure[];
  /** Run once, while the next send is with the provider. */
  duringSend?: () => Promise<void>;
} = { refusals: 0, unreachable: 0, failures: [] };

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  calls.length = 0;
  behaviour.refusals = 0;
  behaviour.unreachable = 0;
  behaviour.failures = [];
  behaviour.duringSend = undefined;
});

const provider = definePlugin({
  name: "not-sending-capture",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    emailProviders: [
      defineEmailProvider<Record<string, never>>({
        type: "not-sending-capture",
        label: "Capturing",
        configFields: [],
        parseConfig: () => ({}),
        createAdapter: () => ({
          send: async (options: SentOptions) => {
            calls.push(options);
            const during = behaviour.duringSend;
            behaviour.duringSend = undefined;
            await during?.();
            const classified = behaviour.failures.shift();
            if (classified !== undefined) {
              throw Object.assign(new Error("classified"), {
                emailFailure: classified,
              });
            }
            if (behaviour.refusals > 0) {
              behaviour.refusals -= 1;
              // A wrong key: the provider refuses, and no retry can help.
              throw Object.assign(new Error("unauthorized"), {
                emailFailure: { retryable: false, reason: "Refused." },
              });
            }
            if (behaviour.unreachable > 0) {
              behaviour.unreachable -= 1;
              throw new Error("connect ECONNREFUSED");
            }
            return { success: true, messageId: `captured-${calls.length}` };
          },
        }),
      }),
    ],
  },
} as never);

/** The install, with its default provider set up unless `withProvider` is false. */
async function boot(
  dialect: TestDialect,
  withProvider = true
): Promise<TestNextly> {
  current = await createTestNextly({ dialect, plugins: [provider] });
  // Started now, as a production boot records it: scheduled work has its
  // first hour to be set up, and the scheduled work alert says nothing in
  // it, so an email stuck within the hour is this alert's to report.
  await recordSiteFirstStarted(
    new MetaService(current.adapter, consoleLogger),
    new Date()
  );
  if (withProvider) await addProvider(current);
  return current;
}

/** Sets up the default provider, answering its id. */
async function addProvider(t: TestNextly): Promise<string> {
  const created = await t.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "not-sending-capture",
      fromEmail: "from@x.test",
      configuration: {},
      isDefault: true,
    },
  });
  return created.item.id;
}

/** Someone who may open and change the email settings. */
async function emailSettingsPerson(t: TestNextly, id: string): Promise<string> {
  await userWhoMay(t, id, "read", ["email-providers"]);
  await grantTo(t, id, "update", ["email-providers"]);
  return id;
}

/**
 * Someone who receives system alerts and may open and change the email
 * settings: who the alert reaches beside the super admins.
 */
async function alertReceiver(t: TestNextly, id: string): Promise<string> {
  await emailSettingsPerson(t, id);
  await grantTo(t, id, "receive", ["system-alerts"]);
  return id;
}

/** The people the alert is about: who gets it and who does not. */
async function people(t: TestNextly): Promise<{
  admin: string;
  settings: string;
  editor: string;
  changer: string;
}> {
  return {
    admin: await superAdminUser(t, "ens-admin"),
    settings: await alertReceiver(t, "ens-settings"),
    // May read the email settings, not change them.
    editor: await userWhoMay(t, "ens-editor", "read", ["email-providers"]),
    // May change the email settings, and was never given "Receive system
    // alerts", as the built-in Admin role is: Needs attention, no alert.
    changer: await emailSettingsPerson(t, "ens-changer"),
  };
}

interface AlertRow {
  id: string;
  occurrence: string;
  data: unknown;
  readAt: unknown;
  resolvedAt: unknown;
  critical: unknown;
}

/** This person's "Email isn't sending" alerts, straight from the table. */
function alertsOf(t: TestNextly, userId: string): Promise<AlertRow[]> {
  return t.adapter.select<AlertRow>(NOTICES_TABLE, {
    columns: ["id", "occurrence", "data", "readAt", "resolvedAt", "critical"],
    where: {
      and: [
        { column: "userId", op: "=", value: userId },
        { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
      ],
    },
  });
}

/** This person's one open alert, failing unless there is exactly one. */
async function openAlertOf(t: TestNextly, userId: string): Promise<AlertRow> {
  const rows = (await alertsOf(t, userId)).filter(r => r.resolvedAt === null);
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** The band an alert's snapshot names. */
function bandOf(row: AlertRow): string {
  const data =
    typeof row.data === "string"
      ? (JSON.parse(row.data) as { band: string })
      : (row.data as { band: string });
  return data.band;
}

/** Whether this person has an alert at all, open or fixed. */
async function alerted(t: TestNextly, userId: string): Promise<boolean> {
  return (await alertsOf(t, userId)).length > 0;
}

/** Whether every alert this person has is fixed. */
async function allFixed(t: TestNextly, userId: string): Promise<boolean> {
  const rows = await alertsOf(t, userId);
  return rows.length > 0 && rows.every(r => r.resolvedAt !== null);
}

/** One queued email, its first attempt made as the site makes it. */
async function queueOne(t: TestNextly): Promise<string> {
  return (await t.nextly.email.queue(message)).id;
}

/** One queued email stored and not attempted, as a stopped trigger leaves it. */
async function storeOne(t: TestNextly, scope = "site"): Promise<string> {
  const dialect = t.adapter.getCapabilities().dialect;
  const stored = await t.adapter.transaction(ctx =>
    storeQueuedEmail(ctx, {
      scope,
      message: { kind: "message", send: message },
      person: null,
      secrets: pluginSettingsSecrets(env),
      lockServer: rowLockServer(t.adapter, dialect),
      dialect,
      now: new Date(),
    })
  );
  return stored.id;
}

/**
 * One queued email stored half an hour ago and never attempted: its job and
 * its row dated back, so it is 15 minutes late now, by the real clock every
 * send is recorded with.
 */
async function storeOneLate(t: TestNextly): Promise<string> {
  const dialect = t.adapter.getCapabilities().dialect;
  const at = new Date(Date.now() - 30 * MINUTE);
  const stored = await t.adapter.transaction(ctx =>
    storeQueuedEmail(ctx, {
      scope: "site",
      message: { kind: "message", send: message },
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
  return stored.id;
}

/** One jobs trigger, `ahead` past now: past any backoff when it is long. */
function trigger(t: TestNextly, ahead = 0) {
  return runJobsPass(t.adapter, container.get<JobRegistry>("jobRegistry"), {
    now: () => new Date(Date.now() + ahead),
  });
}

/** Every queued email's row, changed as `values` says. */
async function changeQueued(
  t: TestNextly,
  values: Record<string, unknown>
): Promise<void> {
  await t.adapter.updateCount(EMAIL_QUEUE_TABLE, values, {
    and: [{ column: "id", op: "IS NOT NULL" }],
  });
}

/** The check, as the jobs run makes it, at `at`. */
async function checkAt(at: Date): Promise<void> {
  const deps = installedSendingDeps();
  if (deps === null) throw new Error("the email service is not registered");
  await checkEmailSending(
    { ...deps, notices: container.get<NoticesService>("noticesService") },
    at
  );
}

/** Run `body` as a production server runs, `NODE_ENV` restored after. */
async function inProduction(body: () => Promise<void>): Promise<void> {
  vi.stubEnv("NODE_ENV", "production");
  try {
    await body();
  } finally {
    vi.unstubAllEnvs();
  }
}

const DIGEST: WidgetQuery = {
  source: ATTENTION_SOURCE_ID,
  op: "list",
  limit: 50,
};

/** Needs attention's email item as `userId` reads it: its count, or `null` when absent. */
async function needsAttention(userId: string): Promise<number | null> {
  const resolve = sourceResolver(ATTENTION_SOURCE_ID);
  if (!resolve) throw new Error("system:attention is not registered");
  const caller: ReadCaller = { user: { id: userId } };
  const result = await resolve(DIGEST, caller);
  if (result.op !== "list") throw new Error(result.op);
  const items = result.items as unknown as AttentionDigestItem[];
  const item = items.find(entry => entry.id === "core/email-not-sending");
  if (item === undefined) return null;
  // A count it could not take is not an answer.
  expect(item.failed ?? false).toBe(false);
  return item.count;
}

describe.each(getConfiguredTestDialects())(
  "Email isn't sending (%s)",
  (dialect: TestDialect) => {
    it("alerts the email settings people, not an editor, when the provider refuses every email, until one is sent", async () => {
      const t = await boot(dialect);
      const { admin, settings, editor, changer } = await people(t);

      behaviour.refusals = 2;
      await queueOne(t);
      await queueOne(t);

      // Refused for good, so nothing is left waiting: the alert still holds.
      for (const person of [admin, settings]) {
        const alert = await openAlertOf(t, person);
        expect(bandOf(alert)).toBe("some");
        expect(Boolean(alert.critical)).toBe(true);
      }
      expect(await alerted(t, editor)).toBe(false);
      // A system alert: changing the email settings alone does not bring it.
      expect(await alerted(t, changer)).toBe(false);
      expect(await needsAttention(admin)).toBe(2);
      expect(await needsAttention(settings)).toBe(2);
      expect(await needsAttention(changer)).toBe(2);
      expect(await needsAttention(editor)).toBeNull();

      // The provider is fixed: the next email goes out, and both agree.
      await queueOne(t);
      expect(await allFixed(t, admin)).toBe(true);
      expect(await allFixed(t, settings)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
      // Never emailed: the provider was handed only the three queued emails.
      expect(calls).toHaveLength(3);
    });

    it("alerts while a provider that can't be reached leaves emails waiting, until they are sent", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.unreachable = 1;
      await queueOne(t);
      expect(await openAlertOf(t, admin)).toBeDefined();
      expect(await needsAttention(admin)).toBe(1);

      // The retry, past its backoff, goes through.
      await trigger(t, 2 * 60 * MINUTE);
      expect(await allFixed(t, admin)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("alerts in production while no provider is set up, as every email goes only to the log, until one is", async () => {
      const t = await boot(dialect, false);
      const { admin } = await people(t);

      await inProduction(async () => {
        // Taken by the log provider: written to the server log, sent to no one.
        await queueOne(t);
        expect(await openAlertOf(t, admin)).toBeDefined();
        expect(await needsAttention(admin)).toBe(1);

        await addProvider(t);
        await queueOne(t);
        expect(await allFixed(t, admin)).toBe(true);
        expect(await needsAttention(admin)).toBeNull();
      });
      // Delivered through the provider, never through the log alone.
      expect(calls).toHaveLength(1);
    });

    it("stays silent in development while no provider is set up: the log is the intended setup there", async () => {
      const t = await boot(dialect, false);
      const { admin } = await people(t);

      // Two stored at once, so each attempt's check finds the other waiting.
      for (let i = 0; i < 2; i++) await storeOne(t);
      await trigger(t);
      await queueOne(t);
      expect(await alerted(t, admin)).toBe(false);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("alerts when an email is 15 minutes past due because the jobs aren't running, until it is sent", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      // Stored and never attempted, as a site whose trigger never runs.
      await storeOne(t);
      // Waiting, with a provider that works, and not late yet: not an outage.
      await checkAt(new Date(Date.now() + 5 * MINUTE));
      expect(await alerted(t, admin)).toBe(false);

      await checkAt(new Date(Date.now() + 30 * MINUTE));
      expect(await openAlertOf(t, admin)).toBeDefined();

      // The jobs run at that later moment, and the email goes out.
      await trigger(t, 30 * MINUTE);
      expect(await allFixed(t, admin)).toBe(true);
    });

    it("keeps one alert per outage, and gives it to a person granted the permission at the next check", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 3;
      await queueOne(t);
      const first = await openAlertOf(t, admin);

      const late = await emailSettingsPerson(t, "ens-late");
      await queueOne(t);
      expect(await alerted(t, late)).toBe(false);

      await grantTo(t, late, "receive", ["system-alerts"]);
      await queueOne(t);
      // The same outage: the admin still has the one alert, and the person
      // granted since has it too, with the same start.
      expect((await alertsOf(t, admin)).map(r => r.id)).toEqual([first.id]);
      expect((await openAlertOf(t, late)).occurrence).toBe(first.occurrence);

      // Fixed, then failing again: a new outage, a new alert.
      await queueOne(t);
      expect(await allFixed(t, admin)).toBe(true);
      behaviour.refusals = 1;
      await queueOne(t);
      const second = await openAlertOf(t, admin);
      expect(second.id).not.toBe(first.id);
      expect(second.occurrence).not.toBe(first.occurrence);
    });

    it("is shown again, unread, only when the count passes 10", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const notices = container.get<NoticesService>("noticesService");

      behaviour.refusals = 11;
      for (let i = 0; i < 9; i++) await queueOne(t);
      const nine = await openAlertOf(t, admin);
      expect(bandOf(nine)).toBe("some");
      await notices.markRead({ userId: admin, ids: [nine.id] });

      await queueOne(t);
      const ten = await openAlertOf(t, admin);
      expect(ten.id).toBe(nine.id);
      expect(bandOf(ten)).toBe("ten");
      expect(ten.readAt).toBeNull();
      expect(await needsAttention(admin)).toBe(10);

      await notices.markRead({ userId: admin, ids: [ten.id] });
      await queueOne(t);
      // Eleven is still "10 or more": left read, where the person put it.
      const eleven = await openAlertOf(t, admin);
      expect(bandOf(eleven)).toBe("ten");
      expect(eleven.readAt).not.toBeNull();
      expect(await needsAttention(admin)).toBe(11);
    });
    it("alerts on a wrong key from the first email, and not on one address refused", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      // The SMTP server will not take one address: the provider works.
      behaviour.failures = [smtpFailure(550)];
      await queueOne(t);
      expect(await alerted(t, admin)).toBe(false);
      expect(await needsAttention(admin)).toBeNull();

      // The key is refused: no email will go until it is fixed.
      behaviour.failures = [httpFailure(401)];
      await queueOne(t);
      expect(await openAlertOf(t, admin)).toBeDefined();
    });

    it("alerts when the SMTP server refuses the site's login on the first email", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.failures = [smtpFailure(535)];
      await queueOne(t);
      expect(await openAlertOf(t, admin)).toBeDefined();
    });

    it("starts a new alert when an email still retrying from a fixed outage fails again", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.unreachable = 1;
      await queueOne(t);
      const first = await openAlertOf(t, admin);

      // Another email goes out: the outage is over, though the first one
      // still waits for its retry.
      await queueOne(t);
      expect(await allFixed(t, admin)).toBe(true);

      // Its retry fails: email is failing again, and that is a new outage.
      behaviour.unreachable = 1;
      await trigger(t, 2 * 60 * MINUTE);
      const second = await openAlertOf(t, admin);
      expect(second.id).not.toBe(first.id);
    });

    it("does not alert when a person retries an email that failed in a fixed outage", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.failures = [httpFailure(401)];
      const refused = await queueOne(t);
      expect(await openAlertOf(t, admin)).toBeDefined();
      await queueOne(t);
      expect(await allFixed(t, admin)).toBe(true);

      // Retry keeps its last failure until the new attempt: that failure is
      // the fixed outage's, not news.
      await t.nextly.email.retryQueued({ id: refused });
      await checkAt(new Date());
      expect((await alertsOf(t, admin)).every(r => r.resolvedAt !== null)).toBe(
        true
      );

      await trigger(t);
      expect((await alertsOf(t, admin)).every(r => r.resolvedAt !== null)).toBe(
        true
      );
    });

    it("finds an email sent only to the log in production behind more than 100 older waiting ones", async () => {
      const t = await boot(dialect, false);
      const { admin } = await people(t);

      for (let i = 0; i < 101; i++) await storeOne(t);
      await inProduction(async () => {
        await queueOne(t);
        expect(await openAlertOf(t, admin)).toBeDefined();
      });
    });

    it("keeps the band it showed when fewer emails are waiting, left read", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const notices = container.get<NoticesService>("noticesService");

      behaviour.unreachable = 10;
      const ids: string[] = [];
      for (let i = 0; i < 10; i++) ids.push(await queueOne(t));
      const ten = await openAlertOf(t, admin);
      expect(bandOf(ten)).toBe("ten");
      await notices.markRead({ userId: admin, ids: [ten.id] });

      await t.nextly.email.cancelQueued({ id: ids[0] });
      await checkAt(new Date());
      const nine = await openAlertOf(t, admin);
      expect(bandOf(nine)).toBe("ten");
      expect(nine.readAt).not.toBeNull();
      expect(await needsAttention(admin)).toBe(9);
    });

    it("is checked on every jobs run, and stays open when the stuck emails are cancelled, until an email is sent directly", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const sweeps = container.get<JobRegistry>("jobRegistry").sweeps();
      expect(sweeps.map(job => job.slug)).toContain(EMAIL_SENDING_CHECK_JOB);

      const id = await storeOneLate(t);
      await checkAt(new Date());
      const open = await openAlertOf(t, admin);

      // Cancelling the stuck email sends nothing: email still hasn't gone
      // out since the outage began, and Needs attention still lists it.
      await t.nextly.email.cancelQueued({ id });
      await trigger(t);
      expect((await openAlertOf(t, admin)).id).toBe(open.id);
      expect(await needsAttention(admin)).toBe(1);
      expect(calls).toHaveLength(0);

      // An email sent directly, never queued, reached someone: the next
      // jobs run's check marks the alert fixed.
      await t.nextly.email.send(message);
      await trigger(t);
      expect(await allFixed(t, admin)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("keeps a stuck queue's alert open when an email is sent directly while the queued ones still wait", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      await storeOneLate(t);
      await checkAt(new Date());
      const open = await openAlertOf(t, admin);

      // The provider works, but the jobs still don't run: the queued email
      // still waits, so email still isn't going out.
      await t.nextly.email.send(message);
      await checkAt(new Date());
      expect((await openAlertOf(t, admin)).id).toBe(open.id);

      // The jobs run: the queued email goes, and the alert is fixed.
      await trigger(t);
      expect(await allFixed(t, admin)).toBe(true);
    });

    it("reports a queue that got stuck after a fixed outage as a new outage, with a new alert", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 1;
      await queueOne(t);
      const fixed = await openAlertOf(t, admin);
      // The provider is fixed: an email sent directly goes out, and no
      // check runs on the way.
      await t.nextly.email.send(message);

      // Only afterwards does a queued email wait past its time.
      await storeOne(t);
      await checkAt(new Date(Date.now() + 30 * MINUTE));
      const stuck = await openAlertOf(t, admin);
      expect(stuck.id).not.toBe(fixed.id);
      expect(stuck.occurrence).not.toBe(fixed.occurrence);
      expect(stuck.readAt).toBeNull();
      expect(
        (await alertsOf(t, admin)).find(row => row.id === fixed.id)?.resolvedAt
      ).not.toBeNull();
    });

    it("finds the provider's failure behind more than 200 earlier refusals of single emails", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      // 201 emails, each refused for its own address, read first as the
      // oldest: a whole page of them and one more.
      const at = Date.now();
      const single: string[] = [];
      for (let i = 0; i < 201; i++) single.push(await storeOne(t));
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        {
          state: "failed",
          message: null,
          failure: JSON.stringify({ retryable: false, status: 550 }),
          settledAt: at,
          updatedAt: at,
        },
        { and: [{ column: "id", op: "IN", value: single }] }
      );
      // Then the provider refused the site's key; no check ran then. It is
      // on the second page.
      const refused = await storeOne(t);
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        {
          state: "failed",
          message: null,
          failure: JSON.stringify({ retryable: false, status: 401 }),
          settledAt: at + MINUTE,
          updatedAt: at + MINUTE,
        },
        { and: [{ column: "id", op: "=", value: refused }] }
      );

      await checkAt(new Date(at + MINUTE));
      expect(await openAlertOf(t, admin)).toBeDefined();
    });

    it("keeps a stuck queue's outage when its first late email is past the first page of late jobs", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const now = Date.now();

      // One email has waited an hour: the queue is stuck.
      const first = await t.adapter.select<{ jobId: string }>(
        EMAIL_QUEUE_TABLE,
        {
          columns: ["jobId"],
          where: { and: [{ column: "id", op: "=", value: await storeOne(t) }] },
        }
      );
      await t.adapter.updateCount(
        "nextly_jobs",
        { createdAt: new Date(now - 60 * MINUTE) },
        { and: [{ column: "id", op: "=", value: first[0]?.jobId }] }
      );
      await checkAt(new Date(now));
      const open = await openAlertOf(t, admin);

      // 101 older emails whose retries fall due only now, so the first page
      // of late jobs holds them and not the one late for an hour; and an
      // email sent directly meanwhile.
      const older: string[] = [];
      for (let i = 0; i < 101; i++) {
        const [row] = await t.adapter.select<{ jobId: string }>(
          EMAIL_QUEUE_TABLE,
          {
            columns: ["jobId"],
            where: {
              and: [{ column: "id", op: "=", value: await storeOne(t) }],
            },
          }
        );
        older.push(row.jobId);
      }
      await t.adapter.updateCount(
        "nextly_jobs",
        {
          createdAt: new Date(now - 120 * MINUTE),
          nextAttemptAt: new Date(now),
        },
        { and: [{ column: "id", op: "IN", value: older }] }
      );
      await t.nextly.email.send(message);

      // Still the one outage: the hour-late email waited through the send.
      await checkAt(new Date(now + 20 * MINUTE));
      expect((await openAlertOf(t, admin)).id).toBe(open.id);
    });

    it("reads failures since the newest send only up to its bound, to keep each check's cost bounded", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const deps = installedSendingDeps();
      if (deps === null) throw new Error("the email service is not registered");
      // Ten pages of two rows: a bound of 20 failures, reached with few rows.
      const bounded = {
        ...deps,
        failureScan: { pageSize: 2, pages: 10 },
        notices: container.get<NoticesService>("noticesService"),
      };

      // 21 single-address refusals, then the provider's refusal of the key.
      const at = Date.now();
      const single: string[] = [];
      for (let i = 0; i < 21; i++) single.push(await storeOne(t));
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        {
          state: "failed",
          message: null,
          failure: JSON.stringify({ retryable: false, status: 550 }),
          settledAt: at,
          updatedAt: at,
        },
        { and: [{ column: "id", op: "IN", value: single }] }
      );
      const refused = await storeOne(t);
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        {
          state: "failed",
          message: null,
          failure: JSON.stringify({ retryable: false, status: 401 }),
          settledAt: at + MINUTE,
          updatedAt: at + MINUTE,
        },
        { and: [{ column: "id", op: "=", value: refused }] }
      );

      // Past the bound: the provider's failure is not read.
      await checkEmailSending(bounded, new Date(at + MINUTE));
      expect(await alerted(t, admin)).toBe(false);

      // Two refusals fewer, and it is within the bound.
      await t.adapter.delete(EMAIL_QUEUE_TABLE, {
        and: [{ column: "id", op: "IN", value: single.slice(0, 2) }],
      });
      await checkEmailSending(bounded, new Date(at + MINUTE));
      expect(await openAlertOf(t, admin)).toBeDefined();
    });

    it("keeps a stuck queue's outage when its email's job was held by a runner that stopped", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const now = Date.now();

      // Queued an hour ago and taken by a runner that crashed: its lease ran
      // out ten minutes ago, so it is due from then, late from 5 past.
      const [row] = await t.adapter.select<{ jobId: string }>(
        EMAIL_QUEUE_TABLE,
        {
          columns: ["jobId"],
          where: { and: [{ column: "id", op: "=", value: await storeOne(t) }] },
        }
      );
      await t.adapter.updateCount(
        "nextly_jobs",
        {
          createdAt: new Date(now - 60 * MINUTE),
          lockedBy: "a-runner-that-stopped",
          lockedUntil: new Date(now - 10 * MINUTE),
        },
        { and: [{ column: "id", op: "=", value: row?.jobId }] }
      );
      const later = new Date(now + 20 * MINUTE);
      await checkAt(later);
      const open = await openAlertOf(t, admin);

      // An email sent directly before the job was late: it ends nothing.
      await t.nextly.email.send(message);
      await checkAt(later);
      expect((await openAlertOf(t, admin)).id).toBe(open.id);
    });

    it("does not report a fixed outage again once the delivery that ended it leaves the delivery log", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 1;
      await queueOne(t);
      await openAlertOf(t, admin);
      // Fixed by an email sent directly, and the check marks it so.
      await t.nextly.email.send(message);
      await checkAt(new Date());
      expect(await allFixed(t, admin)).toBe(true);

      // The delivery log keeps less than the queue: the delivery is gone,
      // the refused email is not.
      await t.adapter.delete("email_deliveries", {
        and: [{ column: "status", op: "=", value: "sent" }],
      });
      await checkAt(new Date());
      expect(await allFixed(t, admin)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("does not report a fixed outage's later failure again once the delivery that ended it leaves the log", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 2;
      await queueOne(t);
      const fixed = await openAlertOf(t, admin);
      // A second refusal in the same outage, then the email sent directly
      // that ends it, and the check that marks it fixed.
      const later = await queueOne(t);
      await t.nextly.email.send(message);
      await checkAt(new Date());
      expect(await allFixed(t, admin)).toBe(true);

      // Dated apart on every dialect's precision: the second refusal after
      // the outage began and before it was fixed. Then the delivery log,
      // which keeps less than the queue, loses the delivery.
      const began = Date.parse(fixed.occurrence);
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        { settledAt: began + 30_000, updatedAt: began + 30_000 },
        { and: [{ column: "id", op: "=", value: later }] }
      );
      await t.adapter.updateCount(
        NOTICES_TABLE,
        { resolvedAt: new Date(began + 60_000) },
        {
          and: [
            { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
          ],
        }
      );
      await t.adapter.delete("email_deliveries", {
        and: [{ column: "status", op: "=", value: "sent" }],
      });
      await checkAt(new Date(began + 90_000));
      expect(await allFixed(t, admin)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("reports a failure after the delivery that ended an outage, before its alert was closed, as a new outage", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 2;
      await queueOne(t);
      const ended = await openAlertOf(t, admin);
      const later = await queueOne(t);
      // An email sent directly, and the check that finds it and closes the
      // alert.
      await t.nextly.email.send(message);
      await checkAt(new Date());
      expect(await allFixed(t, admin)).toBe(true);

      // Timed as two checks alongside each other: the second email failed
      // after that delivery, and the check that closed the alert had read the
      // queue before it, and closed the alert later still.
      const now = Date.now();
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        { settledAt: now + 30_000, updatedAt: now + 30_000 },
        { and: [{ column: "id", op: "=", value: later }] }
      );
      await t.adapter.updateCount(
        NOTICES_TABLE,
        { resolvedAt: new Date(now + 60_000) },
        {
          and: [
            { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
          ],
        }
      );
      await checkAt(new Date(now + 90_000));
      const current = await openAlertOf(t, admin);
      expect(current.id).not.toBe(ended.id);
    });

    it("keeps the alert once the failed emails are pruned, until the provider's test is delivered", async () => {
      const t = await boot(dialect, false);
      const providerId = await addProvider(t);
      const { admin } = await people(t);

      behaviour.refusals = 1;
      await queueOne(t);
      const open = await openAlertOf(t, admin);

      // Eight days on, the queue has removed its failed email: nothing in it
      // shows the outage any more, and nothing has been sent since.
      const later = new Date(Date.now() + 8 * DAY);
      expect(await pruneQueuedEmails(t.adapter, later)).toBeGreaterThan(0);
      await checkAt(later);
      expect((await openAlertOf(t, admin)).id).toBe(open.id);
      expect(await needsAttention(admin)).toBe(1);

      // The provider is fixed and its test goes out: email is sending.
      const tested = await t.nextly.emailProviders.test({
        id: providerId,
        to: "owner@x.test",
      });
      expect(tested.success).toBe(true);
      await checkAt(later);
      expect(await allFixed(t, admin)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("keeps the outage while a failed email is being tried again, and its failing retry is the same outage", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.unreachable = 1;
      await queueOne(t);
      const first = await openAlertOf(t, admin);

      // Its retry has begun and the provider hasn't answered: the row is
      // `sending`, keeping its last failure.
      await changeQueued(t, { state: "sending" });
      await checkAt(new Date());
      expect((await openAlertOf(t, admin)).id).toBe(first.id);
      expect(await needsAttention(admin)).toBe(1);

      // The retry fails: still the one outage, the one alert.
      await changeQueued(t, { state: "waiting" });
      behaviour.unreachable = 1;
      await trigger(t, 2 * 60 * MINUTE);
      expect((await alertsOf(t, admin)).map(row => row.id)).toEqual([first.id]);
      expect((await openAlertOf(t, admin)).occurrence).toBe(first.occurrence);
    });

    it("does not take an email every recipient was left out of for one that was sent", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 1;
      await queueOne(t);
      await openAlertOf(t, admin);

      // Sent to nobody, as a send whose recipients were all excluded leaves
      // its row: no provider, and no kind of recipient reached.
      const skipped = await storeOne(t);
      const at = Date.now() + MINUTE;
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        {
          state: "sent",
          message: null,
          recipientKinds: "",
          providerType: null,
          settledAt: at,
          updatedAt: at,
        },
        { and: [{ column: "id", op: "=", value: skipped }] }
      );
      await checkAt(new Date(at));
      expect(await openAlertOf(t, admin)).toBeDefined();
    });

    it("does not alert when a queued email can no longer be read, which is the site's fault, not the provider's", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      await storeOne(t);
      // Its sealed message no longer opens, as after the secret changed.
      await changeQueued(t, { message: "not-a-sealed-message" });
      await trigger(t);
      const [row] = await t.adapter.select<{ state: string; failure: unknown }>(
        EMAIL_QUEUE_TABLE,
        { columns: ["state", "failure"] }
      );
      expect(row?.state).toBe("failed");
      expect(calls).toHaveLength(0);
      expect(await alerted(t, admin)).toBe(false);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("checks after an attempt that settles without a send, so an outage a direct send ended closes then", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 1;
      await queueOne(t);
      await openAlertOf(t, admin);
      // Email is going out again: sent directly, which no check follows.
      await t.nextly.email.send(message);
      // A queued email whose sealed message no longer opens, attempted by its
      // job alone, with no jobs run around it to check.
      const unreadable = await storeOne(t);
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        { message: "not-a-sealed-message" },
        { and: [{ column: "id", op: "=", value: unreadable }] }
      );
      const job = container
        .get<JobRegistry>("jobRegistry")
        .get(QUEUED_EMAIL_JOB);
      if (job === undefined) throw new Error("the email job is not registered");
      const context = { attempt: 1, now: new Date() } as unknown as JobContext;
      await job.handler({ queuedId: unreadable } as never, context);

      expect(await allFixed(t, admin)).toBe(true);
    });

    it("checks after a retryable attempt a cancel settled, so an outage a direct send ended closes then", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 1;
      await queueOne(t);
      await openAlertOf(t, admin);
      // Email is going out again: sent directly, which no check follows.
      await t.nextly.email.send(message);
      // Cancelled while its attempt is with a provider that can't be reached:
      // the email ends cancelled, not waiting for a retry.
      const cancelled = await storeOne(t);
      behaviour.duringSend = async () => {
        await t.adapter.updateCount(
          EMAIL_QUEUE_TABLE,
          { message: null },
          { and: [{ column: "id", op: "=", value: cancelled }] }
        );
      };
      behaviour.unreachable = 1;
      const job = container
        .get<JobRegistry>("jobRegistry")
        .get(QUEUED_EMAIL_JOB);
      if (job === undefined) throw new Error("the email job is not registered");
      const context = { attempt: 1, now: new Date() } as unknown as JobContext;
      await job.handler({ queuedId: cancelled } as never, context);

      const [row] = await t.adapter.select<{ state: string }>(
        EMAIL_QUEUE_TABLE,
        {
          columns: ["state"],
          where: { and: [{ column: "id", op: "=", value: cancelled }] },
        }
      );
      expect(row?.state).toBe("cancelled");
      expect(await allFixed(t, admin)).toBe(true);
    });

    it("does not read a last attempt that failed before any provider was asked as the provider's", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      // The queuing plugin's handler refuses the change to sending, so the
      // attempt fails before the provider is called.
      const id = await storeOne(t, "ens-observed");
      const off = onQueuedEmailChange("ens-observed", async change => {
        if (change.state === "sending") throw new Error("the handler failed");
      });
      const job = container
        .get<JobRegistry>("jobRegistry")
        .get(QUEUED_EMAIL_JOB);
      if (job === undefined) throw new Error("the email job is not registered");
      const context = {
        attempt: QUEUED_EMAIL_MAX_ATTEMPTS,
        now: new Date(),
      } as unknown as JobContext;
      try {
        await expect(
          job.handler({ queuedId: id } as never, context)
        ).rejects.toThrow("the handler failed");
      } finally {
        off();
      }

      const [row] = await t.adapter.select<{ state: string }>(
        EMAIL_QUEUE_TABLE,
        {
          columns: ["state"],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      expect(row?.state).toBe("failed");
      expect(calls).toHaveLength(0);
      await checkAt(new Date());
      expect(await alerted(t, admin)).toBe(false);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("does not read an email a person retries as late until 15 minutes after the retry", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      // Queued half an hour ago, its retry not due for ten minutes: not late.
      const id = await storeOneLate(t);
      const [row] = await t.adapter.select<{ jobId: string }>(
        EMAIL_QUEUE_TABLE,
        {
          columns: ["jobId"],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      await t.adapter.updateCount(
        "nextly_jobs",
        { nextAttemptAt: new Date(Date.now() + 10 * MINUTE) },
        { and: [{ column: "id", op: "=", value: row?.jobId }] }
      );
      await checkAt(new Date());
      expect(await alerted(t, admin)).toBe(false);

      // Retried now: due now, so late only once 15 minutes have passed.
      await t.nextly.email.retryQueued({ id });
      await checkAt(new Date());
      expect(await alerted(t, admin)).toBe(false);
      expect(await needsAttention(admin)).toBeNull();
      await checkAt(new Date(Date.now() + 16 * MINUTE));
      expect(await openAlertOf(t, admin)).toBeDefined();

      // Due at once all the same: the next jobs run sends it.
      await trigger(t);
      expect(calls).toHaveLength(1);
      const [sent] = await t.adapter.select<{ state: string }>(
        EMAIL_QUEUE_TABLE,
        {
          columns: ["state"],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      expect(sent?.state).toBe("sent");
    });

    it("ends an outage at once when an email goes out while a failing check is still deciding", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const notices = container.get<NoticesService>("noticesService");

      behaviour.refusals = 1;
      await queueOne(t);
      await openAlertOf(t, admin);
      const late = await alertReceiver(t, "ens-race");

      // A check that read the queue before an email went out, and records
      // only after that email's own check has run.
      let sendFirst = true;
      const stale = {
        resolve: notices.resolve.bind(notices),
        recordForAudience: async (
          input: Parameters<NoticesService["recordForAudience"]>[0]
        ) => {
          if (sendFirst) {
            sendFirst = false;
            await queueOne(t);
          }
          return notices.recordForAudience(input);
        },
      } as unknown as NoticesService;
      const deps = installedSendingDeps();
      if (deps === null) throw new Error("the email service is not registered");
      await checkEmailSending({ ...deps, notices: stale });

      expect(await allFixed(t, admin)).toBe(true);
      expect(await allFixed(t, late)).toBe(true);
      expect(await needsAttention(admin)).toBeNull();
    });

    it("leaves open an alert another check records while a check that found email sending closes the old one", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const notices = container.get<NoticesService>("noticesService");

      behaviour.refusals = 1;
      await queueOne(t);
      const ended = await openAlertOf(t, admin);
      // An email sent the moment the outage began, whose own check never
      // ran: the outage is over, and its alert still open.
      const sent = await storeOne(t);
      const at = Date.parse(ended.occurrence);
      await t.adapter.updateCount(
        EMAIL_QUEUE_TABLE,
        { state: "sent", message: null, settledAt: at, updatedAt: at },
        { and: [{ column: "id", op: "=", value: sent }] }
      );

      // This check finds email sending; before it closes the ended alert,
      // an email fails and that attempt's check records a new outage.
      let failFirst = true;
      const healthy = {
        resolve: async (input: Parameters<NoticesService["resolve"]>[0]) => {
          if (failFirst) {
            failFirst = false;
            behaviour.refusals = 1;
            await queueOne(t);
          }
          return notices.resolve(input);
        },
        recordForAudience: notices.recordForAudience.bind(notices),
      } as unknown as NoticesService;
      const deps = installedSendingDeps();
      if (deps === null) throw new Error("the email service is not registered");
      await checkEmailSending({ ...deps, notices: healthy });

      const current = await openAlertOf(t, admin);
      expect(current.id).not.toBe(ended.id);
      expect(await needsAttention(admin)).toBe(1);
    });
  }
);

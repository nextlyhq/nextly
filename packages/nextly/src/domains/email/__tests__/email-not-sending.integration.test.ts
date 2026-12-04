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
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { rowLockServer } from "../../audit/audit-log-writer";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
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
import { storeQueuedEmail } from "../queued-send";
import type { EmailProviderAdapter } from "../types";

type SentOptions = Parameters<EmailProviderAdapter["send"]>[0];

const MINUTE = 60_000;
const message = { subject: "Welcome", html: "<p>Hi</p>", to: "ada@x.test" };

/** Every call the provider was handed, in order. */
const calls: SentOptions[] = [];

/** What the provider does next. */
const behaviour: {
  refusals: number;
  unreachable: number;
  /** Thrown once each, in order, before any other behaviour. */
  failures: EmailFailure[];
} = { refusals: 0, unreachable: 0, failures: [] };

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  calls.length = 0;
  behaviour.refusals = 0;
  behaviour.unreachable = 0;
  behaviour.failures = [];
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
  if (withProvider) await addProvider(current);
  return current;
}

async function addProvider(t: TestNextly): Promise<void> {
  await t.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "not-sending-capture",
      fromEmail: "from@x.test",
      configuration: {},
      isDefault: true,
    },
  });
}

/** The people the alert is about: who gets it and who does not. */
async function people(t: TestNextly): Promise<{
  admin: string;
  settings: string;
  editor: string;
}> {
  return {
    admin: await superAdminUser(t, "ens-admin"),
    settings: await userWhoMay(t, "ens-settings", "update", [
      "email-providers",
    ]),
    // May read the email settings, not change them.
    editor: await userWhoMay(t, "ens-editor", "read", ["email-providers"]),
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
async function storeOne(t: TestNextly): Promise<string> {
  const dialect = t.adapter.getCapabilities().dialect;
  const stored = await t.adapter.transaction(ctx =>
    storeQueuedEmail(ctx, {
      scope: "site",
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

/** One jobs trigger, `ahead` past now: past any backoff when it is long. */
function trigger(t: TestNextly, ahead = 0) {
  return runJobsPass(t.adapter, container.get<JobRegistry>("jobRegistry"), {
    now: () => new Date(Date.now() + ahead),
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
      const { admin, settings, editor } = await people(t);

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
      expect(await needsAttention(admin)).toBe(2);
      expect(await needsAttention(settings)).toBe(2);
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

      await trigger(t);
      expect(await allFixed(t, admin)).toBe(true);
    });

    it("keeps one alert per outage, and gives it to a person granted the permission at the next check", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);

      behaviour.refusals = 3;
      await queueOne(t);
      const first = await openAlertOf(t, admin);

      const late = await userWhoMay(t, "ens-late", "read", ["email-providers"]);
      await queueOne(t);
      expect(await alerted(t, late)).toBe(false);

      await grantTo(t, late, "update", ["email-providers"]);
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

    it("is checked on every jobs run, so the alert closes once the stuck emails are cancelled, though nothing is sent", async () => {
      const t = await boot(dialect);
      const { admin } = await people(t);
      const sweeps = container.get<JobRegistry>("jobRegistry").sweeps();
      expect(sweeps.map(job => job.slug)).toContain(EMAIL_SENDING_CHECK_JOB);

      const id = await storeOne(t);
      await checkAt(new Date(Date.now() + 30 * MINUTE));
      expect(await openAlertOf(t, admin)).toBeDefined();

      // A cancel runs no check, and the cancelled email's job ends without
      // an attempt: only the run's own check can notice nothing is waiting.
      await t.nextly.email.cancelQueued({ id });
      expect(await allFixed(t, admin)).toBe(false);

      await trigger(t);
      expect(await allFixed(t, admin)).toBe(true);
      expect(calls).toHaveLength(0);
    });
  }
);

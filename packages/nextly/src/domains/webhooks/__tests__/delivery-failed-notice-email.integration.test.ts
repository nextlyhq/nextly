/**
 * The failed webhook delivery alert's email as the real delivery engine and
 * the real jobs pass send it: summed up once an hour, never one email per
 * failure.
 *
 * Five deliveries fail for good inside one UTC clock hour, across two
 * webhooks and five passes of the delivery engine, each raising the alert for
 * the super admin and the person who may manage webhooks. Each of those two
 * has one summary job queued for the hour, set to run a minute after it ends;
 * a jobs pass before then sends nothing, and the pass after it sends each of
 * them exactly one email naming the five failures. The editor, who may not
 * manage webhooks, holds no alert and is sent nothing.
 *
 * The clock is held (`Date` only) at chosen instants inside an hour that has
 * not begun yet, so the five failures cannot straddle a real hour boundary
 * and every row the test writes is newer than those its fixtures wrote.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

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
import type { EmailService } from "../../email/services/email-service";
import { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import { createNoticeSummaryEmailJob } from "../../notices/notice-summary-email";
import {
  NOTICE_SUMMARY_EMAIL_JOB,
  NOTICE_SUMMARY_SEND_DELAY_MS,
  type NoticeSummaryJobInput,
} from "../../notices/notice-summary-queue";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { deliverDueDeliveries, type DeliverTransport } from "../deliver";
import { WEBHOOK_DELIVERY_FAILED_NOTICE } from "../delivery-failed-notice";
import { buildEnvelope } from "../envelope";
import { recordEvent } from "../record-event";
import { decryptWebhookSecret } from "../secret";
import type { WebhookEndpointService } from "../services/webhook-endpoint-service";

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** An address literal, so the endpoint service needs no name resolution. */
const WEBHOOK_URL = "https://93.184.216.34/hooks/orders";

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
  type: "capturing-delivery-failed-summary",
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
      type: "capturing-delivery-failed-summary",
      fromEmail: "provider@example.com",
      configuration: {},
      isDefault: true,
    },
  });
}

function endpointsOf(t: TestNextly): WebhookEndpointService {
  return t.getService(
    "webhookEndpointService"
  ) as unknown as WebhookEndpointService;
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
 * whose role may manage webhooks, and an editor whose role may not.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const keeper = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  await seedPermissionsAndRolePresets();
  const [update] = await t.adapter.select<{ id: unknown }>("permissions", {
    columns: ["id"],
    where: { and: [{ column: "slug", op: "=", value: "update-webhooks" }] },
  });
  // Positive control: the permission the audience names exists, so an
  // email missing for the keeper is the email's doing, not the fixture's.
  expect(update).toBeDefined();
  const role = await directOf(t).roles.create({
    data: {
      name: "Webhooks keeper",
      slug: "webhooks-keeper",
      permissionIds: [String(update?.id)],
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

/** A webhook made through the endpoint service, listening for updates. */
async function webhook(t: TestNextly): Promise<string> {
  const { endpoint } = await endpointsOf(t).createEndpoint(
    {
      name: "Orders",
      url: WEBHOOK_URL,
      eventTypes: ["entry.updated"],
    } as never,
    null
  );
  return endpoint.id;
}

/** One delivery of a fresh event to the webhook, due at the held clock. */
async function queueDelivery(t: TestNextly, webhookId: string): Promise<void> {
  const eventId = randomUUID();
  const envelope = buildEnvelope({
    id: eventId,
    type: "entry.updated",
    timestamp: new Date(),
    resource: { kind: "entry", collection: "posts", id: "p1" },
    data: { id: "p1", title: "Hello" },
  });
  await t.adapter.transaction(async tx => recordEvent(tx, { envelope }));
  await t.adapter.insert("nextly_webhook_deliveries", {
    id: randomUUID(),
    webhook_id: webhookId,
    event_id: eventId,
    status: "pending",
    attempt_count: 0,
    next_attempt_at: new Date(Date.now() - 60_000),
  });
}

/** A receiver refusing every request, so no delivery is retried. */
const refusing: DeliverTransport = async () =>
  new Response("gone", { status: 410 });

/** One pass of the delivery engine at the held clock: one delivery fails for good. */
async function failOne(t: TestNextly, webhookId: string): Promise<void> {
  await queueDelivery(t, webhookId);
  const result = await deliverDueDeliveries({
    db: t.adapter as never,
    decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
    transport: refusing,
    now: () => new Date(),
  });
  // Positive control: the delivery really failed for good, which is what raises the alert.
  expect(result).toMatchObject({ failed: 1 });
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

/** Every queued summary job of the failed delivery alert: whose, which window, when, and its state. */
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
    .filter(job => job.input.kind === WEBHOOK_DELIVERY_FAILED_NOTICE.key);
}

/** How many open failed delivery alerts each person holds. */
async function openAlerts(t: TestNextly): Promise<Map<string, number>> {
  const rows = await t.adapter.select<{ userId: unknown; resolvedAt: unknown }>(
    NOTICES_TABLE,
    {
      columns: ["userId", "resolvedAt"],
      where: {
        and: [
          {
            column: "kind",
            op: "=",
            value: WEBHOOK_DELIVERY_FAILED_NOTICE.key,
          },
        ],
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

/** The summary emails of this kind the provider was handed. */
function summaryEmails() {
  return sent.filter(message =>
    String(message.subject).startsWith(
      `${WEBHOOK_DELIVERY_FAILED_NOTICE.label}:`
    )
  );
}

/**
 * One jobs pass at the held clock, of the summary job alone, built as the site
 * registers it. The site's own registry would also drain webhook deliveries,
 * which here would try to reach the test's address over the network.
 */
async function jobsPass(t: TestNextly) {
  const registry = new JobRegistry();
  registry.register(
    createNoticeSummaryEmailJob(() => ({
      db: t.adapter as never,
      email: container.has("emailService")
        ? container.get<EmailService>("emailService")
        : null,
    }))
  );
  return runJobsPass(t.adapter, registry, {
    now: () => new Date(),
    retentionMs: null,
  });
}

describe.each(getConfiguredTestDialects())(
  "the failed delivery alert's email (%s)",
  dialect => {
    it("sends each person who receives the alert one summary for five failures in one hour, once the hour has ended", async () => {
      const t = await boot(dialect);
      const { admin, keeper, editor } = await people(t);
      await sendEmail(t);
      const to = await addresses(t);
      const orders = await webhook(t);
      const invoices = await webhook(t);
      // Read before the clock is held: an hour that has not begun yet.
      const windowStart = (Math.floor(Date.now() / HOUR) + 2) * HOUR;
      const windowEnd = windowStart + HOUR;
      sent.length = 0;

      vi.useFakeTimers({ toFake: ["Date"], now: windowStart + 2 * MINUTE });
      // Five failures across two webhooks: the summary is one per person and
      // kind, whichever webhook failed.
      const failures: Array<[number, string]> = [
        [2, orders],
        [14, invoices],
        [26, orders],
        [38, invoices],
        [50, orders],
      ];
      for (const [minute, hook] of failures) {
        vi.setSystemTime(windowStart + minute * MINUTE);
        await failOne(t, hook);
      }

      // Positive control: five open alerts each for the two who receive it,
      // none for the editor, so what follows is about the email alone.
      const alerts = await openAlerts(t);
      expect(alerts.get(admin)).toBe(5);
      expect(alerts.get(keeper)).toBe(5);
      expect(alerts.has(editor)).toBe(false);

      // One summary job per person for the hour, not one per failure or per
      // webhook, set to run a minute after the hour ends.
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
      expect(summaryEmails()).toEqual([]);
      expect((await summaryJobs(t)).map(job => job.state)).toEqual([
        "pending",
        "pending",
      ]);

      // Once the hour has ended: exactly one email to each, naming all five.
      vi.setSystemTime(windowEnd + NOTICE_SUMMARY_SEND_DELAY_MS + 1000);
      await jobsPass(t);
      const emails = summaryEmails();
      expect(emails.map(message => String(message.to)).sort()).toEqual(
        [to.get(admin), to.get(keeper)].sort()
      );
      for (const message of emails) {
        expect(message.subject).toBe(
          `${WEBHOOK_DELIVERY_FAILED_NOTICE.label}: 5 new between ${new Date(windowStart).toISOString().slice(11, 16)} and ${new Date(windowEnd).toISOString().slice(11, 16)} UTC`
        );
      }
      expect((await summaryJobs(t)).map(job => job.state)).toEqual([
        "done",
        "done",
      ]);
    });
  }
);

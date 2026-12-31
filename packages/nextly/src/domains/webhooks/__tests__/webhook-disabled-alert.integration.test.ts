/**
 * The "Webhook disabled" alert, through the real delivery engine and the
 * endpoint service, on every configured dialect.
 *
 * - One alert per endpoint for the super admin and the people who may manage
 *   webhooks, and nobody else: failing ("will be disabled on …") from hour
 *   12, then disabled once the site disables it, the same item, unread
 *   again, at warning level, naming the host, since when, the last error and
 *   the missed events, linked to the endpoint. Repeated failures never make
 *   a second.
 * - The switch-off fixes the endpoint's open "delivery failed" alerts in its
 *   own transaction, and a switch-off rolled back leaves neither change.
 * - Its one email is the switch-off's: one per person, none from the alert,
 *   and it still goes to a person who turned their other emails off, whose
 *   own switch for it is locked on.
 * - Opening it marks it read, never fixed; it cannot be marked Done while
 *   open; it clears itself when the endpoint is enabled (in that
 *   transaction), deleted, or a delivery arrives.
 * - Reading the Inbox stays cheap: healthy endpoints, and one enabled again
 *   with missed events on offer, cost no count of missed events; a disabled
 *   one's are counted once while what it reports stands, and again five
 *   minutes on; reads at once share one check; and a failing endpoint is
 *   reported on the first read past hour twelve, with no wait.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
import { defineEmailProvider } from "../../email/provider-definition";
import type { EmailProviderAdapter } from "../../email/types";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobNow } from "../../jobs/jobs-runner";
import { audienceHolders } from "../../notices/notice-audience";
import {
  checkAlertsOnEveryReadForTests,
  NoticesService,
} from "../../notices/notices-service";
import { WEBHOOK_DISABLED_NOTICE } from "../../notices/webhook-disabled-notice";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { deliverDueDeliveries, type DeliverTransport } from "../deliver";
import { WEBHOOK_DELIVERY_FAILED_NOTICE } from "../delivery-failed-notice";
import { DEFAULT_MAX_ATTEMPTS, ENDPOINT_OFF_ERROR } from "../delivery-policy";
import { buildEnvelope } from "../envelope";
import {
  recordFailureForGood,
  WEBHOOK_DISABLED_EMAIL_JOB,
} from "../failure-run";
import { recordEvent } from "../record-event";
import { decryptWebhookSecret } from "../secret";
import type { WebhookEndpointService } from "../services/webhook-endpoint-service";

const HOUR = 60 * 60 * 1000;
/** An address literal, so the endpoint service needs no name resolution. */
const HOST = "93.184.216.34";
/** Its path and query stand in for the secret a receiver's address carries. */
const URL_WITH_SECRET = `https://${HOST}/hooks/s3cret-path?token=abc123`;

const sent: Array<Parameters<EmailProviderAdapter["send"]>[0]> = [];
let current: TestNextly | undefined;

// Each test changes what the alert's check finds and reads the Inbox again at
// once, so every read here checks, as a read half a minute later would: the
// Inbox's own interval between checks is held by
// `inbox-read-checks.integration.test.ts`.
beforeAll(() => checkAlertsOnEveryReadForTests(true));
afterAll(() => checkAlertsOnEveryReadForTests(false));

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
  sent.length = 0;
});

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-webhook-disabled-alert",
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

/** An instance that sends email through the capturing provider. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({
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
  current = t;
  await t.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "capturing-webhook-disabled-alert",
      fromEmail: "provider@example.com",
      configuration: {},
      isDefault: true,
    },
  });
  return t;
}

function endpointsOf(t: TestNextly): WebhookEndpointService {
  return t.getService(
    "webhookEndpointService"
  ) as unknown as WebhookEndpointService;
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
  return { admin, keeper, editor };
}

/** Their addresses, as the email goes to them. */
async function addressOf(t: TestNextly, id: string): Promise<string> {
  const [row] = await t.adapter.select<{ email: string }>("users", {
    columns: ["email"],
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  return String(row?.email);
}

/** A webhook made by `createdBy` two days ago, listening for updates. */
async function webhook(t: TestNextly, createdBy: string | null) {
  const { endpoint } = await endpointsOf(t).createEndpoint(
    { name: "Orders", url: URL_WITH_SECRET, eventTypes: ["entry.updated"] },
    createdBy
  );
  await t.adapter.update(
    "nextly_webhooks",
    { created_at: new Date(Date.now() - 48 * HOUR) },
    { and: [{ column: "id", op: "=", value: endpoint.id }] }
  );
  return endpoint.id;
}

/** An instant to the whole second, as every dialect stores it. */
function second(ms: number): Date {
  return new Date(Math.floor(ms / 1000) * 1000);
}

/** Record one event in the outbox, as a content write would. */
async function event(t: TestNextly): Promise<string> {
  const id = randomUUID();
  const envelope = buildEnvelope({
    id,
    type: "entry.updated",
    timestamp: new Date(),
    resource: { kind: "entry", collection: "posts", id: "p1" },
    data: { id: "p1", title: "Hello" },
  });
  await t.adapter.transaction(async tx => recordEvent(tx, { envelope }));
  return id;
}

/** A delivery of a fresh event, long due, `attempts` tries in. */
async function delivery(t: TestNextly, webhookId: string, attempts: number) {
  await t.adapter.insert("nextly_webhook_deliveries", {
    id: randomUUID(),
    webhook_id: webhookId,
    event_id: await event(t),
    status: attempts === 0 ? "pending" : "retrying",
    attempt_count: attempts,
    next_attempt_at: new Date("2000-01-01T00:00:00.000Z"),
  });
}

/** One pass of the delivery engine, as if run at `at`. */
function deliverAt(t: TestNextly, at: Date, status: number) {
  const transport: DeliverTransport = async () =>
    new Response("answer", { status });
  return deliverDueDeliveries({
    db: t.adapter as never,
    decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
    transport,
    now: () => at,
  });
}

/** One delivery failing for good at `at`, its 500 answer the last. */
async function failAt(t: TestNextly, webhookId: string, at: Date) {
  await delivery(t, webhookId, DEFAULT_MAX_ATTEMPTS - 1);
  expect(await deliverAt(t, at, 500)).toMatchObject({ failed: 1 });
}

/** Five failures in the run's first hour, from `start`. */
async function failFiveFrom(t: TestNextly, webhookId: string, start: Date) {
  for (const minutes of [0, 10, 20, 30, 40]) {
    await failAt(t, webhookId, new Date(start.getTime() + minutes * 60_000));
  }
}

/** Every alert of `kind` about the webhook, straight from the table. */
async function alertsOf(t: TestNextly, kind: string, webhookId: string) {
  const rows = await t.adapter.select<{
    id: unknown;
    userId: unknown;
    critical: unknown;
    readAt: unknown;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["id", "userId", "critical", "readAt", "resolvedAt"],
    where: {
      and: [
        { column: "kind", op: "=", value: kind },
        { column: "subjectId", op: "=", value: webhookId },
      ],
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

const disabledAlerts = (t: TestNextly, id: string) =>
  alertsOf(t, WEBHOOK_DISABLED_NOTICE.key, id);

/** This person's open alerts, as their Inbox lists them. */
async function openAlerts(userId: string) {
  return (await noticesOf().find({ userId, tab: "alerts", open: true })).rows;
}

/** The switch-off email jobs queued. */
async function emailJobs(t: TestNextly) {
  return t.adapter.select<{ id: string }>("nextly_jobs", {
    columns: ["id"],
    where: {
      and: [{ column: "slug", op: "=", value: WEBHOOK_DISABLED_EMAIL_JOB }],
    },
  });
}

/** Run each queued switch-off email job now, as a jobs trigger would. */
async function sendEmails(t: TestNextly) {
  const registry = container.get<JobRegistry>("jobRegistry");
  for (const job of await emailJobs(t)) {
    await runJobNow(t.adapter as never, registry, job.id);
  }
}

/** A run whose next failure switches the endpoint off, set on its row. */
async function dueToSwitchOff(t: TestNextly, webhookId: string) {
  await t.adapter.update(
    "nextly_webhooks",
    { failure_count: 5, failing_since: second(Date.now() - 25 * HOUR) },
    { and: [{ column: "id", op: "=", value: webhookId }] }
  );
}

/**
 * How many times missed events have been counted since this was called,
 * watched where the work happens: each count reads, once, the endpoint's
 * deliveries ended because it was off, and nothing else reads those.
 */
function watchMissedCounts(t: TestNextly): () => number {
  const select = vi.spyOn(t.adapter, "select");
  return () =>
    select.mock.calls.filter(
      ([table, options]) =>
        table === "nextly_webhook_deliveries" &&
        JSON.stringify(options?.where ?? null).includes(ENDPOINT_OFF_ERROR)
    ).length;
}

/** Let the clock run `ms` ahead of now from here on. */
function clockAhead(ms: number): void {
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => now() + ms);
}

/** An endpoint the site has just disabled, through the real switch-off. */
async function disabledBySite(t: TestNextly, webhookId: string) {
  await dueToSwitchOff(t, webhookId);
  await failAt(t, webhookId, new Date());
  expect((await endpointsOf(t).getEndpoint(webhookId))?.enabled).toBe(false);
}

describe.each(getConfiguredTestDialects())(
  "the webhook disabled alert (%s)",
  dialect => {
    it("is one alert per endpoint for webhook managers: failing from hour 12, then disabled, never one per failure", async () => {
      const t = await boot(dialect);
      const { admin, keeper, editor } = await people(t);
      const hook = await webhook(t, keeper);
      const start = second(Date.now() - 13 * HOUR);
      await failFiveFrom(t, hook, start);

      // Read at hour 13, with no delivery since the first hour.
      await noticesOf().counts(editor);
      const failing = await disabledAlerts(t, hook);
      expect(failing.map(row => row.userId).sort()).toEqual(
        [admin, keeper].sort()
      );
      const [shownFailing] = await openAlerts(keeper);
      expect(shownFailing).toMatchObject({
        kind: "webhooks.disabled",
        title: "Webhook failing: Orders",
        critical: false,
      });
      const day = new Intl.DateTimeFormat("en-GB", {
        timeZone: "UTC",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(start.getTime() + 24 * HOUR));
      expect(shownFailing?.body).toContain(
        `Will be disabled on ${day} UTC unless a delivery succeeds.`
      );
      const keeperItem = failing.find(row => row.userId === keeper)!;
      await noticesOf().markRead({ userId: keeper, ids: [keeperItem.id] });

      // The failure past the day disables it: the same item, unread again.
      await failAt(t, hook, new Date(start.getTime() + 25 * HOUR));
      await noticesOf().counts(admin);
      const disabled = await disabledAlerts(t, hook);
      expect(disabled).toHaveLength(2);
      expect(disabled.find(row => row.userId === keeper)).toEqual({
        ...keeperItem,
        read: false,
        open: true,
        critical: false,
      });
      const [shown] = await openAlerts(keeper);
      expect(shown).toMatchObject({
        title: "Webhook disabled: Orders",
        critical: false,
        subject: {
          link: `/admin/settings/webhooks/edit/${hook}`,
          gone: false,
        },
      });
      expect(shown?.body).toContain(HOST);
      expect(shown?.body).toContain("last error 500 Internal Server Error");
      expect(shown?.body).toContain("0 missed events");
      expect(shown?.body).not.toContain("s3cret");
      expect(await openAlerts(editor)).toEqual([]);
    });

    it("stays one alert per endpoint when a new run begins after one no read saw end", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await failFiveFrom(t, hook, second(Date.now() - 13 * HOUR));
      await noticesOf().counts(keeper);
      // That run ended and a new one began, twelve and a half hours old now,
      // with no read in between: still one alert for the endpoint.
      await t.adapter.update(
        "nextly_webhooks",
        { failing_since: second(Date.now() - 12.5 * HOUR) },
        { and: [{ column: "id", op: "=", value: hook }] }
      );
      await noticesOf().counts(keeper);
      const mine = (await disabledAlerts(t, hook)).filter(
        row => row.userId === keeper
      );
      expect(mine).toHaveLength(2);
      expect(mine.filter(row => row.open)).toHaveLength(1);
    });

    it("fixes the endpoint's open delivery failed alerts in the switch-off's own transaction", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      // A failure on its own account: its delivery failed alert opens.
      await failAt(t, hook, new Date());
      expect(
        (await alertsOf(t, WEBHOOK_DELIVERY_FAILED_NOTICE.key, hook)).some(
          row => row.open
        )
      ).toBe(true);
      await dueToSwitchOff(t, hook);
      await noticesOf().ready();

      const openInside = await t.adapter.transaction(async tx => {
        const off = await recordFailureForGood(tx as never, hook, new Date(), {
          problem: "exhausted",
          status: 500,
        });
        expect(off).not.toBeNull();
        // Read in the same transaction, before it commits.
        const rows = await tx.select<{ resolvedAt: unknown }>(NOTICES_TABLE, {
          columns: ["resolvedAt"],
          where: {
            and: [
              {
                column: "kind",
                op: "=",
                value: WEBHOOK_DELIVERY_FAILED_NOTICE.key,
              },
              { column: "subjectId", op: "=", value: hook },
            ],
          },
        });
        expect(rows.length).toBeGreaterThan(0);
        return rows.filter(row => row.resolvedAt == null).length;
      });
      expect(openInside).toBe(0);
      // And once it committed, the disabled alert stands for them.
      expect(
        (await disabledAlerts(t, hook)).filter(row => row.open)
      ).not.toEqual([]);
    });

    it("fixes them in the switch-off's own transaction on a notices service just started too", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await failAt(t, hook, new Date());
      expect(
        (await alertsOf(t, WEBHOOK_DELIVERY_FAILED_NOTICE.key, hook)).some(
          row => row.open
        )
      ).toBe(true);
      await dueToSwitchOff(t, hook);
      // As after a restart: a notices service that has not seen its table.
      const fresh = new NoticesService({
        db: t.adapter as never,
        audienceHolders: audience =>
          audienceHolders(t.adapter as never, audience),
      });
      container.register("noticesService", () => fresh);
      await delivery(t, hook, DEFAULT_MAX_ATTEMPTS - 1);
      // The fixing done once the delivery commits is left out, so only the
      // switch-off's own transaction can fix them.
      const fixedAfterCommit: string[] = [];
      const result = await deliverDueDeliveries({
        db: t.adapter as never,
        decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
        transport: async () => new Response("answer", { status: 500 }),
        now: () => new Date(),
        failureAlerts: {
          failed: async () => {},
          fixed: async webhookId => {
            fixedAfterCommit.push(webhookId);
          },
          redelivered: async () => {},
        },
      });
      expect(result).toMatchObject({ failed: 1 });
      // The control: it was switched off, and what it left out was asked.
      expect(fixedAfterCommit).toEqual([hook]);
      expect((await endpointsOf(t).getEndpoint(hook))?.enabled).toBe(false);
      expect(
        (await alertsOf(t, WEBHOOK_DELIVERY_FAILED_NOTICE.key, hook)).every(
          row => !row.open
        )
      ).toBe(true);
    });

    it("leaves no alert, and the failure alerts open, for a switch-off rolled back", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await failAt(t, hook, new Date());
      await dueToSwitchOff(t, hook);
      await noticesOf().ready();

      await expect(
        t.adapter.transaction(async tx => {
          const off = await recordFailureForGood(
            tx as never,
            hook,
            new Date(),
            { problem: "exhausted", status: 500 }
          );
          // The control: it did switch off, inside the transaction.
          expect(off).not.toBeNull();
          throw new Error("rolled back");
        })
      ).rejects.toThrow("rolled back");

      expect(await disabledAlerts(t, hook)).toEqual([]);
      const failures = await alertsOf(
        t,
        WEBHOOK_DELIVERY_FAILED_NOTICE.key,
        hook
      );
      expect(failures.length).toBeGreaterThan(0);
      expect(failures.every(row => row.open)).toBe(true);
      expect((await endpointsOf(t).getEndpoint(hook))?.enabled).toBe(true);
    });

    it("sends the switch-off's one email and no other, to a person who turned other emails off too", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t, keeper);
      // The keeper turns off other kinds' email; this one's is locked on.
      await noticesOf().updateSetting(
        keeper,
        WEBHOOK_DELIVERY_FAILED_NOTICE.key,
        {
          email: false,
        }
      );
      await expect(
        noticesOf().updateSetting(keeper, WEBHOOK_DISABLED_NOTICE.key, {
          email: false,
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const setting = (await noticesOf().settingsOf(keeper)).find(
        row => row.kind === WEBHOOK_DISABLED_NOTICE.key
      );
      expect(setting).toMatchObject({
        email: true,
        locked: { email: true },
        emailAlwaysReason: expect.stringContaining("can expire"),
      });

      const start = second(Date.now() - 26 * HOUR);
      await failFiveFrom(t, hook, start);
      await failAt(t, hook, new Date(start.getTime() + 25 * HOUR));
      // Read, as the Inbox would, then the email jobs run twice over.
      await noticesOf().counts(admin);
      await noticesOf().counts(keeper);
      expect(await emailJobs(t)).toHaveLength(1);
      await sendEmails(t);
      await sendEmails(t);

      const disabledEmails = sent.filter(message =>
        String(message.subject).startsWith("Webhook disabled")
      );
      expect(disabledEmails.map(message => message.to).sort()).toEqual(
        [await addressOf(t, admin), await addressOf(t, keeper)].sort()
      );
      expect(sent).toHaveLength(disabledEmails.length);
    });

    it("is marked read when opened, stays open, and cannot be marked Done", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await dueToSwitchOff(t, hook);
      await failAt(t, hook, new Date());
      const [mine] = (await disabledAlerts(t, hook)).filter(
        row => row.userId === keeper
      );

      await noticesOf().markRead({ userId: keeper, ids: [mine!.id] });
      await expect(
        noticesOf().markDone({ userId: keeper, ids: [mine!.id] })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await noticesOf().counts(keeper);
      expect(
        (await disabledAlerts(t, hook)).find(row => row.userId === keeper)
      ).toMatchObject({ read: true, open: true });
    });

    it("clears itself in the enabling transaction when the endpoint is enabled", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await dueToSwitchOff(t, hook);
      await failAt(t, hook, new Date());
      expect((await disabledAlerts(t, hook)).every(row => row.open)).toBe(true);

      await endpointsOf(t).setEnabled(hook, true);
      // Straight from the table, before anyone reads the Inbox.
      const after = await disabledAlerts(t, hook);
      expect(after.length).toBeGreaterThan(0);
      expect(after.every(row => !row.open)).toBe(true);
    });

    it("clears itself when the endpoint is deleted", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await dueToSwitchOff(t, hook);
      await failAt(t, hook, new Date());

      await endpointsOf(t).deleteEndpoint(hook);
      expect((await noticesOf().counts(keeper)).alerts).toBe(0);
      expect((await disabledAlerts(t, hook)).every(row => !row.open)).toBe(
        true
      );
    });

    it("clears itself, while failing, when a delivery arrives", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await failFiveFrom(t, hook, second(Date.now() - 13 * HOUR));
      await noticesOf().counts(keeper);
      expect((await disabledAlerts(t, hook)).some(row => row.open)).toBe(true);

      await delivery(t, hook, 0);
      expect(await deliverAt(t, new Date(), 200)).toMatchObject({
        delivered: 1,
      });
      await noticesOf().counts(keeper);
      expect((await disabledAlerts(t, hook)).every(row => !row.open)).toBe(
        true
      );
    });
    it("counts no missed events on Inbox reads for healthy endpoints, one enabled again with an offer among them", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      await webhook(t, keeper);
      const offered = await webhook(t, keeper);
      await disabledBySite(t, offered);
      await event(t);
      // Enabled again: its missed events are on offer, and it is healthy.
      await endpointsOf(t).setEnabled(offered, true);
      const counted = watchMissedCounts(t);

      for (let read = 0; read < 3; read += 1) {
        await noticesOf().counts(keeper);
        await openAlerts(keeper);
      }
      expect(counted()).toBe(0);
      // The control: the endpoint's own read does count them, and is seen.
      expect(
        (await endpointsOf(t).getEndpoint(offered))?.switchedOff?.missedEvents
      ).toBe(1);
      expect(counted()).toBe(1);
    });

    it("counts a disabled endpoint's missed events once while its report stands, and again five minutes on", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await disabledBySite(t, hook);
      await event(t);
      const counted = watchMissedCounts(t);

      await noticesOf().counts(keeper);
      expect(counted()).toBe(1);
      const [first] = await openAlerts(keeper);
      expect(first?.body).toContain("1 missed event,");

      // Another event missed, and more reads inside the five minutes: the
      // count stands, and nothing is counted again.
      await event(t);
      for (let read = 0; read < 3; read += 1) {
        await noticesOf().counts(keeper);
        await openAlerts(keeper);
      }
      expect(counted()).toBe(1);

      clockAhead(5 * 60_000 + 1_000);
      await noticesOf().counts(keeper);
      expect(counted()).toBe(2);
      const [later] = await openAlerts(keeper);
      expect(later?.body).toContain("2 missed events,");
    });

    it("shares one check among Inbox reads made at once", async () => {
      const t = await boot(dialect);
      const { admin, keeper, editor } = await people(t);
      const hook = await webhook(t, keeper);
      await disabledBySite(t, hook);
      const counted = watchMissedCounts(t);

      await Promise.all(
        [admin, keeper, editor, admin, keeper].map(person =>
          noticesOf().counts(person)
        )
      );
      expect(counted()).toBe(1);
      expect(
        (await disabledAlerts(t, hook)).filter(row => row.open)
      ).toHaveLength(2);
    });

    it("reports a failing endpoint on the first read past hour twelve, with no wait", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      await failFiveFrom(t, hook, second(Date.now() - 11.5 * HOUR));
      await noticesOf().counts(keeper);
      expect(await disabledAlerts(t, hook)).toEqual([]);

      // Moments later the run has passed hour twelve, as time would take it.
      await t.adapter.update(
        "nextly_webhooks",
        { failing_since: second(Date.now() - 12.5 * HOUR) },
        { and: [{ column: "id", op: "=", value: hook }] }
      );
      await noticesOf().counts(keeper);
      const shown = (await openAlerts(keeper)).find(
        row => row.kind === WEBHOOK_DISABLED_NOTICE.key
      );
      expect(shown).toMatchObject({ title: "Webhook failing: Orders" });
    });
  }
);

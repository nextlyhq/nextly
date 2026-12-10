/**
 * An endpoint that keeps failing, through the real delivery engine and the
 * endpoint service: marked failing twelve hours into its run, switched off by
 * the failure that comes a day into the run with at least five in a row, its
 * creator and the people who may manage webhooks emailed once, the events it
 * misses while off counted from the outbox, and the way back: turned on, its
 * missed events resent once or the offer declined.
 *
 * Every failure here is a receiver answering 500 until the delivery's retries
 * run out. Each failure is told apart by the time the engine is given, so a
 * day of failing takes no real time; reads use the real clock, so a run is
 * placed that far in the past.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import {
  bootedWebhookRetention,
  definedConfigProject,
} from "../../../cli/__tests__/helpers/defined-config-project";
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
import {
  deactivate,
  seedLiveAuthor,
} from "../../releases/__tests__/helpers/live-author";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobNow } from "../../jobs/jobs-runner";
import { deliverDueDeliveries, type DeliverTransport } from "../deliver";
import { WEBHOOK_DELIVERY_FAILED_NOTICE } from "../delivery-failed-notice";
import { DEFAULT_MAX_ATTEMPTS } from "../delivery-policy";
import type { WebhookEndpointRegistry } from "../endpoint-registry";
import { buildEnvelope } from "../envelope";
import {
  readFailingMarks,
  recordFailureForGood,
  WEBHOOK_DISABLED_EMAIL_JOB,
} from "../failure-run";
import { fanOutDueEvents, missedEvents, resendMissedEvents } from "../fan-out";
import { toEndpoint } from "../endpoint-registry";
import { resolveWebhookRetentionConfig } from "../retention-config";
import { pruneWebhookData } from "../prune";
import { recordEvent } from "../record-event";
import {
  isUnscopedRecordingActive,
  isWebhookAuditEnabled,
  refreshEndpointPresence,
  setWebhookAuditEnabled,
} from "../recording-activation";
import { decryptWebhookSecret } from "../secret";
import { WebhookEndpointService } from "../services/webhook-endpoint-service";
import { consoleLogger } from "../../../services/shared";
import type { WebhookEventType } from "../types";

const HOUR = 60 * 60 * 1000;
/** An address literal, so the endpoint service needs no name resolution. */
const HOST = "93.184.216.34";
/** Its path and query stand in for the secret a receiver's address carries. */
const URL_WITH_SECRET = `https://${HOST}/hooks/s3cret-path?token=abc123`;

const sent: Array<Parameters<EmailProviderAdapter["send"]>[0]> = [];
let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  sent.length = 0;
});

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-webhook-switch-off",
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
      type: "capturing-webhook-switch-off",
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
 * The people of one site: its super admin (the first account), two people
 * whose role may manage webhooks, and an editor whose role may not.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const keeper = await seedLiveAuthor(t);
  const other = await seedLiveAuthor(t);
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
  for (const id of [keeper, other]) {
    await directOf(t).users.update({ id, data: { roles: [role.item.id] } });
  }
  return { admin, keeper, other, editor };
}

/** Their addresses, as the email goes to them. */
async function addressOf(t: TestNextly, id: string): Promise<string> {
  const [row] = await t.adapter.select<{ email: string }>("users", {
    columns: ["email"],
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  return String(row?.email);
}

/** A webhook made by `createdBy`, listening for updates. */
async function webhook(
  t: TestNextly,
  createdBy: string | null
): Promise<string> {
  const { endpoint } = await endpointsOf(t).createEndpoint(
    { name: "Orders", url: URL_WITH_SECRET, eventTypes: ["entry.updated"] },
    createdBy
  );
  // Made two days ago, so every event here comes after it. MySQL rounds the
  // stored creation time to the second, which can place it after an event
  // recorded within the same second, and fan-out never sends an endpoint an
  // event from before it existed.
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

/**
 * A second from now: past the time a delivery fanned out just now is due,
 * which a whole-second clock reading would fall short of.
 */
function soon(): Date {
  return new Date(Date.now() + 1000);
}

/** Record one event of `type` in the outbox, as a content write would. */
async function event(
  t: TestNextly,
  type: WebhookEventType = "entry.updated",
  collection = "posts"
): Promise<string> {
  const id = randomUUID();
  const envelope = buildEnvelope({
    id,
    type,
    timestamp: new Date(),
    resource: { kind: "entry", collection, id: "p1" },
    data: { id: "p1", title: "Hello" },
  });
  await t.adapter.transaction(async tx => recordEvent(tx, { envelope }));
  return id;
}

/**
 * A delivery of a fresh event on its last retry, long due: the next attempt
 * that fails fails it for good.
 */
async function lastRetry(t: TestNextly, webhookId: string): Promise<string> {
  const id = randomUUID();
  await t.adapter.insert("nextly_webhook_deliveries", {
    id,
    webhook_id: webhookId,
    event_id: await event(t),
    status: "retrying",
    attempt_count: DEFAULT_MAX_ATTEMPTS - 1,
    next_attempt_at: new Date("2000-01-01T00:00:00.000Z"),
  });
  return id;
}

/** A receiver answering every request with `status`. */
function answering(status: number): DeliverTransport {
  return async () => new Response("answer", { status });
}

/** One pass of the delivery engine, as if run at `at`. */
function deliverAt(t: TestNextly, at: Date, transport: DeliverTransport) {
  return deliverDueDeliveries({
    db: t.adapter as never,
    decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
    transport,
    now: () => at,
  });
}

/** One delivery to the webhook failing for good at `at`, its 500 answer the last. */
async function failAt(t: TestNextly, webhookId: string, at: Date) {
  await lastRetry(t, webhookId);
  expect(await deliverAt(t, at, answering(500))).toMatchObject({ failed: 1 });
}

/** The webhook as stored. */
async function stored(t: TestNextly, webhookId: string) {
  const [row = {}] = await t.adapter.select<Record<string, unknown>>(
    "nextly_webhooks",
    { where: { and: [{ column: "id", op: "=", value: webhookId }] } }
  );
  return {
    enabled: isOn(row.enabled),
    failureCount: countOf(row.failureCount),
    switchedOffAt: orNull(row.switchedOffAt),
    switchedOffReason: orNull(row.switchedOffReason),
    switchedOffUntil: orNull(row.switchedOffUntil),
  };
}

/** A stored flag: a boolean, or 1 and 0 on SQLite. */
function isOn(value: unknown): boolean {
  return value === true || value === 1;
}

/** A stored value, with an absent one read as `null`. */
function orNull(value: unknown): unknown {
  return value ?? null;
}

/** A stored count as a number, or `null` for none. */
function countOf(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/** The same instant, give or take the second a dialect may round it by. */
function near(actual: Date | null | undefined, expected: Date): void {
  expect(actual).toBeInstanceOf(Date);
  expect(
    Math.abs((actual as Date).getTime() - expected.getTime())
  ).toBeLessThanOrEqual(1000);
}

/**
 * Five failures in the run's first hour, starting at `start`, then the one
 * that switches it off a day and an hour in.
 */
async function switchOff(t: TestNextly, webhookId: string, start: Date) {
  for (const minutes of [0, 10, 20, 30, 40]) {
    await failAt(t, webhookId, new Date(start.getTime() + minutes * 60_000));
  }
  await failAt(t, webhookId, new Date(start.getTime() + 25 * HOUR));
}

/** The switch-off email jobs queued, with their input as stored. */
async function emailJobs(t: TestNextly) {
  const rows = await t.adapter.select<{
    id: string;
    input: unknown;
    state: string;
  }>("nextly_jobs", {
    columns: ["id", "input", "state"],
    where: {
      and: [{ column: "slug", op: "=", value: WEBHOOK_DISABLED_EMAIL_JOB }],
    },
  });
  return rows.map(row => ({
    ...row,
    input: (typeof row.input === "string"
      ? JSON.parse(row.input)
      : row.input) as Record<string, unknown>,
  }));
}

/** Run each queued switch-off email job now, as a jobs trigger would. */
async function sendEmails(t: TestNextly) {
  const registry = container.get<JobRegistry>("jobRegistry");
  for (const job of await emailJobs(t)) {
    await runJobNow(t.adapter as never, registry, job.id);
  }
}

/**
 * What the email says of how long events are kept, from this install's
 * configured retention: its number of days, or that they are kept.
 */
function keptWords(t: TestNextly): string {
  const policy = (
    t.getService("config") as unknown as {
      webhookRetention?: { eventsMaxAgeMs: number | false } | null;
    }
  ).webhookRetention;
  const days =
    policy && policy.eventsMaxAgeMs !== false
      ? Math.round(policy.eventsMaxAgeMs / (24 * HOUR))
      : null;
  return days === null
    ? "Events sent while it’s disabled are kept. Once it’s turned back on, you’ll be offered to resend them."
    : `Events sent while it’s disabled are kept for ${days} days. Once it’s turned back on, you’ll be offered to resend them.`;
}

/** Set an event's recorded and fanned-out times, as the drain would have. */
async function eventAt(
  t: TestNextly,
  id: string,
  times: { createdAt: Date; fannedOutAt: Date | null }
) {
  await t.adapter.update(
    "nextly_events",
    { created_at: times.createdAt, fanned_out_at: times.fannedOutAt },
    { and: [{ column: "id", op: "=", value: id }] }
  );
}

/** The ids of the events the endpoint's resend would send, as the offer reads them. */
async function missedOf(t: TestNextly, webhookId: string): Promise<string[]> {
  const [row] = await t.adapter.select<Record<string, unknown>>(
    "nextly_webhooks",
    { where: { and: [{ column: "id", op: "=", value: webhookId }] } }
  );
  const from = row?.switchedOffAt as Date;
  const until = (row?.switchedOffUntil as Date | null) ?? null;
  return (await missedEvents(t.adapter, toEndpoint(row ?? {}), { from, until }))
    .map(event => event.eventId)
    .sort();
}

/** Fan the outbox out, as the drain's first phase does. */
async function fanOut(t: TestNextly) {
  const registry = container.get<WebhookEndpointRegistry>(
    "webhookEndpointRegistry"
  );
  await fanOutDueEvents({
    db: t.adapter as never,
    loadEndpoints: () => registry.getEnabledEndpointsFresh(),
  });
}

/** This webhook's deliveries: their events and statuses. */
async function deliveriesOf(t: TestNextly, webhookId: string) {
  return t.adapter.select<{
    eventId: string;
    status: string;
    lastError: unknown;
  }>("nextly_webhook_deliveries", {
    columns: ["eventId", "status", "lastError"],
    where: { and: [{ column: "webhookId", op: "=", value: webhookId }] },
  });
}

/**
 * The webhook retention a command's start of the runtime is handed, from a
 * `nextly.config.ts` that exports `defineConfig(...)`, loaded by the real
 * config loader: 36 hours of events, and retention switched off. Loaded once
 * for every dialect, in a process of its own.
 */
const loadedRetention = (() => {
  let loading: Promise<Record<"hours36" | "off", unknown>> | undefined;
  return () =>
    (loading ??= (async () => {
      const projects = {
        hours36: definedConfigProject(
          `{ webhooks: { retention: { eventsMaxAgeMs: ${36 * HOUR} } } }`
        ),
        off: definedConfigProject("{ webhooks: { retention: false } }"),
      };
      try {
        return await bootedWebhookRetention(projects);
      } finally {
        for (const dir of Object.values(projects)) {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    })());
})();

/**
 * Switch a webhook off on a runtime whose configuration carries `retention`,
 * send its email, and read the job's input and every email's HTML and text.
 */
async function switchedOffUnder(dialect: TestDialect, retention: unknown) {
  const t = await boot(dialect);
  // The test harness starts the runtime with no webhook retention of its
  // own; this is the value a start from the loaded configuration carries.
  (
    t.getService("config") as unknown as { webhookRetention?: unknown }
  ).webhookRetention = retention;
  await people(t);
  const hook = await webhook(t, null);
  await switchOff(t, hook, second(Date.now() - 25 * HOUR));
  const [job, ...others] = await emailJobs(t);
  expect(others).toEqual([]);
  await sendEmails(t);
  // Positive control: emails were sent, so the words read below are theirs.
  expect(sent.length).toBeGreaterThan(0);
  return {
    input: job?.input,
    texts: sent.flatMap(message => [message.html, String(message.text)]),
  };
}

describe.each(getConfiguredTestDialects())(
  "an endpoint that keeps failing (%s)",
  dialect => {
    it("is switched off by the failure a day into a run of five or more, and records when and why", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t, keeper);
      const start = second(Date.now() - 25 * HOUR);

      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      // Five in a row inside the day: still on, and the run counted.
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 5,
        switchedOffAt: null,
      });
      // A delivery still queued when it is switched off.
      const queuedEvent = await event(t);
      await t.adapter.insert("nextly_webhook_deliveries", {
        id: randomUUID(),
        webhook_id: hook,
        event_id: queuedEvent,
        status: "retrying",
        attempt_count: 1,
        next_attempt_at: new Date(Date.now() + HOUR),
      });

      const at = new Date(start.getTime() + 25 * HOUR);
      await failAt(t, hook, at);

      const row = await stored(t, hook);
      expect(row).toMatchObject({
        enabled: false,
        failureCount: 6,
        switchedOffReason: "500 Internal Server Error",
        switchedOffUntil: null,
      });
      near(row.switchedOffAt as Date, at);
      // The queued delivery ended as a person's disabling ends it.
      expect(
        (await deliveriesOf(t, hook)).filter(d => d.eventId === queuedEvent)
      ).toEqual([
        expect.objectContaining({
          status: "failed",
          lastError: "webhook disabled",
        }),
      ]);
      const read = await endpointsOf(t).getEndpoint(hook);
      expect(read?.enabled).toBe(false);
      expect(read?.failing).toBeNull();
      expect(read?.switchedOff).toMatchObject({
        reason: "500 Internal Server Error",
        // The delivery it ended is a missed event, resent on request.
        missedEvents: 1,
        until: null,
        // The run that ended it: six in a row, since its first failure.
        failures: 6,
      });
      near(read?.switchedOff?.at, at);
      near(read?.switchedOff?.failingSince, start);
      // The list reads it the same way.
      const [listed] = await endpointsOf(t).listEndpoints();
      expect(listed?.switchedOff?.reason).toBe("500 Internal Server Error");
    });

    it("is marked failing at hour 13 with no delivery since its first hour, then switched off by the next failure past the day", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 13 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }

      const read = await endpointsOf(t).getEndpoint(hook);
      expect(read?.enabled).toBe(true);
      near(read?.failing?.since, start);
      near(read?.failing?.switchOffAt, new Date(start.getTime() + 24 * HOUR));
      expect(read?.failing?.count).toBe(5);
      expect(read?.switchedOff).toBeNull();
      // The same mark, read for every endpoint at once.
      expect(await readFailingMarks(t.adapter)).toEqual([
        { webhookId: hook, name: "Orders", failing: read?.failing },
      ]);

      // No delivery until hour 25: the first failure then switches it off.
      await failAt(t, hook, new Date(start.getTime() + 25 * HOUR));
      expect(await stored(t, hook)).toMatchObject({ enabled: false });
      expect((await endpointsOf(t).getEndpoint(hook))?.failing).toBeNull();
    });

    it("ends the run and clears the mark when a delivery arrives", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 13 * HOUR);
      for (const minutes of [0, 10, 20, 30]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      expect((await endpointsOf(t).getEndpoint(hook))?.failing).not.toBeNull();

      await lastRetry(t, hook);
      expect(await deliverAt(t, soon(), answering(200))).toMatchObject({
        delivered: 1,
      });

      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: null,
      });
      expect((await endpointsOf(t).getEndpoint(hook))?.failing).toBeNull();
      // The count starts again from one.
      await failAt(t, hook, second(Date.now()));
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 1,
      });
    });

    it("does not count a test send, or a delivery to an endpoint already off", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 26 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      // Positive control: the run is one counted failure from switching off.
      expect(await stored(t, hook)).toMatchObject({ failureCount: 5 });

      const probe = await endpointsOf(t).testEndpoint(hook, {
        transport: answering(500),
      });
      expect(probe.delivered).toBe(false);
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 5,
        switchedOffAt: null,
      });

      await endpointsOf(t).setEnabled(hook, false);
      await lastRetry(t, hook);
      expect(
        await deliverAt(t, second(Date.now()), answering(500))
      ).toMatchObject({ failed: 1 });
      expect(await stored(t, hook)).toMatchObject({
        enabled: false,
        failureCount: 5,
        switchedOffAt: null,
      });
      // A person turning it back on starts the count again.
      await endpointsOf(t).setEnabled(hook, true);
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: null,
        switchedOffAt: null,
      });
    });

    it("does not count a failure that lands after a person turned the endpoint off mid-request", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 26 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      await lastRetry(t, hook);
      // The request is in flight when a person turns the endpoint off; the
      // receiver then answers 500. Turning it off ended the delivery, so the
      // late answer is dropped rather than recorded, and never counted.
      const offMidRequest: DeliverTransport = async () => {
        await endpointsOf(t).setEnabled(hook, false);
        return new Response("answer", { status: 500 });
      };
      expect(
        await deliverAt(t, second(Date.now()), offMidRequest)
      ).toMatchObject({ failed: 0, abandoned: 1 });

      expect(await stored(t, hook)).toMatchObject({
        enabled: false,
        failureCount: 5,
        switchedOffAt: null,
      });
      expect(sent).toEqual([]);
    });

    it("emails its creator and the people who may manage webhooks once, and closes its failure alerts", async () => {
      const t = await boot(dialect);
      const { admin, keeper, other, editor } = await people(t);
      const hook = await webhook(t, keeper);
      const start = second(Date.now() - 25 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      expect(sent).toEqual([]);
      const openAlerts = async () =>
        (
          await t.adapter.select<{ resolvedAt: unknown }>(NOTICES_TABLE, {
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
          })
        ).filter(row => row.resolvedAt === null || row.resolvedAt === undefined)
          .length;
      // Positive control: each failure so far raised its alert.
      expect(await openAlerts()).toBeGreaterThan(0);

      const at = new Date(start.getTime() + 25 * HOUR);
      const kept = keptWords(t);
      await failAt(t, hook, at);

      // Handed to the job queue with the switch-off, the host only.
      const [job, ...others] = await emailJobs(t);
      expect(others).toEqual([]);
      expect(job?.input).toMatchObject({
        webhookId: hook,
        name: "Orders",
        host: HOST,
        failures: 6,
        reason: "500 Internal Server Error",
      });
      expect(JSON.stringify(job?.input)).not.toContain("s3cret-path");
      expect(sent).toEqual([]);
      // The site's retention changes before the job runs: the email still
      // says what held at the switch-off, as every retry of it will.
      const config = t.getService("config") as unknown as {
        webhookRetention?: unknown;
      };
      const retentionWas = config.webhookRetention;
      config.webhookRetention = { eventsMaxAgeMs: 7 * 24 * HOUR };
      try {
        await sendEmails(t);
      } finally {
        config.webhookRetention = retentionWas;
      }

      const to = sent.map(message => message.to).sort();
      expect(to).toEqual(
        (
          await Promise.all([admin, keeper, other].map(id => addressOf(t, id)))
        ).sort()
      );
      expect(to).not.toContain(await addressOf(t, editor));
      for (const message of sent) {
        expect(message.subject).toBe("Webhook disabled: Orders");
        expect(message.html).toContain(HOST);
        expect(message.html).toContain("6 deliveries failed for good");
        expect(message.html).toContain("500 Internal Server Error");
        expect(message.html).toContain(kept);
        // The address's host only: its path and query carry its secret.
        expect(message.html).not.toContain("s3cret-path");
        expect(message.html).not.toContain("abc123");
      }
      // The switch-off closes the endpoint's failure alerts, as a person's
      // disabling does.
      expect(await openAlerts()).toBe(0);

      // The job runs again, as an at-least-once queue may run it: nobody is
      // sent a second email.
      await t.adapter.update(
        "nextly_jobs",
        { state: "pending", next_attempt_at: null, locked_by: null },
        { and: [{ column: "id", op: "=", value: String(job?.id) }] }
      );
      await sendEmails(t);
      expect(sent).toHaveLength(3);

      // A delivery that was in flight fails after the switch-off, and the
      // drain runs again: no second email is queued.
      await lastRetry(t, hook);
      await deliverAt(t, new Date(at.getTime() + HOUR), answering(500));
      await deliverAt(t, new Date(at.getTime() + 2 * HOUR), answering(500));
      expect(await emailJobs(t)).toHaveLength(1);
      await sendEmails(t);
      expect(sent).toHaveLength(3);
    });

    it("says a retention the loaded configuration sets, in exact units, in its job and its email", async () => {
      const { hours36 } = await loadedRetention();
      const { input, texts } = await switchedOffUnder(dialect, hours36);
      expect(input?.keptForMs).toBe(36 * HOUR);
      for (const text of texts) {
        expect(text).toContain(
          "Events sent while it’s disabled are kept for 36 hours. Once it’s turned back on, you’ll be offered to resend them."
        );
      }
    }, 180_000);

    it("says events are kept when the loaded configuration switches retention off", async () => {
      const { off } = await loadedRetention();
      const { input, texts } = await switchedOffUnder(dialect, off);
      expect(input?.keptForMs).toBe(false);
      for (const text of texts) {
        expect(text).toContain(
          "Events sent while it’s disabled are kept. Once it’s turned back on, you’ll be offered to resend them."
        );
      }
    }, 180_000);

    it("queues its email only when the switch-off commits", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 25 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      const at = new Date(start.getTime() + 25 * HOUR);
      const failure = { problem: "exhausted" as const, status: 500 };

      // The switch-off's transaction rolls back after the switch-off.
      const rolledBack = new Error("rolled back");
      await expect(
        t.adapter.transaction(async tx => {
          const switched = await recordFailureForGood(
            tx as never,
            hook,
            at,
            failure
          );
          expect(switched).not.toBeNull();
          throw rolledBack;
        })
      ).rejects.toThrow("rolled back");
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 5,
        switchedOffAt: null,
      });
      expect(await emailJobs(t)).toEqual([]);

      // Positive control: the same switch-off, committed, queues one.
      await t.adapter.transaction(async tx => {
        await recordFailureForGood(tx as never, hook, at, failure);
      });
      expect(await stored(t, hook)).toMatchObject({ enabled: false });
      expect(await emailJobs(t)).toHaveLength(1);
    });

    it("reads through nextly.webhooks as REST does, refused without the permission to read webhooks", async () => {
      const t = await boot(dialect);
      const { keeper, editor } = await people(t);
      const hook = await webhook(t, keeper);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));

      const direct = t.nextly as unknown as {
        webhooks: {
          list: (args?: Record<string, unknown>) => Promise<{
            items: Array<{ id: string }>;
          }>;
          get: (args: Record<string, unknown>) => Promise<unknown>;
        };
      };
      const read = await direct.webhooks.get({ id: hook });
      expect(read).toEqual(await endpointsOf(t).getEndpoint(hook));
      expect(read).toMatchObject({
        failing: null,
        switchedOff: { reason: "500 Internal Server Error", until: null },
      });
      expect((await direct.webhooks.list()).items.map(item => item.id)).toEqual(
        [hook]
      );

      // Checked: a person who may manage webhooks reads; an editor is refused.
      const asKeeper = { overrideAccess: false, user: { id: keeper } };
      expect(await direct.webhooks.get({ id: hook, ...asKeeper })).toEqual(
        read
      );
      const asEditor = { overrideAccess: false, user: { id: editor } };
      await expect(
        direct.webhooks.get({ id: hook, ...asEditor })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(direct.webhooks.list(asEditor)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("emails only the others when its creator was deactivated", async () => {
      const t = await boot(dialect);
      const { admin, keeper, other } = await people(t);
      const hook = await webhook(t, keeper);
      await deactivate(t, keeper);

      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      await sendEmails(t);

      expect(await stored(t, hook)).toMatchObject({ enabled: false });
      expect(sent.map(message => message.to).sort()).toEqual(
        (await Promise.all([admin, other].map(id => addressOf(t, id)))).sort()
      );
    });

    it("lists the events it would have received while off, and keeps recording them with no other endpoint", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      expect(await stored(t, hook)).toMatchObject({ enabled: false });

      // Its being off does not stop the outbox recording for it: with the
      // audit seam off, the gate content writes consult, refreshed through
      // the callback the registration installs, still records.
      const auditWas = isWebhookAuditEnabled();
      setWebhookAuditEnabled(false);
      try {
        // The shared endpoint list expires as it would after its time to
        // live; the refresh then reads the database.
        container
          .get<WebhookEndpointRegistry>("webhookEndpointRegistry")
          .invalidate();
        await refreshEndpointPresence();
        expect(isUnscopedRecordingActive()).toBe(true);
      } finally {
        setWebhookAuditEnabled(auditWas);
      }

      for (let i = 0; i < 3; i += 1) await event(t, "entry.updated");
      // One its subscription does not match.
      await event(t, "entry.created");
      await fanOut(t);

      expect(
        (await endpointsOf(t).getEndpoint(hook))?.switchedOff?.missedEvents
      ).toBe(3);

      // Deleted, nothing is recorded for it any more.
      await endpointsOf(t).deleteEndpoint(hook);
      setWebhookAuditEnabled(false);
      try {
        await refreshEndpointPresence();
        expect(isUnscopedRecordingActive()).toBe(false);
      } finally {
        setWebhookAuditEnabled(auditWas);
      }
    });

    it("turned back on, resends only what it missed while off, once, and a later failure starts a new count", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      const missed: string[] = [];
      for (let i = 0; i < 3; i += 1) missed.push(await event(t));
      await fanOut(t);

      // Not while it is still off.
      await expect(
        endpointsOf(t).resendMissedEvents(hook)
      ).rejects.toMatchObject({ code: "CONFLICT" });

      const enabled = await endpointsOf(t).setEnabled(hook, true);
      expect(enabled.enabled).toBe(true);
      expect(enabled.failing).toBeNull();
      // Turning it back on clears the run, so the record no longer names it.
      expect(enabled.switchedOff).toMatchObject({
        missedEvents: 3,
        failures: null,
        failingSince: null,
      });
      expect(enabled.switchedOff?.until).toBeInstanceOf(Date);
      expect(await stored(t, hook)).toMatchObject({ failureCount: null });

      // An event after it was turned back on is delivered as usual.
      const after = await event(t);
      await fanOut(t);
      await deliverAt(t, soon(), answering(200));
      expect(
        (await deliveriesOf(t, hook)).filter(d => d.eventId === after)
      ).toEqual([expect.objectContaining({ status: "delivered" })]);
      expect(
        (await endpointsOf(t).getEndpoint(hook))?.switchedOff?.missedEvents
      ).toBe(3);

      expect(await endpointsOf(t).resendMissedEvents(hook)).toEqual({
        resent: 3,
      });
      const deliveries = await deliveriesOf(t, hook);
      for (const id of missed) {
        expect(deliveries.filter(d => d.eventId === id)).toEqual([
          expect.objectContaining({ status: "pending" }),
        ]);
      }
      // The event delivered after it was turned on is not sent again.
      expect(deliveries.filter(d => d.eventId === after)).toHaveLength(1);
      // The offer is made once.
      expect((await endpointsOf(t).getEndpoint(hook))?.switchedOff).toBeNull();
      await expect(
        endpointsOf(t).resendMissedEvents(hook)
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await deliverAt(t, soon(), answering(200))).toMatchObject({
        delivered: 3,
      });

      // One more failure counts from one: it stays on.
      await failAt(t, hook, second(Date.now()));
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 1,
      });
    });

    it("turned back on, resends nothing when the offer is declined", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      for (let i = 0; i < 2; i += 1) await event(t);
      await fanOut(t);
      const before = (await deliveriesOf(t, hook)).length;

      await endpointsOf(t).setEnabled(hook, true);
      await endpointsOf(t).declineMissedEvents(hook);

      expect((await deliveriesOf(t, hook)).length).toBe(before);
      expect((await endpointsOf(t).getEndpoint(hook))?.switchedOff).toBeNull();
      await expect(
        endpointsOf(t).resendMissedEvents(hook)
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("keeps an unanswered window's start when it is switched off again", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      // Off on day 1.
      const day1 = second(Date.now() - 4 * 24 * HOUR);
      await switchOff(t, hook, new Date(day1.getTime() - 25 * HOUR));
      const firstOff = (await stored(t, hook)).switchedOffAt as Date;
      near(firstOff, day1);
      const early: string[] = [];
      for (let i = 0; i < 3; i += 1) early.push(await event(t));
      await fanOut(t);

      // On again on day 3, the offer left unanswered.
      await endpointsOf(t).setEnabled(hook, true);
      // Off again two days later.
      await switchOff(t, hook, new Date(Date.now() + HOUR));

      const row = await stored(t, hook);
      expect(row).toMatchObject({ enabled: false, switchedOffUntil: null });
      near(row.switchedOffAt as Date, firstOff);
      expect(await missedOf(t, hook)).toEqual(expect.arrayContaining(early));

      await endpointsOf(t).setEnabled(hook, true);
      await endpointsOf(t).resendMissedEvents(hook);
      for (const id of early) {
        expect(
          (await deliveriesOf(t, hook)).filter(d => d.eventId === id)
        ).toEqual([expect.objectContaining({ status: "pending" })]);
      }
    });

    it("counts and resends the deliveries the switch-off ended, and those a late fan-out made", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 25 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      // Retrying, from before the switch-off, when it comes.
      const retrying = await event(t);
      await t.adapter.insert("nextly_webhook_deliveries", {
        id: randomUUID(),
        webhook_id: hook,
        event_id: retrying,
        status: "retrying",
        attempt_count: 2,
        next_attempt_at: new Date(Date.now() + HOUR),
      });
      const at = new Date(start.getTime() + 25 * HOUR);
      await failAt(t, hook, at);

      // A fan-out that read the endpoints before the switch-off makes its
      // delivery after it; the next attempt ends it, the endpoint being off.
      const late = await event(t);
      await t.adapter.insert("nextly_webhook_deliveries", {
        id: randomUUID(),
        webhook_id: hook,
        event_id: late,
        status: "pending",
        attempt_count: 0,
        next_attempt_at: new Date("2000-01-01T00:00:00.000Z"),
      });
      expect(await deliverAt(t, new Date(), answering(200))).toMatchObject({
        failed: 1,
      });

      expect(await missedOf(t, hook)).toEqual([late, retrying].sort());
      expect(
        (await endpointsOf(t).getEndpoint(hook))?.switchedOff?.missedEvents
      ).toBe(2);

      await endpointsOf(t).setEnabled(hook, true);
      expect(await endpointsOf(t).resendMissedEvents(hook)).toEqual({
        resent: 2,
      });
      const resent = (await deliveriesOf(t, hook)).filter(
        d => d.eventId === retrying || d.eventId === late
      );
      // Sent again on the rows they had: one delivery each, due now.
      expect(resent).toHaveLength(2);
      for (const delivery of resent) expect(delivery.status).toBe("pending");
      expect(await deliverAt(t, soon(), answering(200))).toMatchObject({
        delivered: 2,
      });
    });

    it("keeps the delivery rows of an endpoint whose window is held, so delivered events are never missed", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      // On again, the offer left unanswered; events delivered as usual.
      await endpointsOf(t).setEnabled(hook, true);
      const delivered: string[] = [];
      for (let i = 0; i < 2; i += 1) delivered.push(await event(t));
      await fanOut(t);
      expect(await deliverAt(t, soon(), answering(200))).toMatchObject({
        delivered: 2,
      });
      // Off again: the window keeps its start, and now spans them.
      await switchOff(t, hook, new Date(Date.now() + HOUR));
      expect(await missedOf(t, hook)).not.toEqual(
        expect.arrayContaining([delivered[0]])
      );

      // A retention pass past the deliveries' 7 days, inside the events' 30.
      const policy = resolveWebhookRetentionConfig({});
      expect(policy).not.toBeNull();
      await pruneWebhookData(
        {
          adapter: t.adapter as never,
          now: () => new Date(Date.now() + 8 * 24 * HOUR),
        },
        policy as NonNullable<typeof policy>
      );

      const missed = await missedOf(t, hook);
      for (const id of delivered) expect(missed).not.toContain(id);
      await endpointsOf(t).setEnabled(hook, true);
      await endpointsOf(t).resendMissedEvents(hook);
      for (const id of delivered) {
        expect(
          (await deliveriesOf(t, hook)).filter(d => d.eventId === id)
        ).toEqual([expect.objectContaining({ status: "delivered" })]);
      }
      // Positive control: once the offer is answered, the same pass prunes
      // them.
      expect((await stored(t, hook)).switchedOffAt).toBeNull();
      await pruneWebhookData(
        {
          adapter: t.adapter as never,
          now: () => new Date(Date.now() + 8 * 24 * HOUR),
        },
        policy as NonNullable<typeof policy>
      );
      for (const id of delivered) {
        expect(
          (await deliveriesOf(t, hook)).filter(d => d.eventId === id)
        ).toEqual([]);
      }
    });

    it("prunes other endpoints' old deliveries however many a held window keeps ahead of them", async () => {
      const t = await boot(dialect);
      const held = await webhook(t, null);
      await switchOff(t, held, second(Date.now() - 25 * HOUR));
      const other = await webhook(t, null);
      // Old delivered rows: many of the held endpoint's, older than a few of
      // the other endpoint's.
      const delivered = async (webhookId: string, ageDays: number) => {
        const id = randomUUID();
        await t.adapter.insert("nextly_webhook_deliveries", {
          id,
          webhook_id: webhookId,
          event_id: await event(t),
          status: "delivered",
          attempt_count: 1,
          next_attempt_at: null,
          updated_at: new Date(Date.now() - ageDays * 24 * HOUR),
        });
        return id;
      };
      const kept: string[] = [];
      for (let i = 0; i < 30; i += 1) kept.push(await delivered(held, 20));
      const pruned: string[] = [];
      for (let i = 0; i < 3; i += 1) pruned.push(await delivered(other, 10));

      // One pass of 2 batches of 5: fewer rows than the held endpoint keeps.
      const policy = resolveWebhookRetentionConfig({
        batchSize: 5,
        maxBatchesPerRun: 2,
      });
      await pruneWebhookData(
        { adapter: t.adapter as never },
        policy as NonNullable<typeof policy>
      );

      const left = new Set(
        (
          await t.adapter.select<{ id: string }>("nextly_webhook_deliveries", {
            columns: ["id"],
          })
        ).map(row => String(row.id))
      );
      for (const id of pruned) expect(left.has(id)).toBe(false);
      for (const id of kept) expect(left.has(id)).toBe(true);
    });

    it("restarts a run that a delivery broke while its failure was being counted", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const t0 = second(Date.now() - 30 * HOUR);
      const success = new Date(t0.getTime() + 2 * HOUR);
      await lastRetry(t, hook);

      // The delivery that arrives reads the webhook with no run; a failure
      // then commits one before the delivery records its own outcome.
      let hooked = false;
      const db = new Proxy(t.adapter, {
        get(target, prop) {
          if (prop === "select") {
            return async (table: string, options?: { columns?: string[] }) => {
              const rows = await target.select(table, options as never);
              // The read that asks whether there is a run to end.
              if (
                table === "nextly_webhooks" &&
                options?.columns?.includes("failureCount") === true &&
                !hooked
              ) {
                hooked = true;
                await failAt(t, hook, t0);
              }
              return rows;
            };
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      expect(
        await deliverDueDeliveries({
          db: db as never,
          decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
          transport: answering(200),
          now: () => success,
        })
      ).toMatchObject({ delivered: 1 });
      expect(hooked).toBe(true);
      // The success never saw the run, so it is still there.
      expect(await stored(t, hook)).toMatchObject({ failureCount: 1 });

      // The next failure finds the delivery and starts the run again.
      const next = new Date(t0.getTime() + 24.5 * HOUR);
      await failAt(t, hook, next);
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 1,
      });
      // Four more within a day of the success: five in a row, no switch-off.
      for (const hours of [24.7, 24.9, 25.1, 25.3]) {
        await failAt(t, hook, new Date(t0.getTime() + hours * HOUR));
      }
      expect(await stored(t, hook)).toMatchObject({
        enabled: true,
        failureCount: 5,
      });
    });

    it("leaves a missed delivery that a person redelivered, and a worker holds, to that worker", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 25 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      const retrying = await event(t);
      const deliveryId = randomUUID();
      await t.adapter.insert("nextly_webhook_deliveries", {
        id: deliveryId,
        webhook_id: hook,
        event_id: retrying,
        status: "retrying",
        attempt_count: 2,
        next_attempt_at: new Date(Date.now() + HOUR),
      });
      await failAt(t, hook, new Date(start.getTime() + 25 * HOUR));
      await endpointsOf(t).setEnabled(hook, true);

      // The resend reads its missed events; meanwhile the delivery is
      // redelivered on its own and a worker takes its lease.
      const [row] = await t.adapter.select<Record<string, unknown>>(
        "nextly_webhooks",
        { where: { and: [{ column: "id", op: "=", value: hook }] } }
      );
      const window = {
        from: row?.switchedOffAt as Date,
        until: (row?.switchedOffUntil as Date | null) ?? null,
      };
      const stale = await missedEvents(
        t.adapter,
        toEndpoint(row ?? {}),
        window
      );
      expect(stale).toContainEqual({ eventId: retrying, deliveryId });
      const leasedUntil = new Date(Date.now() + 60_000);
      await t.adapter.update(
        "nextly_webhook_deliveries",
        {
          status: "pending",
          locked_by: "worker-1",
          locked_until: leasedUntil,
        },
        { and: [{ column: "id", op: "=", value: deliveryId }] }
      );

      await resendMissedEvents(t.adapter as never, hook, stale, new Date());

      const [after] = await t.adapter.select<{ lockedBy: unknown }>(
        "nextly_webhook_deliveries",
        {
          columns: ["lockedBy"],
          where: { and: [{ column: "id", op: "=", value: deliveryId }] },
        }
      );
      expect(after?.lockedBy).toBe("worker-1");
    });

    it("refuses a secret rotation with nothing written when the missed events cannot be counted, and deletes regardless", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      const before = (await endpointsOf(t).revealSecrets(hook))[0];

      // The endpoint service over a database whose outbox read fails.
      const outboxDown = new Error("outbox unreadable");
      const adapter = new Proxy(t.adapter, {
        get(target, prop) {
          if (prop === "select") {
            return (table: string, options?: never) =>
              table === "nextly_events"
                ? Promise.reject(outboxDown)
                : target.select(table, options);
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const service = new WebhookEndpointService(
        adapter,
        consoleLogger,
        container.get<WebhookEndpointRegistry>("webhookEndpointRegistry")
      );

      await expect(service.rotateSecret(hook)).rejects.toBeDefined();
      // Not rotated: the caller is never left without its new secret.
      expect((await endpointsOf(t).revealSecrets(hook))[0]).toBe(before);

      // Retiring it does not wait on the count.
      await service.deleteEndpoint(hook);
      expect(await endpointsOf(t).getEndpoint(hook)).toBeNull();
    });

    it("applies the endpoint's filter to the events it missed", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      // Only pages' events, as a filter set on the endpoint says.
      await t.adapter.update(
        "nextly_webhooks",
        { filter: { version: 1, collections: ["pages"] } },
        { and: [{ column: "id", op: "=", value: hook }] }
      );
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      const page = await event(t, "entry.updated", "pages");
      await event(t, "entry.updated", "posts");
      await fanOut(t);

      expect(await missedOf(t, hook)).toEqual([page]);
    });

    it("bounds the window by when events were fanned out, at both edges", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await switchOff(t, hook, second(Date.now() - 25 * HOUR));
      const from = (await stored(t, hook)).switchedOffAt as Date;
      const before = new Date(from.getTime() - 10 * 60_000);

      // Recorded before the switch-off; fanned out exactly at it, or a second
      // before it.
      const atStart = await event(t);
      await eventAt(t, atStart, { createdAt: before, fannedOutAt: from });
      const beforeStart = await event(t);
      await eventAt(t, beforeStart, {
        createdAt: before,
        fannedOutAt: new Date(from.getTime() - 1000),
      });

      await endpointsOf(t).setEnabled(hook, true);
      const until = (await stored(t, hook)).switchedOffUntil as Date;
      // Recorded while off; fanned out exactly when it was turned back on,
      // or a second after.
      const atEnd = await event(t);
      await eventAt(t, atEnd, { createdAt: from, fannedOutAt: until });
      // Recorded a second after it was turned back on.
      const afterEnd = await event(t);
      await eventAt(t, afterEnd, {
        createdAt: new Date(until.getTime() + 1000),
        fannedOutAt: new Date(until.getTime() + 1000),
      });
      // Recorded while off, but fanned out after it was turned back on by a
      // pass that read it as off: no delivery was made for it.
      const lateFanOut = await event(t);
      await eventAt(t, lateFanOut, {
        createdAt: from,
        fannedOutAt: new Date(until.getTime() + 1000),
      });

      const missed = await missedOf(t, hook);
      expect(missed).toContain(atStart);
      expect(missed).toContain(atEnd);
      expect(missed).toContain(lateFanOut);
      expect(missed).not.toContain(beforeStart);
      expect(missed).not.toContain(afterEnd);
    });

    it("leaves the webhook's row alone when a delivery arrives and there is no run", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      await lastRetry(t, hook);
      // Every statement the delivery's transactions make on the webhooks
      // table, a lock or a write.
      const touched: string[] = [];
      const watch = (tx: object) =>
        new Proxy(tx, {
          get(target, prop) {
            const value: unknown = Reflect.get(target, prop, target);
            if (typeof value !== "function") return value;
            return (table: unknown, ...rest: unknown[]) => {
              if (table === "nextly_webhooks") touched.push(String(prop));
              return (value as (...args: unknown[]) => unknown).call(
                target,
                table,
                ...rest
              );
            };
          },
        });
      const db = new Proxy(t.adapter, {
        get(target, prop) {
          if (prop === "transaction") {
            return (work: (tx: object) => Promise<unknown>) =>
              target.transaction(tx => work(watch(tx)));
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      expect(
        await deliverDueDeliveries({
          db: db as never,
          decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
          transport: answering(200),
          now: () => soon(),
        })
      ).toMatchObject({ delivered: 1 });
      expect(touched).toEqual([]);

      // Positive control: with a run to end, the same delivery locks and
      // writes the row.
      await failAt(t, hook, second(Date.now()));
      await lastRetry(t, hook);
      await deliverDueDeliveries({
        db: db as never,
        decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
        transport: answering(200),
        now: () => soon(),
      });
      expect(touched).toEqual(["select", "update"]);
      expect(await stored(t, hook)).toMatchObject({ failureCount: null });
    });

    it("ends two failures finalized at once in one switch-off and one email", async () => {
      const t = await boot(dialect);
      const hook = await webhook(t, null);
      const start = second(Date.now() - 25 * HOUR);
      for (const minutes of [0, 10, 20, 30, 40]) {
        await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
      }
      await lastRetry(t, hook);
      await lastRetry(t, hook);
      // Both requests are in flight before either answer is recorded.
      let release: () => void = () => undefined;
      const bothSent = new Promise<void>(resolve => {
        release = resolve;
      });
      let inFlight = 0;
      const together: DeliverTransport = async () => {
        inFlight += 1;
        if (inFlight === 2) release();
        await bothSent;
        return new Response("answer", { status: 500 });
      };
      const at = new Date(start.getTime() + 25 * HOUR);
      await Promise.all([
        deliverAt(t, at, together),
        deliverAt(t, at, together),
      ]);
      expect(inFlight).toBe(2);

      expect(await stored(t, hook)).toMatchObject({ enabled: false });
      expect(await emailJobs(t)).toHaveLength(1);
    });

    it("re-enables wholly when a switch-off lands just before a person's change, and is wholly off when it lands just after", async () => {
      for (const landing of ["before", "after"] as const) {
        const t = await boot(dialect);
        const hook = await webhook(t, null);
        const start = second(Date.now() - 25 * HOUR);
        for (const minutes of [0, 10, 20, 30, 40]) {
          await failAt(t, hook, new Date(start.getTime() + minutes * 60_000));
        }
        const switchOffNow = () =>
          failAt(t, hook, new Date(start.getTime() + 25 * HOUR));
        // The endpoint service over the real database, whose first
        // transaction has the switch-off commit just before it opens, or
        // just after it commits.
        let first = true;
        const base = t.adapter;
        const adapter = new Proxy(base, {
          get(target, prop) {
            if (prop === "transaction") {
              return async (work: never, options?: never) => {
                const forced = first;
                first = false;
                if (forced && landing === "before") await switchOffNow();
                const result = await target.transaction(work, options);
                if (forced && landing === "after") await switchOffNow();
                return result;
              };
            }
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const service = new WebhookEndpointService(
          adapter,
          consoleLogger,
          container.get<WebhookEndpointRegistry>("webhookEndpointRegistry")
        );

        await service.updateEndpoint(hook, { name: "Renamed", enabled: true });

        const row = await stored(t, hook);
        expect(await emailJobs(t)).toHaveLength(1);
        if (landing === "before") {
          // Read as off inside the change, and turned back on whole.
          expect(row).toMatchObject({ enabled: true, failureCount: null });
          expect(row.switchedOffUntil).toBeInstanceOf(Date);
        } else {
          expect(row).toMatchObject({
            enabled: false,
            failureCount: 6,
            switchedOffUntil: null,
          });
          expect(row.switchedOffAt).toBeInstanceOf(Date);
        }
        await t.destroy();
        current = undefined;
      }
    });
  }
);

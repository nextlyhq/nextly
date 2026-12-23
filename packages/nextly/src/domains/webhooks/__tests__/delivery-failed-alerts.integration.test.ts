/**
 * The failed webhook delivery alert as the real delivery engine raises it,
 * and the things that close it.
 *
 * A delivery the receiver refuses (a 4xx), one whose retries ran out, and one
 * for a webhook with no signing secret each alert the super admin and
 * everyone who may manage webhooks, and nobody else. A failure that will be
 * retried alerts nobody, and neither does a delivery ended because its
 * webhook was turned off. The alert names the address's host only, never its
 * path or query, and links to the webhook's deliveries.
 *
 * A later delivery to the webhook that arrives closes its alert, while
 * another webhook's stays open, even when it arrives before the alert is
 * recorded; turning the webhook off, or deleting it, closes it too.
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
import { deliverDueDeliveries, type DeliverTransport } from "../deliver";
import {
  WEBHOOK_DELIVERY_FAILED_NOTICE,
  deliveryFailureAlerts,
  webhookDeliveriesPath,
} from "../delivery-failed-notice";
import { DEFAULT_MAX_ATTEMPTS } from "../delivery-policy";
import { buildEnvelope } from "../envelope";
import { recordEvent } from "../record-event";
import { decryptWebhookSecret } from "../secret";
import type { WebhookEndpointService } from "../services/webhook-endpoint-service";

/**
 * An address literal, so the endpoint service needs no name resolution. Its
 * path and query stand in for the secret a receiver's address often carries.
 */
const HOST = "93.184.216.34";
const URL_WITH_SECRET = `https://${HOST}/hooks/s3cret-path?token=abc123`;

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
  // The permissions a start seeds, as the site would have them.
  await seedPermissionsAndRolePresets();
  const [update] = await t.adapter.select<{ id: unknown }>("permissions", {
    columns: ["id"],
    where: { and: [{ column: "slug", op: "=", value: "update-webhooks" }] },
  });
  // Positive control: the permission the audience names exists, so an
  // alert missing for the keeper is the alert's doing, not the fixture's.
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

/** A webhook made through the endpoint service, listening for updates. */
async function webhook(t: TestNextly, url = URL_WITH_SECRET): Promise<string> {
  const { endpoint } = await endpointsOf(t).createEndpoint(
    { name: "Orders", url, eventTypes: ["entry.updated"] } as never,
    null
  );
  return endpoint.id;
}

/**
 * One delivery of a fresh event to the webhook, due now, having been tried
 * `attempts` times already.
 */
async function queueDelivery(
  t: TestNextly,
  webhookId: string,
  attempts = 0
): Promise<string> {
  const eventId = randomUUID();
  const envelope = buildEnvelope({
    id: eventId,
    type: "entry.updated",
    timestamp: new Date(),
    resource: { kind: "entry", collection: "posts", id: "p1" },
    data: { id: "p1", title: "Hello" },
  });
  await t.adapter.transaction(async tx => recordEvent(tx, { envelope }));
  const id = randomUUID();
  await t.adapter.insert("nextly_webhook_deliveries", {
    id,
    webhook_id: webhookId,
    event_id: eventId,
    status: attempts === 0 ? "pending" : "retrying",
    attempt_count: attempts,
    next_attempt_at: new Date(Date.now() - 60_000),
  });
  return id;
}

/** A receiver answering every request with `status`. */
function answering(status: number): DeliverTransport {
  return async () => new Response("answer", { status });
}

/**
 * One pass of the delivery engine, `laterMs` past now: two failures of one
 * delivery are then told apart by when they happened, never by luck.
 */
async function deliver(
  t: TestNextly,
  transport: DeliverTransport,
  laterMs = 0
) {
  return deliverDueDeliveries({
    db: t.adapter as never,
    decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
    transport,
    now: () => new Date(Date.now() + laterMs),
  });
}

/** A stored JSON value: text on SQLite, a value elsewhere. */
function parsed(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

/** Every failed delivery alert, straight from the table. */
async function stored(t: TestNextly) {
  const rows = await t.adapter.select<{
    userId: unknown;
    subjectId: unknown;
    occurrence: unknown;
    data: unknown;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["userId", "subjectId", "occurrence", "data", "resolvedAt"],
    where: {
      and: [
        { column: "kind", op: "=", value: WEBHOOK_DELIVERY_FAILED_NOTICE.key },
      ],
    },
  });
  return rows.map(row => ({
    userId: String(row.userId),
    webhookId: String(row.subjectId),
    deliveryId: String(row.occurrence).split("@")[0],
    data: parsed(row.data) as {
      host: string;
      problem: string;
      status?: number;
    },
    open: row.resolvedAt === null || row.resolvedAt === undefined,
  }));
}

/** How many open items one person holds about this delivery. */
async function openItemsOf(
  t: TestNextly,
  userId: string,
  deliveryId: string
): Promise<number> {
  return (await stored(t)).filter(
    row => row.userId === userId && row.deliveryId === deliveryId && row.open
  ).length;
}

/** Who holds an open alert about this webhook. */
async function openFor(t: TestNextly, webhookId: string): Promise<string[]> {
  return (await stored(t))
    .filter(row => row.webhookId === webhookId && row.open)
    .map(row => row.userId)
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "the failed delivery alert (%s)",
  dialect => {
    it("alerts the super admin and who may manage webhooks when a receiver refuses, and nobody else", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook);

      expect(await deliver(t, answering(410))).toMatchObject({ failed: 1 });

      expect(await openFor(t, hook)).toEqual([admin, keeper].sort());
      const [row] = await stored(t);
      expect(row?.data).toEqual({
        host: HOST,
        problem: "rejected",
        status: 410,
      });
    });

    it("names the host alone, and links to the webhook's deliveries", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook);
      await deliver(t, answering(410));

      expect(JSON.stringify(await stored(t))).not.toMatch(/s3cret|abc123/);
      const page = await noticesOf().find({ userId: keeper });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]?.title).toBe(`A webhook delivery to ${HOST} failed`);
      expect(page.rows[0]?.body).toBe(
        "It will not be retried: the address answered 410."
      );
      expect(page.rows[0]?.subject.link).toBe(webhookDeliveriesPath(hook));
    });

    it("alerts nobody for a failure that will be retried, and alerts once its retries run out", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook);

      expect(await deliver(t, answering(503))).toMatchObject({ retried: 1 });
      expect(await stored(t)).toEqual([]);

      const last = await webhook(t);
      await queueDelivery(t, last, DEFAULT_MAX_ATTEMPTS - 1);
      await deliver(t, answering(503));

      expect(await openFor(t, last)).toEqual([admin, keeper].sort());
      expect((await stored(t))[0]?.data.problem).toBe("exhausted");
    });

    it("alerts for a webhook with no signing secret", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      await t.adapter.update(
        "nextly_webhooks",
        { secret_hash: [] },
        { and: [{ column: "id", op: "=", value: hook }] }
      );
      await queueDelivery(t, hook);

      await deliver(t, answering(200));

      expect(await openFor(t, hook)).toEqual([admin, keeper].sort());
      expect((await stored(t))[0]?.data.problem).toBe("no-signing-secret");
    });

    it("alerts nobody for a delivery ended because its webhook was turned off", async () => {
      const t = await boot(dialect);
      await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook);
      // Turned off underneath the queued row, as a disable racing the drain.
      await t.adapter.update(
        "nextly_webhooks",
        { enabled: false },
        { and: [{ column: "id", op: "=", value: hook }] }
      );

      await deliver(t, answering(410));

      expect(await stored(t)).toEqual([]);
    });

    it("alerts nobody when a deleted webhook's last attempt throws, though its flag is still on", async () => {
      const t = await boot(dialect);
      await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook, DEFAULT_MAX_ATTEMPTS - 1);
      // Deleted as a tombstone, its `enabled` flag left on: only the delete
      // says it no longer delivers.
      await t.adapter.update(
        "nextly_webhooks",
        { deleted_at: new Date() },
        { and: [{ column: "id", op: "=", value: hook }] }
      );

      // A key with no bytes makes signing throw, so the last attempt ends in
      // the engine's recovery from an unexpected failure, which raises the
      // alert itself.
      const result = await deliverDueDeliveries({
        db: t.adapter as never,
        decryptSecret: () => "whsec_",
        transport: answering(200),
        now: () => new Date(),
      });

      // Positive control: the attempt reached that recovery and ended there.
      expect(result).toMatchObject({ attempted: 1, failed: 1 });
      expect(await stored(t)).toEqual([]);
    });

    it("closes when a later delivery to the webhook arrives, and leaves another webhook's open", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      const other = await webhook(t);
      await queueDelivery(t, hook);
      await queueDelivery(t, other);
      await deliver(t, answering(410));
      expect(await openFor(t, hook)).toEqual([admin, keeper].sort());

      await queueDelivery(t, hook);
      expect(await deliver(t, answering(200))).toMatchObject({ delivered: 1 });

      expect(await openFor(t, hook)).toEqual([]);
      expect(await openFor(t, other)).toEqual([admin, keeper].sort());
    });

    it("leaves open a failure recorded after a delivery that arrived", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      const failing = await queueDelivery(t, hook);
      // This failure happened a minute after the delivery below arrived: two
      // deliveries finishing together, the failure's alert recorded first.
      await deliver(t, answering(410), 60_000);
      expect(await openItemsOf(t, keeper, failing)).toBe(1);

      await queueDelivery(t, hook);
      expect(await deliver(t, answering(200))).toMatchObject({ delivered: 1 });

      expect(await openFor(t, hook)).toEqual([admin, keeper].sort());
    });

    it("closes a failure whose alert is recorded only after a later delivery arrived", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      const failing = await queueDelivery(t, hook);

      // The failing drain stops once its final write has landed and its
      // alert is about to be recorded, and goes on when released.
      const alerts = deliveryFailureAlerts(undefined);
      let reached!: () => void;
      const atTheAlert = new Promise<void>(resolve => (reached = resolve));
      let release!: () => void;
      const released = new Promise<void>(resolve => (release = resolve));
      const failingDrain = deliverDueDeliveries({
        db: t.adapter as never,
        decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
        transport: answering(410),
        failureAlerts: {
          ...alerts,
          async failed(delivery) {
            reached();
            await released;
            await alerts.failed(delivery);
          },
        },
      });
      await atTheAlert;

      // Meanwhile another delivery to the webhook arrives, two seconds later
      // so whole-second columns still keep it after the failure, and closes
      // what it finds open.
      await queueDelivery(t, hook);
      expect(await deliver(t, answering(200), 2_000)).toMatchObject({
        delivered: 1,
      });
      // Positive control: the delivery closed before the alert existed.
      expect(await stored(t)).toEqual([]);

      release();
      expect(await failingDrain).toMatchObject({ failed: 1 });

      // Recorded for both, and closed at once.
      const items = (await stored(t)).filter(row => row.deliveryId === failing);
      expect(items.map(row => row.userId).sort()).toEqual(
        [admin, keeper].sort()
      );
      expect(await openFor(t, hook)).toEqual([]);
    });

    it("logs a webhook it cannot read after the last retry without the database's credentials", async () => {
      const t = await boot(dialect);
      await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook, DEFAULT_MAX_ATTEMPTS - 1);
      // Every read of the webhook fails with an error naming the database's
      // address and password, as a driver's connection error can: the attempt
      // throws unexpectedly, its last retry is spent, and the alert's own
      // read of the webhook fails the same way.
      const address = "postgres://nextly:s3cret-pw@db.internal:5432/site";
      const db = new Proxy(t.adapter, {
        get(target, key) {
          if (key === "select") {
            return (table: string, options: never) =>
              table === "nextly_webhooks"
                ? Promise.reject(new Error(`could not connect to ${address}`))
                : target.select(table, options);
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const warn = vi.fn();
      await deliverDueDeliveries({
        db: db as never,
        decryptSecret: ciphertext => decryptWebhookSecret(ciphertext),
        transport: answering(200),
        logger: { warn } as never,
      });

      const logged = warn.mock.calls.filter(([line]) =>
        String(line).includes("its alert could not read the webhook")
      );
      expect(logged).toHaveLength(1);
      const words = logged[0]
        .map(value =>
          value instanceof Error ? value.message : JSON.stringify(value)
        )
        .join(" ");
      expect(words).not.toContain("s3cret-pw");
      expect(words).toContain("could not connect");
    });

    it("closes when the webhook is turned off, and when another is deleted", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const off = await webhook(t);
      const deleted = await webhook(t);
      const kept = await webhook(t);
      for (const hook of [off, deleted, kept]) await queueDelivery(t, hook);
      await deliver(t, answering(410));
      expect(await openFor(t, off)).toEqual([admin, keeper].sort());

      await endpointsOf(t).setEnabled(off, false);
      await endpointsOf(t).deleteEndpoint(deleted);

      expect(await openFor(t, off)).toEqual([]);
      expect(await openFor(t, deleted)).toEqual([]);
      expect(await openFor(t, kept)).toEqual([admin, keeper].sort());
    });

    it("closes at the next read once the webhook is off however it was turned off, and not before", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      await queueDelivery(t, hook);
      await deliver(t, answering(410));

      // The control: a read while the webhook is still on leaves it open.
      await noticesOf().find({ userId: keeper });
      expect(await openFor(t, hook)).toEqual([admin, keeper].sort());

      // Turned off without the endpoint service, so nothing says so but the
      // webhook's own state.
      await t.adapter.update(
        "nextly_webhooks",
        { enabled: false },
        { and: [{ column: "id", op: "=", value: hook }] }
      );
      await noticesOf().find({ userId: keeper });

      expect(await openFor(t, hook)).toEqual([]);
    });

    it("raises a redelivered delivery's failure again after its alert was fixed", async () => {
      const t = await boot(dialect);
      const { admin, keeper } = await people(t);
      const hook = await webhook(t);
      const delivery = await queueDelivery(t, hook);
      await deliver(t, answering(410), 1_000);
      // Fixed by a later delivery that arrived.
      await queueDelivery(t, hook);
      await deliver(t, answering(200), 2_000);
      expect(await openFor(t, hook)).toEqual([]);

      await endpointsOf(t).redeliverDelivery(hook, delivery);
      await deliver(t, answering(410), 3_000);

      expect(await openFor(t, hook)).toEqual([admin, keeper].sort());
      expect(await openItemsOf(t, keeper, delivery)).toBe(1);
    });

    it("fixes a delivery's open alert when it is redelivered, so a new failure is its one open item", async () => {
      const t = await boot(dialect);
      const { keeper } = await people(t);
      const hook = await webhook(t);
      const other = await queueDelivery(t, hook);
      const delivery = await queueDelivery(t, hook);
      await deliver(t, answering(410), 1_000);
      expect(await openItemsOf(t, keeper, delivery)).toBe(1);

      await endpointsOf(t).redeliverDelivery(hook, delivery);

      expect(await openItemsOf(t, keeper, delivery)).toBe(0);
      // The control: another delivery's failure to the same webhook stays.
      expect(await openItemsOf(t, keeper, other)).toBe(1);

      await deliver(t, answering(410), 2_000);
      expect(await openItemsOf(t, keeper, delivery)).toBe(1);
    });
  }
);

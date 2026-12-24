/**
 * A release's own webhook events, on every configured dialect.
 *
 * Each change an outside tool acts on records one event in the webhook
 * outbox, in the change's own transaction, and the drain delivers it to an
 * endpoint subscribed to `*` after commit:
 * - scheduled, and scheduled again by a reschedule with the earlier time;
 * - published by a run at its time (the release named as who published it)
 *   and by Publish now (the person who asked), beside each document's own
 *   `entry.published`;
 * - stopped, by the drain (a release with a problem of its own, and one that
 *   shares a document with it) and by the early stop, before its time and
 *   once due with the release sharing its document, each with its reason;
 * - cancelled.
 *
 * A stop for a withdrawn approval names it for the release whose own document
 * lost it, and says the release beside it only shares documents with it. A
 * document of a collection that opted out of webhooks is never named.
 *
 * A publish whose transaction rolls back after its event was written keeps
 * none. An endpoint limited to collections gets a release's event only when
 * one of its documents is in one of them. No document's content reaches any
 * payload.
 */
import { AsyncResource } from "node:async_hooks";

import { afterEach, describe, expect, it } from "vitest";

import { keptSnapshot } from "../../../__tests__/helpers/kept-snapshot";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { webhookTables } from "../../../schemas/webhooks";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import type { DeliverTransport } from "../../webhooks/deliver";
import {
  runWebhookDrain,
  type WebhookDrainDatabase,
} from "../../webhooks/drain-runner";
import {
  WebhookEndpointRegistry,
  type WebhookEndpointReader,
} from "../../webhooks/endpoint-registry";
import { refreshEndpointPresence } from "../../webhooks/recording-activation";
import type { FilterSpec } from "../../webhooks/types";
import {
  approve,
  arrange,
  bootApprovals,
  doc,
  publishPage,
} from "../../workflows/__tests__/helpers/release-approval-harness";
import {
  partOf,
  stateDb,
  stateOf,
} from "../../workflows/__tests__/helpers/step-harness";
import { updateReviewState } from "../../workflows/review-state-repository";
import {
  ReleasesRepository,
  type ReleasesDbApi,
  type ReleasesTxApi,
} from "../releases-repository";

import { seedLiveAuthor } from "./helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  publishAsItStands,
  scheduleAsItStands,
} from "./helpers/release-writes";

const DAY = 86_400_000;
const PAST = new Date("2020-01-01T00:00:00Z");
/** Written into every document's fields; no event may carry it. */
const MARKER = "MARKER-7f3a-content-never-sent";
const OPEN = {
  read: () => true,
  create: () => true,
  update: () => true,
  delete: () => true,
  publish: () => true,
  unpublish: () => true,
};

let current: TestNextly | undefined;
/** The first user: a super-admin by being first, and every document's author. */
let founder = "";

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  founder = "";
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        access: OPEN,
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
      defineCollection({
        slug: "pages",
        status: true,
        access: OPEN,
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
      // Opted out of webhooks: its documents are never named in an event.
      defineCollection({
        slug: "memos",
        status: true,
        access: OPEN,
        webhooks: false,
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
    ],
  });
  await seedPermissionsAndRolePresets();
  founder = await seedLiveAuthor(current);
  return current;
}

/** An instant in whole seconds, which SQLite and MySQL store without loss. */
function inDays(days: number): Date {
  return new Date(Math.floor((Date.now() + days * DAY) / 1000) * 1000);
}

/** A draft whose every field holds the marker. */
async function draft(collection = "posts"): Promise<string> {
  const created = (await app().nextly.create({
    collection: collection as never,
    data: { title: MARKER, body: MARKER, status: "draft" } as never,
  })) as unknown as { item?: { id?: string }; id?: string };
  return String(created.item?.id ?? created.id);
}

/**
 * A release of these documents, arranged by the system through the
 * repository, each document added by `author` (the founder by default; null
 * for a document nobody can be acting as).
 */
async function releaseOf(
  title: string,
  documents: readonly { collection: string; id: string }[],
  author: string | null = founder
): Promise<string> {
  const repo = new ReleasesRepository(app().adapter);
  const release = await repo.createRelease({ title });
  for (const document of documents) {
    await repo.addMember(
      {
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: document.collection,
        entryId: document.id,
        locale: null,
        action: "publish",
        createdBy: author,
      },
      ANY_EDITABLE_STATE
    );
  }
  return release.id;
}

/**
 * An enabled endpoint subscribed to `*`, stored as the endpoint service
 * stores one, with the recording gate told an endpoint now exists.
 */
async function subscribe(id: string, filter: FilterSpec | null = null) {
  const { nextlyWebhooks } = webhookTables(app().adapter.dialect);
  const db = app().adapter.getDrizzle() as unknown as {
    insert(table: unknown): { values(row: unknown): Promise<unknown> };
  };
  // Made a minute back: fan-out sends an endpoint only the events from after
  // it was made, and MySQL rounds a stored time to the second.
  const made = new Date(Date.now() - 60_000);
  await db.insert(nextlyWebhooks).values({
    id,
    name: id,
    url: `https://example.test/${id}`,
    enabled: true,
    eventTypes: ["*"],
    filter,
    headers: null,
    secretHash: [`whsec_${Buffer.from(id).toString("base64")}`],
    secretPrefix: "whsec_",
    fieldAllowlist: null,
    createdBy: null,
    createdAt: made,
    updatedAt: made,
  });
  await refreshEndpointPresence();
}

type Envelope = Record<string, unknown> & {
  type: string;
  data: Record<string, unknown>;
};

/** An outbox envelope, read from a driver that answers JSON as text or as an object. */
function envelopeOf(payload: unknown): Envelope {
  return (
    typeof payload === "string" ? JSON.parse(payload) : payload
  ) as Envelope;
}

/** Every event in the outbox, with its raw payload text for the content check. */
async function outbox(): Promise<{ envelope: Envelope; text: string }[]> {
  const rows = await app().adapter.select<{ payload: unknown }>(
    "nextly_events"
  );
  return rows.map(row => ({
    envelope: envelopeOf(row.payload),
    text:
      typeof row.payload === "string"
        ? row.payload
        : JSON.stringify(row.payload),
  }));
}

/** The release events in the outbox, oldest first. */
async function releaseEvents(): Promise<Envelope[]> {
  return (await outbox())
    .map(each => each.envelope)
    .filter(envelope => envelope.type.startsWith("release."))
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
}

/** Drains the outbox once, answering what each endpoint was sent, by URL. */
async function delivered(): Promise<Map<string, Envelope[]>> {
  const sent = new Map<string, Envelope[]>();
  const transport: DeliverTransport = (url, options) => {
    const body = JSON.parse(options.body) as Envelope;
    sent.set(String(url), [...(sent.get(String(url)) ?? []), body]);
    return Promise.resolve(new Response("ok", { status: 200 }));
  };
  const raw: unknown = app().adapter;
  await runWebhookDrain(
    raw as WebhookDrainDatabase,
    new WebhookEndpointRegistry(raw as WebhookEndpointReader),
    {
      transport,
      decryptSecret: ciphertext => ciphertext,
      // A whole-second clock, which MySQL stores unchanged.
      now: () => new Date(Math.floor(Date.now() / 1000) * 1000),
    }
  );
  return sent;
}

/** A scheduled run: the releases drain, through the installation's own jobs pass. */
async function runScheduledPass(): Promise<void> {
  await runJobsPass(app().adapter, container.get<JobRegistry>("jobRegistry"), {
    retentionMs: null,
  });
}

const asFounder = () => ({ userId: founder, overrideAccess: false }) as const;

const post = (id: string) => ({
  kind: "collection",
  slug: "posts",
  id,
  locale: null,
  action: "publish",
});

describe.each(getConfiguredTestDialects())(
  "a release's webhook events (%s)",
  dialect => {
    it("records scheduled, scheduled again with the earlier time, and cancelled, as the person who did each", async () => {
      await boot(dialect);
      await subscribe("all");
      const [a, b] = [await draft(), await draft()];
      const id = await releaseOf("Spring", [
        { collection: "posts", id: a },
        { collection: "posts", id: b },
      ]);
      const first = inDays(7);
      const second = inDays(8);

      await app().nextly.releases.schedule({
        id,
        at: first,
        timezone: "UTC",
        ...asFounder(),
      });
      await app().nextly.releases.schedule({
        id,
        at: second,
        timezone: "UTC",
        ...asFounder(),
      });
      await app().nextly.releases.cancel({ id, ...asFounder() });

      const events = await releaseEvents();
      expect(events.map(event => event.type)).toEqual([
        "release.scheduled",
        "release.scheduled",
        "release.cancelled",
      ]);
      const person = { kind: "person", id: founder };
      for (const event of events) {
        expect(event).toMatchObject({
          resource: { kind: "release", id },
          actor: { type: "user", id: founder },
        });
        expect(event.data).toMatchObject({
          id,
          name: "Spring",
          kind: "release",
          documents: [post(a), post(b)],
          actor: person,
        });
      }
      expect(events[0]!.data).toMatchObject({
        state: "scheduled",
        scheduledAt: first.toISOString(),
      });
      expect(events[0]!.data).not.toHaveProperty("previousScheduledAt");
      expect(events[1]!.data).toMatchObject({
        state: "scheduled",
        scheduledAt: second.toISOString(),
        previousScheduledAt: first.toISOString(),
      });
      expect(events[2]!.data).toMatchObject({ state: "cancelled" });

      // The drain sends each to the endpoint subscribed to `*`, once.
      const sent = await delivered();
      expect(
        (sent.get("https://example.test/all") ?? [])
          .filter(body => body.type.startsWith("release."))
          .map(body => body.id)
          .sort()
      ).toEqual(events.map(event => event.id).sort());
    });

    it("records release.published for a run at its time, naming the release, beside each document's entry.published", async () => {
      await boot(dialect);
      await subscribe("all");
      const [a, b] = [await draft(), await draft()];
      const id = await releaseOf("Autumn", [
        { collection: "posts", id: a },
        { collection: "posts", id: b },
      ]);
      await scheduleAsItStands(
        new ReleasesRepository(app().adapter),
        id,
        PAST,
        "UTC"
      );

      await runScheduledPass();

      expect(await app().nextly.releases.findByID({ id })).toMatchObject({
        state: "published",
      });
      const published = (await releaseEvents()).filter(
        event => event.type === "release.published"
      );
      expect(published).toHaveLength(1);
      expect(published[0]).toMatchObject({ actor: { type: "system" } });
      expect(published[0]!.data).toMatchObject({
        id,
        state: "published",
        scheduledAt: PAST.toISOString(),
        documents: [post(a), post(b)],
        actor: { kind: "release", id },
      });
      // Each document's own event is recorded as before, beside it.
      const entryPublished = (await outbox())
        .map(each => each.envelope)
        .filter(envelope => envelope.type === "entry.published");
      expect(
        entryPublished
          .map(envelope => (envelope.resource as { id?: string }).id)
          .sort()
      ).toEqual([a, b].sort());
      // And both kinds are fanned out to the endpoint. The jobs pass that ran
      // the release may have run its webhook drain before the release's
      // event was written, so one more drain fans out whatever is left.
      await delivered();
      const deliveries = await app().adapter.select<{ eventId: string }>(
        "nextly_webhook_deliveries",
        {
          columns: ["eventId"],
          where: { and: [{ column: "webhookId", op: "=", value: "all" }] },
        }
      );
      const delivering = new Set(deliveries.map(row => row.eventId));
      expect(
        published.filter(event => delivering.has(event.id as string))
      ).toHaveLength(1);
      expect(
        entryPublished.filter(event => delivering.has(event.id as string))
      ).toHaveLength(2);
    });

    it("records release.published for Publish now, naming the person who asked", async () => {
      await boot(dialect);
      await subscribe("all");
      const a = await draft();
      const id = await releaseOf("Now", [{ collection: "posts", id: a }]);
      await app().nextly.releases.schedule({
        id,
        at: inDays(7),
        timezone: "UTC",
        ...asFounder(),
      });

      const ran = await app().nextly.releases.publishNow({
        id,
        ...asFounder(),
      });

      expect(ran.state).toBe("published");
      const events = await releaseEvents();
      // Publish now is no new schedule: only the first schedule, and the publish.
      expect(events.map(event => event.type)).toEqual([
        "release.scheduled",
        "release.published",
      ]);
      expect(events[1]).toMatchObject({ actor: { type: "user", id: founder } });
      expect(events[1]!.data).toMatchObject({
        state: "published",
        actor: { kind: "person", id: founder },
      });
    });

    it("records release.stopped when the drain stops a release, with its own reason and its neighbour's", async () => {
      await boot(dialect);
      await subscribe("all");
      const shared = await draft();
      // Nobody can be acting as the document of this one: a problem of its own.
      const broken = await releaseOf(
        "Broken",
        [{ collection: "posts", id: shared }],
        null
      );
      // This one only shares that document.
      const neighbour = await releaseOf("Neighbour", [
        { collection: "posts", id: shared },
      ]);
      const repo = new ReleasesRepository(app().adapter);
      // The later instant wins the shared document, so the broken release's
      // own action is the one the run tries, and fails.
      await scheduleAsItStands(repo, neighbour, PAST, "UTC");
      await scheduleAsItStands(
        repo,
        broken,
        new Date(PAST.getTime() + DAY),
        "UTC"
      );

      await runScheduledPass();

      const stopped = (await releaseEvents()).filter(
        event => event.type === "release.stopped"
      );
      const reasonOf = (id: string) =>
        stopped.find(event => event.data.id === id)?.data.reason;
      expect(stopped).toHaveLength(2);
      expect(reasonOf(broken)).toEqual({
        code: "document-problem",
        message:
          "One of its documents has a problem that keeps it from going ahead.",
      });
      expect(reasonOf(neighbour)).toEqual({
        code: "shares-documents",
        message: "It shares documents with a release that can't go ahead.",
      });
      for (const event of stopped) {
        expect(event).toMatchObject({ actor: { type: "system" } });
        expect(event.data).toMatchObject({
          state: "blocked",
          actor: { kind: "system" },
        });
      }
    });

    it("records release.stopped when one of its documents is deleted before its time", async () => {
      await boot(dialect);
      const [kept, gone] = [await draft(), await draft()];
      const id = await releaseOf("Early", [
        { collection: "posts", id: kept },
        { collection: "posts", id: gone },
      ]);
      await scheduleAsItStands(
        new ReleasesRepository(app().adapter),
        id,
        inDays(7),
        "UTC"
      );
      await subscribe("all");

      await app().nextly.delete({ collection: "posts" as never, id: gone });

      expect(await app().nextly.releases.findByID({ id })).toMatchObject({
        state: "blocked",
      });
      const stopped = (await releaseEvents()).filter(
        event => event.type === "release.stopped"
      );
      expect(stopped).toHaveLength(1);
      expect(stopped[0]!.data).toMatchObject({
        id,
        state: "blocked",
        reason: { code: "document-problem" },
      });
    });

    it("records release.stopped for a due release a deletion stops, and for the release sharing its document", async () => {
      await boot(dialect);
      const [shared, gone] = [await draft(), await draft()];
      const failing = await releaseOf("Failing", [
        { collection: "posts", id: shared },
        { collection: "posts", id: gone },
      ]);
      const sharing = await releaseOf("Sharing", [
        { collection: "posts", id: shared },
      ]);
      // Both due, and no run yet: the deletion's early stop finds them so.
      const repo = new ReleasesRepository(app().adapter);
      await scheduleAsItStands(repo, failing, PAST, "UTC");
      await scheduleAsItStands(repo, sharing, PAST, "UTC");
      await subscribe("all");

      await app().nextly.delete({ collection: "posts" as never, id: gone });

      const stopped = (await releaseEvents()).filter(
        event => event.type === "release.stopped"
      );
      const codeOf = (id: string) =>
        (
          stopped.find(event => event.data.id === id)?.data.reason as
            | { code?: string }
            | undefined
        )?.code;
      expect(stopped).toHaveLength(2);
      expect(codeOf(failing)).toBe("document-problem");
      expect(codeOf(sharing)).toBe("shares-documents");
    });

    it("keeps no event of a publish whose transaction rolls back after writing it", async () => {
      await boot(dialect);
      await subscribe("all");
      const a = await draft();
      const id = await releaseOf("Rolled back", [
        { collection: "posts", id: a },
      ]);
      await scheduleAsItStands(
        new ReleasesRepository(app().adapter),
        id,
        PAST,
        "UTC"
      );
      // The publish's transaction fails just after its webhook event is
      // written, as a later statement of the same transaction failing would.
      let written = false;
      const base = app().adapter as unknown as ReleasesDbApi;
      const failingAfterEvent = (tx: ReleasesTxApi): ReleasesTxApi =>
        new Proxy(tx, {
          get(target, prop) {
            if (prop === "insert") {
              return async (table: string, ...rest: unknown[]) => {
                const result: unknown = await (
                  target.insert as (...a: unknown[]) => Promise<unknown>
                )(table, ...rest);
                if (table === "nextly_events") {
                  written = true;
                  throw new Error("the publish failed after its event");
                }
                return result;
              };
            }
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      const db = new Proxy(base, {
        get(target, prop) {
          if (prop === "transaction") {
            return (work: (tx: ReleasesTxApi) => Promise<unknown>) =>
              target.transaction(tx => work(failingAfterEvent(tx)));
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      await expect(
        publishAsItStands(new ReleasesRepository(db), id, new Date())
      ).rejects.toThrow("the publish failed after its event");

      // The event was written inside the transaction, and went with it.
      expect(written).toBe(true);
      expect(await app().nextly.releases.findByID({ id })).toMatchObject({
        state: "scheduled",
      });
      expect(
        (await releaseEvents()).filter(
          event => event.type === "release.published"
        )
      ).toEqual([]);
    });

    it("sends a release's event to an endpoint limited to collections only when one of its documents is in one", async () => {
      await boot(dialect);
      await subscribe("posts-only", { version: 1, collections: ["posts"] });
      await subscribe("pages-only", { version: 1, collections: ["pages"] });
      const a = await draft("posts");
      const id = await releaseOf("Posts only", [
        { collection: "posts", id: a },
      ]);

      await app().nextly.releases.schedule({
        id,
        at: inDays(7),
        timezone: "UTC",
        ...asFounder(),
      });

      const sent = await delivered();
      const releaseTypes = (url: string) =>
        (sent.get(url) ?? [])
          .filter(body => body.type.startsWith("release."))
          .map(body => body.type);
      expect(releaseTypes("https://example.test/posts-only")).toEqual([
        "release.scheduled",
      ]);
      expect(releaseTypes("https://example.test/pages-only")).toEqual([]);
    });

    it("records release.published for Publish now on a release already due, naming the person who asked", async () => {
      await boot(dialect);
      await subscribe("all");
      const a = await draft();
      const id = await releaseOf("Due", [{ collection: "posts", id: a }]);
      // Due, by the system's schedule, and not run yet: Publish now records
      // the request without moving the release, and the run publishes it.
      await scheduleAsItStands(
        new ReleasesRepository(app().adapter),
        id,
        PAST,
        "UTC"
      );

      const ran = await app().nextly.releases.publishNow({
        id,
        ...asFounder(),
      });

      expect(ran.state).toBe("published");
      const events = await releaseEvents();
      expect(events.map(event => event.type)).toEqual([
        "release.scheduled",
        "release.published",
      ]);
      expect(events[0]!.data).toMatchObject({ actor: { kind: "system" } });
      expect(events[1]).toMatchObject({ actor: { type: "user", id: founder } });
      expect(events[1]!.data).toMatchObject({
        actor: { kind: "person", id: founder },
      });
    });

    // SQLite runs one writer at a time: a Publish now cannot commit while the
    // settle's transaction is open, so there is nothing to interleave there.
    it.skipIf(dialect === "sqlite")(
      "names who asked for Publish now on a later release of a component, when it commits while the settle is under way",
      async () => {
        await boot(dialect);
        await subscribe("all");
        const shared = await draft();
        const ids = [
          await releaseOf("First", [{ collection: "posts", id: shared }]),
          await releaseOf("Second", [{ collection: "posts", id: shared }]),
        ];
        const repo = new ReleasesRepository(app().adapter);
        for (const id of ids) await scheduleAsItStands(repo, id, PAST, "UTC");
        // The settle moves a component in id order; the Publish now is on the
        // release it reaches second.
        const [first, later] = [...ids].sort();
        const due = await repo.findReleases({ ids });
        const revisionOf = (id: string): number => {
          const row = due.find(each => each.id === id);
          if (row === undefined) throw new Error(`no release ${id}`);
          return row.revision;
        };

        // The Publish now commits from another connection once the settle's
        // transaction has read the first release, which fixes the snapshot of a
        // MySQL one at REPEATABLE READ, and before it locks the later one.
        // Publish now on a due release moves nothing (`recordPublishNow`), so
        // the settle's revision fence passes.
        // Bound to this context, outside the settle: called from inside it,
        // the adapter would join it to the settle's own transaction.
        const askNow = AsyncResource.bind(() =>
          repo.recordPublishNow(
            later,
            { kind: "person", userId: founder },
            revisionOf(later)
          )
        );
        let askedNow: boolean | undefined;
        const base = app().adapter as unknown as ReleasesDbApi;
        const askNowBeforeLocking = (tx: ReleasesTxApi): ReleasesTxApi =>
          new Proxy(tx, {
            get(target, prop) {
              if (prop === "lockRow") {
                return async (table: string, id: string) => {
                  if (id === later && askedNow === undefined) {
                    askedNow = await askNow();
                  }
                  return target.lockRow(table, id);
                };
              }
              const value: unknown = Reflect.get(target, prop, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        const db = new Proxy(base, {
          get(target, prop) {
            if (prop === "transaction") {
              return (work: (tx: ReleasesTxApi) => Promise<unknown>) =>
                app().adapter.transaction(
                  tx =>
                    work(askNowBeforeLocking(tx as unknown as ReleasesTxApi)),
                  keptSnapshot(dialect)
                );
            }
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });

        const settled = await new ReleasesRepository(db).markReleasesPublished(
          ids.map(id => ({
            id,
            revision: revisionOf(id),
            scheduledAt: PAST,
          })),
          new Date()
        );

        // Positive control: the Publish now landed inside the settle's window.
        expect(askedNow).toBe(true);
        expect([...settled].sort()).toEqual([first, later]);
        const published = (await releaseEvents()).filter(
          event => event.type === "release.published"
        );
        const actorOf = (id: string) =>
          published.find(event => event.data.id === id)?.data.actor;
        expect(published).toHaveLength(2);
        expect(actorOf(first)).toEqual({ kind: "release", id: first });
        expect(actorOf(later)).toEqual({ kind: "person", id: founder });
      }
    );

    it("leaves out the documents of a collection that opted out of webhooks, and still sends the event", async () => {
      await boot(dialect);
      await subscribe("all");
      await subscribe("memos-only", { version: 1, collections: ["memos"] });
      const a = await draft("posts");
      const memo = await draft("memos");
      const id = await releaseOf("With a memo", [
        { collection: "posts", id: a },
        { collection: "memos", id: memo },
      ]);

      await app().nextly.releases.schedule({
        id,
        at: inDays(7),
        timezone: "UTC",
        ...asFounder(),
      });

      const events = await releaseEvents();
      expect(events.map(event => event.type)).toEqual(["release.scheduled"]);
      expect(events[0]!.data.documents).toEqual([post(a)]);
      const sent = await delivered();
      const releaseTypes = (url: string) =>
        (sent.get(url) ?? [])
          .filter(body => body.type.startsWith("release."))
          .map(body => body.type);
      expect(releaseTypes("https://example.test/all")).toEqual([
        "release.scheduled",
      ]);
      // Its only other document is the memo, which it does not name.
      expect(releaseTypes("https://example.test/memos-only")).toEqual([]);
    });

    it("never carries a document's content in a release's event", async () => {
      await boot(dialect);
      await subscribe("all");
      const [a, b] = [await draft("posts"), await draft("pages")];
      const id = await releaseOf("Content", [
        { collection: "posts", id: a },
        { collection: "pages", id: b },
      ]);
      await app().nextly.releases.schedule({
        id,
        at: inDays(7),
        timezone: "UTC",
        ...asFounder(),
      });
      await app().nextly.releases.publishNow({ id, ...asFounder() });

      const events = (await outbox()).filter(each =>
        each.envelope.type.startsWith("release.")
      );
      // Positive control: the events exist, and the marker is in the
      // documents' own events, so it is there to be found.
      expect(events.map(each => each.envelope.type)).toEqual(
        expect.arrayContaining(["release.scheduled", "release.published"])
      );
      expect(
        (await outbox()).some(
          each =>
            each.envelope.type.startsWith("entry.") &&
            each.text.includes(MARKER)
        )
      ).toBe(true);
      for (const each of events) expect(each.text).not.toContain(MARKER);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a release stopped for a withdrawn approval (%s)",
  dialect => {
    it("says not-approved for the release whose own document lost its approval, and shares-documents for the one beside it", async () => {
      // Pages on a review workflow, booted as the approval suites boot them,
      // with tables of this suite's own.
      current = await bootApprovals(dialect, { tablePrefix: "rwe_" });
      const t = current;
      const withdrawn = await doc(t, "pages");
      const shared = await doc(t, "pages");
      await approve(t, "pages", withdrawn);
      await approve(t, "pages", shared);
      const held = await arrange(
        t,
        [publishPage(withdrawn), publishPage(shared)],
        PAST
      );
      // Its own documents are approved; it shares one with the release above.
      const beside = await arrange(t, [publishPage(shared)], PAST);
      await subscribe("all");
      // The approval taken away as nothing that signals would, so the run is
      // what finds it.
      const part = partOf("pages", withdrawn, null);
      const state = await stateOf(t, part);
      if (!state) throw new Error("no review state to withdraw");
      expect(
        await updateReviewState(
          stateDb(t),
          part,
          state.revision,
          {
            stage: "writing",
            approval: null,
          },
          "editorial"
        )
      ).toBe(true);

      await runScheduledPass();

      const stopped = (await releaseEvents()).filter(
        event => event.type === "release.stopped"
      );
      const codeOf = (id: string) =>
        (
          stopped.find(event => event.data.id === id)?.data.reason as
            | { code?: string }
            | undefined
        )?.code;
      expect(stopped).toHaveLength(2);
      expect(codeOf(held.releaseId)).toBe("not-approved");
      expect(codeOf(beside.releaseId)).toBe("shares-documents");
    });
  }
);

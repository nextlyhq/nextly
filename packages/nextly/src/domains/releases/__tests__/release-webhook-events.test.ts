/**
 * Each release change an outside tool acts on records its webhook event beside
 * its history, through the one recording call every release transition makes
 * (`recordReleaseEvent`): scheduled (and rescheduled), published, stopped and
 * cancelled, each with the payload a receiver reads. Every other change
 * records none, and nothing is read or recorded while no endpoint exists and
 * the audit trail is off.
 *
 * Run over a transaction that answers the release's rows and keeps what is
 * inserted, so each payload is read exactly as the outbox would store it. The
 * same transitions on a real database, on every dialect, are
 * `release-webhook-events.integration.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import type {
  VersionsSelectOptions,
  VersionsWhere,
} from "../../versions/db-api";
import {
  setWebhookRecording,
  resetWebhookRecordingPolicy,
} from "../../webhooks/recording-policy";
import {
  refreshEndpointPresence,
  resetWebhookActivation,
  setEndpointPresenceRefresher,
  setWebhookAuditEnabled,
} from "../../webhooks/recording-activation";
import {
  recordReleaseEvent,
  SYSTEM_RELEASE_EVENT_ACTOR,
  type ReleaseEventInput,
} from "../release-events";
import { RELEASE_MEMBERS_TABLE, RELEASES_TABLE } from "../release-tables";

const RELEASE_ID = "rel-1";
const KEY = { kind: "apiKey", keyId: "key-1" } as const;

/** The release as its transaction reads it after the change. */
const release = {
  title: "Spring launch",
  kind: "release",
  state: "scheduled",
  scheduledAt: new Date("2030-03-01T09:00:00.000Z"),
};

/** Its documents: an entry going live, a Single coming down. */
const members = [
  {
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId: "post-1",
    locale: null,
    action: "publish",
  },
  {
    scopeKind: "single",
    scopeSlug: "homepage",
    entryId: "home-1",
    locale: null,
    action: "unpublish",
  },
];

interface Inserted {
  table: string;
  data: Record<string, unknown>;
}

/**
 * Whether a row meets every condition of `where`: the operators a history
 * read uses (`=`, `IN`, `IS NULL`), joined by `and`. Anything else fails the
 * test rather than matching by accident.
 */
function matchesWhere(
  row: Record<string, unknown>,
  where: VersionsWhere | undefined
): boolean {
  if (where?.or !== undefined) {
    throw new Error("the fake database reads no `or`");
  }
  return (where?.and ?? []).every(condition => {
    if (!("column" in condition)) {
      throw new Error("the fake database reads no nested condition");
    }
    const value = row[condition.column];
    if (condition.op === "=") return value === condition.value;
    if (condition.op === "IN") {
      const listed: unknown = condition.value;
      return Array.isArray(listed) && listed.some(each => each === value);
    }
    if (condition.op === "IS NULL") {
      return value === null || value === undefined;
    }
    throw new Error(`the fake database has no operator ${condition.op}`);
  });
}

/** What every history row of the fixture release carries unless a case says. */
const HISTORY_ROW = {
  subjectKind: "release",
  subjectSlug: null,
  subjectId: RELEASE_ID,
};

/**
 * A release transaction over fixed rows: the release, its documents, its
 * history of schedules (`history`), and an API key's name. Keeps each insert
 * and each table read.
 */
function txOver(
  rows: {
    /** The release's row; `null` for a release that is not there. */
    release?: Record<string, unknown> | null;
    history?: Record<string, unknown>[];
  } = {}
) {
  const inserted: Inserted[] = [];
  const read: string[] = [];
  // The tables read with a locking read, which sees rows as last committed.
  const locked: string[] = [];
  const tx = {
    select: <T>(
      table: string,
      options?: VersionsSelectOptions
    ): Promise<T[]> => {
      read.push(table);
      if (options?.forUpdate === true) locked.push(table);
      const answer: Record<string, unknown>[] =
        table === RELEASES_TABLE
          ? rows.release === null
            ? []
            : [rows.release ?? release]
          : table === RELEASE_MEMBERS_TABLE
            ? members
            : table === CONTENT_EVENTS_TABLE
              ? // Filtered as the database would, so a read of the history
                // answers only the rows its conditions name.
                (rows.history ?? [])
                  .map(event => ({ ...HISTORY_ROW, ...event }))
                  .filter(event => matchesWhere(event, options?.where))
              : table === "api_keys"
                ? [{ name: "Deploy key" }]
                : [];
      return Promise.resolve(answer as T[]);
    },
    insert: <T>(table: string, data: Record<string, unknown>): Promise<T> => {
      inserted.push({ table, data });
      return Promise.resolve({} as T);
    },
    delete: () => Promise.resolve(0),
    updateCount: () => Promise.resolve(0),
  };
  return { tx, inserted, read, locked };
}

/** The webhook events the transaction recorded, as stored envelopes. */
function webhookEvents(inserted: Inserted[]): Record<string, unknown>[] {
  return inserted
    .filter(row => row.table === "nextly_events")
    .map(
      row => JSON.parse(String(row.data.payload)) as Record<string, unknown>
    );
}

async function record(
  event: ReleaseEventInput,
  rows: Parameters<typeof txOver>[0] = {}
) {
  const over = txOver(rows);
  await recordReleaseEvent(over.tx, RELEASE_ID, event);
  return { ...over, events: webhookEvents(over.inserted) };
}

/** The documents every event of the fixture release names: ids and actions only. */
const DOCUMENTS = [
  {
    kind: "collection",
    slug: "posts",
    id: "post-1",
    locale: null,
    action: "publish",
  },
  {
    kind: "single",
    slug: "homepage",
    id: "home-1",
    locale: null,
    action: "unpublish",
  },
];

beforeEach(() => {
  resetWebhookActivation();
  // Recorded as on an install with the audit trail on: the gate opens.
  setWebhookAuditEnabled(true);
});

afterEach(() => {
  resetWebhookActivation();
  resetWebhookRecordingPolicy();
});

describe("a release's webhook events", () => {
  it("records release.scheduled with the release, its documents and who scheduled it", async () => {
    const { events, inserted } = await record({
      kind: "scheduled",
      actor: KEY,
      payload: { at: "2030-03-01T09:00:00.000Z", timezone: "UTC" },
    });

    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({
      type: "release.scheduled",
      specversion: "1",
      resource: { kind: "release", id: RELEASE_ID },
      actor: { type: "apiKey", id: "key-1" },
    });
    expect(event!.data).toEqual({
      id: RELEASE_ID,
      name: "Spring launch",
      kind: "release",
      state: "scheduled",
      scheduledAt: "2030-03-01T09:00:00.000Z",
      occurredAt: event!.timestamp,
      documents: DOCUMENTS,
      actor: { kind: "apiKey", id: "key-1" },
    });
    // On the outbox row too: the release's kind and id, for the delivery log.
    const row = inserted.find(each => each.table === "nextly_events")!;
    expect(row.data).toMatchObject({
      type: "release.scheduled",
      resource_kind: "release",
      resource_collection: null,
      resource_id: RELEASE_ID,
    });
  });

  it("records a reschedule as release.scheduled again, with the earlier time", async () => {
    const { events } = await record({
      kind: "rescheduled",
      actor: KEY,
      payload: {
        from: "2030-02-01T09:00:00.000Z",
        at: "2030-03-01T09:00:00.000Z",
        timezone: "UTC",
      },
    });

    expect(events.map(event => event.type)).toEqual(["release.scheduled"]);
    expect(events[0]!.data).toMatchObject({
      scheduledAt: "2030-03-01T09:00:00.000Z",
      previousScheduledAt: "2030-02-01T09:00:00.000Z",
    });
  });

  it("names the release as who published it, for a run at its time", async () => {
    const { events } = await record(
      { kind: "published", actor: SYSTEM_RELEASE_EVENT_ACTOR },
      {
        release: { ...release, state: "published" },
        history: [
          {
            id: "0001",
            kind: "release-scheduled",
            actorKind: "person",
            actorId: "user-1",
          },
          // Another release's Publish now, later: not this release's.
          {
            id: "0009",
            subjectId: "rel-other",
            kind: "release-publish-now",
            actorKind: "person",
            actorId: "user-2",
          },
        ],
      }
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "release.published",
      actor: { type: "system" },
    });
    expect(events[0]!.data).toMatchObject({
      state: "published",
      actor: { kind: "release", id: RELEASE_ID },
      documents: DOCUMENTS,
    });
  });

  it("names who asked for Publish now as who published it", async () => {
    const { events } = await record(
      { kind: "published", actor: SYSTEM_RELEASE_EVENT_ACTOR },
      {
        release: { ...release, state: "published" },
        // Scheduled by one person, then run now by a key: the latest schedule
        // decides, and a later change that is not a schedule (a rename) does
        // not.
        history: [
          {
            id: "0003",
            kind: "release-renamed",
            actorKind: "person",
            actorId: "user-3",
          },
          {
            id: "0002",
            kind: "release-publish-now",
            actorKind: "apiKey",
            actorId: "key-9",
          },
          {
            id: "0001",
            kind: "release-scheduled",
            actorKind: "person",
            actorId: "user-1",
          },
        ],
      }
    );

    expect(events[0]).toMatchObject({
      type: "release.published",
      actor: { type: "apiKey", id: "key-9" },
    });
    expect(events[0]!.data).toMatchObject({
      actor: { kind: "apiKey", id: "key-9" },
    });
  });

  it("reads who asked for Publish now with a locking read, as last committed", async () => {
    const { locked } = await record(
      { kind: "published", actor: SYSTEM_RELEASE_EVENT_ACTOR },
      { release: { ...release, state: "published" } }
    );

    // A plain read on MySQL answers from the snapshot the settle's first read
    // took, which misses a Publish now committed since.
    expect(locked).toEqual([CONTENT_EVENTS_TABLE]);
  });

  it("names the release when it was rescheduled after a Publish now", async () => {
    const { events } = await record(
      { kind: "published", actor: SYSTEM_RELEASE_EVENT_ACTOR },
      {
        release: { ...release, state: "published" },
        history: [
          {
            id: "0001",
            kind: "release-publish-now",
            actorKind: "person",
            actorId: "user-1",
          },
          {
            id: "0002",
            kind: "release-rescheduled",
            actorKind: "person",
            actorId: "user-1",
          },
        ],
      }
    );

    expect(events[0]!.data).toMatchObject({
      actor: { kind: "release", id: RELEASE_ID },
    });
  });

  it.each([
    ["not-approved", "One of its documents is no longer approved."],
    [
      "document-problem",
      "One of its documents has a problem that keeps it from going ahead.",
    ],
    [
      "shares-documents",
      "It shares documents with a release that can't go ahead.",
    ],
  ] as const)(
    "records release.stopped with its reason in plain words (%s)",
    async (code, message) => {
      const { events } = await record(
        {
          kind: "stopped",
          actor: SYSTEM_RELEASE_EVENT_ACTOR,
          payload: { scheduledAt: "2030-03-01T09:00:00.000Z" },
          stopReason: code,
        },
        { release: { ...release, state: "blocked" } }
      );

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "release.stopped",
        actor: { type: "system" },
      });
      expect(events[0]!.data).toMatchObject({
        state: "blocked",
        actor: { kind: "system" },
        reason: { code, message },
        documents: DOCUMENTS,
      });
    }
  );

  it("records release.cancelled with who cancelled it", async () => {
    const { events } = await record(
      { kind: "cancelled", actor: KEY },
      { release: { ...release, state: "cancelled" } }
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "release.cancelled",
      actor: { type: "apiKey", id: "key-1" },
    });
    expect(events[0]!.data).toMatchObject({
      state: "cancelled",
      actor: { kind: "apiKey", id: "key-1" },
    });
    // Neither a stop's reason nor a reschedule's earlier time.
    expect(events[0]!.data).not.toHaveProperty("reason");
    expect(events[0]!.data).not.toHaveProperty("previousScheduledAt");
  });

  it("leaves out a document whose Single opted out of webhooks, and still records the event", async () => {
    setWebhookRecording("single", "homepage", false);

    const { events } = await record({
      kind: "cancelled",
      actor: KEY,
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({
      documents: [DOCUMENTS[0]],
    });
  });

  it("records a stop whose caller gave no reason as a problem with one of its documents", async () => {
    const { events } = await record(
      {
        kind: "stopped",
        actor: SYSTEM_RELEASE_EVENT_ACTOR,
        payload: { scheduledAt: "2030-03-01T09:00:00.000Z" },
      },
      { release: { ...release, state: "blocked" } }
    );

    expect(events[0]!.data).toMatchObject({
      reason: {
        code: "document-problem",
        message:
          "One of its documents has a problem that keeps it from going ahead.",
      },
    });
  });

  it("records no webhook event for a release that is not there, and still records its history", async () => {
    const { events, inserted } = await record(
      { kind: "cancelled", actor: KEY },
      { release: null }
    );

    expect(events).toEqual([]);
    // Positive control: the history event was recorded, so the webhook event
    // was the one left out.
    expect(inserted.map(row => row.table)).toContain(CONTENT_EVENTS_TABLE);
  });

  it("says single for a document scheduled on its own", async () => {
    const { events } = await record(
      {
        kind: "scheduled",
        actor: KEY,
        payload: { at: "2030-03-01T09:00:00.000Z", timezone: "UTC" },
      },
      { release: { ...release, kind: "single" } }
    );

    expect(events[0]!.data).toMatchObject({ kind: "single" });
  });

  it.each([
    ["created", {}],
    ["publishNow", {}],
    ["started", { payload: { revision: 1 } }],
    ["renamed", { payload: { from: "A", to: "B" } }],
    ["descriptionChanged", {}],
  ] as const)("records no webhook event for %s", async (kind, extra) => {
    const { events, inserted } = await record({
      kind,
      actor: KEY,
      ...extra,
    });

    expect(events).toEqual([]);
    // Positive control: the history event itself was recorded.
    expect(inserted.map(row => row.table)).toContain(CONTENT_EVENTS_TABLE);
  });

  it("records and reads nothing for the webhook while no endpoint exists and the audit trail is off", async () => {
    setWebhookAuditEnabled(false);
    setEndpointPresenceRefresher(() => Promise.resolve(false));
    await refreshEndpointPresence();

    const { events, read } = await record({
      kind: "cancelled",
      actor: KEY,
    });

    expect(events).toEqual([]);
    expect(read).not.toContain(RELEASES_TABLE);
    expect(read).not.toContain(RELEASE_MEMBERS_TABLE);
  });
});

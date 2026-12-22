/**
 * Alerts, Done, replacing and grouping, against a real database on every
 * dialect.
 *
 * What only a database can show: that an alert is fixed for everyone who
 * received it, in one write; that an open alert is refused Done by the write
 * itself; that a changed repeat replaces the stored row while an identical one
 * changes nothing; that a group collapses in the page, its total and every
 * count alike (the `NOT EXISTS` each dialect runs); that an alert reaches
 * everyone holding its audience's permission through the real roles, and stops
 * reaching someone whose role is taken away.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { ServiceContainer } from "../../../services";
import { RELEASE_STOPPED_NOTICE } from "../../releases/release-stopped-notice";
import { makeSuperAdmin } from "../../../cli/__tests__/helpers/local-people";
import { SCHEMA_CHANGED_NOTICE } from "../../schema/journal/schema-change-notice";
import { WORKFLOW_ASSIGNED_NOTICE } from "../../workflows/workflow-notices";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
} from "../notice-kinds";
import {
  deleteExpiredNotices,
  NoticesService,
  type NoticesDb,
  type NoticesWriter,
} from "../notices-service";

import { SENDING_MAILER, sendEmailFrom } from "./fixtures/sending-site";

let current: TestNextly | undefined;

afterEach(async () => {
  // A test that held the clock still gives it back, even when it failed.
  vi.useRealTimers();
  await current?.destroy();
  current = undefined;
  clearNoticeKindsForTests();
});

/** Subjects whose problem the kinds' `resolve` reports as over. */
let fixedNow = new Set<string>();

/** Run once while the next check is asking, before it answers. */
let duringCheck: (() => Promise<void>) | undefined;

/** A critical alert, fixed by its area or found fixed when it is read. */
const broken = defineNoticeKind({
  key: "test.broken",
  intent: "operational",
  critical: true,
  label: "Broken",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} is broken` }),
  resolve: async ids => {
    const during = duringCheck;
    duringCheck = undefined;
    await during?.();
    return new Set(ids.filter(id => fixedNow.has(id)));
  },
});

/** An alert that is not critical, grouped by the address it failed at. */
const failed = defineNoticeKind({
  key: "test.failed",
  intent: "operational",
  label: "Delivery failed",
  subjectType: "delivery",
  data: z.object({ address: z.string() }),
  render: (data, { grouped = 1 }) => ({
    title:
      grouped === 1
        ? `A delivery to ${data.address} failed`
        : `${grouped} deliveries to ${data.address} failed`,
  }),
  group: data => data.address,
});

/** An alert whose check cannot answer now: its store is unreachable. */
const unreachable = defineNoticeKind({
  key: "test.unreachable",
  intent: "operational",
  label: "Unreachable",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} is unreachable` }),
  resolve: async () => {
    throw new Error("store unavailable");
  },
});

/** What a person did that involves the reader. */
const assigned = defineNoticeKind({
  key: "test.assigned",
  intent: "activity",
  label: "Assigned to you",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} was assigned to you` }),
});

/** An alert for everyone who may read posts. */
const postsDown = defineNoticeKind({
  key: "test.posts-down",
  intent: "operational",
  label: "Posts are down",
  subjectType: "site",
  data: z.object({ waiting: z.number() }),
  render: data => ({ title: `${data.waiting} posts are waiting` }),
  audience: { action: "read", resource: "posts" },
});

/** An alert for those who may read posts, found fixed when it is read. */
const postsStuck = defineNoticeKind({
  key: "test.posts-stuck",
  intent: "operational",
  label: "Posts are stuck",
  subjectType: "site",
  data: z.object({ waiting: z.number() }),
  render: data => ({ title: `${data.waiting} posts are stuck` }),
  audience: { action: "read", resource: "posts" },
  resolve: async ids => new Set(ids.filter(id => fixedNow.has(id))),
});

/** An alert whose count moving is the same problem, rewritten in place. */
const late = defineNoticeKind({
  key: "test.late",
  intent: "operational",
  label: "Late",
  subjectType: "work",
  data: z.object({ level: z.string(), missed: z.number() }),
  render: data => ({ title: `${data.missed} missed` }),
  quietRepeat: (standing, next) => standing.level === next.level,
});

/** What a person did, grouped by its title, which no reader may see. */
const secret = defineNoticeKind({
  key: "test.secret",
  intent: "activity",
  label: "Secret",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: data.title }),
  group: data => data.title,
  readable: async () => new Map(),
});

beforeEach(() => {
  fixedNow = new Set();
  duringCheck = undefined;
  registerNoticeKind(broken);
  registerNoticeKind(failed);
  registerNoticeKind(assigned);
  registerNoticeKind(postsDown);
  registerNoticeKind(unreachable);
  registerNoticeKind(postsStuck);
  registerNoticeKind(secret);
  registerNoticeKind(late);
});

/** A notice's row as stored, read past every filter. */
async function stored(id: string): Promise<{
  resolvedAt: unknown;
  readAt: unknown;
  data: unknown;
}> {
  const [row] = await current!.adapter.select<{
    resolvedAt: unknown;
    readAt: unknown;
    data: unknown;
  }>(NOTICES_TABLE, {
    columns: ["resolvedAt", "readAt", "data"],
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  expect(row, `notice ${id} must stand`).toBeDefined();
  return row!;
}

/** The service over the adapter, with `before` run ahead of each write. */
function writingAfter(
  before: (data: Record<string, unknown>) => Promise<void>
): NoticesService {
  const base = current!.adapter as unknown as NoticesDb;
  const db = new Proxy(base, {
    get(target, prop) {
      if (prop === "updateCount") {
        return async (
          table: string,
          data: Record<string, unknown>,
          where: Parameters<NoticesDb["updateCount"]>[2]
        ) => {
          await before(data);
          return target.updateCount(table, data, where);
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new NoticesService({ db });
}

const POSTS = defineCollection({
  slug: "posts",
  fields: [text({ name: "title" })],
});

/**
 * The instance and its people; the first account made is its super admin.
 * With `sendsEmail`, a default mail provider is set up, so the site sends
 * email; without it, none is.
 */
async function boot(
  dialect: TestDialect,
  names: readonly string[] = ["alice", "bob", "carol"],
  { sendsEmail = false }: { sendsEmail?: boolean } = {}
): Promise<{ notices: NoticesService; people: Record<string, string> }> {
  current = await createTestNextly({
    dialect,
    collections: [POSTS],
    ...(sendsEmail ? { plugins: [SENDING_MAILER] } : {}),
  });
  if (sendsEmail) await sendEmailFrom(current);
  const nextly = current.nextly as unknown as {
    users: {
      create: (a: { data: Record<string, unknown> }) => Promise<{
        item: { id: string };
      }>;
    };
  };
  const people: Record<string, string> = {};
  for (const name of names) {
    const made = await nextly.users.create({
      data: {
        email: `${name}@example.com`,
        password: "Password123!",
        name,
        isActive: true,
      },
    });
    people[name] = made.item.id;
  }
  return {
    notices: current.getService("noticesService") as NoticesService,
    people,
  };
}

/** A role that may read posts, made once and given to `userId`. */
async function mayReadPosts(userId: string): Promise<string> {
  const nextly = current!.nextly as unknown as {
    permissions: {
      find: (a: { limit: number }) => Promise<{
        items: { id: string; slug: string }[];
      }>;
    };
    roles: {
      create: (a: { data: Record<string, unknown> }) => Promise<{
        item: { id: string };
      }>;
    };
  };
  const permissions = await nextly.permissions.find({ limit: 300 });
  const read = permissions.items.find(p => p.slug === "read-posts");
  expect(read, "`read-posts` must be seeded").toBeDefined();
  const role = await nextly.roles.create({
    data: { name: "Reader", slug: "reader", permissionIds: [read!.id] },
  });
  await giveRole(userId, role.item.id);
  return role.item.id;
}

async function giveRole(userId: string, roleId: string): Promise<void> {
  const given = await new ServiceContainer(
    current!.adapter
  ).userRoles.assignRoleToUser(userId, roleId);
  expect(given.success).toBe(true);
}

async function takeRole(userId: string, roleId: string): Promise<void> {
  await new ServiceContainer(current!.adapter).userRoles.unassignRoleFromUser(
    userId,
    roleId
  );
}

describe.each(getConfiguredTestDialects())("Inbox alerts (%s)", dialect => {
  it("lists each kind in the tab its intent names", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Spring" },
    });
    const alerts = await notices.find({ userId: alice, tab: "alerts" });
    const forYou = await notices.find({ userId: alice, tab: "for-you" });
    expect(
      alerts.rows.map(row => [row.kind, row.intent, row.critical])
    ).toEqual([["test.broken", "operational", true]]);
    expect(forYou.rows.map(row => [row.kind, row.intent])).toEqual([
      ["test.assigned", "activity"],
    ]);
  });

  it("keeps an alert open when it is read, and fixes it for everyone who received it", async () => {
    const { notices, people } = await boot(dialect);
    const [alice, bob] = [people.alice!, people.bob!];
    for (const userId of [alice, bob]) {
      await notices.record({
        kind: broken,
        userId,
        subjectId: "s1",
        occurrence: "1",
        data: { title: "Email" },
      });
    }
    await notices.markRead({ userId: alice, all: true, tab: "alerts" });
    // Read, but still open: still listed, still counted as open, still
    // marking the Inbox, though no longer unread.
    expect(await notices.counts(alice)).toEqual({
      total: 0,
      forYou: 0,
      alerts: 1,
      critical: 1,
    });
    expect(
      (await notices.find({ userId: alice, tab: "alerts", open: true })).total
    ).toBe(1);

    expect(await notices.resolve({ kind: broken, subjectId: "s1" })).toBe(2);
    for (const userId of [alice, bob]) {
      const [row] = (await notices.find({ userId, tab: "alerts" })).rows;
      expect(row?.resolvedAt).toBeInstanceOf(Date);
      expect(
        (await notices.find({ userId, tab: "alerts", open: true })).total
      ).toBe(0);
      expect((await notices.counts(userId)).critical).toBe(0);
    }
    // Fixed once: a second resolve changes nothing.
    expect(await notices.resolve({ kind: broken, subjectId: "s1" })).toBe(0);
  });

  it("fixes an alert when its kind finds the problem over, as soon as anyone reads", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    expect((await notices.counts(alice)).critical).toBe(1);
    // Fixed by a path that never told the Inbox.
    fixedNow.add("s1");
    expect(await notices.counts(alice)).toMatchObject({
      alerts: 0,
      critical: 0,
    });
  });

  it("fixes an alert as its person reads, though they turned every kind off in the app", async () => {
    // Alice is not the super admin made first: a kind that is critical and
    // never emailed (the site's email not sending) stays in the app for
    // whoever receives it, so she must receive none for every kind to be off.
    // The site sends email: where it cannot, every critical kind stays in
    // the app, and she could not turn them off.
    const { notices, people } = await boot(dialect, ["admin", "alice"], {
      sendsEmail: true,
    });
    const alice = people.alice!;
    const alert = await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    // Every kind she receives out of her Inbox that she may take out of it;
    // one that can be emailed keeps its email on, as a critical one must. A
    // critical kind that is never emailed has its in-app switch locked: it
    // always reaches her there, so it stays.
    const kept: string[] = [];
    for (const row of await notices.settingsOf(alice)) {
      if (row.locked.inApp && row.emailTiming === null) {
        kept.push(row.kind);
        continue;
      }
      await notices.updateSetting(
        alice,
        row.kind,
        row.emailTiming === null
          ? { inApp: false }
          : { inApp: false, email: true }
      );
    }
    expect((await notices.kinds(alice)).map(kind => kind.key).sort()).toEqual(
      kept.sort()
    );
    fixedNow.add("s1");
    // Nothing to show her, and her read still closes it, so retention can
    // remove it in time.
    expect((await notices.counts(alice)).total).toBe(0);
    expect((await stored(alert.id!)).resolvedAt).not.toBeNull();
  });

  it("refuses Done on an open alert, and allows it once the alert is fixed", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const { id: alertId } = await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    const { id: itemId } = await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Spring" },
    });
    // Refused whole: the activity item named beside it is not filed away
    // either.
    await expect(
      notices.markDone({ userId: alice, ids: [alertId!, itemId!] })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await notices.find({ userId: alice, done: true })).total).toBe(0);

    await notices.resolve({ kind: broken, subjectId: "s1" });
    expect(
      await notices.markDone({ userId: alice, ids: [alertId!, itemId!] })
    ).toBe(2);
    // Done leaves both tabs and every count, and can be undone.
    expect((await notices.find({ userId: alice })).total).toBe(0);
    expect((await notices.counts(alice)).total).toBe(0);
    expect((await notices.find({ userId: alice, done: true })).total).toBe(2);
    expect(await notices.markUndone({ userId: alice, ids: [itemId!] })).toBe(1);
    expect(
      (await notices.find({ userId: alice, tab: "for-you" })).rows.map(
        r => r.id
      )
    ).toEqual([itemId]);
  });

  it("marks Done only the caller's own notices", async () => {
    const { notices, people } = await boot(dialect);
    const { id } = await notices.record({
      kind: assigned,
      userId: people.alice!,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Spring" },
    });
    expect(await notices.markDone({ userId: people.bob!, ids: [id!] })).toBe(0);
    expect((await notices.find({ userId: people.alice! })).total).toBe(1);
  });

  it("files each notice away once when two Done requests for it arrive together", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const { id } = await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Spring" },
    });
    const marked = await Promise.all([
      notices.markDone({ userId: alice, ids: [id!] }),
      notices.markDone({ userId: alice, ids: [id!] }),
    ]);
    expect(marked[0]! + marked[1]!).toBe(1);
    expect(
      (await notices.find({ userId: alice, done: true })).rows.map(r => r.id)
    ).toEqual([id]);
  });

  it("refuses Done whole when an alert named is reopened between its check and its write", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const alert = await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    await notices.resolve({ kind: broken, subjectId: "s1" });
    const activity = await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Spring" },
    });
    // The database as the service sees it, but with the alert reopened, as a
    // changed repeat committed just then would, the moment Done writes.
    const base = current!.adapter as unknown as NoticesDb;
    const reopening = (tx: NoticesWriter): NoticesWriter => ({
      insert: tx.insert.bind(tx),
      upsert: tx.upsert.bind(tx),
      select: tx.select.bind(tx),
      updateCount: async (table, data, where) => {
        if ("doneAt" in data) {
          await tx.updateCount(
            NOTICES_TABLE,
            { resolvedAt: null },
            { and: [{ column: "id", op: "=", value: alert.id! }] }
          );
        }
        return tx.updateCount(table, data, where);
      },
    });
    const db = new Proxy(base, {
      get(target, prop) {
        if (prop === "transaction") {
          return <T>(work: (tx: NoticesWriter) => Promise<T>) =>
            target.transaction(tx => work(reopening(tx)));
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const racing = new NoticesService({ db });

    await expect(
      racing.markDone({ userId: alice, ids: [alert.id!, activity.id!] })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // Nothing filed away: the activity named beside it stays too.
    expect((await notices.find({ userId: alice, done: true })).total).toBe(0);
  });

  it("changes nothing on an identical repeat, and replaces the item on a changed one", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const input = {
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    };
    const first = await notices.record(input);
    await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Later" },
    });
    await notices.markRead({ userId: alice, ids: [first.id!] });
    const [before] = (await notices.find({ userId: alice, tab: "alerts" }))
      .rows;

    const same = await notices.record(input);
    expect(same).toEqual({ created: false, id: first.id });
    const [kept] = (await notices.find({ userId: alice, tab: "alerts" })).rows;
    expect(kept?.readAt).not.toBeNull();
    expect(kept?.updatedAt).toEqual(before?.updatedAt);

    // SQLite keeps whole seconds: the replace must land in a later one to
    // be seen to move.
    await new Promise(resolve => setTimeout(resolve, 1100));
    const changed = await notices.record({ ...input, data: { title: "Mail" } });
    expect(changed).toEqual({ created: false, id: first.id, replaced: true });
    const all = await notices.find({ userId: alice });
    // The new text, at the top, unread again: still one item.
    expect(all.total).toBe(2);
    expect(all.rows[0]).toMatchObject({
      id: first.id,
      title: "Mail is broken",
      readAt: null,
    });
    expect(all.rows[0]!.updatedAt.getTime()).toBeGreaterThan(
      before!.updatedAt.getTime()
    );
  });

  it("leaves the item, its text and its read state, when the writer keeps the first report", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const input = {
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    };
    const first = await notices.record(input);
    await notices.markRead({ userId: alice, ids: [first.id!] });
    const [before] = (await notices.find({ userId: alice, tab: "alerts" }))
      .rows;

    await new Promise(resolve => setTimeout(resolve, 1100));
    const kept = await notices.record({
      ...input,
      data: { title: "Mail" },
      onRepeat: "keep",
    });
    expect(kept).toEqual({ created: false, id: first.id });
    const [after] = (await notices.find({ userId: alice, tab: "alerts" })).rows;
    expect(after).toMatchObject({
      id: first.id,
      title: "Email is broken",
      readAt: before!.readAt,
      updatedAt: before!.updatedAt,
    });
  });

  it("collapses a group's live items into one row, counted once, and lets them apart once read", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (let n = 1; n <= 3; n += 1) {
      await notices.record({
        kind: failed,
        userId: alice,
        subjectId: `d${n}`,
        occurrence: "1",
        data: { address: "orders.example.com" },
      });
    }
    await notices.record({
      kind: failed,
      userId: alice,
      subjectId: "d9",
      occurrence: "1",
      data: { address: "other.example.com" },
    });

    const page = await notices.find({
      userId: alice,
      tab: "alerts",
      open: true,
    });
    expect(page.total).toBe(2);
    expect(page.rows.map(row => [row.title, row.group?.count ?? null])).toEqual(
      [
        ["A delivery to other.example.com failed", 1],
        ["3 deliveries to orders.example.com failed", 3],
      ]
    );
    // Each collapsed group is one unread item and one open alert.
    expect(await notices.counts(alice)).toEqual({
      total: 2,
      forYou: 0,
      alerts: 2,
      critical: 0,
    });

    // Opening the row reads the whole group it stood for.
    const grouped = page.rows[1]!;
    expect(await notices.markRead({ userId: alice, ids: [grouped.id] })).toBe(
      3
    );
    expect((await notices.counts(alice)).total).toBe(1);
    // Read but open, they still stand as one row in the open list.
    expect(
      (await notices.find({ userId: alice, tab: "alerts", open: true })).total
    ).toBe(2);
    // Fixed, they stand apart on the full list.
    for (const subjectId of ["d1", "d2", "d3"]) {
      await notices.resolve({ kind: failed, subjectId });
    }
    expect((await notices.find({ userId: alice, tab: "alerts" })).total).toBe(
      4
    );
  });

  it("closes only what was open when the check asked, not the problem reported again meanwhile", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const input = {
      kind: broken,
      userId: alice,
      subjectId: "s1",
      data: { title: "Email" },
    };
    await notices.record({ ...input, occurrence: "1" });
    fixedNow = new Set(["s1"]);
    // While the check asks, the problem comes back as a new occurrence.
    duringCheck = async () => {
      await notices.record({ ...input, occurrence: "2" });
    };

    expect(await notices.counts(alice)).toMatchObject({
      alerts: 1,
      critical: 1,
    });
  });

  it("reads only the open members of a group when the row was opened from the open alerts", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (const subjectId of ["d1", "d2"]) {
      await notices.record({
        kind: failed,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { address: "orders.example.com" },
      });
    }
    // One member fixed but still unread: it is no longer in the open view.
    await notices.resolve({ kind: failed, subjectId: "d1" });
    const [head] = (
      await notices.find({ userId: alice, tab: "alerts", open: true })
    ).rows;
    expect(head?.subject.id).toBe("d2");

    expect(
      await notices.markRead({ userId: alice, ids: [head!.id], open: true })
    ).toBe(1);
    // Read as stored: on the full list it still stands under its group.
    const [fixed] = await current!.adapter.select<{ readAt: unknown }>(
      NOTICES_TABLE,
      {
        columns: ["readAt"],
        where: {
          and: [
            { column: "userId", op: "=", value: alice },
            { column: "subjectId", op: "=", value: "d1" },
          ],
        },
      }
    );
    expect(fixed?.readAt).toBeNull();
  });

  it("keeps open an alert re-reported with new content while the check asked, even within the same second", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const input = {
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
    };
    // The clock held still, so the report and its repeat share one
    // millisecond, the finest time the clock that stamps them gives.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    await notices.record({ ...input, data: { title: "Email" } });
    fixedNow = new Set(["s1"]);
    // The same occurrence reported again, changed, as the check asks.
    duringCheck = async () => {
      await notices.record({ ...input, data: { title: "Mail" } });
    };

    expect(await notices.counts(alice)).toMatchObject({ alerts: 1 });
  });

  it("keeps groups whose keys differ only in case apart, on every dialect", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (const [subjectId, address] of [
      ["d1", "Orders.example.com"],
      ["d2", "orders.example.com"],
    ] as const) {
      await notices.record({
        kind: failed,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { address },
      });
    }
    const page = await notices.find({
      userId: alice,
      tab: "alerts",
      open: true,
    });
    expect(page.total).toBe(2);
    expect(page.rows.map(row => row.group?.count)).toEqual([1, 1]);
  });

  it("leaves a kind's alerts open when its check fails, and still settles the others", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    await notices.record({
      kind: unreachable,
      userId: alice,
      subjectId: "u1",
      occurrence: "1",
      data: { title: "Store" },
    });
    await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    fixedNow = new Set(["s1"]);

    expect(await notices.counts(alice)).toMatchObject({ alerts: 1 });
    const [open] = (
      await notices.find({ userId: alice, tab: "alerts", open: true })
    ).rows;
    expect(open?.kind).toBe("test.unreachable");
  });

  it("keeps an open alert and a re-reported item through retention, and prunes the rest", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const record = (kind: typeof broken | typeof assigned, subjectId: string) =>
      notices.record({
        kind,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { title: subjectId },
      });
    const open = await record(broken, "open");
    const fixed = await record(broken, "fixed");
    await notices.resolve({ kind: broken, subjectId: "fixed" });
    const old = await record(assigned, "old");
    const repeated = await record(assigned, "repeated");
    // All first written long ago, the fixed one fixed long ago too; one
    // re-reported since.
    const longAgo = new Date("2020-01-01T00:00:00.000Z");
    for (const id of [open.id, fixed.id, old.id, repeated.id]) {
      await current!.adapter.updateCount(
        NOTICES_TABLE,
        {
          createdAt: longAgo,
          updatedAt: longAgo,
          ...(id === fixed.id ? { resolvedAt: longAgo } : {}),
        },
        { and: [{ column: "id", op: "=", value: id! }] }
      );
    }
    await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "repeated",
      occurrence: "1",
      data: { title: "repeated again" },
    });

    expect(await notices.pruneExpired(new Date("2024-01-01"), 100)).toBe(2);
    const left = await current!.adapter.select<{ id: string }>(NOTICES_TABLE, {
      columns: ["id"],
      where: { and: [{ column: "userId", op: "=", value: alice }] },
    });
    expect(left.map(row => row.id).sort()).toEqual(
      [open.id!, repeated.id!].sort()
    );
  });

  it("keeps an alert that reopens between retention's read and its delete", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const record = (kind: typeof broken | typeof assigned, title: string) =>
      notices.record({
        kind,
        userId: alice,
        subjectId: kind === broken ? "store" : "item",
        occurrence: "1",
        data: { title },
      });
    const alert = await record(broken, "Store");
    await notices.resolve({ kind: broken, subjectId: "store" });
    const item = await record(assigned, "Item");
    // Both written long ago, and the alert fixed long ago too.
    const longAgo = new Date("2020-01-01T00:00:00.000Z");
    for (const id of [alert.id, item.id]) {
      await current!.adapter.updateCount(
        NOTICES_TABLE,
        {
          createdAt: longAgo,
          updatedAt: longAgo,
          ...(id === alert.id ? { resolvedAt: longAgo } : {}),
        },
        { and: [{ column: "id", op: "=", value: id! }] }
      );
    }

    // Both are prunable when read; the alert is reported again, and so open,
    // before the delete runs.
    const adapter = current!.adapter;
    const removed = await deleteExpiredNotices(
      {
        select: (table, options) => adapter.select(table, options),
        delete: async (table, where) => {
          await record(broken, "Store again");
          return adapter.delete(table, where);
        },
      },
      new Date("2024-01-01"),
      100
    );

    expect(removed).toBe(1);
    const left = await adapter.select<{ id: string; resolvedAt: unknown }>(
      NOTICES_TABLE,
      {
        columns: ["id", "resolvedAt"],
        where: { and: [{ column: "userId", op: "=", value: alice }] },
      }
    );
    expect(left).toEqual([{ id: alert.id, resolvedAt: null }]);
  });

  it("closes a fixed alert of a kind its person can no longer see", async () => {
    const { notices, people } = await boot(dialect);
    // Not the first account, which holds every permission as super admin.
    const bob = people.bob!;
    const role = await mayReadPosts(bob);
    const alert = await notices.record({
      kind: postsStuck,
      userId: bob,
      subjectId: "site",
      occurrence: "1",
      data: { waiting: 3 },
    });
    await takeRole(bob, role);
    fixedNow = new Set(["site"]);

    await notices.counts(bob);
    // Out of his view, and fixed all the same, so retention can remove it.
    expect((await stored(alert.id!)).resolvedAt).not.toBeNull();
  });

  it("keeps open an alert written again while its check was asking, though its write took its time before", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const alert = await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    fixedNow = new Set(["s1"]);
    // A repeat whose problem is back: stamped a minute ago, committed only
    // now, while the check that finds the old report fixed is asking.
    duringCheck = async () => {
      await current!.adapter.updateCount(
        NOTICES_TABLE,
        {
          data: { title: "Email again" },
          updatedAt: new Date(Date.now() - 60_000),
          resolvedAt: null,
        },
        { and: [{ column: "id", op: "=", value: alert.id! }] }
      );
    };

    await notices.counts(alice);
    expect(await stored(alert.id!)).toMatchObject({ resolvedAt: null });
  });

  it("tells apart subjects that differ only in case, when checked and when fixed", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const record = (subjectId: string) =>
      notices.record({
        kind: broken,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { title: subjectId },
      });
    const [upper, lower] = [await record("Run-A"), await record("run-a")];
    fixedNow = new Set(["Run-A"]);
    await notices.counts(alice);
    expect((await stored(upper.id!)).resolvedAt).not.toBeNull();
    expect((await stored(lower.id!)).resolvedAt).toBeNull();

    fixedNow = new Set();
    const [job, other] = [await record("Job-B"), await record("job-b")];
    expect(await notices.resolve({ kind: broken, subjectId: "Job-B" })).toBe(1);
    expect((await stored(job.id!)).resolvedAt).not.toBeNull();
    expect((await stored(other.id!)).resolvedAt).toBeNull();
  });

  it("leaves unread an alert fixed between the open view's look-up and its mark", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const alert = await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    const racing = writingAfter(async data => {
      if ("readAt" in data) {
        await notices.resolve({ kind: broken, subjectId: "s1" });
      }
    });

    expect(
      await racing.markRead({ userId: alice, ids: [alert.id!], open: true })
    ).toBe(0);
    expect(await stored(alert.id!)).toMatchObject({ readAt: null });
  });

  it("leaves a repeat that another identical one replaced first as its person read it", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const input = {
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    };
    const first = await notices.record(input);
    // Both repeats read the first report; the other one writes and is read
    // before this one's write lands.
    let raced = false;
    const racing = writingAfter(async data => {
      if (raced || !("data" in data)) return;
      raced = true;
      await current!.adapter.updateCount(
        NOTICES_TABLE,
        {
          data: { title: "Email down" },
          updatedAt: new Date(Date.now() + 1_000),
          readAt: new Date(),
        },
        { and: [{ column: "id", op: "=", value: first.id! }] }
      );
    });

    const again = await racing.record({
      ...input,
      data: { title: "Email down" },
    });
    expect(again).toEqual({ created: false, id: first.id });
    expect((await stored(first.id!)).readAt).not.toBeNull();
  });

  it("opens again an alert closed between a quiet repeat's read and its write", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const input = {
      kind: late,
      userId: alice,
      subjectId: "queue",
      occurrence: "1",
    };
    const first = await notices.record({
      ...input,
      data: { level: "late", missed: 1 },
    });
    // The repeat reads the alert open, the same problem with a new count;
    // its problem is closed, for real, before the quiet rewrite lands.
    let closed = false;
    const racing = writingAfter(async data => {
      if (closed || !("data" in data)) return;
      closed = true;
      expect(await notices.resolve({ kind: late, subjectId: "queue" })).toBe(1);
    });

    await racing.record({ ...input, data: { level: "late", missed: 2 } });
    // The control: the close did land between the read and the write.
    expect(closed).toBe(true);
    const row = await stored(first.id!);
    // Reported while it was being closed: it stands open, saying the new
    // count, as a report anew.
    expect(row.resolvedAt).toBeNull();
    expect(JSON.stringify(row.data)).toContain('"missed":2');
  });

  it("gives no group for a row its person may not read", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (const subjectId of ["t1", "t2"]) {
      await notices.record({
        kind: secret,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { title: "Salary review" },
      });
    }
    const { rows } = await notices.find({ userId: alice, tab: "for-you" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "This notice can no longer be shown.",
      group: null,
    });
  });

  it("does not run the alert checks for a read of For you alone", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Email" },
    });
    let checked = false;
    duringCheck = async () => {
      checked = true;
    };
    await notices.find({ userId: alice, tab: "for-you" });
    await notices.count({ userId: alice, tab: "for-you" });
    expect(checked).toBe(false);
    // A read that can show the alert does ask.
    await notices.count({ userId: alice, tab: "alerts" });
    expect(checked).toBe(true);
  });

  it("refuses Done whole when the row named stands for a group with an alert still open", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (const subjectId of ["d1", "d2"]) {
      await notices.record({
        kind: failed,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { address: "orders.example.com" },
      });
    }
    const [first] = (await notices.find({ userId: alice, tab: "alerts" })).rows;
    expect(first?.group?.count).toBe(2);
    // The newer one fixed but still unread: it stays in the group, which is
    // now shown by its open member, the problem not yet over.
    await notices.resolve({ kind: failed, subjectId: first!.subject.id });
    const [row] = (await notices.find({ userId: alice, tab: "alerts" })).rows;
    expect([row?.resolvedAt, row?.group?.count]).toEqual([null, 2]);

    // The row the group is shown by is refused Done, the whole of it.
    await expect(
      notices.markDone({ userId: alice, ids: [row!.id] })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await notices.find({ userId: alice, tab: "alerts", done: true })).total
    ).toBe(0);
    // The fixed one, named on its own (from a list read before it was
    // fixed), no longer stands for the group: it alone is filed away, and
    // the open one stays.
    expect(await notices.markDone({ userId: alice, ids: [first!.id] })).toBe(1);
    expect(
      (
        await notices.find({ userId: alice, tab: "alerts", open: true })
      ).rows.map(r => r.id)
    ).toEqual([row!.id]);
  });

  it("reads a group's unread members when its head, an open alert, was already read", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (const subjectId of ["d1", "d2"]) {
      await notices.record({
        kind: failed,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { address: "orders.example.com" },
      });
    }
    const [head] = (
      await notices.find({ userId: alice, tab: "alerts", open: true })
    ).rows;
    // The head read on its own, as no path through the service does today.
    await current!.adapter.updateCount(
      NOTICES_TABLE,
      { readAt: new Date() },
      { and: [{ column: "id", op: "=", value: head!.id }] }
    );
    expect((await notices.counts(alice)).total).toBe(1);

    expect(await notices.markRead({ userId: alice, ids: [head!.id] })).toBe(1);
    expect((await notices.counts(alice)).total).toBe(0);
  });

  it("records an alert for everyone holding its audience, and for a new holder on the next report", async () => {
    const { notices, people } = await boot(dialect, [
      "owner",
      "reader",
      "newcomer",
    ]);
    const [owner, alice, carol] = [
      people.owner!,
      people.reader!,
      people.newcomer!,
    ];
    // The first account is the super admin, who holds every permission.
    await mayReadPosts(alice);
    const report = {
      kind: postsDown,
      subjectId: "site",
      occurrence: "today",
      data: { waiting: 3 },
    };
    await notices.recordForAudience(report);
    expect((await notices.counts(owner)).alerts).toBe(1);
    expect((await notices.counts(alice)).alerts).toBe(1);
    expect((await notices.counts(carol)).alerts).toBe(0);

    await notices.markRead({ userId: owner, all: true, tab: "alerts" });
    const nextly = current!.nextly as unknown as {
      roles: {
        find: (a: { limit: number }) => Promise<{
          items: { id: string; slug: string }[];
        }>;
      };
    };
    const reader = (await nextly.roles.find({ limit: 100 })).items.find(
      role => role.slug === "reader"
    );
    await giveRole(carol, reader!.id);

    // The same problem, still there: carol now receives it; the others are
    // left as they were, the owner's item still read.
    const again = await notices.recordForAudience(report);
    expect(again.filter(result => result.created)).toHaveLength(1);
    expect((await notices.counts(carol)).alerts).toBe(1);
    expect((await notices.counts(owner)).total).toBe(0);
    expect((await notices.find({ userId: alice, tab: "alerts" })).total).toBe(
      1
    );
  });

  it("stops showing and counting a kind to someone whose role is taken away, and shows it again when it returns", async () => {
    // The first account is the super admin, whom no role taken away hides
    // anything from; the reader is the second.
    const { notices, people } = await boot(dialect, ["owner", "reader"]);
    const alice = people.reader!;
    const role = await mayReadPosts(alice);
    await notices.recordForAudience({
      kind: postsDown,
      subjectId: "site",
      occurrence: "today",
      data: { waiting: 3 },
    });
    expect((await notices.counts(alice)).alerts).toBe(1);

    await takeRole(alice, role);
    expect(await notices.counts(alice)).toEqual({
      total: 0,
      forYou: 0,
      alerts: 0,
      critical: 0,
    });
    expect((await notices.find({ userId: alice })).total).toBe(0);
    const [hidden] = (await current!.adapter.select<{ id: string }>(
      "nextly_notices",
      {
        columns: ["id"],
        where: { and: [{ column: "userId", op: "=", value: alice }] },
      }
    )) as { id: string }[];
    // Nor marked read, or Done, unseen.
    expect(await notices.markRead({ userId: alice, ids: [hidden!.id] })).toBe(
      0
    );
    expect(await notices.markDone({ userId: alice, ids: [hidden!.id] })).toBe(
      0
    );

    await giveRole(alice, role);
    expect((await notices.counts(alice)).alerts).toBe(1);
    expect((await notices.find({ userId: alice })).rows[0]?.readAt).toBeNull();
  });

  it("never tells the person whose own act it reports, whatever the kind", async () => {
    const { notices, people } = await boot(dialect);
    const [alice, bob] = [people.alice!, people.bob!];
    for (const kind of [assigned, broken]) {
      for (const userId of [alice, bob]) {
        await notices.record({
          kind,
          userId,
          subjectId: "s1",
          occurrence: "1",
          data: { title: "Spring" },
          actor: alice,
        });
      }
    }
    expect((await notices.find({ userId: alice })).total).toBe(0);
    expect((await notices.find({ userId: bob })).total).toBe(2);
  });

  it("leaves the actor out of core's release and workflow kinds too", async () => {
    // Registered by the instance's own boot, as on a site.
    const { notices, people } = await boot(dialect);
    const [alice, bob] = [people.alice!, people.bob!];
    for (const userId of [alice, bob]) {
      await notices.record({
        kind: RELEASE_STOPPED_NOTICE,
        userId,
        subjectId: "r1",
        occurrence: "1",
        data: { title: "Spring", scheduledAt: null },
        actor: alice,
      });
      await notices.record({
        kind: WORKFLOW_ASSIGNED_NOTICE,
        userId,
        subjectId: "collection:posts:d1",
        occurrence: "1",
        data: {
          collection: "Post",
          title: "Spring",
          part: null,
          localized: false,
          step: null,
          actor: null,
        },
        actor: alice,
      });
    }
    const stored = await current!.adapter.select<{
      userId: string;
      kind: string;
    }>("nextly_notices", { columns: ["userId", "kind"] });
    expect(stored.filter(row => row.userId === alice)).toEqual([]);
    expect(
      stored
        .filter(row => row.userId === bob)
        .map(row => row.kind)
        .sort()
    ).toEqual(["releases.stopped", "workflows.assigned"]);
  });

  it("leaves the actor out of the schema-change kind, which reaches super admins", async () => {
    const { notices, people } = await boot(dialect);
    const [alice, bob] = [people.alice!, people.bob!];
    // Alice is the site's first account, its super admin; Bob is made one, so
    // each may see the kind and only the actor rule can leave Alice out.
    await makeSuperAdmin(current!, bob);
    for (const userId of [alice, bob]) {
      await notices.record({
        kind: SCHEMA_CHANGED_NOTICE,
        userId,
        subjectId: "site",
        occurrence: "2026-12-18T05",
        data: {
          people: ["alice"],
          byDeploy: false,
          changed: ["Posts"],
          changes: 1,
        },
        actor: alice,
      });
    }
    const stored = await current!.adapter.select<{
      userId: string;
      kind: string;
    }>("nextly_notices", { columns: ["userId", "kind"] });
    expect(stored.filter(row => row.userId === alice)).toEqual([]);
    // Positive control: the same write reached the other super admin.
    expect(
      stored.filter(row => row.userId === bob).map(row => row.kind)
    ).toEqual(["schema.changed"]);
  });
});

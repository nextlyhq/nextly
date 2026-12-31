/**
 * The Inbox page's reads and marks, against a real database on every dialect.
 *
 * What only a database can show: that each view pages through a long list
 * without losing or repeating a row, with Alerts' open alerts ahead of fixed
 * ones; that the kind and "Unread only" filters narrow the page and its total
 * alike; that marks reach one item or several, and a collapsed row's whole
 * group; that a collapsed row's members can be listed apart; and that the
 * kinds offered for the filter are only those the person may receive.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
} from "../notice-kinds";
import type { NoticesService, NoticeView } from "../notices-service";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  clearNoticeKindsForTests();
});

/** Subjects whose problem the alert kind's `resolve` reports as over. */
let fixedNow = new Set<string>();

/** What a person did that involves the reader. */
const assigned = defineNoticeKind({
  key: "test.assigned",
  intent: "activity",
  label: "Assigned to you",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} was assigned to you` }),
});

/** A second activity kind, so the kind filter has something to leave out. */
const mentioned = defineNoticeKind({
  key: "test.mentioned",
  intent: "activity",
  label: "Mentioned",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `You were mentioned on ${data.title}` }),
});

/** An alert, found fixed when it is read. */
const broken = defineNoticeKind({
  key: "test.broken",
  intent: "operational",
  label: "Broken",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} is broken` }),
  resolve: async ids => new Set(ids.filter(id => fixedNow.has(id))),
});

/** What a person did, grouped by the form it came in on. */
const submitted = defineNoticeKind({
  key: "test.submitted",
  intent: "activity",
  label: "New submissions",
  subjectType: "submission",
  data: z.object({ form: z.string() }),
  render: (data, { grouped = 1 }) => ({
    title:
      grouped === 1
        ? `A new submission on ${data.form}`
        : `${grouped} new submissions on ${data.form}`,
  }),
  group: data => data.form,
});

/** What only those who may read posts receive. */
const postsReady = defineNoticeKind({
  key: "test.posts-ready",
  intent: "activity",
  label: "Posts ready",
  subjectType: "site",
  data: z.object({ waiting: z.number() }),
  render: data => ({ title: `${data.waiting} posts are ready` }),
  audience: { action: "read", resource: "posts" },
});

/** Grouped too, but only for those who may read posts. */
const postsSubmitted = defineNoticeKind({
  key: "test.posts-submitted",
  intent: "activity",
  label: "Posts submitted",
  subjectType: "submission",
  data: z.object({ form: z.string() }),
  render: data => ({ title: `A post submitted on ${data.form}` }),
  group: data => data.form,
  audience: { action: "read", resource: "posts" },
});

/** An alert grouped by the address it failed at, found fixed when read. */
const failing = defineNoticeKind({
  key: "test.failing",
  intent: "operational",
  label: "Delivery failing",
  subjectType: "delivery",
  data: z.object({ address: z.string() }),
  render: data => ({ title: `A delivery to ${data.address} failed` }),
  group: data => data.address,
  resolve: async ids => new Set(ids.filter(id => fixedNow.has(id))),
});

/** Grouped by a title no reader may read, so its group key is never given. */
const withheld = defineNoticeKind({
  key: "test.withheld",
  intent: "activity",
  label: "Withheld",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: data.title }),
  group: data => data.title,
  readable: async () => new Map(),
});

beforeEach(() => {
  fixedNow = new Set();
  for (const kind of [
    failing,
    withheld,
    assigned,
    mentioned,
    broken,
    submitted,
    postsReady,
    postsSubmitted,
  ]) {
    registerNoticeKind(kind);
  }
});

const POSTS = defineCollection({
  slug: "posts",
  fields: [text({ name: "title" })],
});

/** The instance and its people; the first account made is its super admin. */
async function boot(
  dialect: TestDialect,
  names: readonly string[] = ["root", "alice", "bob"]
): Promise<{ notices: NoticesService; people: Record<string, string> }> {
  current = await createTestNextly({ dialect, collections: [POSTS] });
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

/** A role that may read posts, given to `userId`; its id. */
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
  const given = await new ServiceContainer(
    current!.adapter
  ).userRoles.assignRoleToUser(userId, role.item.id);
  expect(given.success).toBe(true);
  return role.item.id;
}

/** Every row of a view, page by page at `limit`, as the page reads it. */
async function everyPage(
  notices: NoticesService,
  query: Parameters<NoticesService["find"]>[0],
  limit: number
): Promise<{ rows: NoticeView[]; totals: number[]; sizes: number[] }> {
  const rows: NoticeView[] = [];
  const totals: number[] = [];
  const sizes: number[] = [];
  for (let page = 1; ; page += 1) {
    const read = await notices.find({ ...query, page, limit });
    rows.push(...read.rows);
    totals.push(read.total);
    sizes.push(read.rows.length);
    if (page * limit >= read.total) break;
  }
  return { rows, totals, sizes };
}

/** Newest written first, as every view orders within its part. */
function newestFirst(rows: readonly NoticeView[]): boolean {
  return rows.every(
    (row, at) =>
      at === 0 ||
      new Date(rows[at - 1]!.updatedAt).getTime() >=
        new Date(row.updatedAt).getTime()
  );
}

describe.each(getConfiguredTestDialects())("Inbox page (%s)", dialect => {
  it("pages 120 items in each view without losing or repeating one, alerts open first", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const made: string[] = [];
    for (let n = 1; n <= 120; n += 1) {
      const { id } = await notices.record({
        kind: assigned,
        userId: alice,
        subjectId: `d${n}`,
        occurrence: "1",
        data: { title: `Doc ${n}` },
      });
      made.push(id!);
    }
    // Alerts written in turn, every other one fixed, so fixed ones are newer
    // than half the open ones: open-first is the order, not the write order.
    for (let n = 1; n <= 120; n += 1) {
      await notices.record({
        kind: broken,
        userId: alice,
        subjectId: `s${n}`,
        occurrence: "1",
        data: { title: `Thing ${n}` },
      });
      if (n % 2 === 0) fixedNow.add(`s${n}`);
    }

    const forYou = await everyPage(
      notices,
      { userId: alice, tab: "for-you" },
      50
    );
    expect(forYou.sizes).toEqual([50, 50, 20]);
    expect(forYou.totals).toEqual([120, 120, 120]);
    expect(new Set(forYou.rows.map(r => r.id)).size).toBe(120);
    expect(forYou.rows.map(r => r.id)).toEqual([...made].reverse());

    const alerts = await everyPage(
      notices,
      { userId: alice, tab: "alerts" },
      50
    );
    expect(alerts.sizes).toEqual([50, 50, 20]);
    expect(new Set(alerts.rows.map(r => r.id)).size).toBe(120);
    const open = alerts.rows.slice(0, 60);
    const fixed = alerts.rows.slice(60);
    expect(open.every(r => r.resolvedAt === null)).toBe(true);
    expect(fixed.every(r => r.resolvedAt !== null)).toBe(true);
    expect(newestFirst(open)).toBe(true);
    expect(newestFirst(fixed)).toBe(true);
    expect(open[0]!.title).toBe("Thing 119 is broken");
    expect(fixed[0]!.title).toBe("Thing 120 is broken");

    // Done: every For-you item and every fixed alert, in two requests.
    expect(await notices.markDone({ userId: alice, ids: made })).toBe(120);
    expect(
      await notices.markDone({ userId: alice, ids: fixed.map(r => r.id) })
    ).toBe(60);
    const done = await everyPage(notices, { userId: alice, done: true }, 50);
    expect(done.sizes).toEqual([50, 50, 50, 30]);
    expect(new Set(done.rows.map(r => r.id)).size).toBe(180);
    expect(done.rows.every(r => r.doneAt !== null)).toBe(true);
    expect(newestFirst(done.rows)).toBe(true);
  });

  it("narrows the page and its total by kind and by unread, to kinds the person may see", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const ids: Record<string, string> = {};
    for (const [kind, n] of [
      [assigned, 1],
      [assigned, 2],
      [assigned, 3],
      [mentioned, 4],
      [mentioned, 5],
    ] as const) {
      const { id } = await notices.record({
        kind,
        userId: alice,
        subjectId: `d${n}`,
        occurrence: "1",
        data: { title: `Doc ${n}` },
      });
      ids[`d${n}`] = id!;
    }
    await notices.record({
      kind: postsReady,
      userId: alice,
      subjectId: "site",
      occurrence: "1",
      data: { waiting: 2 },
    });
    await notices.markRead({ userId: alice, ids: [ids.d1!, ids.d4!] });

    const byKind = await notices.find({
      userId: alice,
      tab: "for-you",
      kind: "test.assigned",
    });
    expect(byKind.total).toBe(3);
    expect(byKind.rows.map(r => r.kind)).toEqual([
      "test.assigned",
      "test.assigned",
      "test.assigned",
    ]);

    const unreadOfKind = await notices.find({
      userId: alice,
      tab: "for-you",
      kind: "test.assigned",
      unread: true,
    });
    expect(unreadOfKind.total).toBe(2);
    expect(unreadOfKind.rows.map(r => r.id)).toEqual([ids.d3, ids.d2]);
    expect(
      await notices.count({
        userId: alice,
        tab: "for-you",
        kind: "test.assigned",
        unread: true,
      })
    ).toBe(2);

    // A kind she may not see answers as one with nothing in it, naming none
    // of its items; one she may see in another view answers empty there.
    for (const kind of ["test.posts-ready", "test.unknown", "test.broken"]) {
      const page = await notices.find({ userId: alice, tab: "for-you", kind });
      expect([kind, page.total, page.rows]).toEqual([kind, 0, []]);
    }
  });

  it("offers for the filter only the kinds the person may receive, following their roles", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    // This file's kinds; core registers its own beside them at boot.
    const keys = async (userId: string) =>
      (await notices.kinds(userId))
        .filter(kind => kind.key.startsWith("test."))
        .map(kind => [kind.key, kind.tab]);
    // The super admin holds every permission, so every kind.
    expect(await keys(people.root!)).toEqual([
      ["test.failing", "alerts"],
      ["test.withheld", "for-you"],
      ["test.assigned", "for-you"],
      ["test.mentioned", "for-you"],
      ["test.broken", "alerts"],
      ["test.submitted", "for-you"],
      ["test.posts-ready", "for-you"],
      ["test.posts-submitted", "for-you"],
    ]);
    expect(await keys(alice)).toEqual([
      ["test.failing", "alerts"],
      ["test.withheld", "for-you"],
      ["test.assigned", "for-you"],
      ["test.mentioned", "for-you"],
      ["test.broken", "alerts"],
      ["test.submitted", "for-you"],
    ]);
    await mayReadPosts(alice);
    expect((await keys(alice)).map(([key]) => key)).toContain(
      "test.posts-ready"
    );
    const first = (await notices.kinds(alice)).find(
      kind => kind.key === "test.assigned"
    );
    expect(first).toEqual({
      key: "test.assigned",
      label: "Assigned to you",
      tab: "for-you",
    });
  });

  it("marks one item and several read, unread, Done and back", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    const ids: string[] = [];
    for (let n = 1; n <= 4; n += 1) {
      const { id } = await notices.record({
        kind: assigned,
        userId: alice,
        subjectId: `d${n}`,
        occurrence: "1",
        data: { title: `Doc ${n}` },
      });
      ids.push(id!);
    }
    const [one, two, three, four] = ids as [string, string, string, string];
    const unread = async () =>
      (await notices.find({ userId: alice, tab: "for-you", unread: true }))
        .total;

    expect(await notices.markRead({ userId: alice, ids: [one] })).toBe(1);
    expect(await unread()).toBe(3);
    expect(await notices.markRead({ userId: alice, ids: [two, three] })).toBe(
      2
    );
    expect(await unread()).toBe(1);
    expect(await notices.markUnread({ userId: alice, ids: [one] })).toBe(1);
    expect(await notices.markUnread({ userId: alice, ids: [two, three] })).toBe(
      2
    );
    expect(await unread()).toBe(4);

    expect(await notices.markDone({ userId: alice, ids: [one] })).toBe(1);
    expect(await notices.markDone({ userId: alice, ids: [two, three] })).toBe(
      2
    );
    expect(
      (await notices.find({ userId: alice, tab: "for-you" })).rows.map(
        r => r.id
      )
    ).toEqual([four]);
    expect((await notices.find({ userId: alice, done: true })).total).toBe(3);
    expect(await notices.markUndone({ userId: alice, ids: [one] })).toBe(1);
    expect(await notices.markUndone({ userId: alice, ids: [two, three] })).toBe(
      2
    );
    expect((await notices.find({ userId: alice, tab: "for-you" })).total).toBe(
      4
    );
    // Someone else's ids change nothing.
    expect(
      await notices.markDone({ userId: people.bob!, ids: [one, two] })
    ).toBe(0);
  });

  it("answers a group whose snapshot the person may not read as empty, so a guessed key confirms nothing", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (let n = 1; n <= 3; n += 1) {
      await notices.record({
        kind: withheld,
        userId: alice,
        subjectId: `w${n}`,
        occurrence: "1",
        data: { title: "Salaries" },
      });
    }
    // The list withholds the group's key from her.
    const [row] = (await notices.find({ userId: alice, kind: "test.withheld" }))
      .rows;
    expect(row?.group).toBe(null);
    // The key a guess would compute, the digest of the group's value: the
    // positive control is the stored rows, which carry exactly this key.
    const guessed = createHash("sha256").update("Salaries").digest("hex");
    const stored = await current!.adapter.select<{ groupKey: string }>(
      NOTICES_TABLE,
      {
        columns: ["groupKey"],
        where: { and: [{ column: "kind", op: "=", value: "test.withheld" }] },
      }
    );
    expect(stored.map(r => r.groupKey)).toEqual([guessed, guessed, guessed]);
    const asked = await notices.find({
      userId: alice,
      kind: "test.withheld",
      group: guessed,
    });
    expect([asked.total, asked.rows]).toEqual([0, []]);
  });

  it("shows a mixed group of alerts by its open item, among the open alerts, and lists its items open first", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (const subjectId of ["d1", "d2"]) {
      await notices.record({
        kind: failing,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { address: "orders.example.com" },
      });
    }
    // A fixed alert of its own, newer than both, to sort the group against.
    await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s9",
      occurrence: "1",
      data: { title: "Thing 9" },
    });
    // The group's newer item fixed but unread: still live, still in it.
    fixedNow.add("d2");
    fixedNow.add("s9");
    const rows = (await notices.find({ userId: alice, tab: "alerts" })).rows;
    // Shown by its open item, so among the open alerts, ahead of fixed ones.
    expect(
      rows.map(r => [r.subject.id, r.resolvedAt === null, r.group?.count])
    ).toEqual([
      ["d1", true, 2],
      ["s9", false, undefined],
    ]);
    // Its problem is still open, so its row cannot be Done.
    await expect(
      notices.markDone({ userId: alice, ids: [rows[0]!.id] })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // Its items, open first: the first is the row the list shows.
    const members = await notices.find({
      userId: alice,
      tab: "alerts",
      kind: "test.failing",
      group: rows[0]!.group!.key,
    });
    expect(
      members.rows.map(r => [r.subject.id, r.resolvedAt === null])
    ).toEqual([
      ["d1", true],
      ["d2", false],
    ]);
  });

  it("offers each kind under the tab whose list holds its items", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    await notices.record({
      kind: assigned,
      userId: alice,
      subjectId: "d1",
      occurrence: "1",
      data: { title: "Doc 1" },
    });
    await notices.record({
      kind: broken,
      userId: alice,
      subjectId: "s1",
      occurrence: "1",
      data: { title: "Thing 1" },
    });
    const offered = await notices.kinds(alice);
    for (const key of ["test.assigned", "test.broken"]) {
      const kind = offered.find(each => each.key === key)!;
      // Listed under the tab it is offered in, and not under the other.
      const other = kind.tab === "alerts" ? "for-you" : "alerts";
      expect([
        key,
        (await notices.find({ userId: alice, tab: kind.tab, kind: key })).total,
        (await notices.find({ userId: alice, tab: other, kind: key })).total,
      ]).toEqual([key, 1, 0]);
    }
  });

  it("reads only the item opened from a group's items, and the group's row still stands for the rest", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (let n = 1; n <= 3; n += 1) {
      await notices.record({
        kind: submitted,
        userId: alice,
        subjectId: `sub${n}`,
        occurrence: "1",
        data: { form: "Contact" },
      });
    }
    const [row] = (await notices.find({ userId: alice, tab: "for-you" })).rows;
    const members = await notices.find({
      userId: alice,
      tab: "for-you",
      kind: row!.kind,
      group: row!.group!.key,
    });
    // The oldest, opened on its own: it alone is read.
    const oldest = members.rows[2]!;
    expect(oldest.subject.id).toBe("sub1");
    expect(await notices.markRead({ userId: alice, ids: [oldest.id] })).toBe(1);
    const after = (await notices.find({ userId: alice, tab: "for-you" })).rows;
    expect(after.map(r => [r.subject.id, r.group?.count ?? null])).toEqual([
      ["sub3", 2],
      ["sub1", null],
    ]);
    // The row, named, still reads the two it stands for.
    expect(await notices.markRead({ userId: alice, ids: [after[0]!.id] })).toBe(
      2
    );
  });

  it("lists a collapsed row's items, and its read and Done reach each of them", async () => {
    const { notices, people } = await boot(dialect);
    const alice = people.alice!;
    for (let n = 1; n <= 3; n += 1) {
      await notices.record({
        kind: submitted,
        userId: alice,
        subjectId: `sub${n}`,
        occurrence: "1",
        data: { form: "Contact" },
      });
    }
    await notices.record({
      kind: submitted,
      userId: alice,
      subjectId: "sub9",
      occurrence: "1",
      data: { form: "Survey" },
    });
    const page = await notices.find({ userId: alice, tab: "for-you" });
    expect(page.rows.map(r => [r.title, r.group?.count])).toEqual([
      ["A new submission on Survey", 1],
      ["3 new submissions on Contact", 3],
    ]);
    const row = page.rows[1]!;

    const members = await notices.find({
      userId: alice,
      tab: "for-you",
      kind: row.kind,
      group: row.group!.key,
    });
    expect(members.total).toBe(3);
    expect(members.rows.map(r => r.subject.id)).toEqual([
      "sub3",
      "sub2",
      "sub1",
    ]);
    // Another person asking for the same group sees none of it.
    expect(
      (
        await notices.find({
          userId: people.bob!,
          tab: "for-you",
          kind: row.kind,
          group: row.group!.key,
        })
      ).total
    ).toBe(0);

    // Nor does a group of a kind she may not see, though its rows are hers:
    // the root's view of the same rows shows the group is there to find.
    for (const userId of [alice, people.root!]) {
      for (let n = 1; n <= 2; n += 1) {
        await notices.record({
          kind: postsSubmitted,
          userId,
          subjectId: `p${n}`,
          occurrence: "1",
          data: { form: "Pitch" },
        });
      }
    }
    const rootRow = (
      await notices.find({
        userId: people.root!,
        tab: "for-you",
        kind: "test.posts-submitted",
      })
    ).rows[0]!;
    const hidden = {
      tab: "for-you" as const,
      kind: "test.posts-submitted",
      group: rootRow.group!.key,
    };
    expect(
      (await notices.find({ userId: people.root!, ...hidden })).total
    ).toBe(2);
    expect((await notices.find({ userId: alice, ...hidden })).total).toBe(0);

    expect(await notices.markRead({ userId: alice, ids: [row.id] })).toBe(3);
    // Read, they no longer collapse, so the group holds none of them.
    expect(
      (
        await notices.find({
          userId: alice,
          tab: "for-you",
          kind: row.kind,
          group: row.group!.key,
        })
      ).total
    ).toBe(0);
    expect(
      (await notices.find({ userId: alice, tab: "for-you", unread: true }))
        .total
    ).toBe(1);
    // Unread again, the three are one row again, and its Done files all three.
    await notices.markUnread({
      userId: alice,
      ids: members.rows.map(r => r.id),
    });
    const again = (await notices.find({ userId: alice, tab: "for-you" }))
      .rows[1]!;
    expect(again.group?.count).toBe(3);
    expect(await notices.markDone({ userId: alice, ids: [again.id] })).toBe(3);
    expect((await notices.find({ userId: alice, done: true })).total).toBe(3);
  });
});

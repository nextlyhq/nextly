/**
 * Deleting a person's account deletes their Inbox items with it, in every
 * state an item can be in, and leaves everyone else's.
 *
 * The Inbox keeps an open alert for as long as it is open and a Done item for
 * a year, so retention alone would keep some of a deleted person's items long
 * after they left. The account's own deletion is what removes them: an open
 * alert and a Done item go as surely as an item that is merely unread.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import type { NoticesService } from "../../notices/notices-service";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  clearNoticeKindsForTests();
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

/** Something broken, open until its area says it is fixed. */
const broken = defineNoticeKind({
  key: "test.broken",
  intent: "operational",
  label: "Broken",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} is broken` }),
});

beforeEach(() => {
  registerNoticeKind(assigned);
  registerNoticeKind(broken);
});

interface Nextly {
  users: {
    create: (a: { data: Record<string, unknown> }) => Promise<{
      item: { id: string };
    }>;
    delete: (a: { id: string }) => Promise<unknown>;
  };
}

async function boot(dialect: TestDialect): Promise<{
  nextly: Nextly;
  notices: NoticesService;
  people: Record<"leaving" | "staying", string>;
}> {
  current = await createTestNextly({ dialect });
  const nextly = current.nextly as unknown as Nextly;
  const people = {} as Record<"leaving" | "staying", string>;
  // The first account made is the only super admin; neither is it, so the
  // deletion is not refused for leaving the site without one.
  await nextly.users.create({
    data: {
      email: "owner@example.com",
      password: "Password123!",
      name: "owner",
      isActive: true,
    },
  });
  for (const name of ["leaving", "staying"] as const) {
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
    nextly,
    notices: current.getService("noticesService") as NoticesService,
    people,
  };
}

describe.each(getConfiguredTestDialects())(
  "Deleting an account and its Inbox items (%s)",
  dialect => {
    it("deletes the person's items in every state, and nobody else's", async () => {
      const { nextly, notices, people } = await boot(dialect);

      /** An open alert, a fixed alert, a Done item and an unread item. */
      async function fill(userId: string): Promise<void> {
        const write = (
          kind: typeof assigned | typeof broken,
          subjectId: string
        ) =>
          notices.record({
            kind,
            userId,
            subjectId,
            occurrence: "1",
            data: { title: subjectId },
          });
        await write(broken, `open-${userId}`);
        await write(broken, `fixed-${userId}`);
        await notices.resolve({ kind: broken, subjectId: `fixed-${userId}` });
        const done = await write(assigned, `done-${userId}`);
        expect(await notices.markDone({ userId, ids: [done.id!] })).toBe(1);
        await write(assigned, `unread-${userId}`);
      }
      await fill(people.leaving);
      await fill(people.staying);

      /** How many items this person has stored, in any state. */
      const stored = async (userId: string) =>
        (
          await current!.adapter.select<{ id: string }>(NOTICES_TABLE, {
            columns: ["id"],
            where: { and: [{ column: "userId", op: "=", value: userId }] },
          })
        ).length;
      // The control: all four are stored for each before the deletion.
      expect(await stored(people.leaving)).toBe(4);
      expect(await stored(people.staying)).toBe(4);

      await nextly.users.delete({ id: people.leaving });

      expect(await stored(people.leaving)).toBe(0);
      expect(await stored(people.staying)).toBe(4);
    });
  }
);

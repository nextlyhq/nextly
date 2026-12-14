/**
 * The Inbox's clean-up windows against a real database on every dialect: an
 * item goes 90 days after it was last recorded, a Done item a year after it
 * was marked Done, and an open alert never.
 *
 * Each notice is written through the service, so its states (replaced, Done,
 * fixed) are the ones the product stores, and then its times are moved back to
 * a controlled age. One retention pass at a fixed clock decides; what is left
 * is read back from the table. What only a database can show: that each
 * dialect compares the stored times against the cutoffs the same way, nulls
 * included.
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
} from "../notice-kinds";
import type { NoticesService } from "../notices-service";
import { pruneNoticesSafely } from "../prune";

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

const DAY = 24 * 60 * 60 * 1000;

async function boot(
  dialect: TestDialect
): Promise<{ notices: NoticesService; alice: string }> {
  current = await createTestNextly({ dialect });
  const nextly = current.nextly as unknown as {
    users: {
      create: (a: { data: Record<string, unknown> }) => Promise<{
        item: { id: string };
      }>;
    };
  };
  const made = await nextly.users.create({
    data: {
      email: "alice@example.com",
      password: "Password123!",
      name: "alice",
      isActive: true,
    },
  });
  return {
    notices: current.getService("noticesService") as NoticesService,
    alice: made.item.id,
  };
}

describe.each(getConfiguredTestDialects())(
  "The Inbox's clean-up windows (%s)",
  dialect => {
    /** The clock retention runs at; every age is counted back from it. */
    let now: Date;
    const daysAgo = (days: number) => new Date(now.getTime() - days * DAY);

    let notices: NoticesService;
    let alice: string;

    beforeEach(async () => {
      ({ notices, alice } = await boot(dialect));
      // Whole seconds: SQLite stores `created_at` to the second.
      now = new Date(Math.floor(Date.now() / 1000) * 1000);
    });

    /** Write a notice through the service and return its id. */
    async function record(
      kind: typeof assigned | typeof broken,
      subjectId: string,
      title = subjectId
    ): Promise<string> {
      const written = await notices.record({
        kind,
        userId: alice,
        subjectId,
        occurrence: "1",
        data: { title },
      });
      return written.id!;
    }

    /** Move a stored notice's times back to a controlled age. */
    async function age(
      id: string,
      times: Partial<
        Record<"createdAt" | "updatedAt" | "resolvedAt" | "doneAt", Date>
      >
    ): Promise<void> {
      const changed = await current!.adapter.updateCount(NOTICES_TABLE, times, {
        and: [{ column: "id", op: "=", value: id }],
      });
      expect(changed).toBe(1);
    }

    /** One retention pass at `now`, then the ids still stored. */
    async function keptAfterPass(): Promise<string[]> {
      const pass = await pruneNoticesSafely(
        { db: current!.adapter as never, now: () => now },
        20
      );
      expect(pass.started).toBe(true);
      const left = await current!.adapter.select<{ id: string }>(
        NOTICES_TABLE,
        {
          columns: ["id"],
          where: { and: [{ column: "userId", op: "=", value: alice }] },
        }
      );
      return left.map(row => row.id).sort();
    }

    it("keeps an item 89 days after it was recorded and deletes it at 91", async () => {
      const young = await record(assigned, "young");
      const old = await record(assigned, "old");
      await age(young, { createdAt: daysAgo(89), updatedAt: daysAgo(89) });
      await age(old, { createdAt: daysAgo(91), updatedAt: daysAgo(91) });

      expect(await keptAfterPass()).toEqual([young]);
    });

    it("counts a replaced item from its latest update, not its first record", async () => {
      const replaced = await record(assigned, "replaced");
      const stale = await record(assigned, "stale");
      // Each reported again with new content, which replaces the stored item.
      expect(await record(assigned, "replaced", "replaced again")).toBe(
        replaced
      );
      expect(await record(assigned, "stale", "stale again")).toBe(stale);
      // First recorded long ago; replaced 89 and 91 days ago.
      await age(replaced, { createdAt: daysAgo(400), updatedAt: daysAgo(89) });
      await age(stale, { createdAt: daysAgo(400), updatedAt: daysAgo(91) });

      expect(await keptAfterPass()).toEqual([replaced]);
    });

    it("keeps a Done item a year from when it was marked Done", async () => {
      const done364 = await record(assigned, "done-364");
      const done366 = await record(assigned, "done-366");
      expect(
        await notices.markDone({ userId: alice, ids: [done364, done366] })
      ).toBe(2);
      // Recorded long before either window; Done 364 and 366 days ago.
      for (const [id, doneDays] of [
        [done364, 364],
        [done366, 366],
      ] as const) {
        await age(id, {
          createdAt: daysAgo(500),
          updatedAt: daysAgo(500),
          doneAt: daysAgo(doneDays),
        });
      }

      expect(await keptAfterPass()).toEqual([done364]);
    });

    it("restarts the 90 days of an item brought back from Done", async () => {
      const restored = await record(assigned, "restored");
      expect(await notices.markDone({ userId: alice, ids: [restored] })).toBe(
        1
      );
      // Recorded 300 days ago and Done 200 days ago: kept only for being Done.
      await age(restored, {
        createdAt: daysAgo(300),
        updatedAt: daysAgo(300),
        doneAt: daysAgo(200),
      });
      expect(await notices.markUndone({ userId: alice, ids: [restored] })).toBe(
        1
      );

      expect(await keptAfterPass()).toEqual([restored]);
    });

    it("keeps an open alert older than a year", async () => {
      const open = await record(broken, "open");
      await age(open, { createdAt: daysAgo(400), updatedAt: daysAgo(400) });

      expect(await keptAfterPass()).toEqual([open]);
    });

    it("counts a fixed alert from the later of its last report and its fix", async () => {
      const fixedToday = await record(broken, "fixed-today");
      const fixed89 = await record(broken, "fixed-89");
      const fixed91 = await record(broken, "fixed-91");
      for (const subjectId of ["fixed-today", "fixed-89", "fixed-91"]) {
        await notices.resolve({ kind: broken, subjectId });
      }
      // Open 120 days and fixed just now: still shown, as fixed.
      await age(fixedToday, {
        createdAt: daysAgo(120),
        updatedAt: daysAgo(120),
      });
      await age(fixed89, {
        createdAt: daysAgo(200),
        updatedAt: daysAgo(200),
        resolvedAt: daysAgo(89),
      });
      await age(fixed91, {
        createdAt: daysAgo(200),
        updatedAt: daysAgo(200),
        resolvedAt: daysAgo(91),
      });

      expect(await keptAfterPass()).toEqual([fixed89, fixedToday].sort());
    });
  }
);

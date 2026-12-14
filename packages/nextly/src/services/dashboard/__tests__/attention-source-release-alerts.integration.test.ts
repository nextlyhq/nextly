/**
 * A release alert and the dashboard's Needs attention agree about whether a
 * release stopped or is overdue, before and after it is sorted.
 *
 * Both ask the releases area's one rule: the digest counts its Needs
 * attention tab, and the change that sorts a release marks its alert fixed by
 * that same rule. So while the release needs attention, the digest counts it
 * and the person's alert is open; once it is sorted, the digest leaves it out
 * and the alert is fixed in the table already, before anyone opens the Inbox.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { scheduleAsItStands } from "../../../domains/releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../../domains/releases/releases-repository";
import type { AttentionDigestItem } from "../../../domains/widgets/attention/digest-item";
import type { WidgetQuery } from "../../../domains/widgets/query";
import { sourceResolver } from "../../../domains/widgets/resolved-sources";
import { ATTENTION_SOURCE_ID } from "../../../domains/widgets/system-source-ids";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import type { ReadCaller } from "../readable-resources";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const DIGEST: WidgetQuery = {
  source: ATTENTION_SOURCE_ID,
  op: "list",
  limit: 50,
};

/** How many releases Needs attention counts for this reason, as `caller` reads it. */
async function needsAttention(
  caller: ReadCaller,
  reason: "stopped" | "overdue"
): Promise<number> {
  const resolve = sourceResolver(ATTENTION_SOURCE_ID);
  if (!resolve) throw new Error("system:attention is not registered");
  const result = await resolve(DIGEST, caller);
  if (result.op !== "list") throw new Error(result.op);
  const items = result.items as unknown as AttentionDigestItem[];
  const item = items.find(entry => entry.kind === reason);
  // A count it could not take is not a zero: refused, so a failure never
  // passes for "no longer needs attention".
  expect(item?.failed ?? false).toBe(false);
  return item?.count ?? 0;
}

/** Whether this person's alert about this release is open, straight from the table. */
async function alertOpen(
  t: TestNextly,
  userId: string,
  kind: string,
  releaseId: string
): Promise<boolean> {
  const [row] = await t.adapter.select<{ resolvedAt: unknown }>(NOTICES_TABLE, {
    columns: ["resolvedAt"],
    where: {
      and: [
        { column: "userId", op: "=", value: userId },
        { column: "kind", op: "=", value: kind },
        { column: "subjectId", op: "=", value: releaseId },
      ],
    },
  });
  if (row === undefined) throw new Error(`no ${kind} alert for ${userId}`);
  return row.resolvedAt === null;
}

describe.each(getConfiguredTestDialects())(
  "release alerts and Needs attention agree (%s)",
  (dialect: TestDialect) => {
    async function boot(): Promise<{
      t: TestNextly;
      admin: string;
      caller: ReadCaller;
    }> {
      current = await createTestNextly({ dialect });
      const admin = await superAdminUser(current, "ra-admin");
      return { t: current, admin, caller: { user: { id: admin } } };
    }

    it("for a stopped release, until it is resumed", async () => {
      const { t, admin, caller } = await boot();
      const repo = new ReleasesRepository(t.adapter);
      const release = await repo.createRelease({
        title: "Stopped",
        createdBy: admin,
      });
      const at = new Date(Date.now() - 30 * MINUTE);
      await scheduleAsItStands(repo, release.id, at, "UTC");
      expect(
        await repo.blockReleases([{ id: release.id, scheduledAt: at }])
      ).toEqual([release.id]);

      expect(await needsAttention(caller, "stopped")).toBe(1);
      expect(await alertOpen(t, admin, "releases.stopped", release.id)).toBe(
        true
      );

      expect(
        await scheduleAsItStands(
          repo,
          release.id,
          new Date(Date.now() + DAY),
          "UTC"
        )
      ).toBe(true);

      expect(await needsAttention(caller, "stopped")).toBe(0);
      expect(await alertOpen(t, admin, "releases.stopped", release.id)).toBe(
        false
      );
    });

    it("for an overdue release, until it is rescheduled", async () => {
      const { t, admin, caller } = await boot();
      const repo = new ReleasesRepository(t.adapter);
      const release = await repo.createRelease({
        title: "Overdue",
        createdBy: admin,
      });
      await scheduleAsItStands(
        repo,
        release.id,
        new Date(Date.now() - 60 * MINUTE),
        "UTC"
      );
      expect(await repo.recordOverdueReleases(new Date())).toBe(1);

      expect(await needsAttention(caller, "overdue")).toBe(1);
      expect(await alertOpen(t, admin, "releases.overdue", release.id)).toBe(
        true
      );

      expect(
        await scheduleAsItStands(
          repo,
          release.id,
          new Date(Date.now() + DAY),
          "UTC"
        )
      ).toBe(true);

      expect(await needsAttention(caller, "overdue")).toBe(0);
      expect(await alertOpen(t, admin, "releases.overdue", release.id)).toBe(
        false
      );
    });
  }
);

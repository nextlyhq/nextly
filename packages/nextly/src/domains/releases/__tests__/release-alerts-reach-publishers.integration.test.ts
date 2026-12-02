/**
 * Who a stopped or overdue release alerts, and the change that marks it fixed.
 *
 * The alert goes to the release's creator and to every person who may publish
 * releases, each their own row with its email handed on in the same
 * transaction, and to nobody who may only read releases. Once per occurrence:
 * the same stop or miss seen again adds nothing for anyone.
 *
 * Each change that sorts the release marks its alert fixed in its own
 * transaction, for everyone who received it: a stopped release resumed,
 * cancelled or published, an overdue one run, rescheduled or cancelled. The
 * rows are read straight from the table, before anyone opens the Inbox, so a
 * fix made only when the Inbox is read fails here. A second release still in
 * Needs attention keeps its alerts open, so a fix that closed every alert of
 * the kind fails too.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { grantTo } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection } from "../../../collections/config/define-collection";
import { text } from "../../../collections/fields";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { RELEASE_SCHEDULABLE_FROM } from "../../../schemas/releases/types";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { RELEASE_NOTICE_EMAIL_JOB } from "../release-notice-email";
import { ReleasesRepository } from "../releases-repository";
import { RELEASES_RESOURCE } from "../releases-resource";

import { seedLiveAuthor } from "./helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "./helpers/release-writes";

const SLUG = "posts";
const PAST = new Date("2020-01-01T09:00:00.000Z");
const FUTURE = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
const ZONE = "Europe/Berlin";

type AlertKind = "releases.stopped" | "releases.overdue";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: SLUG,
        status: true,
        access: { read: () => true, update: () => true },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
}

/**
 * The people of one site: its super-admin (the first account, who may do
 * anything, publishing releases included), a creator who may read releases
 * but not publish them, a second person who may publish them, and an editor
 * who may only read them.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const creator = await seedLiveAuthor(t);
  await grantTo(t, creator, "read", [RELEASES_RESOURCE]);
  const publisher = await seedLiveAuthor(t);
  await grantTo(t, publisher, "read", [RELEASES_RESOURCE]);
  await grantTo(t, publisher, "publish", [RELEASES_RESOURCE]);
  const reader = await seedLiveAuthor(t);
  await grantTo(t, reader, "read", [RELEASES_RESOURCE]);
  return { admin, creator, publisher, reader };
}

/** A release of one draft, created by `owner`, scheduled for `at`. */
async function scheduledRelease(
  t: TestNextly,
  owner: string,
  title: string,
  at: Date
): Promise<string> {
  const handler = t.getService("collectionsHandler") as CollectionsHandler;
  const created = await handler.createEntry(
    { collectionName: SLUG, overrideAccess: true },
    { title, status: "draft" }
  );
  const entryId = (created.data as { id?: string } | undefined)?.id;
  if (typeof entryId !== "string") throw new Error("no id from create");
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({ title, createdBy: owner });
  await repo.addMember(
    {
      releaseId: release.id,
      scopeKind: "collection",
      scopeSlug: SLUG,
      entryId,
      locale: null,
      action: "publish",
      createdBy: owner,
    },
    ANY_EDITABLE_STATE
  );
  await scheduleAsItStands(repo, release.id, at, ZONE);
  return release.id;
}

/** The release's revision and instant, as a caller that read it now has them. */
async function asItStands(repo: ReleasesRepository, id: string) {
  const [row] = await repo.findReleases({ ids: [id] });
  if (row?.scheduledAt == null) throw new Error(`no scheduled release ${id}`);
  return { id, revision: row.revision, scheduledAt: row.scheduledAt };
}

/** Stop a release as the drain stops a due one. */
async function stop(repo: ReleasesRepository, id: string): Promise<void> {
  expect(await repo.blockReleases([await asItStands(repo, id)])).toEqual([id]);
}

/** This release's alerts of one kind, straight from the table. */
async function alerts(t: TestNextly, kind: AlertKind, releaseId: string) {
  return t.adapter.select<{
    id: string;
    userId: string;
    occurrence: string;
    resolvedAt: Date | string | null;
  }>(NOTICES_TABLE, {
    columns: ["id", "userId", "occurrence", "resolvedAt"],
    where: {
      and: [
        { column: "kind", op: "=", value: kind },
        { column: "subjectId", op: "=", value: releaseId },
      ],
    },
  });
}

/** Who holds this release's alert of one kind, sorted. */
async function recipients(t: TestNextly, kind: AlertKind, releaseId: string) {
  return (await alerts(t, kind, releaseId)).map(row => row.userId).sort();
}

/** Whether every one of this release's alerts of one kind is fixed. */
async function fixed(t: TestNextly, kind: AlertKind, releaseId: string) {
  const rows = await alerts(t, kind, releaseId);
  expect(rows.length).toBeGreaterThan(0);
  return rows.every(row => row.resolvedAt !== null);
}

/** Whether every one of this release's alerts of one kind is still open. */
async function open(t: TestNextly, kind: AlertKind, releaseId: string) {
  const rows = await alerts(t, kind, releaseId);
  expect(rows.length).toBeGreaterThan(0);
  return rows.every(row => row.resolvedAt === null);
}

/** The notice ids the email jobs were handed, sorted. */
async function emailed(t: TestNextly): Promise<string[]> {
  const rows = await t.adapter.select<{ input: unknown }>("nextly_jobs", {
    columns: ["input"],
    where: {
      and: [{ column: "slug", op: "=", value: RELEASE_NOTICE_EMAIL_JOB }],
    },
  });
  return rows
    .map(row => {
      const input = (
        typeof row.input === "string" ? JSON.parse(row.input) : row.input
      ) as { noticeId: string };
      return input.noticeId;
    })
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "a release's alerts reach its creator and its publishers (%s)",
  dialect => {
    it("alerts the creator and each publisher when a release stops, each emailed, once per stop, and no reader", async () => {
      const t = await boot(dialect);
      const { admin, creator, publisher } = await people(t);
      const id = await scheduledRelease(t, creator, "Launch", PAST);
      const repo = new ReleasesRepository(t.adapter);

      await stop(repo, id);
      // The same stop seen again, as a later pass would see it.
      await repo.blockReleases([await asItStands(repo, id)]);

      expect(await recipients(t, "releases.stopped", id)).toEqual(
        [admin, creator, publisher].sort()
      );
      const rows = await alerts(t, "releases.stopped", id);
      expect(await emailed(t)).toEqual(rows.map(row => row.id).sort());
    });

    it("alerts the creator and each publisher when a release misses its time, each emailed, once per miss, and no reader", async () => {
      const t = await boot(dialect);
      const { admin, creator, publisher } = await people(t);
      const id = await scheduledRelease(t, creator, "Launch", PAST);
      const repo = new ReleasesRepository(t.adapter);

      expect(await repo.recordOverdueReleases(new Date())).toBe(3);
      expect(await repo.recordOverdueReleases(new Date())).toBe(0);

      expect(await recipients(t, "releases.overdue", id)).toEqual(
        [admin, creator, publisher].sort()
      );
      const rows = await alerts(t, "releases.overdue", id);
      expect(rows.every(row => row.occurrence === PAST.toISOString())).toBe(
        true
      );
      expect(await emailed(t)).toEqual(rows.map(row => row.id).sort());
    });

    it("tells a publisher given the permission after the creator was told, on the next pass", async () => {
      const t = await boot(dialect);
      const { admin, creator, publisher, reader } = await people(t);
      const id = await scheduledRelease(t, creator, "Launch", PAST);
      const repo = new ReleasesRepository(t.adapter);
      expect(await repo.recordOverdueReleases(new Date())).toBe(3);

      await grantTo(t, reader, "publish", [RELEASES_RESOURCE]);

      expect(await repo.recordOverdueReleases(new Date())).toBe(1);
      expect(await recipients(t, "releases.overdue", id)).toEqual(
        [admin, creator, publisher, reader].sort()
      );
    });

    it("alerts the creator and each publisher when a runner catches up late, fixed at once as it ran", async () => {
      const t = await boot(dialect);
      const { admin, creator, publisher } = await people(t);
      const id = await scheduledRelease(t, creator, "Launch", PAST);
      const repo = new ReleasesRepository(t.adapter);

      expect(
        await repo.markReleasesPublished(
          [await asItStands(repo, id)],
          new Date()
        )
      ).toEqual([id]);

      expect(await recipients(t, "releases.overdue", id)).toEqual(
        [admin, creator, publisher].sort()
      );
      expect(await fixed(t, "releases.overdue", id)).toBe(true);
      const rows = await alerts(t, "releases.overdue", id);
      expect(await emailed(t)).toEqual(rows.map(row => row.id).sort());
    });

    describe("a stopped release's alert is fixed by the change that sorts it", () => {
      async function stoppedPair(t: TestNextly) {
        const { creator } = await people(t);
        const id = await scheduledRelease(t, creator, "Launch", PAST);
        const other = await scheduledRelease(t, creator, "Sale", PAST);
        const repo = new ReleasesRepository(t.adapter);
        await stop(repo, id);
        await stop(repo, other);
        expect(await open(t, "releases.stopped", id)).toBe(true);
        return { repo, id, other };
      }

      it("resumed", async () => {
        const t = await boot(dialect);
        const { repo, id, other } = await stoppedPair(t);

        expect(await scheduleAsItStands(repo, id, FUTURE, ZONE)).toBe(true);

        expect(await fixed(t, "releases.stopped", id)).toBe(true);
        expect(await open(t, "releases.stopped", other)).toBe(true);
      });

      it("cancelled", async () => {
        const t = await boot(dialect);
        const { repo, id, other } = await stoppedPair(t);

        expect(await repo.cancelRelease(id)).toBe(true);

        expect(await fixed(t, "releases.stopped", id)).toBe(true);
        expect(await open(t, "releases.stopped", other)).toBe(true);
      });

      it("published with Publish now", async () => {
        const t = await boot(dialect);
        const { repo, id, other } = await stoppedPair(t);
        const { revision } = await asItStands(repo, id);

        expect(
          await repo.scheduleRelease(
            id,
            new Date(),
            ZONE,
            RELEASE_SCHEDULABLE_FROM,
            revision,
            undefined,
            "publish-now"
          )
        ).toBe(true);

        expect(await fixed(t, "releases.stopped", id)).toBe(true);
        expect(await open(t, "releases.stopped", other)).toBe(true);
      });

      it("but not by a move that leaves it stopped", async () => {
        const t = await boot(dialect);
        const { repo, id } = await stoppedPair(t);

        // Renamed: a change to the release, not to why it needs attention.
        expect(
          await repo.updateReleaseDetails(id, { title: "Launch 2" })
        ).not.toBeNull();

        expect(await open(t, "releases.stopped", id)).toBe(true);
      });
    });

    describe("an overdue release's alert is fixed by the change that sorts it", () => {
      async function overduePair(t: TestNextly) {
        const { creator } = await people(t);
        const id = await scheduledRelease(t, creator, "Launch", PAST);
        const other = await scheduledRelease(t, creator, "Sale", PAST);
        const repo = new ReleasesRepository(t.adapter);
        // Who is told is the tests above; here, that both are told at all.
        expect(await repo.recordOverdueReleases(new Date())).toBeGreaterThan(0);
        expect(await open(t, "releases.overdue", id)).toBe(true);
        expect(await open(t, "releases.overdue", other)).toBe(true);
        return { repo, id, other };
      }

      it("run", async () => {
        const t = await boot(dialect);
        const { repo, id, other } = await overduePair(t);

        expect(
          await repo.markReleasesPublished(
            [await asItStands(repo, id)],
            new Date()
          )
        ).toEqual([id]);

        expect(await fixed(t, "releases.overdue", id)).toBe(true);
        expect(await open(t, "releases.overdue", other)).toBe(true);
      });

      it("rescheduled", async () => {
        const t = await boot(dialect);
        const { repo, id, other } = await overduePair(t);

        expect(await scheduleAsItStands(repo, id, FUTURE, ZONE)).toBe(true);

        expect(await fixed(t, "releases.overdue", id)).toBe(true);
        expect(await open(t, "releases.overdue", other)).toBe(true);
      });

      it("cancelled", async () => {
        const t = await boot(dialect);
        const { repo, id, other } = await overduePair(t);

        expect(await repo.cancelRelease(id)).toBe(true);

        expect(await fixed(t, "releases.overdue", id)).toBe(true);
        expect(await open(t, "releases.overdue", other)).toBe(true);
      });

      it("but not by a reschedule to another time already past", async () => {
        const t = await boot(dialect);
        const { repo, id } = await overduePair(t);

        // Still overdue by the Releases page's rule, so still an open alert.
        const earlier = new Date(PAST.getTime() - 24 * 60 * 60 * 1000);
        expect(await scheduleAsItStands(repo, id, earlier, ZONE)).toBe(true);

        expect(await open(t, "releases.overdue", id)).toBe(true);
      });
    });
  }
);

/**
 * A release alert is fixed by the Releases page's own rule: the core release
 * kinds' `resolve`, run against real releases.
 *
 * The other alert tests use a kind whose `resolve` the test answers; this one
 * asks the real check, so an inverted answer (closing the releases still in
 * Needs attention and keeping the sorted ones open) or the wrong reason fails
 * here. A release stays an open, critical alert while it is overdue, however
 * often it is read, and is fixed on the first read after it leaves Needs
 * attention, for its alert alone. A fixed alert no longer counts as unread,
 * though it keeps its read state.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { defineCollection } from "../../../collections/config/define-collection";
import { text } from "../../../collections/fields";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";
import { consoleLogger } from "../../../shared/types";
import { JOBS_LAST_PASS_STARTED_AT_KEY } from "../../health/scheduled-work-times";
import { MetaService } from "../../meta/services/meta-service";
import type { NoticesService } from "../notices-service";

const SLUG = "posts";
const PAST = new Date("2020-01-01T09:00:00.000Z");
const FUTURE = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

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

/** A release of one draft, owned by `owner`, scheduled for `at`. */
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
  await scheduleAsItStands(repo, release.id, at, "Europe/Berlin");
  return release.id;
}

describe.each(getConfiguredTestDialects())(
  "release alerts fixed by the Releases page's rule (%s)",
  dialect => {
    it("keeps an overdue release's alert open and critical while it is overdue, and fixes it on the first read after it is cancelled", async () => {
      const t = await boot(dialect);
      // The site's first account is its super-admin, who may read releases.
      const owner = await seedLiveAuthor(t);
      const cancelled = await scheduledRelease(t, owner, "Launch", PAST);
      const late = await scheduledRelease(t, owner, "Sale", PAST);
      const repo = new ReleasesRepository(t.adapter);
      expect(await repo.recordOverdueReleases(new Date())).toBe(2);
      // A jobs pass just started, as one does when it records overdue
      // releases: scheduled work is running, so the only alerts here are
      // the releases' own, not the one a stopped queue raises.
      await new MetaService(t.adapter, consoleLogger).set(
        JOBS_LAST_PASS_STARTED_AT_KEY,
        new Date().toISOString()
      );
      const notices = t.getService("noticesService") as NoticesService;

      // Read twice while both are overdue: the check keeps both open.
      for (let read = 0; read < 2; read += 1) {
        expect(await notices.counts(owner)).toMatchObject({
          alerts: 2,
          critical: 2,
        });
      }
      const open = await notices.find({
        userId: owner,
        tab: "alerts",
        open: true,
      });
      expect(open.rows.map(row => row.subject.id).sort()).toEqual(
        [cancelled, late].sort()
      );
      expect(open.rows.every(row => row.critical)).toBe(true);

      expect(await repo.cancelRelease(cancelled)).toBe(true);

      // The first read after the cancel fixes that alert, and only it.
      expect(await notices.counts(owner)).toMatchObject({
        alerts: 1,
        critical: 1,
      });
      const all = await notices.find({ userId: owner, tab: "alerts" });
      const bySubject = new Map(all.rows.map(row => [row.subject.id, row]));
      expect(bySubject.get(cancelled)?.resolvedAt).toBeInstanceOf(Date);
      expect(bySubject.get(late)?.resolvedAt).toBeNull();
      const stillOpen = await notices.find({
        userId: owner,
        tab: "alerts",
        open: true,
      });
      expect(stillOpen.rows.map(row => row.subject.id)).toEqual([late]);
    });

    it("leaves nothing unread when a release stops and is resumed before its owner reads", async () => {
      const t = await boot(dialect);
      const owner = await seedLiveAuthor(t);
      const id = await scheduledRelease(t, owner, "Launch", PAST);
      const repo = new ReleasesRepository(t.adapter);
      const [row] = await repo.findReleases({ ids: [id] });
      // Stopped as the drain stops a due release, which tells its owner.
      expect(
        await repo.blockReleases([
          {
            id,
            revision: row!.revision,
            scheduledAt: row!.scheduledAt ?? PAST,
          },
        ])
      ).toHaveLength(1);
      const notices = t.getService("noticesService") as NoticesService;
      expect(await notices.counts(owner)).toEqual({
        total: 1,
        forYou: 0,
        alerts: 1,
        critical: 1,
      });

      // Resumed: scheduled again, for later, before the owner looks.
      expect(await scheduleAsItStands(repo, id, FUTURE, "Europe/Berlin")).toBe(
        true
      );

      // Fixed and so not counted, though nobody read it: it keeps its state.
      expect(await notices.counts(owner)).toEqual({
        total: 0,
        forYou: 0,
        alerts: 0,
        critical: 0,
      });
      const [kept] = (await notices.find({ userId: owner, tab: "alerts" }))
        .rows;
      expect(kept).toMatchObject({ readAt: null, kind: "releases.stopped" });
      expect(kept?.resolvedAt).toBeInstanceOf(Date);
    });
  }
);

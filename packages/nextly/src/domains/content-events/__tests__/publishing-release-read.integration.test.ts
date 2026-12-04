/**
 * What a document's history read says of a release that published it.
 *
 * The event names the release as its actor. Beside it the read says whether
 * the release's name may link to it, which it may while the release exists and
 * the reader may read releases, and who started the run: the person who
 * scheduled it, or who pressed Publish now, from the release's own events. A
 * reader who may not read releases is given the recorded name alone, and none
 * of the release's events are read for them.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection } from "../../../collections/config/define-collection";
import { text } from "../../../collections/fields";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import { RELEASE_SCHEDULABLE_FROM } from "../../../schemas/releases/types";
import { setActive } from "../../releases/__tests__/helpers/live-author";
import { ANY_EDITABLE_STATE } from "../../releases/__tests__/helpers/release-writes";
import {
  RELEASE_MEMBERS_TABLE,
  RELEASES_TABLE,
} from "../../releases/release-tables";
import { ReleasesRepository } from "../../releases/releases-repository";
import { ContentEventsRepository } from "../repository";

import { recordAsACaller } from "./record-as-a-caller";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const POSTS = "posts";
const PAST = new Date("2020-01-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const SECRET = "publishing-release-read-secret-made-for-this-file-01";

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
}

/** The instance's first user, its super admin, named `name`. */
async function firstUser(t: TestNextly, name: string): Promise<string> {
  const created = (await t.nextly.users.create({
    email: "publisher@example.com",
    password: "Str0ng!Passw0rd#2026",
    data: { name },
  })) as unknown as { item?: { id?: string }; id?: string };
  const id = created.item?.id ?? created.id;
  if (typeof id !== "string") throw new Error("no id for the first user");
  // A user created through the Direct API lands inactive.
  await setActive(t, id, true);
  return id;
}

async function draft(t: TestNextly): Promise<string> {
  const created = await (
    t.getService("collectionsHandler") as CollectionsHandler
  ).createEntry(
    { collectionName: POSTS, overrideAccess: true },
    { title: "Post", status: "draft" }
  );
  const id = (created.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") throw new Error("no id from create");
  return id;
}

/** A release taking `entryId` live, written by `author`. */
async function releaseOf(
  t: TestNextly,
  author: string,
  entryId: string,
  title: string
): Promise<string> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({ title, createdBy: author });
  await repo.addMember(
    {
      releaseId: release.id,
      scopeKind: "collection",
      scopeSlug: POSTS,
      entryId,
      locale: null,
      action: "publish",
      createdBy: author,
    },
    ANY_EDITABLE_STATE
  );
  return release.id;
}

/** Schedule the release as `by`, as their own scheduling records it. */
async function scheduleAs(
  t: TestNextly,
  id: string,
  at: Date,
  by: string
): Promise<void> {
  const repo = new ReleasesRepository(t.adapter);
  const [row] = await repo.findReleases({ ids: [id] });
  if (row === undefined) throw new Error("no release to schedule");
  await repo.scheduleRelease(
    id,
    at,
    "UTC",
    RELEASE_SCHEDULABLE_FROM,
    row.revision,
    { kind: "person", userId: by }
  );
}

async function runScheduledPass(t: TestNextly): Promise<void> {
  await runJobsPass(t.adapter, container.get<JobRegistry>("jobRegistry"), {
    retentionMs: null,
  });
}

/** The document's published events, as `userId` reads its history. */
async function publishedAsReadBy(
  t: TestNextly,
  entryId: string,
  userId: string
) {
  const { items } = await t.nextly.contentEvents.list({
    subject: { kind: "collection", slug: POSTS, id: entryId },
    user: { id: userId },
    overrideAccess: false,
    limit: 100,
  });
  return items.filter(event => event.kind === "published");
}

describe.each(getConfiguredTestDialects())(
  "a document's history read of a release's publish (%s)",
  dialect => {
    it("says who scheduled the run, and links a release that exists", async () => {
      const t = await boot(dialect);
      const ali = await firstUser(t, "Ali Hassan");
      const post = await draft(t);
      const id = await releaseOf(t, ali, post, "Autumn launch");
      await scheduleAs(t, id, PAST, ali);
      await runScheduledPass(t);

      const [event] = await publishedAsReadBy(t, post, ali);

      expect(event).toMatchObject({
        actorKind: "release",
        actorId: id,
        actorName: "Autumn launch",
        release: {
          link: true,
          startedBy: { how: "scheduled", name: "Ali Hassan" },
        },
      });
    });

    it("says who pressed Publish now", async () => {
      const t = await boot(dialect);
      const dev = await firstUser(t, "Dev User");
      const post = await draft(t);
      const id = await releaseOf(t, dev, post, "Spring launch");
      await scheduleAs(t, id, new Date(Date.now() + 7 * DAY), dev);

      await t.nextly.releases.publishNow({
        id,
        userId: dev,
        overrideAccess: false,
      });

      const [event] = await publishedAsReadBy(t, post, dev);
      expect(event?.release).toEqual({
        link: true,
        startedBy: { how: "publish-now", name: "Dev User" },
      });
    });

    it("keeps the recorded name of a release since deleted, without a link", async () => {
      const t = await boot(dialect);
      const ali = await firstUser(t, "Ali Hassan");
      const post = await draft(t);
      const id = await releaseOf(t, ali, post, "Autumn launch");
      await scheduleAs(t, id, PAST, ali);
      await runScheduledPass(t);

      // Releases keeps a release that ran as a record and will not delete it,
      // so the row is removed here directly: a release gone by any means.
      const ofIt = {
        and: [{ column: "releaseId", op: "=" as const, value: id }],
      };
      await t.adapter.delete(RELEASE_MEMBERS_TABLE, ofIt);
      await t.adapter.delete(RELEASES_TABLE, {
        and: [{ column: "id", op: "=", value: id }],
      });

      const [event] = await publishedAsReadBy(t, post, ali);
      expect(event).toMatchObject({
        actorKind: "release",
        actorName: "Autumn launch",
        release: { link: false },
      });
    });

    it("gives a reader who may not read releases the name alone, reading none of its events", async () => {
      const t = await boot(dialect);
      const ali = await firstUser(t, "Ali Hassan");
      const reader = await userWhoMay(t, "posts-reader", "read", [POSTS]);
      const post = await draft(t);
      const id = await releaseOf(t, ali, post, "Autumn launch");
      await scheduleAs(t, id, PAST, ali);
      await runScheduledPass(t);
      const reads = vi.spyOn(
        ContentEventsRepository.prototype,
        "listForSubject"
      );

      const [event] = await publishedAsReadBy(t, post, reader);

      expect(event).toMatchObject({
        actorKind: "release",
        actorId: id,
        actorName: "Autumn launch",
        release: { link: false, startedBy: null },
      });
      expect(
        reads.mock.calls.filter(([subject]) => subject.kind === "release")
      ).toEqual([]);
    });

    it("does not name a Publish now pressed after the publish as who started it", async () => {
      const t = await boot(dialect);
      const ali = await firstUser(t, "Ali Hassan");
      const post = await draft(t);
      const id = await releaseOf(t, ali, post, "Autumn launch");
      await scheduleAs(t, id, PAST, ali);
      await runScheduledPass(t);
      // Recorded right after the run's publish: on SQLite, which keeps whole
      // seconds, usually in the same second, so only the order of the two
      // events tells them apart.
      await recordAsACaller(
        t,
        dialect,
        {
          subject: { kind: "release", id },
          kind: "release-publish-now",
          actor: { kind: "person", id: ali, name: "Dev User" },
        },
        [SECRET]
      );

      const [event] = await publishedAsReadBy(t, post, ali);

      expect(event?.release?.startedBy).toEqual({
        how: "scheduled",
        name: "Ali Hassan",
      });
    });

    it("reads each release on a page once, however many of its events the page holds", async () => {
      const t = await boot(dialect);
      const ali = await firstUser(t, "Ali Hassan");
      const post = await draft(t);
      const id = await releaseOf(t, ali, post, "Autumn launch");
      await scheduleAs(t, id, PAST, ali);
      await runScheduledPass(t);
      // A second event of the same release on this document's page.
      await recordAsACaller(
        t,
        dialect,
        {
          subject: { kind: "collection", slug: POSTS, id: post },
          kind: "published",
          actor: { kind: "release", id, name: "Autumn launch" },
          toState: "published",
        },
        [SECRET]
      );
      const reads = vi.spyOn(
        ContentEventsRepository.prototype,
        "listForSubject"
      );

      const events = await publishedAsReadBy(t, post, ali);

      expect(events).toHaveLength(2);
      for (const event of events) {
        expect(event.release?.startedBy).toEqual({
          how: "scheduled",
          name: "Ali Hassan",
        });
      }
      expect(
        reads.mock.calls.filter(([subject]) => subject.kind === "release")
      ).toHaveLength(1);
    });
  }
);

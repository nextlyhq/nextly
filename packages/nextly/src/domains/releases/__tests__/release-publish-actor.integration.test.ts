/**
 * A document a release publishes names the release in its history.
 *
 * A release's run writes each document as the document's author, through the
 * ordinary publish path, and that is unchanged. What the document's history
 * records as having published it is the release itself: its id, and its name
 * at that moment, on the published (or unpublished) event the write records
 * in its own transaction. Proved for both ways a release runs, Publish now and
 * its scheduled run, by reading each document's events afterwards.
 *
 * The release is named only on the documents it is writing: a document a hook
 * writes during the run keeps its own actor, and a publish the write refused
 * or a hook rewrote records no event naming the release.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { afterEach, describe, expect, it } from "vitest";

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
import { ReleasesRepository } from "../releases-repository";

import { seedLiveAuthor } from "./helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "./helpers/release-writes";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  during = null;
  attempts = 0;
});

const POSTS = "posts";
const NOTES = "notes";
const PAST = new Date("2020-01-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const OPEN = {
  read: () => true,
  create: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};

/**
 * What a post's hooks do during a case: nothing, publish a note from
 * `afterChange`, or turn a publish back into a draft or refuse it from
 * `beforeChange`. Set by a case once its fixtures are written.
 */
let during:
  | { kind: "publish-note"; noteId: string }
  | { kind: "rewrite" }
  | { kind: "refuse" }
  | null = null;

/**
 * How many publishes reached the post's `beforeChange` while a case's hook
 * was armed: proof the run got as far as the write it then refused.
 */
let attempts = 0;

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        access: OPEN,
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) => {
              if (data?.status !== "published") return data;
              if (during !== null) attempts += 1;
              if (during?.kind === "rewrite") {
                return { ...data, status: "draft" };
              }
              if (during?.kind === "refuse") {
                throw new Error("this post may not go live");
              }
              return data;
            },
          ],
          afterChange: [
            async () => {
              if (during?.kind !== "publish-note") return;
              const { noteId } = during;
              // Once: the note's own write must not run this again.
              during = null;
              await handlerOf(current!).updateEntry(
                {
                  collectionName: NOTES,
                  entryId: noteId,
                  overrideAccess: true,
                },
                // Overwriting: a write a hook makes during the run is judged
                // by version, as any other write is.
                { status: "published", _overwrite: true }
              );
            },
          ],
        },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: NOTES,
        status: true,
        access: OPEN,
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
}

const handlerOf = (t: TestNextly): CollectionsHandler =>
  t.getService("collectionsHandler") as CollectionsHandler;

async function create(
  t: TestNextly,
  collection: string,
  title: string,
  status: "draft" | "published" = "draft"
): Promise<string> {
  const created = await handlerOf(t).createEntry(
    { collectionName: collection, overrideAccess: true },
    { title, status }
  );
  const id = (created.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") throw new Error("no id from create");
  return id;
}

/** A release taking each document live (or down), added by `author`. */
async function releaseOf(
  t: TestNextly,
  author: string,
  title: string,
  members: readonly { id: string; action: "publish" | "unpublish" }[]
): Promise<string> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({ title, createdBy: author });
  for (const member of members) {
    await repo.addMember(
      {
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: POSTS,
        entryId: member.id,
        locale: null,
        action: member.action,
        createdBy: author,
      },
      ANY_EDITABLE_STATE
    );
  }
  return release.id;
}

/** The document's status-move events, newest first, with their actors. */
async function moves(t: TestNextly, collection: string, id: string) {
  const { items } = await t.nextly.contentEvents.list({
    subject: { kind: "collection", slug: collection, id },
    limit: 100,
  });
  return items
    .filter(({ kind }) => kind === "published" || kind === "unpublished")
    .map(({ kind, toState, actorKind, actorId, actorName }) => ({
      kind,
      toState,
      actorKind,
      actorId,
      actorName,
    }));
}

/** A scheduled run: the releases drain, through the installation's own jobs pass. */
async function runScheduledPass(): Promise<void> {
  await runJobsPass(
    current!.adapter,
    container.get<JobRegistry>("jobRegistry"),
    { retentionMs: null }
  );
}

describe.each(getConfiguredTestDialects())(
  "a release's publish in a document's history (%s)",
  dialect => {
    it("names the release on each document Publish now published", async () => {
      const t = await boot(dialect);
      const author = await seedLiveAuthor(t);
      const a = await create(t, POSTS, "First");
      const b = await create(t, POSTS, "Second");
      const id = await releaseOf(t, author, "Spring launch", [
        { id: a, action: "publish" },
        { id: b, action: "publish" },
      ]);
      await scheduleAsItStands(
        new ReleasesRepository(t.adapter),
        id,
        new Date(Date.now() + 7 * DAY),
        "UTC"
      );

      const ran = await t.nextly.releases.publishNow({ id });

      expect(ran.state).toBe("published");
      for (const doc of [a, b]) {
        expect(await moves(t, POSTS, doc)).toEqual([
          {
            kind: "published",
            toState: "published",
            actorKind: "release",
            actorId: id,
            actorName: "Spring launch",
          },
        ]);
      }
    });

    it("names the release on what its scheduled run published and took down", async () => {
      const t = await boot(dialect);
      const author = await seedLiveAuthor(t);
      const up = await create(t, POSTS, "Goes up");
      const down = await create(t, POSTS, "Comes down", "published");
      const id = await releaseOf(t, author, "Autumn launch", [
        { id: up, action: "publish" },
        { id: down, action: "unpublish" },
      ]);
      await scheduleAsItStands(
        new ReleasesRepository(t.adapter),
        id,
        PAST,
        "UTC"
      );

      await runScheduledPass();

      expect(await t.nextly.releases.findByID({ id })).toMatchObject({
        state: "published",
      });
      const release = {
        actorKind: "release",
        actorId: id,
        actorName: "Autumn launch",
      };
      expect(await moves(t, POSTS, up)).toEqual([
        { kind: "published", toState: "published", ...release },
      ]);
      // Newest first: the release's withdrawal over the create's publish,
      // which keeps its own actor.
      const downMoves = await moves(t, POSTS, down);
      expect(downMoves[0]).toEqual({
        kind: "unpublished",
        toState: "draft",
        ...release,
      });
      expect(downMoves.slice(1).map(m => m.actorKind)).not.toContain("release");
    });

    it("keeps the name the release had when it ran", async () => {
      const t = await boot(dialect);
      const author = await seedLiveAuthor(t);
      const a = await create(t, POSTS, "Kept");
      const repo = new ReleasesRepository(t.adapter);
      const id = await releaseOf(t, author, "Winter launch", [
        { id: a, action: "publish" },
      ]);
      await scheduleAsItStands(repo, id, PAST, "UTC");
      await runScheduledPass();

      await repo.updateReleaseDetails(id, { title: "Renamed since" });

      expect((await moves(t, POSTS, a))[0]?.actorName).toBe("Winter launch");
    });

    it("leaves a document a hook writes during the run its own actor", async () => {
      const t = await boot(dialect);
      const author = await seedLiveAuthor(t);
      const post = await create(t, POSTS, "Post");
      const note = await create(t, NOTES, "Note");
      const id = await releaseOf(t, author, "Spring launch", [
        { id: post, action: "publish" },
      ]);
      await scheduleAsItStands(
        new ReleasesRepository(t.adapter),
        id,
        PAST,
        "UTC"
      );
      during = { kind: "publish-note", noteId: note };

      await runScheduledPass();

      expect((await moves(t, POSTS, post))[0]?.actorKind).toBe("release");
      // The note was published inside the run, by its hook, so it is in the
      // release's call; it is not the document the release is writing.
      const noteMoves = await moves(t, NOTES, note);
      expect(noteMoves).toHaveLength(1);
      expect(noteMoves[0]).toMatchObject({ kind: "published" });
      expect(noteMoves[0]?.actorKind).not.toBe("release");
    });

    it.each([
      ["a hook turned back into a draft", "rewrite" as const],
      ["the write refused", "refuse" as const],
    ])(
      "records no event naming the release for a publish %s",
      async (_case, kind) => {
        const t = await boot(dialect);
        const author = await seedLiveAuthor(t);
        const a = await create(t, POSTS, "Held");
        const id = await releaseOf(t, author, "Spring launch", [
          { id: a, action: "publish" },
        ]);
        await scheduleAsItStands(
          new ReleasesRepository(t.adapter),
          id,
          PAST,
          "UTC"
        );
        during = { kind };

        await runScheduledPass();

        // The run reached the write, which the hook then refused or rewrote.
        expect(attempts).toBeGreaterThan(0);
        expect(await moves(t, POSTS, a)).toEqual([]);
      }
    );
  }
);

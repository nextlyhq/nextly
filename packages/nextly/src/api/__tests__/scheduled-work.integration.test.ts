/**
 * `GET /api/scheduled-work` through the real catch-all handler, real sessions
 * and a real database, with no runner at all: what each reader is told while
 * a scheduled release has been missed.
 *
 * - A super-admin and a person who may manage background jobs: the level,
 *   the last pass ("never") and how many releases were missed.
 * - A person who may read releases: the level alone.
 * - A person who may read the scheduled document, but neither releases nor
 *   jobs: that document's warning with the document, and nothing else; no
 *   warning for a document no release holds.
 * - Anyone else, with or without a document: no answer.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineCollection, text } from "../../config";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../domains/releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../domains/releases/releases-repository";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { sanitizeConfig } from "../../shared/types/config";

// Prefixed for this file: on PostgreSQL and MySQL the tables outlive a run.
const POSTS = "swk_posts";
const OTHER = "swk_other";

const collections = [
  defineCollection({ slug: POSTS, fields: [text({ name: "title" })] }),
  defineCollection({ slug: OTHER, fields: [text({ name: "title" })] }),
];

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function sessionOf(userId: string): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.com`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return `nextly_session=${token}`;
}

/** The document a query names, as the admin sends it. */
interface Doc {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  entryId: string;
}

/** `GET /api/scheduled-work` as `userId`, naming `document` when given. */
async function ask(
  userId: string,
  document?: Doc
): Promise<{ status: number; body: Record<string, unknown> }> {
  const query =
    document === undefined ? "" : `?${new URLSearchParams({ ...document })}`;
  const response = await createDynamicHandlers({
    config: sanitizeConfig({ collections }),
  }).GET(
    new Request(`http://localhost/api/scheduled-work${query}`, {
      headers: { cookie: await sessionOf(userId) },
    }),
    { params: Promise.resolve({ params: ["scheduled-work"] }) }
  );
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const minutes = (n: number): number => n * 60_000;

describe.each(getConfiguredTestDialects())(
  "GET /api/scheduled-work (%s)",
  (dialect: TestDialect) => {
    /**
     * A site with no runner whose one release, holding a post, was due half
     * an hour ago, and a second post no release holds; with a reader of each
     * kind.
     */
    async function boot() {
      // A test run is not `next dev`, so the answer is worked out as on a
      // production server, and nothing records a first start to give grace.
      current = await createTestNextly({ dialect, collections });
      const t = current;
      const create = async (collection: string) => {
        const created = (await t.nextly.create({
          collection: collection as never,
          data: { title: "Winter menu" } as never,
        })) as unknown as { item?: { id?: string }; id?: string };
        return String(created.item?.id ?? created.id);
      };
      const scheduledPost = await create(POSTS);
      const otherPost = await create(POSTS);
      const elsewhere = await create(OTHER);

      const repo = new ReleasesRepository(t.adapter);
      const release = await repo.createRelease({
        title: "Winter launch",
        kind: "release",
      });
      for (const [slug, entryId] of [
        [POSTS, scheduledPost],
        [OTHER, elsewhere],
      ]) {
        await repo.addMember(
          {
            releaseId: release.id,
            scopeKind: "collection",
            scopeSlug: slug,
            entryId,
            locale: null,
            action: "publish",
          },
          ANY_EDITABLE_STATE
        );
      }
      expect(
        await scheduleAsItStands(
          repo,
          release.id,
          new Date(Date.now() - minutes(30)),
          "UTC"
        )
      ).toBe(true);

      return {
        t,
        admin: await superAdminUser(t, "swk-admin"),
        operator: await userWhoMay(t, "swk-operator", "manage", [
          "background-jobs",
        ]),
        releaseReader: await userWhoMay(t, "swk-releases", "read", [
          "content-releases",
        ]),
        editor: await userWhoMay(t, "swk-editor", "read", [POSTS]),
        nobody: await userWhoMay(t, "swk-nobody", "read", [OTHER]),
        scheduled: {
          scopeKind: "collection",
          scopeSlug: POSTS,
          entryId: scheduledPost,
        } satisfies Doc,
        unscheduled: {
          scopeKind: "collection",
          scopeSlug: POSTS,
          entryId: otherPost,
        } satisfies Doc,
        elsewhere: {
          scopeKind: "collection",
          scopeSlug: OTHER,
          entryId: elsewhere,
        } satisfies Doc,
      };
    }

    it("tells a super-admin and a job manager the level, the last pass and the missed count", async () => {
      const { admin, operator } = await boot();
      const full = {
        access: "manage",
        level: "not-running",
        lastPassStartedAt: null,
        missedReleases: 1,
      };
      expect(await ask(admin)).toEqual({ status: 200, body: full });
      expect(await ask(operator)).toEqual({ status: 200, body: full });
    });

    it("tells a release reader only whether scheduled publishing is late or not running", async () => {
      const { releaseReader, scheduled } = await boot();
      const only = { access: "releases", level: "not-running" };
      expect(await ask(releaseReader)).toEqual({ status: 200, body: only });
      // A document named changes nothing: the release reader's answer
      // already covers every scheduled release.
      expect(await ask(releaseReader, scheduled)).toEqual({
        status: 200,
        body: only,
      });
    });

    it("gives a reader of the scheduled document, and nothing else, only that document's warning", async () => {
      const { editor, scheduled, unscheduled } = await boot();
      expect(await ask(editor, scheduled)).toEqual({
        status: 200,
        body: { access: "document", document: scheduled, delayed: true },
      });
      // The control: a post they may read that no release holds is not
      // delayed, so the warning is about the scheduled one.
      expect(await ask(editor, unscheduled)).toEqual({
        status: 200,
        body: { access: "document", document: unscheduled, delayed: false },
      });
    });

    it("answers anyone else nothing, with a document or without", async () => {
      const { editor, nobody, scheduled, elsewhere } = await boot();
      // No document named: a document reader has nothing to be told about.
      expect((await ask(editor)).status).toBe(403);
      // A scheduled document they may not read: the same refusal.
      expect((await ask(nobody, scheduled)).status).toBe(403);
      expect((await ask(editor, elsewhere)).status).toBe(403);
      expect((await ask(nobody)).status).toBe(403);
      // The control: the same person is answered for a scheduled document
      // they may read, so the refusal above is about access.
      expect((await ask(nobody, elsewhere)).body).toEqual({
        access: "document",
        document: elsewhere,
        delayed: true,
      });
    });

    it("refuses a document named in part", async () => {
      const { admin, scheduled } = await boot();
      const response = await createDynamicHandlers({
        config: sanitizeConfig({ collections }),
      }).GET(
        new Request(
          `http://localhost/api/scheduled-work?scopeSlug=${scheduled.scopeSlug}`,
          { headers: { cookie: await sessionOf(admin) } }
        ),
        { params: Promise.resolve({ params: ["scheduled-work"] }) }
      );
      expect(response.status).toBe(400);
    });
  }
);

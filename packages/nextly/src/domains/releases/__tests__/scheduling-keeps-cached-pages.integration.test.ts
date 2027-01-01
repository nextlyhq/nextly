/**
 * Setting, moving or calling off a date still to come expires no cached page,
 * as no visitor is shown anything new before it; a page cached before the
 * release was scheduled still changes when it falls due. Held with Cache
 * Components on, where the job's own expiry is what reaches the page, and off,
 * where the page's short lifetime does too.
 *
 * The plausible broken rules: one that goes by the new date alone, so calling
 * off or postponing a release visitors already see leaves it on the page; one
 * that expires nothing for an entry put in a release already due; and one that
 * asks the time before the write, so a date reached meanwhile is missed.
 *
 * The cache is a stand-in for Next.js's: a page is kept with its tags and its
 * lifetime, as the routes ask for both, and dropped when a tag of it expires.
 *
 * @module domains/releases/__tests__/scheduling-keeps-cached-pages.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import { container } from "../../../di/container";
import { wiredReleasesRepository } from "../../../di/registrations/register-releases";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CacheRevalidator } from "../../../revalidation/types";
import { recordCacheComponents } from "../../../runtime/cache/registered-read";
import { releaseBoundedRevalidate } from "../../../runtime/cache/release-cache-window";
import { applyDueReleases } from "../apply-due-releases";
import { DEFAULT_TTL_MS } from "../pending-transition-cache";
import { createReleaseMutations } from "../release-mutations";
import type {
  ReleaseMemberRow,
  ReleasesRepository,
} from "../releases-repository";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
  scheduleAsItStands,
} from "./helpers/release-writes";

const HOUR = 60 * 60 * 1000;
const START = new Date("2026-06-01T09:00:00.000Z");
const inHours = (hours: number) => new Date(START.getTime() + hours * HOUR);

/** What is kept, by page, until a tag of it expires or its lifetime ends. */
const kept = new Map<
  string,
  { shows: string; tags: readonly string[]; until: number }
>();
/** Every tag expired since the test last looked. */
let expired: string[] = [];
let current: TestNextly | undefined;

afterEach(async () => {
  vi.useRealTimers();
  recordCacheComponents(false);
  kept.clear();
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect,
  cacheComponents: boolean
): Promise<TestNextly> {
  container.registerSingleton<CacheRevalidator>("cacheRevalidator", () => ({
    flush: intents => {
      const tags = intents.flatMap(intent => intent.tags);
      expired.push(...tags);
      for (const [page, { tags: own }] of kept) {
        if (own.some(tag => tags.includes(tag))) kept.delete(page);
      }
    },
  }));
  const open = {
    create: () => true,
    read: () => true,
    update: () => true,
    delete: () => true,
    publish: () => true,
    unpublish: () => true,
  };
  current = await createTestNextly({
    dialect,
    // Pages are read as a visitor, judged by the Public role a boot makes.
    seedPublic: true,
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        access: open,
        fields: [text({ name: "title" }), text({ name: "slug" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "banner",
        status: true,
        access: { read: () => true, update: () => true },
        fields: [text({ name: "words" })],
      }),
    ],
  });
  await userWhoMay(current, "author-1", "read", ["posts", "banner"]);
  for (const action of ["update", "publish", "unpublish"]) {
    await grantTo(current, "author-1", action, ["posts", "banner"]);
  }
  recordCacheComponents(cacheComponents);
  // The clock alone, so waits on the database go on as they do.
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  return current;
}

/** A page as a visitor gets it: kept, or drawn now and kept as the routes keep it. */
async function page(
  name: string,
  tags: readonly string[],
  draw: () => Promise<string>
): Promise<string> {
  const hit = kept.get(name);
  if (hit !== undefined && Date.now() < hit.until) return hit.shows;
  const lifetime = await releaseBoundedRevalidate(false);
  const shows = await draw();
  kept.set(name, {
    shows,
    tags,
    until: lifetime === false ? Infinity : Date.now() + lifetime * 1000,
  });
  return shows;
}

/** The list of posts, by title, as a visitor reads it. */
const list = (t: TestNextly) =>
  page("list", ["nextly:posts"], async () => {
    const { items } = await t.nextly.find({
      collection: "posts",
      overrideAccess: false,
      sort: "title",
    });
    return items.map(item => String(item.title)).join(", ");
  });

/** The banner Single's words, or nothing where a visitor may not see it. */
const banner = (t: TestNextly) =>
  page("banner", ["nextly:single:banner"], async () => {
    const got = await t
      .getService("singleEntryService")
      .get("banner", { overrideAccess: false });
    return got.success
      ? String((got.data as { words?: unknown } | undefined)?.words)
      : "";
  });

async function post(
  t: TestNextly,
  title: string,
  status: "draft" | "published"
): Promise<string> {
  const { item } = await t.nextly.create({
    collection: "posts",
    data: { title, slug: title.toLowerCase(), status },
    overrideAccess: true,
  });
  return String(item.id);
}

type Document = Pick<ReleaseMemberRow, "scopeKind" | "scopeSlug" | "entryId">;
const aPost = (entryId: string): Document => ({
  scopeKind: "collection",
  scopeSlug: "posts",
  entryId,
});

/** A release of these documents, not scheduled yet. */
async function releaseOf(
  repo: ReleasesRepository,
  action: "publish" | "unpublish",
  ...documents: Document[]
): Promise<string> {
  const release = await repo.createRelease({ title: action });
  for (const document of documents) {
    await repo.addMember(
      {
        releaseId: release.id,
        ...document,
        locale: null,
        action,
        createdBy: "author-1",
      },
      ANY_EDITABLE_STATE
    );
  }
  return release.id;
}

/**
 * One pass of the job that performs due releases, in a process of its own as
 * far as releases go: it holds the same database through a handle of its own,
 * so nothing this process remembers of the schedule reaches it.
 */
async function job(t: TestNextly): Promise<void> {
  const elsewhere = Object.create(t.adapter) as typeof t.adapter;
  const done = await applyDueReleases({
    repository: wiredReleasesRepository(elsewhere),
    mutations: createReleaseMutations({
      contentApi: t.nextly,
      lockServer: lockServerOf(t),
    }),
    runAs: {
      findUser: async id => ({ id, isActive: true }),
      listRoleSlugs: async () => [],
    },
  });
  // A write it could not make would leave the page to other causes.
  expect(done.failed).toBe(0);
}

/** The tags `write` expired. */
async function expiredBy(write: () => Promise<unknown>): Promise<string[]> {
  expired = [];
  await write();
  return expired;
}

const schedule = (repo: ReleasesRepository, id: string, at: Date) =>
  scheduleAsItStands(repo, id, at, "UTC");

describe.each(
  getConfiguredTestDialects().flatMap(dialect => [
    { dialect, cacheComponents: true },
    { dialect, cacheComponents: false },
  ])
)(
  "scheduling a release for later ($dialect, Cache Components: $cacheComponents)",
  ({ dialect, cacheComponents }) => {
    it("expires nothing, and the list cached before it gains the post when it falls due", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      await post(t, "Live", "published");
      const draft = await post(t, "Launch", "draft");
      expect(await list(t)).toBe("Live");

      const release = await releaseOf(repo, "publish", aPost(draft));
      expect(
        await expiredBy(() => schedule(repo, release, inHours(2)))
      ).toEqual([]);
      // Brought forward, which is still to come.
      expect(
        await expiredBy(() => schedule(repo, release, inHours(1)))
      ).toEqual([]);
      expect(await list(t)).toBe("Live");

      vi.setSystemTime(inHours(1));
      await job(t);
      expect(await list(t)).toBe("Launch, Live");
    });

    it("takes a post off the list cached before its takedown was scheduled", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      const live = await post(t, "Live", "published");
      expect(await list(t)).toBe("Live");
      const release = await releaseOf(repo, "unpublish", aPost(live));
      expect(
        await expiredBy(() => schedule(repo, release, inHours(1)))
      ).toEqual([]);

      vi.setSystemTime(inHours(1));
      await job(t);
      expect(await list(t)).toBe("");
    });

    it("shows a Single cached as missing before its release was scheduled", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      await t
        .getService("singleEntryService")
        .update(
          "banner",
          { words: "Open today", status: "draft", _overwrite: true },
          { overrideAccess: true }
        );
      const row = await t.adapter.selectOne<{ id: string }>(
        "single_banner",
        {}
      );
      expect(await banner(t)).toBe("");
      const release = await releaseOf(repo, "publish", {
        scopeKind: "single",
        scopeSlug: "banner",
        entryId: String(row?.id),
      });
      expect(
        await expiredBy(() => schedule(repo, release, inHours(1)))
      ).toEqual([]);

      vi.setSystemTime(inHours(1));
      await job(t);
      expect(await banner(t)).toBe("Open today");
    });

    it("follows an entry two releases hold, each at its own time", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      const id = await post(t, "Offer", "draft");
      expect(await list(t)).toBe("");
      const starts = await releaseOf(repo, "publish", aPost(id));
      const ends = await releaseOf(repo, "unpublish", aPost(id));
      expect(
        await expiredBy(async () => {
          await schedule(repo, starts, inHours(1));
          await schedule(repo, ends, inHours(3));
        })
      ).toEqual([]);

      vi.setSystemTime(inHours(1));
      await job(t);
      expect(await list(t)).toBe("Offer");
      vi.setSystemTime(inHours(3));
      await job(t);
      expect(await list(t)).toBe("");
    });

    it("expires nothing for calling it off, or for what goes in and out of it meanwhile", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      const first = await post(t, "First", "draft");
      const second = await post(t, "Second", "draft");
      const release = await releaseOf(repo, "publish", aPost(first));
      await schedule(repo, release, inHours(1));
      expect(
        await expiredBy(async () => {
          const added = await repo.addMember(
            {
              releaseId: release,
              ...aPost(second),
              locale: null,
              action: "publish",
              createdBy: "author-1",
            },
            ANY_EDITABLE_STATE
          );
          await repo.changeMemberAction(added, "unpublish", ANY_EDITABLE_STATE);
          await repo.removeMember(added, ANY_EDITABLE_STATE);
        }),
        "in and out"
      ).toEqual([]);
      expect(
        await expiredBy(() => repo.cancelRelease(release)),
        "called off"
      ).toEqual([]);

      // Nothing is left of it when its time comes.
      vi.setSystemTime(inHours(1));
      await job(t);
      expect(await list(t)).toBe("");
    });

    it("expires its pages for every change to one visitors already see", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      const shown = async (title: string) => {
        const id = await post(t, title, "draft");
        const release = await releaseOf(repo, "publish", aPost(id));
        expect(
          await expiredBy(() => schedule(repo, release, inHours(-1))),
          "scheduled for a time already past"
        ).toContain("nextly:posts");
        return { id, release };
      };
      // Due and not performed yet: reads show it before the job has run.
      const postponed = await shown("Postponed");
      expect(await list(t)).toBe("Postponed");
      await schedule(repo, postponed.release, inHours(5));
      expect(await list(t)).toBe("");

      const called = await shown("Called off");
      expect(await list(t)).toBe("Called off");
      await repo.cancelRelease(called.release);
      expect(await list(t)).toBe("");

      const emptied = await shown("Emptied");
      const late = await post(t, "Late", "draft");
      expect(await list(t)).toBe("Emptied");
      const added = await repo.addMember(
        {
          releaseId: emptied.release,
          ...aPost(late),
          locale: null,
          action: "publish",
          createdBy: "author-1",
        },
        ANY_EDITABLE_STATE
      );
      expect(await list(t)).toBe("Emptied, Late");
      await repo.changeMemberAction(added, "unpublish", ANY_EDITABLE_STATE);
      expect(await list(t)).toBe("Emptied");
      await repo.changeMemberAction(added, "publish", ANY_EDITABLE_STATE);
      expect(await list(t)).toBe("Emptied, Late");
      await repo.removeMember(added, ANY_EDITABLE_STATE);
      expect(await list(t)).toBe("Emptied");
    });

    it("expires its pages when its time comes while it is being called off", async () => {
      const t = await boot(dialect, cacheComponents);
      const repo = wiredReleasesRepository(t.adapter);
      const id = await post(t, "Nearly", "draft");
      const release = await releaseOf(repo, "publish", aPost(id));
      await schedule(repo, release, inHours(1));
      // A reader elsewhere draws the page at the very moment, before the
      // write that calls it off lands.
      const transaction = t.adapter.transaction.bind(t.adapter);
      const held = vi
        .spyOn(t.adapter, "transaction")
        .mockImplementationOnce(async (work, options) => {
          vi.setSystemTime(inHours(1));
          expect(await list(t)).toBe("Nearly");
          return transaction(work, options);
        });
      await repo.cancelRelease(release);
      held.mockRestore();
      expect(await list(t)).toBe("");
    });

    if (!cacheComponents) {
      it("reaches a cached page by its lifetime where the job has not run", async () => {
        const t = await boot(dialect, cacheComponents);
        const repo = wiredReleasesRepository(t.adapter);
        const id = await post(t, "Launch", "draft");
        const release = await releaseOf(repo, "publish", aPost(id));
        // Kept just before the date is set, and the date set just after.
        expect(await list(t)).toBe("");
        await schedule(repo, release, inHours(1));
        vi.setSystemTime(inHours(1).getTime() + DEFAULT_TTL_MS);
        expect(await list(t)).toBe("Launch");
      });
    }
  }
);

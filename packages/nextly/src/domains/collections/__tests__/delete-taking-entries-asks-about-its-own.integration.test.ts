/**
 * A delete that takes other entries with it (a relation set to delete them
 * with their target, `cascade`) still asks of its own entry whether a due
 * release shows it, as a delete taking nothing does: a draft no visitor can
 * read by its stored status leaves the collection's tag alone, unless a
 * release that is due already shows it in the lists.
 *
 * The delete's cached reads and those of every entry it takes are merged into
 * one expiry. The plausible broken merge keeps the tags and drops the question
 * the deleted draft's own expiry asks, so a list that shows the draft through
 * its due release keeps it after it is gone. The control is a draft whose
 * release is still to come: the question is kept and answered "not shown", so
 * the tag stays alone, rather than every such delete expiring it.
 *
 * @module domains/collections/__tests__/delete-taking-entries-asks-about-its-own.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { container } from "../../../di/container";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../revalidation/types";
import type { ServiceContainer } from "../../../services";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its own slugs.
const PARENTS = "revask_parents";
const CHILDREN = "revask_children";
const PARENTS_TAG = `nextly:${PARENTS}`;
const CHILDREN_TAG = `nextly:${CHILDREN}`;
const PAST = new Date("2020-01-01T00:00:00Z");
const FUTURE = new Date("2099-01-01T00:00:00Z");

/** The tags of each flush, one list per flush. */
let flushes: string[][] = [];
let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/**
 * A collection made in the Schema Builder, through the Builder's own route:
 * in development the save applies its table, with its relations' foreign
 * keys, at once. Only such a collection's relations delete with their target.
 */
async function builderCollection(
  name: string,
  fields: Record<string, unknown>[]
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, fields, status: true }
  );
}

/** Parents with drafts, and children, each deleted with its parent. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  container.registerSingleton<CacheRevalidator>("cacheRevalidator", () => ({
    flush: (intents: RevalidationIntent[]) => {
      flushes.push(intents.flatMap(intent => intent.tags));
    },
  }));
  current = await createTestNextly({ dialect });
  await builderCollection(PARENTS, [
    { name: "title", type: "text" },
    { name: "slug", type: "text" },
  ]);
  await builderCollection(CHILDREN, [
    { name: "title", type: "text" },
    {
      name: "partOf",
      type: "relationship",
      options: {
        target: PARENTS,
        relationType: "manyToOne",
        onDelete: "cascade",
      },
    },
  ]);
  return current;
}

async function make(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  return String((await t.nextly.create({ collection, data })).item.id);
}

async function stillThere(
  t: TestNextly,
  collection: string,
  id: string
): Promise<boolean> {
  try {
    await t.nextly.findByID({ collection, id });
    return true;
  } catch {
    return false;
  }
}

/**
 * A release publishing each of `entries` at `at`, owned and filled by the
 * site's first person, whom every rule admits, so it is ready when due.
 */
async function inRelease(
  t: TestNextly,
  entries: ReadonlyArray<{ collection: string; id: string }>,
  at: Date
): Promise<void> {
  const owner = await seedLiveAuthor(t);
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({
    title: "Launch",
    createdBy: owner,
  });
  for (const entry of entries) {
    await repo.addMember(
      {
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: entry.collection,
        entryId: entry.id,
        locale: null,
        action: "publish",
        createdBy: owner,
      },
      ANY_EDITABLE_STATE
    );
  }
  await scheduleAsItStands(repo, release.id, at, "UTC");
}

/**
 * The tags the delete of parent `id`, whose slug is `slug`, expired itself.
 * A release that loses its entries is stopped, which expires the release's
 * own documents in a flush of its own: told apart by the slug tag, which only
 * the delete's flush carries.
 */
async function ownFlushOf(
  t: TestNextly,
  id: string,
  slug: string
): Promise<string[]> {
  flushes = [];
  const answer = await t
    .getService("collectionsHandler")
    .getEntryService()
    .deleteEntry({
      collectionName: PARENTS,
      entryId: id,
      overrideAccess: true,
    });
  expect(answer.success, answer.message).not.toBe(false);
  const own = flushes.filter(
    tags =>
      tags.includes(`${PARENTS_TAG}:id:${id}`) &&
      tags.includes(`${PARENTS_TAG}:slug:${slug}`)
  );
  expect(own).toHaveLength(1);
  return own[0] ?? [];
}

describe.each(getConfiguredTestDialects())(
  "a delete that takes entries with it asks about its own entry (%s)",
  dialect => {
    it("expires both collections' tags for deleting a draft a due release shows, which takes a draft it also shows", async () => {
      const t = await boot(dialect);
      const parent = await make(t, PARENTS, { title: "Soon", slug: "soon" });
      const child = await make(t, CHILDREN, { title: "Part", partOf: parent });
      await inRelease(
        t,
        [
          { collection: PARENTS, id: parent },
          { collection: CHILDREN, id: child },
        ],
        PAST
      );

      const own = await ownFlushOf(t, parent, "soon");

      // The relation took the child with its parent, and the one expiry
      // carries the child's cached reads with the parent's.
      expect(await stillThere(t, CHILDREN, child)).toBe(false);
      expect(own).toContain(`${CHILDREN_TAG}:id:${child}`);
      // Visitors see both in the lists, so their going changes them.
      expect(own, "the deleted draft's lists").toContain(PARENTS_TAG);
      expect(own, "the taken draft's lists").toContain(CHILDREN_TAG);
    });

    it("leaves the collection's tag alone for deleting a draft whose release is still to come, which takes an entry with it", async () => {
      const t = await boot(dialect);
      const parent = await make(t, PARENTS, { title: "Later", slug: "later" });
      const child = await make(t, CHILDREN, { title: "Part", partOf: parent });
      await inRelease(t, [{ collection: PARENTS, id: parent }], FUTURE);

      const own = await ownFlushOf(t, parent, "later");

      expect(await stillThere(t, CHILDREN, child)).toBe(false);
      expect(own).toContain(`${CHILDREN_TAG}:id:${child}`);
      // No visitor could see the draft, before or after: no list changed.
      expect(own).not.toContain(PARENTS_TAG);
    });
  }
);

/**
 * A release runs while somebody has the document open with unsaved edits, and
 * publishes a version they have not seen.
 *
 * A release's run is judged by no version, so it goes ahead. Their next save
 * names the version their edits began from, and has to be refused: accepted,
 * it would put their older copy over what the release has just made live. So
 * would a save of edits begun before the release, whatever the release was
 * prepared from, or when.
 *
 * Each case is asked of an entry and of a Single, with a save of the content
 * and with one that publishes it. Their recovery point, kept after the
 * release, says what changed since the edits began.
 *
 * @module domains/releases/__tests__/release-over-open-editor.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { ApiKeyService } from "../../auth/services/api-key-service";
import type { SingleEntryService } from "../../singles/services/single-entry-service";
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
});

const POSTS = "ro_posts";
const BANNER = "ro_banner";
const DAY = 24 * 60 * 60 * 1000;

type Doc = Record<string, unknown>;

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const open = () => true;
  const access = { read: open, update: open, publish: open, unpublish: open };
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        versions: { drafts: { enabled: true, autosave: true } },
        access,
        fields: [text({ name: "layout" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: BANNER,
        status: true,
        versions: { drafts: { enabled: true, autosave: true } },
        access: { read: open, update: open },
        fields: [text({ name: "layout" })],
      }),
    ],
  });
  // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing
  // about those databases.
  expect(current.adapter.dialect).toBe(dialect);
  return current;
}

/** One document: as an editor reads it, as visitors do, and as it is written. */
interface Document {
  member: { scopeKind: "collection" | "single"; slug: string; id: string };
  /** The editor's copy: the pending change over the live document. */
  opened: () => Promise<Doc>;
  live: () => Promise<Doc>;
  write: (data: Doc) => Promise<Doc>;
  path: string[];
}

async function postOf(t: TestNextly): Promise<Document> {
  const handler = t.getService("collectionsHandler") as CollectionsHandler;
  const created = await handler.createEntry(
    { collectionName: POSTS, overrideAccess: true },
    { title: "A post", layout: "Opened" }
  );
  const id = String((created.data as Doc).id);
  const read = async (draft: boolean) =>
    (await t.nextly.findByID({
      collection: POSTS as never,
      id,
      draft,
      overrideAccess: true,
    } as never)) as Doc;
  return {
    member: { scopeKind: "collection", slug: POSTS, id },
    opened: () => read(true),
    live: () => read(false),
    write: async data =>
      (await handler.updateEntry(
        { collectionName: POSTS, entryId: id, overrideAccess: true },
        data
      )) as unknown as Doc,
    path: ["collections", POSTS, "entries", id],
  };
}

async function bannerOf(t: TestNextly): Promise<Document> {
  const singles = t.getService(
    "singleEntryService"
  ) as unknown as SingleEntryService;
  const write = async (data: Doc) =>
    (await singles.update(BANNER, data, {
      overrideAccess: true,
    })) as unknown as Doc;
  await write({ layout: "Opened", _overwrite: true });
  const read = async (options: Doc) => {
    const answer = await singles.get(BANNER, {
      overrideAccess: true,
      ...options,
    } as never);
    return (answer as { data: Doc }).data;
  };
  const opened = () => read({ includeWorkingDraft: true, status: "all" });
  return {
    member: {
      scopeKind: "single",
      slug: BANNER,
      id: String((await opened()).id),
    },
    opened,
    live: () => read({ status: "all" }),
    write,
    path: ["singles", BANNER],
  };
}

/** Somebody's write, stored whatever is there. */
async function stored(document: Document, data: Doc): Promise<void> {
  const result = await document.write({ ...data, _overwrite: true });
  expect(result.success, JSON.stringify(result)).toBe(true);
}

/** A release that publishes the document, scheduled; run by hand below. */
async function prepared(t: TestNextly, { member }: Document): Promise<string> {
  const author = await seedLiveAuthor(t);
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({
    title: "Launch",
    createdBy: author,
  });
  await repo.addMember(
    {
      releaseId: release.id,
      scopeKind: member.scopeKind,
      scopeSlug: member.slug,
      entryId: member.id,
      locale: null,
      action: "publish",
      createdBy: author,
    },
    ANY_EDITABLE_STATE
  );
  await scheduleAsItStands(
    repo,
    release.id,
    new Date(Date.now() + 7 * DAY),
    "UTC"
  );
  return release.id;
}

async function run(t: TestNextly, release: string): Promise<void> {
  const ran = await t.nextly.releases.publishNow({ id: release });
  expect(ran.state, JSON.stringify(ran)).toBe("published");
}

/** Edits begun at `opened`, sent as a save and as a publish: both refused. */
async function expectRefused(document: Document, opened: Doc): Promise<void> {
  for (const data of [
    { layout: "Mine" },
    { layout: "Mine", status: "published" },
  ]) {
    const refused = (await document
      .write({ ...data, _rev: String(opened._rev) })
      .catch((error: unknown) => error)) as Doc;
    expect(refused.success, JSON.stringify(data)).not.toBe(true);
    expect(String(refused.message)).toContain(
      "This document changed since the version you gave"
    );
    expect(await document.live()).toMatchObject({
      layout: "Released",
      status: "published",
    });
    expect((await document.opened()).layout).toBe("Released");
  }
}

describe.each(getConfiguredTestDialects())(
  "a release over a document somebody is editing (%s)",
  dialect => {
    describe.each([
      ["an entry", postOf],
      ["a Single", bannerOf],
    ])("%s", (_, documentOf) => {
      it.each([
        ["a draft", false],
        ["a live document with a pending change", true],
      ])(
        "refuses a save of edits begun before the version it published, on %s",
        async (_standing, live) => {
          const t = await boot(dialect);
          const document = await documentOf(t);
          if (live) {
            await stored(document, { status: "published" });
            await stored(document, { layout: "Pending" });
          }
          const opened = await document.opened();
          await stored(document, { layout: "Released" });
          await run(t, await prepared(t, document));

          await expectRefused(document, opened);
        }
      );

      it("refuses it where the release was prepared before the document was opened", async () => {
        const t = await boot(dialect);
        const document = await documentOf(t);
        await stored(document, { status: "published" });
        await stored(document, { layout: "Pending" });
        const release = await prepared(t, document);
        const opened = await document.opened();
        await stored(document, { layout: "Released" });
        await run(t, release);

        await expectRefused(document, opened);
      });

      it("refuses it from an editor showing the live copy, where the pending change it never showed went live", async () => {
        // A related entry's quick edit reads the live copy.
        const t = await boot(dialect);
        const document = await documentOf(t);
        await stored(document, { status: "published" });
        await stored(document, { layout: "Released" });
        const release = await prepared(t, document);
        const opened = await document.live();
        expect(opened.layout).toBe("Opened");
        await run(t, release);

        await expectRefused(document, opened);
      });

      it("has the edits' recovery point, kept after it, say what changed since they began", async () => {
        const t = await boot(dialect);
        const document = await documentOf(t);
        const opened = await document.opened();
        await stored(document, { layout: "Released" });
        await run(t, await prepared(t, document));

        const admin = await superAdminUser(t, "user-ro-admin");
        const keys = t.getService("apiKeyService") as unknown as ApiKeyService;
        const { key } = await keys.createApiKey(admin, {
          name: "release",
          tokenType: "full-access",
          expiresIn: "unlimited",
        });
        const path = [...document.path, "versions", "autosave"];
        const call = async (method: "PUT" | "GET", body?: Doc) => {
          const answer = await createDynamicHandlers()[method](
            new Request(`http://localhost/api/${path.join("/")}`, {
              method,
              headers: {
                origin: "http://localhost",
                "content-type": "application/json",
                authorization: `Bearer ${key}`,
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            }),
            { params: Promise.resolve({ params: path }) }
          );
          expect(answer.status).toBeLessThan(300);
          return (await answer.json()) as Doc;
        };
        await call("PUT", { layout: "Mine", _rev: opened._rev });

        expect(await call("GET")).toMatchObject({
          snapshot: { layout: "Mine" },
          changedSince: {
            currentVersion: String((await document.opened())._rev),
            // A run writes as the person whose release it is, and is named so.
            changedBy: {
              kind: "person",
              name: expect.stringMatching(/^Release Author/),
            },
          },
        });
      });
    });
  }
);

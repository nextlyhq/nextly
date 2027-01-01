/**
 * The Content panel's Views through the real catch-all handler, the real read
 * decision and a real session:
 *
 * - Drafts lists exactly the union of each list's Draft filter, as each
 *   reader's lists answer it, newest edit first, for a super admin and for a
 *   role whose read rule hides some drafts; its number agrees, and is smaller
 *   for that role.
 * - Scheduled lists what a scheduled release will still publish or
 *   unpublish, soonest first, naming the release where one carries it; a
 *   reader who may not read releases is answered no Scheduled at all.
 * - Recently edited lists each document's latest save, by anyone, newest
 *   first, with who saved it; its pages never repeat a document.
 * - The numbers of one panel load read a bounded number of collections
 *   however many the site has.
 *
 * Each case runs on every dialect configured, on a database of its own; the
 * first user stored is the super admin.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  defineCollection,
  defineSingle,
  text,
  type CollectionConfig,
  type SingleConfig,
} from "../../../config";
import { statementsOf } from "../../../database/__tests__/integration/helpers/count-statements";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { registerHook, unregisterHook } from "../../../hooks";
import { AdminPlacement } from "../../../plugins/admin-placement";
import {
  definePlugin,
  type PluginDefinition,
} from "../../../plugins/plugin-context";
import type { HookHandler } from "../../../hooks/types";
import { createDynamicHandlers } from "../../../routeHandler";
import { ATTENTION_MAX_COLLECTIONS } from "../../../services/dashboard/attention-source";
import { sanitizeConfig } from "../../../shared/types/config";
import { releaseMemberKey } from "../../releases/release-member-key";
import { ReleasesRepository } from "../../releases/releases-repository";
import {
  RELEASE_MEMBERS_TABLE,
  RELEASES_TABLE,
} from "../../releases/release-tables";
import { decodePosition, encodePosition } from "../view-rows";

const ORIGIN = "http://localhost";

// Prefixed for this file: on PostgreSQL and MySQL the tables outlive a run
// on a reused database.
/** Keeps drafts; its read rule shows the "three" reader the public rows only. */
const POSTS = "cv_posts";
/** Keeps drafts, no rule. */
const PAGES = "cv_pages";
/** Keeps no drafts: never in Drafts. */
const NOTES = "cv_notes";
/** A Single that keeps drafts. */
const ABOUT = "cv-about";

/** The reader with a role, whose rule on POSTS hides its team's rows. */
const THREE = "three";
const ANA = { id: "cv-ana", name: "Ana", email: "ana@cv.test" };
const BEN = { id: "cv-ben", name: "Ben", email: "ben@cv.test" };

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-11-20T12:00:00Z");
/** `minutes` before T0. */
const at = (minutes: number) => new Date(T0 - minutes * 60_000);

/**
 * Whether a page's position says nothing of `values`: not in its text, and not
 * in what any part of it decodes to as base64, the encoding a list's position
 * is most often merely put in.
 */
function saysNothingOf(cursor: string, values: readonly string[]): boolean {
  const readings = [
    cursor,
    ...cursor
      .split(".")
      .map(part => Buffer.from(part, "base64url").toString("utf8")),
  ];
  return values.every(value =>
    readings.every(reading => !reading.includes(value))
  );
}

/** A row of a View, as the route answers it. */
interface ViewRow {
  kind: "collection" | "single";
  slug: string;
  entryId: string;
  locale: string | null;
  title: string;
  status?: string;
  at: string;
  by?: {
    userId: string;
    actorType: string;
    userName: string | null;
    identityErasedAt: string | null;
  } | null;
  action?: "publish" | "unpublish";
  release?: { id: string; title: string } | null;
}

interface ViewCount {
  count: number;
  atLeast: boolean;
}

const posts = defineCollection({
  slug: POSTS,
  labels: { singular: "Post", plural: "Posts" },
  status: true,
  access: {
    read: ({ user }: { user?: { id?: string } | null }) =>
      user?.id === THREE
        ? ({ team: { equals: "public" } } as unknown as boolean)
        : true,
  },
  fields: [text({ name: "title" }), text({ name: "team" })],
});

const pages = defineCollection({
  slug: PAGES,
  labels: { singular: "Page", plural: "Pages" },
  status: true,
  fields: [text({ name: "title" })],
});

const notes = defineCollection({
  slug: NOTES,
  labels: { singular: "Note", plural: "Notes" },
  fields: [text({ name: "title" })],
});

const about: SingleConfig = defineSingle({
  slug: ABOUT,
  label: { singular: "About us" },
  status: true,
  access: { read: () => true, update: () => true },
  fields: [text({ name: "headline" })],
});

const COLLECTIONS: CollectionConfig[] = [posts, pages, notes];

/** A forms plugin's submissions: readable, and in no menu, Content's included. */
const SUBMISSIONS = "cv_submissions";
const forms = definePlugin({
  name: "cv-forms",
  version: "1.0.0",
  nextly: ">=0.0.0",
  admin: { placement: AdminPlacement.NONE },
  contributes: {
    collections: [
      defineCollection({
        slug: SUBMISSIONS,
        admin: { isPlugin: true },
        fields: [text({ name: "title" })],
      }),
    ],
  },
});

/** More collections that keep drafts than one panel load counts. */
const MANY = Array.from({ length: 60 }, (_, i) =>
  defineCollection({
    slug: `cv_m${String(i).padStart(2, "0")}`,
    status: true,
    fields: [text({ name: "title" })],
  })
);

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())("on %s", (dialect: TestDialect) => {
  let collections: CollectionConfig[] = COLLECTIONS;
  let plugins: PluginDefinition[] = [];

  function handlers() {
    return createDynamicHandlers({
      config: sanitizeConfig({ collections, singles: [about], plugins }),
    });
  }

  async function boot(
    types: CollectionConfig[] = COLLECTIONS,
    withPlugins: PluginDefinition[] = []
  ): Promise<TestNextly> {
    collections = types;
    plugins = withPlugins;
    current = await createTestNextly({
      dialect,
      collections: types,
      singles: [about],
      ...(withPlugins.length === 0 ? {} : { plugins: withPlugins }),
    });
    return current;
  }

  /** The instance's first user, its super admin. */
  async function owner(t: TestNextly): Promise<string> {
    const nextly = t.nextly as unknown as {
      users: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    };
    const created = await nextly.users.create({
      data: {
        email: "owner@cv.test",
        password: "Password123!",
        name: "Owner",
        isActive: true,
      },
    });
    return created.item.id;
  }

  async function sessionOf(userId: string): Promise<string> {
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: `${userId}@cv.test`,
        name: userId,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    return `nextly_session=${token}`;
  }

  /** The people who save, each able to read every type. */
  async function people(t: TestNextly): Promise<void> {
    for (const person of [ANA, BEN]) {
      await t.adapter.insert("users", { ...person, is_active: true });
      await grantTo(t, person.id, "read", [
        ...collections.map(c => c.slug),
        ABOUT,
      ]);
    }
  }

  function get(path: string, cookie: string): Promise<Response> {
    return handlers().GET(
      new Request(`${ORIGIN}/api/${path}`, {
        headers: { origin: ORIGIN, cookie },
      }),
      {
        params: Promise.resolve({
          params: path.split("?")[0]!.split("/"),
        }),
      }
    );
  }

  /** Every row of a View for the person behind `cookie`, walking its pages. */
  async function walk(
    view: string,
    cookie: string,
    limit = 50
  ): Promise<ViewRow[]> {
    return (await walkPages(view, cookie, limit)).flat();
  }

  /** Every page of a View for the person behind `cookie`, each as its rows. */
  async function walkPages(
    view: string,
    cookie: string,
    limit: number
  ): Promise<ViewRow[][]> {
    const pages: ViewRow[][] = [];
    let before: string | undefined;
    for (let page = 0; page < 20; page++) {
      const query = `limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
      const response = await get(`content-views/${view}?${query}`, cookie);
      expect(response.status, await response.clone().text()).toBe(200);
      const body = (await response.json()) as {
        items: ViewRow[];
        meta: { nextBefore?: string; hasNext: boolean };
      };
      pages.push(body.items);
      before = body.meta.nextBefore;
      if (!before) return pages;
    }
    throw new Error("the View never ended");
  }

  async function counts(cookie: string): Promise<{
    drafts: ViewCount;
    scheduled: ViewCount | null;
  }> {
    const response = await get("content-views/counts", cookie);
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as {
      drafts: ViewCount;
      scheduled: ViewCount | null;
    };
  }

  /** The trail rows a write adds, dated `when`, so the order is fixed. */
  async function dated(
    t: TestNextly,
    when: Date,
    write: () => Promise<unknown>
  ): Promise<void> {
    const trail = () =>
      t.adapter.select<{ id: string }>("activity_log", { columns: ["id"] });
    const before = new Set((await trail()).map(row => row.id));
    await write();
    for (const row of await trail()) {
      if (before.has(row.id)) continue;
      await t.adapter.update(
        "activity_log",
        { created_at: when },
        { and: [{ column: "id", op: "=", value: row.id }] }
      );
    }
  }

  function handlerOf(t: TestNextly) {
    return t.getService("collectionsHandler") as unknown as {
      createEntry: (
        p: Record<string, unknown>,
        data: Record<string, unknown>
      ) => Promise<{ data: unknown }>;
      updateEntry: (
        p: Record<string, unknown>,
        data: Record<string, unknown>
      ) => Promise<unknown>;
      listEntries: (p: Record<string, unknown>) => Promise<{
        success: boolean;
        data: { docs: Record<string, unknown>[] } | null;
      }>;
    };
  }

  /** `person` saving in `collection`, as the admin's own writes carry it. */
  const asPerson = (person: typeof ANA, collection: string) => ({
    collectionName: collection,
    overrideAccess: true,
    user: { id: person.id, email: person.email },
    actor: { type: "user", id: person.id },
  });

  async function create(
    t: TestNextly,
    person: typeof ANA,
    collection: string,
    data: Record<string, unknown>,
    when: Date
  ): Promise<string> {
    let id = "";
    await dated(t, when, async () => {
      const created = await handlerOf(t).createEntry(
        asPerson(person, collection),
        data
      );
      id = (created.data as { id: string }).id;
    });
    // The edit instant the list orders by, fixed too.
    await t.adapter.update(
      `dc_${collection}`,
      { updated_at: when },
      { and: [{ column: "id", op: "=", value: id }] }
    );
    return id;
  }

  function save(
    t: TestNextly,
    person: typeof ANA,
    collection: string,
    entryId: string,
    data: Record<string, unknown>,
    when: Date
  ): Promise<void> {
    return dated(t, when, () =>
      handlerOf(t).updateEntry(
        { ...asPerson(person, collection), entryId },
        { ...data, _overwrite: true }
      )
    );
  }

  /**
   * The union of each list's Draft filter for `user`, as the list itself
   * answers it: the same read, filter and status the admin's list sends.
   */
  async function draftsByTheLists(
    t: TestNextly,
    user: { id: string }
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const slug of [POSTS, PAGES]) {
      const listed = await handlerOf(t).listEntries({
        collectionName: slug,
        user,
        where: { status: { equals: "draft" } },
        status: "all",
        limit: 100,
        depth: 0,
      });
      expect(listed.success).toBe(true);
      for (const doc of listed.data!.docs)
        ids.push(`${slug}/${String(doc.id)}`);
    }
    return ids.sort();
  }

  /** Drafts and published entries in both collections that keep drafts. */
  async function seedDrafts(t: TestNextly) {
    const ids = {
      publicDraft: await create(
        t,
        ANA,
        POSTS,
        { title: "Public draft", team: "public", status: "draft" },
        at(50)
      ),
      teamDraft: await create(
        t,
        BEN,
        POSTS,
        { title: "Team draft", team: "editors", status: "draft" },
        at(40)
      ),
      published: await create(
        t,
        ANA,
        POSTS,
        { title: "Live", team: "public", status: "published" },
        at(30)
      ),
      pageDraft: await create(
        t,
        BEN,
        PAGES,
        { title: "Page draft", status: "draft" },
        at(20)
      ),
      note: await create(t, ANA, NOTES, { title: "A note" }, at(10)),
    };
    return ids;
  }

  it("lists the union of each list's Draft filter, newest edit first, with who edited each, for an admin and for a role whose rule hides some", async () => {
    const t = await boot();
    const ownerId = await owner(t);
    const admin = await sessionOf(ownerId);
    await people(t);
    await userWhoMay(t, THREE, "read", [POSTS, PAGES, NOTES, ABOUT]);
    const three = await sessionOf(THREE);
    const ids = await seedDrafts(t);

    const adminRows = await walk("drafts", admin);
    const threeRows = await walk("drafts", three);

    // Exactly what the lists' own Draft filter answers each reader.
    const asListed = (rows: ViewRow[]) =>
      rows.map(row => `${row.slug}/${row.entryId}`).sort();
    expect(asListed(adminRows)).toEqual(
      await draftsByTheLists(t, { id: ownerId })
    );
    expect(asListed(threeRows)).toEqual(
      await draftsByTheLists(t, { id: THREE })
    );
    // Newest edit first, and the rule's hidden draft is the difference.
    expect(adminRows.map(row => row.entryId)).toEqual([
      ids.pageDraft,
      ids.teamDraft,
      ids.publicDraft,
    ]);
    expect(threeRows.map(row => row.entryId)).toEqual([
      ids.pageDraft,
      ids.publicDraft,
    ]);
    // Each with its title, its type, and who edited it last.
    expect(adminRows[0]).toMatchObject({
      kind: "collection",
      slug: PAGES,
      title: "Page draft",
      status: "draft",
      by: {
        userId: BEN.id,
        actorType: "user",
        userName: BEN.name,
        identityErasedAt: null,
      },
    });
    expect(adminRows[0]!.at).toBe(at(20).toISOString());
  });

  it("counts the drafts each reader can open: fewer for the role whose rule hides one", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    await userWhoMay(t, THREE, "read", [POSTS, PAGES, NOTES, ABOUT]);
    const three = await sessionOf(THREE);
    await seedDrafts(t);

    expect((await counts(admin)).drafts).toEqual({ count: 3, atLeast: false });
    expect((await counts(three)).drafts).toEqual({ count: 2, atLeast: false });
  });

  it("lists a Single saved as a draft beside the entries, by its last edit, and never one nobody has saved", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const draft = await create(
      t,
      ANA,
      PAGES,
      { title: "Older draft", status: "draft" },
      at(90)
    );
    const singles = t.getService("singleEntryService") as unknown as {
      update: (
        slug: string,
        data: Record<string, unknown>,
        options: Record<string, unknown>
      ) => Promise<{ success: boolean }>;
    };
    // Nobody has saved the Single: it stores `draft`, but is no one's draft.
    expect((await walk("drafts", admin)).map(row => row.entryId)).toEqual([
      draft,
    ]);
    expect((await counts(admin)).drafts.count).toBe(1);
    // Listing and counting the drafts stored nothing for the unsaved Single:
    // a read that creates one would have written its defaults.
    expect(
      await t.nextly.findSingle({ slug: ABOUT, createIfMissing: false })
    ).toBeNull();
    // Saved now, not dated back: a save from before the Single was
    // registered is not one of its own.
    await singles.update(
      ABOUT,
      { headline: "Draft words", status: "draft", _overwrite: true },
      { overrideAccess: true, actor: { type: "user", id: BEN.id } }
    );

    const rows = await walk("drafts", admin);

    expect(rows.map(row => [row.kind, row.slug, row.entryId])).toEqual([
      ["single", ABOUT, ""],
      ["collection", PAGES, draft],
    ]);
    expect(rows[0]).toMatchObject({ title: "About us", status: "draft" });
    expect((await counts(admin)).drafts.count).toBe(2);
  });

  it("walks Drafts a page at a time without repeating or skipping one", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const made: string[] = [];
    // Five at one instant across two collections, so the order's ties decide.
    for (let i = 0; i < 5; i++) {
      made.push(
        await create(
          t,
          ANA,
          i % 2 === 0 ? PAGES : POSTS,
          i % 2 === 0
            ? { title: `Draft ${i}`, status: "draft" }
            : { title: `Draft ${i}`, team: "public", status: "draft" },
          at(i < 3 ? 15 : 25)
        )
      );
    }

    const whole = await walk("drafts", admin, 50);
    const paged = await walk("drafts", admin, 2);

    expect(whole).toHaveLength(5);
    expect(paged.map(row => row.entryId)).toEqual(
      whole.map(row => row.entryId)
    );
    expect(new Set(paged.map(row => row.entryId)).size).toBe(5);
  });

  it("pages Drafts from the last row each read returned, though a read hook turns the page around", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const made: string[] = [];
    for (const minutes of [10, 20, 30, 40]) {
      made.push(
        await create(
          t,
          ANA,
          PAGES,
          { title: `Draft ${minutes}`, status: "draft" },
          at(minutes)
        )
      );
    }
    // A read hook hands each list back oldest first. A read of one document
    // is handed back as it is.
    const turnAround: HookHandler = ctx =>
      Array.isArray(ctx.data) ? [...ctx.data].reverse() : ctx.data;
    registerHook("afterRead", PAGES, turnAround);

    try {
      const pages = await walkPages("drafts", admin, 2);
      // The first read returns the three newest, and the hook turns them
      // around. The page sets them back in its own order and is full: the
      // read stopped at the third newest, the last row it returned. Taken from
      // the last row the hook left, the newest, the page could list nothing
      // past it, and each page would hold one draft.
      expect(pages.map(page => page.map(row => row.entryId))).toEqual([
        [made[0], made[1]],
        [made[2], made[3]],
      ]);
    } finally {
      unregisterHook("afterRead", PAGES, turnAround);
    }
  });

  it("says a Drafts page is incomplete when a collection's read fails, and never that there are no drafts", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const post = await create(
      t,
      ANA,
      POSTS,
      { title: "Post draft", status: "draft" },
      at(20)
    );
    await create(
      t,
      ANA,
      PAGES,
      { title: "Page draft", status: "draft" },
      at(10)
    );

    const whole = await onePage("drafts", admin, 25);
    expect(whole.incomplete).toBeUndefined();

    // The pages collection's read fails, as a read hook that throws makes it.
    const failing: HookHandler = () => {
      throw new Error("pages unreadable");
    };
    registerHook("beforeRead", PAGES, failing);
    try {
      const partial = await onePage("drafts", admin, 25);
      // 🔴 The posts' draft is listed, and the page says it is incomplete.
      expect(partial.items.map(row => row.entryId)).toEqual([post]);
      expect(partial.incomplete).toBe(true);

      // Both collections fail: no rows, and still incomplete, never empty.
      registerHook("beforeRead", POSTS, failing);
      try {
        const none = await onePage("drafts", admin, 25);
        expect(none.items).toEqual([]);
        expect(none.incomplete).toBe(true);
      } finally {
        unregisterHook("beforeRead", POSTS, failing);
      }
    } finally {
      unregisterHook("beforeRead", PAGES, failing);
    }
  });

  it("pages Drafts past a read whose hook handed back fewer rows, without skipping another type's draft or listing one twice", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const pageDrafts: string[] = [];
    for (const minutes of [10, 20, 30, 40]) {
      pageDrafts.push(
        await create(
          t,
          ANA,
          PAGES,
          { title: `Draft ${minutes}`, status: "draft" },
          at(minutes)
        )
      );
    }
    // Older than every page draft, in a collection with no hook.
    const postDraft = await create(
      t,
      ANA,
      POSTS,
      { title: "Post draft", team: "public", status: "draft" },
      at(50)
    );
    // A read hook hands back only the first row of each list. A read of one
    // document is handed back as it is.
    const firstOnly: HookHandler = ctx =>
      Array.isArray(ctx.data) ? ctx.data.slice(0, 1) : ctx.data;
    registerHook("afterRead", PAGES, firstOnly);

    try {
      const pages = await walkPages("drafts", admin, 2);
      // The first read of pages returns the three newest and the hook keeps
      // the newest. That read stopped short of the end, so the first page
      // lists nothing past its third newest (not the older post draft) and
      // the next page starts there: it reaches the oldest page draft, then
      // the post draft, once. The two the hook kept out stay out. Counted
      // after the hook, the first page would look like the end, and the
      // oldest page draft would never be reached.
      expect(pages.map(page => page.map(row => row.entryId))).toEqual([
        [pageDrafts[0]],
        [pageDrafts[3], postDraft],
      ]);
      // 🔴 The first page continues past the third newest, which the hook
      // kept from the reader: its position names neither that draft nor
      // when it was edited.
      const first = await onePage("drafts", admin, 2);
      expect(first.nextBefore).toBeDefined();
      expect(
        saysNothingOf(first.nextBefore!, [pageDrafts[2]!, at(30).toISOString()])
      ).toBe(true);
    } finally {
      unregisterHook("afterRead", PAGES, firstOnly);
    }
  });

  /** A release straight into its tables: scheduled, at `when`, holding `members`. */
  async function release(
    t: TestNextly,
    options: {
      title: string;
      kind: "release" | "single";
      when: Date;
      members: {
        slug: string;
        entryId: string;
        action: "publish" | "unpublish";
      }[];
    }
  ): Promise<string> {
    const id = crypto.randomUUID();
    const now = new Date();
    await t.adapter.insert(RELEASES_TABLE, {
      id,
      title: options.title,
      description: null,
      scheduledAt: options.when,
      timezone: "UTC",
      state: "scheduled",
      kind: options.kind,
      publishedAt: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
      revision: 0,
    });
    for (const [index, member] of options.members.entries()) {
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: member.slug,
        entryId: member.entryId,
        locale: null,
      };
      await t.adapter.insert(RELEASE_MEMBERS_TABLE, {
        id: crypto.randomUUID(),
        releaseId: id,
        ...ref,
        action: member.action,
        memberKey: releaseMemberKey(id, ref),
        singleSlot: options.kind === "single" ? 1 : null,
        createdBy: ANA.id,
        // Added one after another, as a person adds them.
        createdAt: new Date(now.getTime() + index * 1000),
      });
    }
    return id;
  }

  it("lists what scheduled releases will still do, soonest first, naming the release where one carries it, and only to readers of releases", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    await userWhoMay(t, THREE, "read", [
      POSTS,
      PAGES,
      NOTES,
      ABOUT,
      "content-releases",
    ]);
    const three = await sessionOf(THREE);
    const barred = await sessionOf(BEN.id);
    const ids = await seedDrafts(t);
    const now = Date.now();
    // Scheduled alone, later; a named release, sooner, holding an entry the
    // "three" reader's rule hides and one it shows.
    await release(t, {
      title: "",
      kind: "single",
      when: new Date(now + 2 * DAY),
      members: [{ slug: PAGES, entryId: ids.pageDraft, action: "publish" }],
    });
    const spring = await release(t, {
      title: "Spring launch",
      kind: "release",
      when: new Date(now + DAY),
      members: [
        { slug: POSTS, entryId: ids.teamDraft, action: "publish" },
        { slug: POSTS, entryId: ids.published, action: "unpublish" },
      ],
    });

    const rows = await walk("scheduled", admin);
    expect(
      rows.map(row => [row.entryId, row.action, row.release?.title ?? null])
    ).toEqual([
      [ids.teamDraft, "publish", "Spring launch"],
      [ids.published, "unpublish", "Spring launch"],
      [ids.pageDraft, "publish", null],
    ]);
    expect(rows[0]).toMatchObject({
      title: "Team draft",
      release: { id: spring, title: "Spring launch" },
    });
    expect((await counts(admin)).scheduled).toEqual({
      count: 3,
      atLeast: false,
    });

    // The rule hides the team's draft from "three": left out, and not counted.
    expect((await walk("scheduled", three)).map(row => row.entryId)).toEqual([
      ids.published,
      ids.pageDraft,
    ]);
    expect((await counts(three)).scheduled).toEqual({
      count: 2,
      atLeast: false,
    });

    // A reader who may not read releases is answered no Scheduled at all.
    expect((await counts(barred)).scheduled).toBeNull();
    expect((await get("content-views/scheduled", barred)).status).toBe(404);
  });

  /** One page of a View, as the route answers it, from `before` when given. */
  async function onePage(
    view: string,
    cookie: string,
    limit: number,
    before?: string
  ): Promise<{ items: ViewRow[]; nextBefore?: string; incomplete?: true }> {
    const query = `limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
    const response = await get(`content-views/${view}?${query}`, cookie);
    expect(response.status, await response.clone().text()).toBe(200);
    const body = (await response.json()) as {
      items: ViewRow[];
      meta: { nextBefore?: string; incomplete?: true };
    };
    return {
      items: body.items,
      ...(body.meta.nextBefore ? { nextBefore: body.meta.nextBefore } : {}),
      ...(body.meta.incomplete ? { incomplete: body.meta.incomplete } : {}),
    };
  }

  /**
   * A position as the route writes one, sealed: the shape a client handing
   * back a stale or altered position would have to reach.
   */
  const forged = (position: unknown) => encodePosition(position);

  it("reads a Single nobody has stored, in Recently edited, Scheduled and Drafts, without storing it, and never as a draft", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    // A release member and a save in the trail, each naming the Single,
    // which has no stored document: one never saved, or whose row is gone.
    const scheduled = await release(t, {
      title: "About page",
      kind: "release",
      when: new Date(Date.now() + DAY),
      members: [],
    });
    const ref = {
      scopeKind: "single" as const,
      scopeSlug: ABOUT,
      entryId: "",
      locale: null,
    };
    await t.adapter.insert(RELEASE_MEMBERS_TABLE, {
      id: crypto.randomUUID(),
      releaseId: scheduled,
      ...ref,
      action: "publish",
      memberKey: releaseMemberKey(scheduled, ref),
      singleSlot: null,
      createdBy: ANA.id,
      createdAt: new Date(),
    });
    await t.adapter.insert("activity_log", {
      id: crypto.randomUUID(),
      actor_type: "user",
      user_id: BEN.id,
      user_name: BEN.name,
      user_email: BEN.email,
      action: "update",
      collection: ABOUT,
      entry_id: crypto.randomUUID(),
      entry_title: "About us",
      subject_kind: "single",
      locale: null,
      metadata: JSON.stringify({ changedFields: ["headline"] }),
      // Since the Single was registered, so the save is one of its own.
      created_at: new Date(),
    });

    const listed = (rows: ViewRow[]) =>
      rows.map(row => [row.kind, row.slug, row.title]);
    // Each View in turn, and after each the Single is still not stored: a
    // read that creates it would have written its defaults.
    const unstored = async () =>
      expect(
        await t.nextly.findSingle({ slug: ABOUT, createIfMissing: false })
      ).toBeNull();
    // The trail shows a save only of a document it finds stored, so the
    // save is withheld here, and reading it stores nothing.
    expect(await walk("recent", admin)).toEqual([]);
    await unstored();
    // 🔴 Listed under its title, read without storing it.
    expect(listed(await walk("scheduled", admin))).toEqual([
      ["single", ABOUT, "About us"],
    ]);
    await unstored();
    // 🔴 Saved, but with no document stored it is no one's draft: never
    // listed or counted with a status or an edit time it does not have.
    expect(await walk("drafts", admin)).toEqual([]);
    expect((await counts(admin)).drafts.count).toBe(0);
    await unstored();
  });

  it("leaves out of Scheduled a member in a language the site does not configure", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const ids = await seedDrafts(t);
    const mixed = await release(t, {
      title: "Mixed",
      kind: "release",
      when: new Date(Date.now() + DAY),
      members: [{ slug: POSTS, entryId: ids.published, action: "unpublish" }],
    });
    // The page draft scheduled in a language the site no longer has: a read
    // in it would answer with the default language, which cannot stand for
    // the translation scheduled.
    const ref = {
      scopeKind: "collection" as const,
      scopeSlug: PAGES,
      entryId: ids.pageDraft,
      locale: "xx",
    };
    await t.adapter.insert(RELEASE_MEMBERS_TABLE, {
      id: crypto.randomUUID(),
      releaseId: mixed,
      ...ref,
      action: "publish",
      memberKey: releaseMemberKey(mixed, ref),
      singleSlot: null,
      createdBy: ANA.id,
      createdAt: new Date(Date.now() + 60_000),
    });

    // 🔴 Listed and counted: the member in no language only.
    expect((await walk("scheduled", admin)).map(row => row.entryId)).toEqual([
      ids.published,
    ]);
    expect((await counts(admin)).scheduled).toEqual({
      count: 1,
      atLeast: false,
    });
  });

  it("continues Scheduled past a page whose last release has published since", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const ids = await seedDrafts(t);
    const now = Date.now();
    const sooner = await release(t, {
      title: "Sooner",
      kind: "release",
      when: new Date(now + DAY),
      members: [{ slug: POSTS, entryId: ids.teamDraft, action: "publish" }],
    });
    await release(t, {
      title: "Later",
      kind: "release",
      when: new Date(now + 2 * DAY),
      members: [{ slug: PAGES, entryId: ids.pageDraft, action: "publish" }],
    });

    const first = await onePage("scheduled", admin, 1);
    expect(first.items.map(row => row.entryId)).toEqual([ids.teamDraft]);
    expect(first.nextBefore).toBeDefined();
    // The release the first page ended in publishes before the next page is
    // asked: it is no longer read, and the walk still continues past it.
    await t.adapter.update(
      RELEASES_TABLE,
      { state: "published" },
      { and: [{ column: "id", op: "=", value: sooner }] }
    );
    let second: { items: ViewRow[] } | undefined;
    const statements = await statementsOf(dialect, async () => {
      second = await onePage("scheduled", admin, 1, first.nextBefore);
    });
    expect(second?.items.map(row => row.entryId)).toEqual([ids.pageDraft]);
    // 🔴 The later page reads releases from its cursor's scheduled instant,
    // not from the first release there is, so its bounded reading advances.
    const releaseReads = statements.filter(
      statement =>
        /^\s*select/i.test(statement) &&
        new RegExp(RELEASES_TABLE + "\\b").test(statement) &&
        !statement.includes(RELEASE_MEMBERS_TABLE)
    );
    expect(releaseReads.length).toBeGreaterThan(0);
    for (const read of releaseReads) {
      expect(read).toMatch(/scheduled_at\W*\s*>=/i);
    }
  });

  it("resumes a Scheduled walk stopped at its bound past the member it stopped on, sealed, though an earlier member is removed before the next page", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const ids = await seedDrafts(t);
    const now = Date.now();
    // A release holding two documents the reader may open, then as many
    // members as one walk reads after the second, each naming a document no
    // one may open, then one more the reader may open.
    const crowded = await release(t, {
      title: "Crowded",
      kind: "release",
      when: new Date(now + DAY),
      members: [
        { slug: POSTS, entryId: ids.published, action: "unpublish" },
        { slug: POSTS, entryId: ids.publicDraft, action: "publish" },
      ],
    });
    // The member scheduling the published post, the first the reader sees.
    const [shown] = await t.adapter.select<{ id: string }>(
      RELEASE_MEMBERS_TABLE,
      {
        where: {
          and: [
            { column: "releaseId", op: "=", value: crowded },
            { column: "entryId", op: "=", value: ids.published },
          ],
        },
      }
    );
    const hidden = Array.from({ length: 999 }, (_, i) => {
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: POSTS,
        entryId: `gone-${i}`,
        locale: null,
      };
      return {
        id: crypto.randomUUID(),
        releaseId: crowded,
        ...ref,
        action: "publish",
        memberKey: releaseMemberKey(crowded, ref),
        singleSlot: null,
        createdBy: ANA.id,
        // Added after the shown member, a second apart.
        createdAt: new Date(now + 60_000 + i * 1000),
      };
    });
    for (const member of hidden) {
      await t.adapter.insert(RELEASE_MEMBERS_TABLE, member);
    }
    // Added after every hidden member: past where the second page stops.
    const afterRef = {
      scopeKind: "collection" as const,
      scopeSlug: POSTS,
      entryId: ids.teamDraft,
      locale: null,
    };
    await t.adapter.insert(RELEASE_MEMBERS_TABLE, {
      id: crypto.randomUUID(),
      releaseId: crowded,
      ...afterRef,
      action: "publish",
      memberKey: releaseMemberKey(crowded, afterRef),
      singleSlot: null,
      createdBy: ANA.id,
      createdAt: new Date(now + 60_000 + hidden.length * 1000),
    });
    await release(t, {
      title: "Later",
      kind: "release",
      when: new Date(now + 2 * DAY),
      members: [{ slug: PAGES, entryId: ids.pageDraft, action: "publish" }],
    });
    const decoded = (cursor: string) =>
      decodePosition(cursor, z.record(z.string(), z.unknown()));
    const hiddenIds = hidden.map(member => member.id);

    // A page of one, filled: it continues past the member it showed, by
    // that member's own values. Its run of releases (Crowded and Later)
    // holds more members than one read of a run takes, so after that read
    // comes back full the run is read again release by release, in bounded
    // windows, from Crowded's first member.
    let first: { items: ViewRow[]; nextBefore?: string } = { items: [] };
    const firstStatements = await statementsOf(dialect, async () => {
      first = await onePage("scheduled", admin, 1);
    });
    expect(first.items.map(row => row.entryId)).toEqual([ids.published]);
    const firstMemberReads = firstStatements.filter(
      statement =>
        /^\s*select/i.test(statement) &&
        statement.includes(RELEASE_MEMBERS_TABLE)
    );
    // 🔴 The run's one read, of both releases' ids at once, then windows of
    // a single release.
    expect(firstMemberReads[0]).toMatch(/\bin\s*\(/i);
    expect(firstMemberReads.length).toBeGreaterThanOrEqual(2);
    for (const read of firstMemberReads.slice(1)) {
      expect(read).not.toMatch(/\bin\s*\(/i);
    }
    expect(decoded(first.nextBefore!)).toMatchObject({ member: shown!.id });

    // The next page shows the second member, then reads to its bound among
    // members no one may open, and stops on the last of them.
    let second: { items: ViewRow[]; nextBefore?: string } = { items: [] };
    const statements = await statementsOf(dialect, async () => {
      second = await onePage("scheduled", admin, 1, first.nextBefore);
    });
    expect(second.items.map(row => row.entryId)).toEqual([ids.publicDraft]);
    // The position is past the member the walk stopped on, by its own
    // values, though the reader may not open it (its added instant as the
    // database keeps it, to the second on SQLite).
    const stoppedOn = hidden[hidden.length - 1]!;
    expect(decoded(second.nextBefore!)).toMatchObject({
      release: crowded,
      member: stoppedOn.id,
    });
    // 🔴 Sealed: the position the reader is handed carries no member's id in
    // a form they can read.
    // Its body is read as bytes, as anyone holding it can: a position merely
    // encoded, not sealed, would show the member's id there.
    const body = Buffer.from(
      second.nextBefore!.split(".")[1]!,
      "base64url"
    ).toString("latin1");
    expect(body).not.toContain(stoppedOn.id);
    expect(body).not.toMatch(new RegExp(hiddenIds.join("|")));
    // 🔴 Every read of the members is a bounded window, never a release's
    // members whole.
    const memberReads = statements.filter(
      statement =>
        /^\s*select/i.test(statement) &&
        statement.includes(RELEASE_MEMBERS_TABLE)
    );
    expect(memberReads.length).toBeGreaterThan(0);
    for (const read of memberReads) expect(read).toMatch(/\blimit\b/i);

    // Two members before the stop are removed before the next page is asked,
    // as an editor removes documents from a release.
    for (const removed of [shown!.id, hidden[0]!.id]) {
      await t.adapter.delete(RELEASE_MEMBERS_TABLE, {
        and: [{ column: "id", op: "=", value: removed }],
      });
    }

    // 🔴 The page after reads on from the member it stopped on, so the
    // member added after it is listed, then the release after that.
    const third = await onePage("scheduled", admin, 1, second.nextBefore);
    expect(third.items.map(row => row.entryId)).toEqual([ids.teamDraft]);
    const fourth = await onePage("scheduled", admin, 1, third.nextBefore);
    expect(fourth.items.map(row => row.entryId)).toEqual([ids.pageDraft]);
    expect(fourth.nextBefore).toBeUndefined();
  }, 120_000);

  it("reads the next batch of releases past the last one read, though a release in the batch before publishes while the walk reads it", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const ids = await seedDrafts(t);
    const now = Date.now();
    // A full batch of releases, each scheduling only a document no one may
    // open, then one release after them the reader may open.
    const crowd: string[] = [];
    for (let i = 0; i < 100; i++) {
      crowd.push(
        await release(t, {
          title: `Hidden ${i}`,
          kind: "release",
          when: new Date(now + DAY + i * 60_000),
          members: [{ slug: POSTS, entryId: `gone-${i}`, action: "publish" }],
        })
      );
    }
    await release(t, {
      title: "Last",
      kind: "release",
      when: new Date(now + DAY + 100 * 60_000),
      members: [{ slug: POSTS, entryId: ids.teamDraft, action: "publish" }],
    });
    // While the walk reads the first batch's members, one release of that
    // batch publishes, leaving the scheduled releases one fewer. The first
    // read of members does it, whether one release's window or a run's.
    let published = false;
    const publishOnce = async () => {
      if (published) return;
      published = true;
      await t.adapter.update(
        RELEASES_TABLE,
        { state: "published" },
        { and: [{ column: "id", op: "=", value: crowd[1]! }] }
      );
    };
    const readWindow = ReleasesRepository.prototype.listMembersWindow;
    const readRun = ReleasesRepository.prototype.listMembersOfReleases;
    const windowSpy = vi
      .spyOn(ReleasesRepository.prototype, "listMembersWindow")
      .mockImplementation(async function (
        this: ReleasesRepository,
        ...args: Parameters<ReleasesRepository["listMembersWindow"]>
      ) {
        await publishOnce();
        return readWindow.apply(this, args);
      });
    const runSpy = vi
      .spyOn(ReleasesRepository.prototype, "listMembersOfReleases")
      .mockImplementation(async function (
        this: ReleasesRepository,
        ...args: Parameters<ReleasesRepository["listMembersOfReleases"]>
      ) {
        await publishOnce();
        return readRun.apply(this, args);
      });
    try {
      // 🔴 The second batch starts past the last release the first read, so
      // the release that moved up into the first hundred is still read.
      const page = await onePage("scheduled", admin, 1);
      expect(published).toBe(true);
      expect(page.items.map(row => row.entryId)).toEqual([ids.teamDraft]);
    } finally {
      windowSpy.mockRestore();
      runSpy.mockRestore();
    }
  }, 120_000);

  it("reads the members of many releases holding nothing the reader may open a run of releases at a time, not one read per release", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const ids = await seedDrafts(t);
    const now = Date.now();
    // Sixty releases, each scheduling only a document no one may open, then
    // one the reader may open after them.
    for (let i = 0; i < 60; i++) {
      await release(t, {
        title: `Hidden ${i}`,
        kind: "release",
        when: new Date(now + DAY + i * 60_000),
        members: [{ slug: POSTS, entryId: `gone-${i}`, action: "publish" }],
      });
    }
    await release(t, {
      title: "Last",
      kind: "release",
      when: new Date(now + DAY + 60 * 60_000),
      members: [{ slug: POSTS, entryId: ids.teamDraft, action: "publish" }],
    });
    let page: { items: ViewRow[]; nextBefore?: string } = { items: [] };
    const statements = await statementsOf(dialect, async () => {
      page = await onePage("scheduled", admin, 1);
    });
    expect(page.items.map(row => row.entryId)).toEqual([ids.teamDraft]);
    // 🔴 The 61 releases' members are read in runs of 25: three reads, each
    // bounded, where a read per release would be 61.
    const memberReads = statements.filter(
      statement =>
        /^\s*select/i.test(statement) &&
        statement.includes(RELEASE_MEMBERS_TABLE)
    );
    expect(memberReads.length).toBeGreaterThan(0);
    expect(memberReads.length).toBeLessThanOrEqual(Math.ceil(61 / 25));
    for (const read of memberReads) expect(read).toMatch(/\blimit\b/i);
  }, 120_000);

  it("answers a forged Scheduled position with nothing the reader's own walk does not list, and refuses one of another shape", async () => {
    const t = await boot();
    await owner(t);
    await people(t);
    await userWhoMay(t, THREE, "read", [
      POSTS,
      PAGES,
      NOTES,
      ABOUT,
      "content-releases",
    ]);
    const three = await sessionOf(THREE);
    const ids = await seedDrafts(t);
    const now = Date.now();
    // A release holding only the draft "three" may not read, soonest.
    const hidden = await release(t, {
      title: "Hidden",
      kind: "release",
      when: new Date(now + DAY / 2),
      members: [{ slug: POSTS, entryId: ids.teamDraft, action: "publish" }],
    });
    await release(t, {
      title: "Shown",
      kind: "release",
      when: new Date(now + DAY),
      members: [
        { slug: POSTS, entryId: ids.published, action: "unpublish" },
        { slug: PAGES, entryId: ids.pageDraft, action: "publish" },
      ],
    });
    const own = (await walk("scheduled", three)).map(row => row.entryId);
    expect(own).toEqual([ids.published, ids.pageDraft]);

    const [hiddenRelease] = await t.adapter.select<{ createdAt: Date }>(
      RELEASES_TABLE,
      { where: { and: [{ column: "id", op: "=", value: hidden }] } }
    );
    const [hiddenMember] = await t.adapter.select<{
      id: string;
      createdAt: Date;
    }>(RELEASE_MEMBERS_TABLE, {
      where: { and: [{ column: "releaseId", op: "=", value: hidden }] },
    });
    const iso = (value: Date | string) => new Date(value).toISOString();
    const positions = [
      // At the member the reader may not read, in the release holding it.
      {
        at: new Date(now + DAY / 2).toISOString(),
        made: iso(hiddenRelease!.createdAt),
        release: hidden,
        added: iso(hiddenMember!.createdAt),
        member: hiddenMember!.id,
      },
      // Before everything, naming no release there is.
      {
        at: "2000-01-01T00:00:00.000Z",
        made: "2000-01-01T00:00:00.000Z",
        release: "no-such-release",
        added: "2000-01-01T00:00:00.000Z",
        member: "no-such-member",
      },
    ];
    for (const position of positions) {
      const page = await onePage("scheduled", three, 50, forged(position));
      const listed = page.items.map(row => row.entryId);
      // 🔴 Only where the walk resumes: never a row the reader's own walk
      // leaves out.
      expect(listed.every(id => own.includes(id))).toBe(true);
      expect(listed).not.toContain(ids.teamDraft);
    }

    // A position of any other shape is refused as one this list never wrote.
    for (const before of [
      "not base64 at all!",
      forged({ release: hidden, member: hiddenMember!.id }),
      forged({ ...positions[1], extra: true }),
      forged({ ...positions[1], made: "yesterday" }),
    ]) {
      const response = await get(
        `content-views/scheduled?limit=5&before=${encodeURIComponent(before)}`,
        three
      );
      expect(response.status).toBe(400);
    }
  });

  it("lists each document's latest save by anyone, newest first, with who saved it, a page at a time", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const page = await create(t, ANA, PAGES, { title: "One" }, at(60));
    const note = await create(t, BEN, NOTES, { title: "Note" }, at(50));
    const post = await create(
      t,
      ANA,
      POSTS,
      { title: "Post", team: "public" },
      at(40)
    );
    // Saved again by someone else, later: one row, at its latest save.
    await save(t, BEN, PAGES, page, { title: "Two" }, at(30));

    const rows = await walk("recent", admin);
    expect(
      rows.map(row => [row.entryId, row.by?.userName ?? null, row.at])
    ).toEqual([
      [page, BEN.name, at(30).toISOString()],
      [post, ANA.name, at(40).toISOString()],
      [note, BEN.name, at(50).toISOString()],
    ]);
    expect(rows[0]).toMatchObject({ title: "Two", slug: PAGES });

    // A page at a time, the document saved twice is never shown again below.
    const paged = await walk("recent", admin, 1);
    expect(paged.map(row => row.entryId)).toEqual([page, post, note]);
  });

  it("keeps a document on a later page whose newer save, above the cursor, is one the reader cannot see", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const older = await create(t, ANA, PAGES, { title: "Older" }, at(60));
    const newer = await create(t, BEN, PAGES, { title: "Newer" }, at(40));
    // A save of the older page recorded in a language the site does not
    // configure, dated above the first page's cursor: no reader sees it, so
    // the older page was never shown above it.
    await t.adapter.insert("activity_log", {
      id: crypto.randomUUID(),
      actor_type: "user",
      user_id: BEN.id,
      user_name: BEN.name,
      user_email: BEN.email,
      action: "update",
      collection: PAGES,
      entry_id: older,
      entry_title: "Older, elsewhere",
      subject_kind: "collection",
      locale: "xx",
      metadata: JSON.stringify({ changedFields: ["title"] }),
      created_at: at(30),
    });

    const whole = await walk("recent", admin);
    expect(whole.map(row => row.entryId)).toEqual([newer, older]);
    // 🔴 A page at a time, the older page is still listed below the cursor:
    // the unseen save above it does not count as having shown it.
    const paged = await walk("recent", admin, 1);
    expect(paged.map(row => row.entryId)).toEqual([newer, older]);
  });

  /** A save in the trail, written as a row: `count` of them, a second apart from `when` on. */
  async function trailSaves(
    t: TestNextly,
    save: {
      collection: string;
      entryId: string;
      locale: string | null;
      when: Date;
      count: number;
      /** What the rows say they changed; a title by default. */
      changed?: string[];
    }
  ): Promise<void> {
    for (let i = 0; i < save.count; i++) {
      await t.adapter.insert("activity_log", {
        id: crypto.randomUUID(),
        actor_type: "user",
        user_id: BEN.id,
        user_name: BEN.name,
        user_email: BEN.email,
        action: "update",
        collection: save.collection,
        entry_id: save.entryId,
        entry_title: "Saved",
        subject_kind: "collection",
        locale: save.locale,
        metadata: JSON.stringify({ changedFields: save.changed ?? ["title"] }),
        created_at: new Date(save.when.getTime() + i * 1000),
      });
    }
  }

  it("names who made a draft's last change, a status change included, and no one where the reader may not be told of that change", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    // Ana edits a page; Ben, later, only unpublishes it, which leaves it a
    // draft and is its last change.
    const unpublished = await create(
      t,
      ANA,
      PAGES,
      { title: "Unpublished", status: "draft" },
      at(30)
    );
    await trailSaves(t, {
      collection: PAGES,
      entryId: unpublished,
      locale: null,
      when: at(10),
      count: 1,
      changed: ["status"],
    });
    // Ana edits another; its newer change, by Ben, is in a language the site
    // does not configure, which no reader is told of.
    const hidden = await create(
      t,
      ANA,
      PAGES,
      { title: "Hidden change", status: "draft" },
      at(30)
    );
    await trailSaves(t, {
      collection: PAGES,
      entryId: hidden,
      locale: "xx",
      when: at(10),
      count: 1,
    });

    const rows = await walk("drafts", admin);
    // 🔴 The unpublish is the change the row's time tells of: Ben, not Ana.
    expect(rows.find(each => each.entryId === unpublished)?.by?.userName).toBe(
      BEN.name
    );
    // 🔴 The newest change is one the reader may not be told of: no name,
    // never Ana's older save beside a time that is not hers.
    const hiddenRow = rows.find(each => each.entryId === hidden);
    expect(hiddenRow).toBeDefined();
    expect(hiddenRow?.by ?? null).toBeNull();
  });

  it("fills Recently edited's first page with the types the menu lists, though a plugin's newer submissions outnumber it", async () => {
    const t = await boot(COLLECTIONS, [forms]);
    const admin = await sessionOf(await owner(t));
    await people(t);
    // Four posts edited, then twenty-five submissions to a form, all newer.
    const posted: string[] = [];
    for (let i = 0; i < 4; i++) {
      posted.push(
        await create(t, ANA, POSTS, { title: `Post ${i}` }, at(100 - i))
      );
    }
    for (let i = 0; i < 25; i++) {
      await create(
        t,
        BEN,
        SUBMISSIONS,
        { title: `Submission ${i}` },
        at(50 - i)
      );
    }

    const first = await onePage("recent", admin, 3);
    // 🔴 A full page of posts, newest first; never a page emptied by the
    // submissions read first and left out after.
    expect(first.items.map(row => row.entryId)).toEqual([
      posted[3],
      posted[2],
      posted[1],
    ]);
    expect(first.items.every(row => row.slug === POSTS)).toBe(true);
    expect(first.nextBefore).toBeDefined();
  });

  it("continues Recently edited past a read that showed the reader nothing, to the older saves they may see", async () => {
    const t = await boot();
    await owner(t);
    await people(t);
    await userWhoMay(t, THREE, "read", [POSTS, PAGES, NOTES, ABOUT]);
    const three = await sessionOf(THREE);
    const open = await create(
      t,
      ANA,
      POSTS,
      { title: "Open", team: "public" },
      at(2_000)
    );
    const hidden = await create(
      t,
      BEN,
      POSTS,
      { title: "Team only", team: "editors" },
      at(1_900)
    );
    // More saves the "three" reader may not see than one read looks at,
    // all newer than the post they may.
    await trailSaves(t, {
      collection: POSTS,
      entryId: hidden,
      locale: null,
      when: at(1_800),
      count: 1_000,
    });

    // 🔴 The first read shows nothing and stops at its bound; the page still
    // leads on, and the next one reaches the post.
    const first = await onePage("recent", three, 5);
    expect(first.items).toEqual([]);
    expect(first.nextBefore).toBeDefined();
    // 🔴 It leads on past the last save it read, one the reader may not see:
    // the position names none of those saves, nor when any was made.
    const unseen = await t.adapter.select<{
      id: string;
      createdAt: Date | string;
    }>("activity_log", {
      columns: ["id", "createdAt"],
      where: { and: [{ column: "entryId", op: "=", value: hidden }] },
    });
    expect(unseen.length).toBeGreaterThan(0);
    expect(
      saysNothingOf(first.nextBefore!, [
        "createdAt",
        ...unseen.flatMap(row => [
          row.id,
          new Date(row.createdAt).toISOString(),
        ]),
      ])
    ).toBe(true);
    expect((await walk("recent", three, 5)).map(row => row.entryId)).toEqual([
      open,
    ]);
  }, 120_000);

  it("reads the saves above a later page's cursor a bounded number at a time", async () => {
    const t = await boot();
    const admin = await sessionOf(await owner(t));
    await people(t);
    const older = await create(t, ANA, PAGES, { title: "Older" }, at(50));
    const newest = await create(t, BEN, PAGES, { title: "Newest" }, at(10));
    // Many saves of the older page above the first page's cursor, in a
    // language the site does not configure: none shown, all read past.
    await trailSaves(t, {
      collection: PAGES,
      entryId: older,
      locale: "xx",
      when: at(9),
      count: 300,
    });

    const first = await onePage("recent", admin, 1);
    expect(first.items.map(row => row.entryId)).toEqual([newest]);
    let second: { items: ViewRow[] } | undefined;
    const statements = await statementsOf(dialect, async () => {
      second = await onePage("recent", admin, 1, first.nextBefore);
    });
    expect(second?.items.map(row => row.entryId)).toEqual([older]);
    // 🔴 Every read of the trail for the later page is a bounded one, the
    // look above its cursor included.
    const trailReads = statements.filter(
      statement =>
        /activity_log/i.test(statement) && /^\s*select/i.test(statement)
    );
    expect(trailReads.length).toBeGreaterThan(0);
    for (const read of trailReads) expect(read).toMatch(/\blimit\b/i);
  }, 120_000);

  it("reads a Drafts page of sixty draft-keeping collections with no exact count of any", async () => {
    const t = await boot(MANY);
    const admin = await sessionOf(await owner(t));
    await people(t);
    for (const type of MANY) {
      for (const minutes of [1, 2]) {
        await create(
          t,
          ANA,
          type.slug,
          { title: "Draft", status: "draft" },
          at(minutes)
        );
      }
    }
    // Once first, so what one page reads is not the boot's own first reads.
    await onePage("drafts", admin, 25);

    let page: { items: ViewRow[] } = { items: [] };
    const statements = await statementsOf(dialect, async () => {
      page = await onePage("drafts", admin, 25);
    });
    expect(page.items).toHaveLength(25);
    const ofCollections = statements.filter(statement =>
      /dc_cv_m\d\d/.test(statement)
    );
    const counts = ofCollections.filter(statement =>
      /\bcount\s*\(/i.test(statement)
    );
    // The reads of rows in the list's order, apart from the unordered reads
    // of ids (a bounded count, a heading read).
    const listReads = ofCollections.filter(
      statement =>
        !/\bcount\s*\(/i.test(statement) && /\border\s+by\b/i.test(statement)
    );
    const unorderedReads = ofCollections.filter(
      statement =>
        !/\bcount\s*\(/i.test(statement) && !/\border\s+by\b/i.test(statement)
    );
    // The columns of the first list read, as its SELECT names them.
    const columns = (
      listReads[0]?.match(/^\s*select\s+(.*?)\s+from\s/is)?.[1] ?? ""
    )
      .split(",")
      .filter(column => column.trim() !== "").length;
    if (process.env.CV_MEASURE) {
      console.log(
        `MEASURE ${dialect} ${JSON.stringify({
          statements: statements.length,
          collectionStatements: ofCollections.length,
          counts: counts.length,
          headingCounts: counts.filter(c => /\bin\s*\(/i.test(c)).length,
          draftCounts: counts.filter(c => !/\bin\s*\(/i.test(c)).length,
          listReads: listReads.length,
          unorderedReads: unorderedReads.length,
          columnsPerRow: columns,
        })}`
      );
    }
    // 🔴 No collection's drafts are counted whole. The one count left on
    // the page is the heading read's, over the page's own rows by their ids;
    // the Drafts read's own count is bounded at the rows it asks for, a read
    // of ids with a limit rather than a COUNT.
    for (const count of counts) expect(count).toMatch(/\bin\s*\(/i);
  }, 120_000);

  it("reads a bounded number of collections for one panel load's numbers, however many the site has", async () => {
    const t = await boot(MANY);
    const admin = await sessionOf(await owner(t));
    await people(t);
    for (const type of MANY) {
      await create(
        t,
        ANA,
        type.slug,
        { title: "Draft", status: "draft" },
        at(1)
      );
    }
    // Once first, so what one load reads is not the boot's own first reads.
    await counts(admin);

    let answered: { drafts: ViewCount } | undefined;
    const statements = await statementsOf(dialect, async () => {
      answered = await counts(admin);
    });

    // Each collection read is a statement naming its table: the twenty
    // counted, never the sixty.
    const tablesRead = new Set(
      statements.flatMap(statement =>
        [...statement.matchAll(/dc_cv_m\d\d/g)].map(match => match[0])
      )
    );
    expect(tablesRead.size).toBe(ATTENTION_MAX_COLLECTIONS);
    expect(answered?.drafts).toEqual({
      count: ATTENTION_MAX_COLLECTIONS,
      atLeast: true,
    });
  });
});

/**
 * `GET /api/admin-search?q=` through the real catch-all handler, the real
 * read decision and a real session: the admin's search finds entries and
 * Singles by title, and answers only what the person asking may open.
 *
 * - Up to 8 rows across collections, titles starting with the text before
 *   titles containing it, case ignored, each with its collection and, where
 *   the collection keeps drafts, its status.
 * - Only collections and Singles the person may read, through the list's own
 *   read path: a collection they hold no read on, the rows a read rule hides,
 *   an internal collection and one hidden from the menu are never answered.
 * - A collection whose read fails is left out; the rest are still answered,
 *   and the failure is not told.
 * - The title as the list shows it: the field the collection names as its
 *   title, in the site's default content language.
 * - A signed-in person's session only: an API key and no session are refused.
 *
 * Each case runs on every dialect configured, on a database of its own, and
 * the first user stored is the super admin.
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
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  defineCollection,
  defineSingle,
  text,
  type CollectionConfig,
  type SingleConfig,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { sanitizeConfig } from "../../../shared/types/config";

const ORIGIN = "http://localhost";

/** One row of the search's answer. */
interface FoundRow {
  kind: "entry" | "single";
  /** The collection's or Single's slug. */
  slug: string;
  /** The collection's plural label, or the Single's name. */
  label: string;
  id: string;
  title: string;
  status?: string;
}

/** A read rule that lets the reader see the public rows only. */
const publicRowsOnly = () =>
  ({ team: { equals: "public" } }) as unknown as boolean;

/** What a collection's failing read says, which the answer must not repeat. */
const READ_FAILURE = "search fixture: this collection's read fails";

/** Collections keyed by what each one is for in these cases. */
const POSTS = "posts";
const NOTES = "notes";
const PAGES = "pages";
const SECRETS = "secrets";
const HIDDEN = "hidden-things";
const INTERNAL_TYPE = "internal-things";
const BROKEN = "broken-reads";
const ABOUT = "about";
const BULLETINS = "bulletins";

const posts = defineCollection({
  slug: POSTS,
  labels: { singular: "Post", plural: "Posts" },
  status: true,
  versions: { drafts: true },
  fields: [text({ name: "title" })],
});

/** Its title is not called `title`: the list shows `heading`. */
const notes = defineCollection({
  slug: NOTES,
  labels: { singular: "Note", plural: "Notes" },
  admin: { useAsTitle: "heading" },
  access: { read: publicRowsOnly },
  fields: [text({ name: "heading" }), text({ name: "team" })],
});

const pages = defineCollection({
  slug: PAGES,
  labels: { singular: "Page", plural: "Pages" },
  fields: [text({ name: "title" })],
});

/** One no reader in these cases holds a read on. */
const secrets = defineCollection({
  slug: SECRETS,
  labels: { singular: "Secret", plural: "Secrets" },
  fields: [text({ name: "title" })],
});

/** Hidden from the admin's menus: never searched, even for a super admin. */
const hiddenThings = defineCollection({
  slug: HIDDEN,
  labels: { singular: "Hidden thing", plural: "Hidden things" },
  admin: { hidden: true },
  fields: [text({ name: "title" })],
});

/** Internal: never searched, even for a super admin. */
const internalThings: CollectionConfig = {
  slug: INTERNAL_TYPE,
  labels: { singular: "Internal thing", plural: "Internal things" },
  internal: true,
  fields: [text({ name: "title" })],
};

/** Its read fails before any row is read. */
const brokenReads = defineCollection({
  slug: BROKEN,
  labels: { singular: "Broken read", plural: "Broken reads" },
  hooks: {
    beforeRead: [
      () => {
        throw new Error(READ_FAILURE);
      },
    ],
  },
  fields: [text({ name: "title" })],
});

/**
 * Keeps drafts, and its read rule shows a reader its published entries only:
 * the one way a signed-in role is kept from a collection's drafts.
 */
const bulletins = defineCollection({
  slug: BULLETINS,
  labels: { singular: "Bulletin", plural: "Bulletins" },
  status: true,
  versions: { drafts: true },
  access: {
    read: () => ({ status: { equals: "published" } }) as unknown as boolean,
  },
  fields: [text({ name: "title" })],
});

const about: SingleConfig = defineSingle({
  slug: ABOUT,
  label: { singular: "About us" },
  fields: [text({ name: "title" })],
});

const COLLECTIONS = [
  posts,
  notes,
  pages,
  secrets,
  hiddenThings,
  internalThings,
  brokenReads,
  bulletins,
];

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let handle: TestNextly | undefined;

  afterEach(async () => {
    await handle?.destroy();
    handle = undefined;
  });

  function handlers(localized = false) {
    return createDynamicHandlers({
      config: sanitizeConfig({
        collections: COLLECTIONS,
        singles: [about],
        ...(localized
          ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
          : {}),
      }),
    });
  }

  async function boot(): Promise<TestNextly> {
    handle = await createTestNextly({
      dialect,
      collections: COLLECTIONS,
      singles: [about],
    });
    return handle;
  }

  /** The instance's first user, its super admin. */
  async function ownerOf(t: TestNextly): Promise<string> {
    const nextly = t.nextly as unknown as {
      users: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    };
    const created = await nextly.users.create({
      data: {
        email: "owner@example.com",
        password: "Password123!",
        name: "owner",
        isActive: true,
      },
    });
    return created.item.id;
  }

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

  function searchRequest(
    q: string,
    headers: Record<string, string>,
    localized = false
  ): Promise<Response> {
    return handlers(localized).GET(
      new Request(`${ORIGIN}/api/admin-search?q=${encodeURIComponent(q)}`, {
        headers: { origin: ORIGIN, ...headers },
      }),
      { params: Promise.resolve({ params: ["admin-search"] }) }
    );
  }

  /** The rows the person behind `cookie` is answered for `q`. */
  async function found(
    q: string,
    cookie: string,
    localized = false
  ): Promise<FoundRow[]> {
    const response = await searchRequest(q, { cookie }, localized);
    expect(response.status, await response.clone().text()).toBe(200);
    const body = (await response.json()) as { items: FoundRow[] };
    return body.items;
  }

  async function create(
    t: TestNextly,
    collection: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const nextly = t.nextly as unknown as {
      create: (a: {
        collection: string;
        data: Record<string, unknown>;
        overrideAccess: boolean;
      }) => Promise<{ item: { id: string } }>;
    };
    const created = await nextly.create({
      collection,
      data,
      overrideAccess: true,
    });
    return created.item.id;
  }

  it("answers up to 8 titles across collections, those starting with the text first, case ignored", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    // Three start with the text, in three collections; seven more contain it.
    await create(t, POSTS, { title: "Spring launch" });
    await create(t, PAGES, { title: "spring sale" });
    await create(t, NOTES, { heading: "SPRING notes", team: "public" });
    for (let i = 1; i <= 7; i += 1) {
      await create(t, PAGES, { title: `Our spring plan ${i}` });
    }
    // One that matches nothing: never answered.
    await create(t, POSTS, { title: "Autumn" });

    const rows = await found("spring", owner);

    expect(rows).toHaveLength(8);
    // The three that start with it lead, whatever their collection or case.
    expect(
      rows
        .slice(0, 3)
        .map(row => row.title)
        .sort()
    ).toEqual(["SPRING notes", "Spring launch", "spring sale"].sort());
    for (const row of rows.slice(3))
      expect(row.title).toMatch(/^Our spring plan/);
    expect(rows.map(row => row.title)).not.toContain("Autumn");
    // Each says its collection.
    const launch = rows.find(row => row.title === "Spring launch")!;
    expect(launch).toMatchObject({
      kind: "entry",
      slug: POSTS,
      label: "Posts",
    });
    expect(rows.find(row => row.title === "SPRING notes")).toMatchObject({
      slug: NOTES,
      label: "Notes",
    });
  });

  // SQLite alone: there the database folds case with Nextly's own function,
  // the same on every machine, while PostgreSQL's fold of these letters
  // depends on its locale. What is held is that a title the database matched
  // is never dropped, or ranked, by a case rule of the search's own.
  it.runIf(dialect === "sqlite")(
    "keeps and ranks the titles the database matched by its own case folding: a dotted capital I, a final sigma",
    async () => {
      const t = await boot();
      const owner = await sessionOf(await ownerOf(t));
      await create(t, POSTS, { title: "İstanbul guide" });
      await create(t, POSTS, { title: "To istanbul" });
      await create(t, PAGES, { title: "ΟΣΑ" });

      // "İ" folds to a plain "i", as the database folds it, so the title
      // starts with the text and ranks above the shorter one containing it.
      expect((await found("istanbul", owner)).map(row => row.title)).toEqual([
        "İstanbul guide",
        "To istanbul",
      ]);
      // A typed final sigma folds to "σ", as the capital in the title does.
      expect((await found("ος", owner)).map(row => row.title)).toEqual(["ΟΣΑ"]);
    }
  );

  it("says the status of an entry whose collection keeps drafts, and none where it keeps none", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    await create(t, POSTS, { title: "Drafted story" });
    await create(t, PAGES, { title: "Drafted page" });

    const rows = await found("drafted", owner);

    const story = rows.find(row => row.slug === POSTS)!;
    const page = rows.find(row => row.slug === PAGES)!;
    expect(story.status).toBe("draft");
    expect(page).toBeDefined();
    expect(page.status).toBeUndefined();
  });

  it("answers only what the person may read: no title from a collection they may not read, or from rows a read rule hides", async () => {
    const t = await boot();
    await ownerOf(t);
    // Reads the posts and the notes (whose rule shows the public rows), and
    // neither the pages nor the secrets.
    const reader = await userWhoMay(t, "reader", "read", [POSTS, NOTES]);
    await create(t, POSTS, { title: "Harbour post" });
    await create(t, NOTES, { heading: "Harbour public note", team: "public" });
    await create(t, NOTES, { heading: "Harbour private note", team: "inner" });
    await create(t, PAGES, { title: "Harbour page" });
    await create(t, SECRETS, { title: "Harbour secret" });

    const titles = (await found("harbour", await sessionOf(reader))).map(
      row => row.title
    );

    // What the reader may open is found: the search does answer them.
    expect(titles).toEqual(
      expect.arrayContaining(["Harbour post", "Harbour public note"])
    );
    // And nothing else: not a row the rule hides, not an unreadable collection.
    expect(titles).not.toContain("Harbour private note");
    expect(titles).not.toContain("Harbour page");
    expect(titles).not.toContain("Harbour secret");
  });

  it("never answers a draft's title to a role whose read rule shows it published entries only", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    const reader = await userWhoMay(t, "reader", "read", [BULLETINS]);
    await create(t, BULLETINS, {
      title: "Quokka published bulletin",
      status: "published",
    });
    await create(t, BULLETINS, { title: "Quokka draft bulletin" });
    // A word that only a draft's title holds.
    await create(t, BULLETINS, { title: "Wombat plans" });

    // The fixture reaches the drafts: a super admin, past every rule, finds
    // the draft-only word, and it is a draft.
    expect(await found("wombat", owner)).toEqual([
      expect.objectContaining({ title: "Wombat plans", status: "draft" }),
    ]);

    // The reader finds the published title (the rule admits it) and not the
    // draft beside it.
    expect(
      (await found("quokka", await sessionOf(reader))).map(row => row.title)
    ).toEqual(["Quokka published bulletin"]);

    // And for the word only a draft holds: no row, and the title nowhere in
    // the answer.
    const response = await searchRequest("wombat", {
      cookie: await sessionOf(reader),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect((JSON.parse(text) as { items: FoundRow[] }).items).toEqual([]);
    expect(text).not.toContain("Wombat");
  });

  it("never searches an internal collection or one hidden from the menu, even for a super admin", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    await create(t, POSTS, { title: "Lantern post" });
    await create(t, HIDDEN, { title: "Lantern hidden" });
    await create(t, INTERNAL_TYPE, { title: "Lantern internal" });

    const titles = (await found("lantern", owner)).map(row => row.title);

    expect(titles).toContain("Lantern post");
    expect(titles).not.toContain("Lantern hidden");
    expect(titles).not.toContain("Lantern internal");
  });

  it("leaves out a collection whose read fails, answers the rest, and does not tell the failure", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    await create(t, POSTS, { title: "Meadow post" });
    await create(t, BROKEN, { title: "Meadow broken" });
    const logger = t.getService("logger") as unknown as {
      warn: (...args: unknown[]) => void;
    };
    const warned = vi.spyOn(logger, "warn");

    const response = await searchRequest("meadow", { cookie: owner });
    const text = await response.text();

    // The server logs that the type was left out, naming it. A failing read
    // hook reaches the search already reduced to a generic message, so what
    // the log leaves out of a failure that carries the text or a title is
    // held by admin-search-log.test.ts; here, the log says neither.
    const logged = warned.mock.calls.map(call => JSON.stringify(call));
    expect(logged.some(line => line.includes(BROKEN))).toBe(true);
    for (const line of logged) {
      expect(line.toLowerCase()).not.toContain("meadow");
      expect(line).not.toContain(READ_FAILURE);
    }
    warned.mockRestore();

    expect(response.status, text).toBe(200);
    const titles = (JSON.parse(text) as { items: FoundRow[] }).items.map(
      row => row.title
    );
    expect(titles).toContain("Meadow post");
    expect(titles).not.toContain("Meadow broken");
    expect(text).not.toContain(READ_FAILURE);
  });

  it("finds a Single by its title, named as the Single, and not for a person who may not read it", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    const singles = t.getService("singleEntryService") as unknown as {
      update(
        slug: string,
        data: Record<string, unknown>,
        options: Record<string, unknown>
      ): Promise<{ success: boolean }>;
    };
    const saved = await singles.update(
      ABOUT,
      { title: "Orchard company story", _overwrite: true },
      { overrideAccess: true }
    );
    expect(saved.success, JSON.stringify(saved)).toBe(true);
    const reader = await userWhoMay(t, "reader", "read", [POSTS]);
    await create(t, POSTS, { title: "Orchard post" });

    const ownerRows = await found("orchard", owner);
    expect(ownerRows.find(row => row.kind === "single")).toMatchObject({
      slug: ABOUT,
      label: "About us",
      title: "Orchard company story",
    });

    // The reader holds no read on the Single: its row is not answered, while
    // the post they may read still is.
    const readerRows = await found("orchard", await sessionOf(reader));
    expect(readerRows.map(row => row.title)).toEqual(["Orchard post"]);
  });

  it("reads a Single nobody has saved without making it", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    const singles = t.getService("singleEntryService") as unknown as {
      get(
        slug: string,
        options: Record<string, unknown>
      ): Promise<{ success: boolean; data?: unknown }>;
    };
    const stored = () =>
      singles.get(ABOUT, { createIfMissing: false, overrideAccess: true });
    // Nobody has saved it: it holds no document yet.
    expect((await stored()).data).toBeUndefined();

    await found("our company", owner);

    // The search read it as it is, and wrote nothing: still no document.
    const after = await stored();
    expect(after.success).toBe(true);
    expect(after.data).toBeUndefined();
  });

  it("ranks a shorter title from a later collection above the titles found before it", async () => {
    // Ten collections in the menu: the first nine each hold a long title
    // starting with the text, the tenth the text itself.
    const many = Array.from({ length: 10 }, (_, i) =>
      defineCollection({
        slug: `shelf${String(i + 1).padStart(2, "0")}`,
        fields: [text({ name: "title" })],
      })
    );
    handle = await createTestNextly({ dialect, collections: many });
    const owner = await sessionOf(await ownerOf(handle));
    for (let i = 0; i < 9; i += 1) {
      await create(handle, many[i]!.slug, {
        title: `Homepage banner ${i + 1}`,
      });
    }
    await create(handle, many[9]!.slug, { title: "Home" });

    const response = await createDynamicHandlers({
      config: sanitizeConfig({ collections: many }),
    }).GET(
      new Request(`${ORIGIN}/api/admin-search?q=home`, {
        headers: { origin: ORIGIN, cookie: owner },
      }),
      { params: Promise.resolve({ params: ["admin-search"] }) }
    );
    const rows = ((await response.json()) as { items: FoundRow[] }).items;

    expect(rows[0]).toMatchObject({ title: "Home", slug: "shelf10" });
    expect(rows).toHaveLength(8);
  });

  it("finds the best title in a collection where many more titles than the answer holds contain the text", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    // Far more containing titles than the eight the answer holds, and the
    // exact one among them, wherever the list's order puts it.
    for (let i = 1; i <= 45; i += 1) {
      await create(t, PAGES, { title: `Back home ${i}` });
    }
    await create(t, PAGES, { title: "Home" });

    const rows = await found("home", owner);

    expect(rows[0]).toMatchObject({ title: "Home", slug: PAGES });
    expect(rows).toHaveLength(8);
  });

  it("still searches the Singles on a site with more collections than one answer reads", async () => {
    const collections = Array.from({ length: 51 }, (_, i) =>
      defineCollection({
        slug: `crate${String(i + 1).padStart(2, "0")}`,
        fields: [text({ name: "title" })],
      })
    );
    handle = await createTestNextly({
      dialect,
      collections,
      singles: [about],
    });
    const owner = await sessionOf(await ownerOf(handle));
    const singles = handle.getService("singleEntryService") as unknown as {
      update(
        slug: string,
        data: Record<string, unknown>,
        options: Record<string, unknown>
      ): Promise<{ success: boolean }>;
    };
    expect(
      (
        await singles.update(
          ABOUT,
          { title: "Nightingale company story", _overwrite: true },
          { overrideAccess: true }
        )
      ).success
    ).toBe(true);

    const response = await createDynamicHandlers({
      config: sanitizeConfig({ collections, singles: [about] }),
    }).GET(
      new Request(`${ORIGIN}/api/admin-search?q=nightingale`, {
        headers: { origin: ORIGIN, cookie: owner },
      }),
      { params: Promise.resolve({ params: ["admin-search"] }) }
    );
    const rows = ((await response.json()) as { items: FoundRow[] }).items;

    expect(rows).toEqual([
      expect.objectContaining({ kind: "single", slug: ABOUT }),
    ]);
  });

  it("matches the title in the site's default content language, not another", async () => {
    handle = await createTestNextly({
      dialect,
      collections: [
        defineCollection({
          slug: "articles",
          labels: { singular: "Article", plural: "Articles" },
          localized: true,
          fields: [text({ name: "title", localized: true })],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const owner = await sessionOf(await ownerOf(handle));
    const nextly = handle.nextly as unknown as {
      create: (a: Record<string, unknown>) => Promise<{ item: { id: string } }>;
      update: (a: Record<string, unknown>) => Promise<unknown>;
    };
    const created = await nextly.create({
      collection: "articles",
      data: { title: "Morning news" },
      locale: "en",
      overrideAccess: true,
    });
    await nextly.update({
      collection: "articles",
      id: created.item.id,
      // A second write of the same entry, so it names no version it read.
      data: { title: "Morgennachrichten", _overwrite: true },
      locale: "de",
      overrideAccess: true,
    });

    expect((await found("morning", owner, true)).map(row => row.title)).toEqual(
      ["Morning news"]
    );
    expect(await found("morgen", owner, true)).toEqual([]);
  });

  it("refuses an API key and a request with no session, before searching", async () => {
    const t = await boot();
    const ownerId = await ownerOf(t);
    const keys = t.getService("apiKeyService") as unknown as {
      createApiKey: (
        userId: string,
        input: Record<string, unknown>
      ) => Promise<{ key: string }>;
    };
    const { key } = await keys.createApiKey(ownerId, {
      name: "script",
      tokenType: "full-access",
      expiresIn: "unlimited",
    });

    const byKey = await searchRequest("spring", {
      authorization: `Bearer ${key}`,
    });
    expect(byKey.status).toBe(403);

    const anonymous = await searchRequest("spring", {});
    expect(anonymous.status).toBe(401);
  });

  it("refuses text shorter than two characters, as a validation refusal, and searches two", async () => {
    const t = await boot();
    const owner = await sessionOf(await ownerOf(t));
    await create(t, POSTS, { title: "Sparrow post" });

    // The control: two characters are searched, so the refusal below is the
    // length's doing, not a route that answers nothing.
    expect((await found("sp", owner)).map(row => row.title)).toEqual([
      "Sparrow post",
    ]);

    const response = await searchRequest("s", { cookie: owner });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });
});

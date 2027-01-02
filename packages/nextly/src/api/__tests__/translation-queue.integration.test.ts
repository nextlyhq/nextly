/**
 * The translation queue lists, for one language, every missing and out-of-date
 * translatable FIELD across the collections and Singles the caller may read, page by page
 * by a cursor that survives a save. Its access is the worklist's: a collection refused at
 * the gate contributes nothing and is not named, a read that FAILS is named as not
 * consulted, and a field whose read rule withholds it in a language is listed for no one.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/middleware", async importActual => {
  const actual = await importActual<typeof import("../../auth/middleware")>();
  return {
    ...actual,
    requireAuthentication: vi.fn(async () => ({
      userId: "u1",
      userEmail: "u@x.test",
      userName: "U",
      authMethod: "session" as const,
      permissions: [] as string[],
      claims: {},
    })),
  };
});

// The held-draft read fails for the sources named here, as a database error would.
const draftRead = vi.hoisted(() => ({ fails: new Set<string>() }));
vi.mock("../../domains/i18n/provenance/field-status", async importActual => {
  const actual =
    await importActual<
      typeof import("../../domains/i18n/provenance/field-status")
    >();
  return {
    ...actual,
    fieldProvenanceOf: vi.fn(
      async (
        ...args: Parameters<typeof actual.fieldProvenanceOf>
      ): ReturnType<typeof actual.fieldProvenanceOf> => {
        if (args[4] === "draft" && draftRead.fails.has(args[2].scopeSlug)) {
          throw new Error("draft read failed");
        }
        return actual.fieldProvenanceOf(...args);
      }
    ),
  };
});

// A Single's document lookup fails for the slugs named here, as a database error would.
const lookup = vi.hoisted(() => ({ fails: new Set<string>() }));
vi.mock(
  "../../domains/singles/services/single-document-access",
  async importActual => {
    const actual =
      await importActual<
        typeof import("../../domains/singles/services/single-document-access")
      >();
    return {
      ...actual,
      resolveSingleDocumentId: vi.fn(
        async (
          ...args: Parameters<typeof actual.resolveSingleDocumentId>
        ): ReturnType<typeof actual.resolveSingleDocumentId> => {
          if (lookup.fails.has(args[0])) throw new Error("lookup failed");
          return actual.resolveSingleDocumentId(...args);
        }
      ),
    };
  }
);

// The stamp-column probe fails for the translations tables named here, as a
// failed catalogue read would.
const probe = vi.hoisted(() => ({ fails: new Set<string>() }));
vi.mock(
  "../../domains/i18n/runtime/companion-readiness",
  async importActual => {
    const actual =
      await importActual<
        typeof import("../../domains/i18n/runtime/companion-readiness")
      >();
    return {
      ...actual,
      resolveCompanionColumn: vi.fn(
        async (
          ...args: Parameters<typeof actual.resolveCompanionColumn>
        ): ReturnType<typeof actual.resolveCompanionColumn> => {
          if (probe.fails.has(args[1])) throw new Error("probe failed");
          return actual.resolveCompanionColumn(...args);
        }
      ),
    };
  }
);

// An installation whose table of where translated values came from is not
// there yet, as one that has not migrated is: nothing is recorded to read.
const provenance = vi.hoisted(() => ({ absent: false }));
vi.mock(
  "../../domains/i18n/provenance/record-provenance",
  async importActual => {
    const actual =
      await importActual<
        typeof import("../../domains/i18n/provenance/record-provenance")
      >();
    return {
      ...actual,
      translationProvenancePresent: vi.fn(
        async (
          ...args: Parameters<typeof actual.translationProvenancePresent>
        ): Promise<boolean> =>
          provenance.absent
            ? false
            : actual.translationProvenancePresent(...args)
      ),
    };
  }
);

// The page's read budget, lowered where a test needs a page of rows with no
// readable work to end the page.
const pageBudget = vi.hoisted(() => ({
  value: undefined as number | undefined,
}));
vi.mock(
  "../../domains/i18n/services/translation-queue-service",
  async importActual => {
    const actual =
      await importActual<
        typeof import("../../domains/i18n/services/translation-queue-service")
      >();
    return {
      ...actual,
      get QUEUE_PAGE_READ_BUDGET() {
        return pageBudget.value ?? actual.QUEUE_PAGE_READ_BUDGET;
      },
    };
  }
);

import { expireCompanionReadiness } from "../../domains/i18n/runtime/companion-readiness";
import { registerHook, unregisterHook } from "../../hooks";
import type { HookHandler } from "../../hooks/types";
import { TRANSLATION_PROVENANCE_TABLE } from "../../schemas/translation-provenance";
import {
  grantTo,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, repeater, text } from "../../config";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import type { CollectionsHandler } from "../../services/collections-handler";

let current: TestNextly | undefined;
afterEach(async () => {
  pageBudget.value = undefined;
  lookup.fails.clear();
  draftRead.fails.clear();
  probe.fails.clear();
  provenance.absent = false;
  await current?.destroy();
  current = undefined;
});

interface QueueField {
  name: string;
  label: string;
  state: string;
  origin?: string;
  sourceLocale?: string;
}

interface QueueItem {
  kind?: string;
  collection: string;
  id: string;
  title?: string;
  fields: QueueField[];
}

interface QueueBody {
  items: QueueItem[];
  meta: {
    total: number;
    limit: number;
    page?: number;
    totalPages?: number;
    hasNext?: boolean;
    hasPrev?: boolean;
    nextCursor?: string;
    notConsulted?: string[];
    unanswerable?: string[];
    counts?: {
      all: number;
      missing: number;
      outOfDate: number;
      exact: boolean;
    };
  };
}

async function queue(query: string): Promise<QueueBody> {
  const { getTranslationQueue } = await import("../translation-queue");
  const res = await getTranslationQueue(
    new Request(`http://t/api/translations/fields?${query}`)
  );
  expect(res.status).toBe(200);
  return (await res.json()) as QueueBody;
}

/** Every page from `first`, following `meta.nextCursor` until it is gone. */
async function wholeQueue(query: string): Promise<QueueBody[]> {
  const pages: QueueBody[] = [];
  let next: string | undefined;
  let q = query;
  for (let guard = 0; guard < 50; guard += 1) {
    const page = await queue(next ? `${q}&cursor=${next}` : q);
    pages.push(page);
    next = page.meta.nextCursor;
    if (next === undefined) return pages;
    // A cursor rides the SAME state and limit it was given under; the loop
    // re-asks with the original query plus the cursor, as the admin does.
    q = query;
  }
  throw new Error("the queue never ended");
}

/**
 * The caller's sources. `drafts` holds a drafts-enabled collection's changes
 * as working drafts; `held` adds a collection and a Single that have a status
 * too, where a save over a live language is held while the live row stays as
 * it was.
 */
async function boot(drafts = false, held = false): Promise<TestNextly> {
  current = await createTestNextly({
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        ...(drafts ? { versions: { drafts: true } } : {}),
        // The caller reads only the public pages.
        access: {
          read: () => ({ team: { equals: "public" } }) as unknown as boolean,
        },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "summary", localized: true }),
          // A field no reader may read: the queue names no field its caller
          // cannot see, whatever the predicate or the provenance answer says.
          text({
            name: "internal",
            localized: true,
            access: { read: () => false },
          }),
          text({ name: "team", localized: false }),
        ],
      }),
      defineCollection({
        slug: "notes",
        localized: true,
        access: { read: () => true },
        fields: [text({ name: "body", localized: true })],
      }),
      ...(held
        ? [
            defineCollection({
              slug: "articles",
              localized: true,
              status: true,
              versions: { drafts: true },
              access: { read: () => true },
              fields: [
                text({ name: "title", localized: true }),
                text({ name: "summary", localized: true }),
              ],
            }),
          ]
        : []),
      // A collection the caller may not read at all: excluded at the gate,
      // and not named — a source one may not read is not "not consulted".
      defineCollection({
        slug: "secrets",
        localized: true,
        fields: [text({ name: "title", localized: true })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "banner",
        localized: true,
        fields: [text({ name: "headline", localized: true })],
      }),
      // A Single whose saved changes are held as drafts, as a drafts-held
      // collection's are.
      ...(held
        ? [
            defineSingle({
              slug: "notice",
              localized: true,
              status: true,
              versions: { drafts: true },
              fields: [
                text({ name: "headline", localized: true }),
                text({ name: "smallPrint", localized: true }),
              ],
            }),
          ]
        : []),
    ],
    localization: { locales: ["en", "de"], defaultLocale: "en" },
  });
  await userWhoMay(current, "u1", "read", [
    "pages",
    "notes",
    "banner",
    ...(held ? ["articles", "notice"] : []),
  ]);
  return current;
}

type Update = (
  id: string,
  locale: string,
  data: Record<string, unknown>
) => Promise<unknown>;

function writerOf(t: TestNextly, slug = "pages"): { entry: Update } {
  const handler = t.getService(
    "collectionsHandler"
  ) as unknown as CollectionsHandler;
  return {
    entry: (id, locale, data) =>
      handler.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          overrideAccess: true,
          locale,
          user: { id: "u1" },
        },
        { ...data, _overwrite: true }
      ),
  };
}

async function createPage(
  t: TestNextly,
  data: Record<string, unknown>
): Promise<string> {
  return createIn(t, "pages", { team: "public", ...data });
}

/** An entry of `collection` in English, with no access passed. */
async function createIn(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const created = (await t.nextly.create({
    collection,
    locale: "en",
    data,
  })) as unknown as { item: { id: string } };
  return created.item.id;
}

describe("the translation queue, per field", () => {
  it("lists a partly translated document with only its missing fields", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const id = await createPage(t, { title: "Hello", summary: "A summary" });
    await entry(id, "de", { title: "Hallo" });

    const { items, meta } = await queue("locale=de&state=missing");
    // The public `missing` state never shows this document — it IS partly
    // translated — and the queue exists so it still appears, naming the one
    // field that is missing and not the one that is written.
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ collection: "pages", id });
    expect(items[0].fields).toEqual([
      { name: "summary", label: "summary", state: "missing" },
    ]);
    expect(meta.total).toBe(1);
  });

  it("names a document by its default-language title where the worked-on language holds none", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const untitled = await createPage(t, { title: "Fresh" });
    const titled = await createPage(t, { title: "Hello", summary: "S" });
    await entry(titled, "de", { title: "Hallo" });

    const { items } = await queue("locale=de&state=missing");
    // The German title is the missing work, so the English one names the
    // document rather than its id.
    expect(items.find(d => d.id === untitled)?.title).toBe("Fresh");
    // A title the worked-on language holds is its own.
    expect(items.find(d => d.id === titled)?.title).toBe("Hallo");
  });

  it("pages across collections and a Single in order, with no repeats or gaps, rows sharing one second", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const ids: string[] = [];
    for (const title of ["A", "B", "C", "D", "E"]) {
      ids.push(await createPage(t, { title }));
    }
    // One note partly translated, so both sources hold work on every page.
    const note = (await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "A note" },
    })) as unknown as { item: { id: string } };
    await t.nextly.create({
      collection: "pages",
      locale: "en",
      data: { title: "Done", team: "private" },
    });
    await t.nextly.updateSingle({
      slug: "banner",
      locale: "en",
      data: { headline: "Sale", _overwrite: true },
    } as never);
    await entry(ids[4], "de", { title: "E (de)" });
    // Every page and note stamped at one second, so the id alone orders them,
    // across both collections, and every page boundary falls inside the tie —
    // the case an offset page breaks. The banner is stamped a minute earlier,
    // so it is served last.
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    await adapter.executeQuery("UPDATE dc_pages SET updated_at = 1767225600");
    await adapter.executeQuery("UPDATE dc_notes SET updated_at = 1767225600");
    await adapter.executeQuery(
      "UPDATE single_banner SET updated_at = 1767225540"
    );

    const pages = await wholeQueue("locale=de&state=missing&limit=2");
    const seen = pages.flatMap(p => p.items);
    const keys = seen.map(d => `${d.collection}:${d.id}`);
    // Nothing private, every unfinished document exactly once, in the queue's
    // order across the sources. The fifth author's title was translated and it
    // holds no other field with an English value, so it has left the queue: a
    // save takes its document out.
    const tied = [
      ...ids.slice(0, 4).map(id => ({ collection: "pages", id })),
      { collection: "notes", id: note.item.id },
    ]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(d => `${d.collection}:${d.id}`);
    const banner = seen.find(d => d.kind === "single");
    expect(banner).toMatchObject({ collection: "banner", kind: "single" });
    expect(keys).toEqual([...tied, `banner:${banner?.id}`]);
    // The note and the Single are counted by their own counts. The pages
    // carry a field read rule, so the first page counts the two of them it
    // read, not a count that also sees the field the caller may not read.
    expect(pages[0].meta.total).toBe(4);
  });

  it("reaches past five hundred documents, where the worklist's paging stopped", async () => {
    const t = await boot();
    const ids: string[] = [];
    for (let i = 0; i < 501; i += 1) {
      ids.push(await createPage(t, { title: `Doc ${i}` }));
    }

    const pages = await wholeQueue("locale=de&state=missing&limit=200");
    const seen = pages.flatMap(p => p.items).map(d => d.id);
    // Five hundred and one documents, three pages, none twice: the cursor
    // reaches where the worklist's offset paging capped out.
    expect(seen).toHaveLength(501);
    expect(new Set(seen).size).toBe(501);
    expect(ids.every(id => seen.includes(id))).toBe(true);
  }, 120_000);

  it("moves past a full page whose rows all hold work the caller may not see", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    // The one document with readable work.
    const visible = await createPage(t, { title: "Visible" });
    // Two documents whose only untranslated field is the one no reader may
    // read: the read returns them, and they hold no work to offer.
    for (const title of ["Hidden one", "Hidden two"]) {
      const id = await createPage(t, { title, internal: "Hidden work" });
      await entry(id, "de", { title: `${title} (de)` });
    }
    // The visible one stamped a minute back, so it sorts last.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `UPDATE dc_pages SET updated_at = updated_at - 60 WHERE id = '${visible}'`
    );

    // The read budget is what ends a page of hidden-only rows: at two rows the
    // page stops after them instead of reading on to the visible one.
    pageBudget.value = 2;
    // A limit of two fills the first read with the two hidden-only rows: the
    // first page holds nothing, and its cursor moves on past them.
    const pages = await wholeQueue("locale=de&state=missing&limit=2");
    expect(pages[0].items).toEqual([]);
    expect(pages[0].meta.nextCursor).toBeDefined();
    expect(pages.flatMap(p => p.items).map(d => d.id)).toEqual([visible]);
  });

  it("resumes a source whose read failed on a later page where it stood", async () => {
    const t = await boot();
    for (const body of ["Older note", "Old note"]) {
      await t.nextly.create({
        collection: "notes",
        locale: "en",
        data: { body },
      });
    }
    // The notes stamped a minute back, so the pages sort first and the first
    // page is theirs.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery("UPDATE dc_notes SET updated_at = updated_at - 60");
    const ids = [
      await createPage(t, { title: "A" }),
      await createPage(t, { title: "B" }),
    ];

    const query = "locale=de&state=missing&limit=1";
    const first = await queue(query);
    expect(first.items.map(d => d.collection)).toEqual(["pages"]);
    // The pages' read fails on the second page, after one of them was served,
    // while the notes keep the walk going.
    draftRead.fails.add("pages");
    const second = await queue(`${query}&cursor=${first.meta.nextCursor}`);
    expect(second.meta.notConsulted).toEqual(["pages"]);
    draftRead.fails.clear();

    const served = [...first.items, ...second.items];
    let next = second.meta.nextCursor;
    for (let guard = 0; next !== undefined && guard < 20; guard += 1) {
      const page = await queue(`${query}&cursor=${next}`);
      served.push(...page.items);
      next = page.meta.nextCursor;
    }
    // Every page document served exactly once: the recovered source resumed
    // after the one it had served, rather than serving it again from its
    // start.
    const pageIds = served.filter(d => d.collection === "pages").map(d => d.id);
    expect(pageIds.sort()).toEqual([...ids].sort());
  });

  it("starts its next page after the last row its read returned, though a read hook turns the page around", async () => {
    const t = await boot();
    const [oldest, middle, newest] = [
      await createPage(t, { title: "C" }),
      await createPage(t, { title: "B" }),
      await createPage(t, { title: "A" }),
    ];
    // Stamped one after another, ten seconds apart: A is the most recent.
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    await adapter.executeQuery("UPDATE dc_pages SET updated_at = 1767225600");
    await adapter.executeQuery(
      `UPDATE dc_pages SET updated_at = 1767225580 WHERE id = '${oldest}'`
    );
    await adapter.executeQuery(
      `UPDATE dc_pages SET updated_at = 1767225590 WHERE id = '${middle}'`
    );
    // A read hook hands each page back oldest first. A read of one document
    // (the queue reads each listed document's texts) is handed back as it is.
    const turnAround: HookHandler = ctx =>
      Array.isArray(ctx.data) ? [...ctx.data].reverse() : ctx.data;
    registerHook("afterRead", "pages", turnAround);

    try {
      const pages = await wholeQueue("locale=de&state=missing&limit=2");
      // The first read returns A then B, and the hook turns them around. The
      // queue sets its page back in its own order, and the next page starts
      // after B, the last row the read returned: taken after the last row the
      // hook left, it would start after A and ask for B again.
      expect(pages.flatMap(p => p.items).map(d => d.id)).toEqual([
        newest,
        middle,
        oldest,
      ]);
    } finally {
      unregisterHook("afterRead", "pages", turnAround);
    }
  });

  it("starts its next page after the last row its read returned, though a read hook hands back fewer", async () => {
    const t = await boot();
    const [oldest, middle, newest] = [
      await createPage(t, { title: "C" }),
      await createPage(t, { title: "B" }),
      await createPage(t, { title: "A" }),
    ];
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    await adapter.executeQuery("UPDATE dc_pages SET updated_at = 1767225600");
    await adapter.executeQuery(
      `UPDATE dc_pages SET updated_at = 1767225580 WHERE id = '${oldest}'`
    );
    await adapter.executeQuery(
      `UPDATE dc_pages SET updated_at = 1767225590 WHERE id = '${middle}'`
    );
    // A read hook hands back only the first row of each page. A read of one
    // document is handed back as it is.
    const firstOnly: HookHandler = ctx =>
      Array.isArray(ctx.data) ? ctx.data.slice(0, 1) : ctx.data;
    registerHook("afterRead", "pages", firstOnly);

    try {
      const pages = await wholeQueue("locale=de&state=missing&limit=2");
      // The first read fills its limit with A and B, and the hook hands back A
      // alone. B stays out, as the hook means it to, and the read is not at
      // its end: the next page starts after B and reaches C. Counted after the
      // hook, the read would look too short for its limit, and C would never
      // be reached.
      expect(pages.flatMap(p => p.items).map(d => d.id)).toEqual([
        newest,
        oldest,
      ]);
    } finally {
      unregisterHook("afterRead", "pages", firstOnly);
    }
  });

  it("answers in the canonical list envelope, its paging flags agreeing with the cursor", async () => {
    const t = await boot();
    // Notes, whose fields carry no read rule, so their own count is the total.
    for (const body of ["A", "B", "C"]) {
      await t.nextly.create({
        collection: "notes",
        locale: "en",
        data: { body },
      });
    }

    const pages = await wholeQueue("locale=de&state=missing&limit=2");
    expect(pages).toHaveLength(2);
    // The first page of three documents at two a page: two pages of work left,
    // and a next one to ask for.
    expect(pages[0].meta).toMatchObject({
      total: 3,
      page: 1,
      limit: 2,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    });
    // The last page was asked from a cursor and gives none.
    expect(pages[1].meta).toMatchObject({ hasNext: false, hasPrev: true });
    for (const page of pages) {
      expect(page.meta.hasNext).toBe(page.meta.nextCursor !== undefined);
    }
  });

  it("lists an out-of-date field, and a translation with no recorded origin as may be out of date", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const toldId = await createPage(t, { title: "Told", summary: "S" });
    const legacyId = await createPage(t, { title: "Legacy" });
    await entry(toldId, "de", { title: "Told (de)", summary: "S (de)" });
    await entry(legacyId, "de", { title: "Legacy (de)" });
    // A second later, so a stamp comparison sees both sources move.
    await new Promise(resolve => setTimeout(resolve, 1100));
    await entry(toldId, "en", { title: "Told, changed" });
    await entry(legacyId, "en", { title: "Legacy, changed" });
    // The legacy document's records are removed: its translation now reads as
    // one made before origins were recorded, which no field answer can tell.
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    await adapter.executeQuery(
      `DELETE FROM ${TRANSLATION_PROVENANCE_TABLE} WHERE scope_slug = 'pages' AND entry_id = '${legacyId}'`
    );

    // Somebody who only reads the pages is named the one whose published
    // source moved, by its record. A stamp also tells of work not published,
    // so what only the stamp says is not told to them.
    const reader = await queue("locale=de&state=outOfDate");
    expect(reader.items.map(d => d.id)).toEqual([toldId]);

    // The same caller, once they may edit the pages, is told of both.
    await grantTo(t, "u1", "update", ["pages"]);
    const { items } = await queue("locale=de&state=outOfDate");
    expect(items.map(d => d.id).sort()).toEqual([legacyId, toldId].sort());
    const told = items.find(d => d.id === toldId);
    expect(told?.fields).toEqual([
      {
        name: "title",
        label: "title",
        state: "outOfDate",
        // The German was saved through the handler with no claim of its own,
        // so it is recorded as a person's translation from the default.
        origin: "person",
        sourceLocale: "en",
      },
    ]);
    const legacy = items.find(d => d.id === legacyId);
    expect(legacy?.fields).toEqual([
      { name: "title", label: "title", state: "mayBeOutOfDate" },
    ]);
  });

  /**
   * A page whose German was written before origins were recorded, behind its
   * English: both its translated fields are judged by the language's stamp
   * alone. Answers the page's id.
   */
  async function legacyGermanBehind(t: TestNextly): Promise<string> {
    const { entry } = writerOf(t);
    const id = await createPage(t, { title: "Legacy", summary: "S" });
    await entry(id, "de", { title: "Legacy (de)", summary: "S (de)" });
    // A second later, so a stamp comparison sees the source move.
    await new Promise(resolve => setTimeout(resolve, 1100));
    await entry(id, "en", { title: "Legacy, changed", summary: "S, changed" });
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `DELETE FROM ${TRANSLATION_PROVENANCE_TABLE} WHERE scope_slug = 'pages' AND entry_id = '${id}'`
    );
    return id;
  }

  it("keeps a translation with no recorded origin listed after another field of its language is saved", async () => {
    const t = await boot();
    const id = await legacyGermanBehind(t);
    // One field is translated again: the language is written after its
    // source, and the field written has a record of its own.
    await writerOf(t).entry(id, "de", { title: "Legacy, changed (de)" });

    const { items } = await queue("locale=de&state=outOfDate");
    // The summary was not touched: it still predates the source's change.
    expect(items.find(d => d.id === id)?.fields).toEqual([
      {
        name: "summary",
        label: "summary",
        state: "mayBeOutOfDate",
        origin: "unknown",
        sourceLocale: "en",
      },
    ]);
  });

  it("lists such a translation no longer once it is saved too", async () => {
    const t = await boot();
    const id = await legacyGermanBehind(t);
    const { entry } = writerOf(t);
    await entry(id, "de", { title: "Legacy, changed (de)" });
    const before = await queue("locale=de&state=outOfDate");
    expect(
      before.items.find(d => d.id === id)?.fields.map(f => f.name)
    ).toEqual(["summary"]);

    await entry(id, "de", { summary: "S, changed (de)" });
    const { items } = await queue("locale=de&state=outOfDate");
    expect(items.find(d => d.id === id)).toBeUndefined();
  });

  it("lists no field whose default-language value is blank", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    // The summary is never written in English: there is nothing to carry over,
    // so it is not missing work however blank it is in German.
    const blank = await createPage(t, { title: "Only a title" });
    await entry(blank, "de", { title: "Nur ein Titel" });
    // Beside it, one whose summary DOES have a source value: that one is work.
    const held = await createPage(t, { title: "Both", summary: "S" });
    await entry(held, "de", { title: "Beides" });

    const { items } = await queue("locale=de&state=missing");
    expect(items.map(d => d.id)).toEqual([held]);
    expect(items[0].fields.map(f => f.name)).toEqual(["summary"]);
  });

  it("neither lists nor counts a document blank in the default language that the worked-on one never touched", async () => {
    const t = await boot();
    // A note with its one translatable field left blank in English and no
    // German row at all: nothing to carry over, so no work, in the rows or in
    // the total. (A page cannot be this: its create fills a blank title.)
    await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "" },
    });
    const work = await createPage(t, { title: "Work" });

    const { items, meta } = await queue("locale=de&state=missing");
    expect(items.map(d => d.id)).toEqual([work]);
    expect(meta.total).toBe(1);
  });

  it("answers each filter with its own fields, and all with their union", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const missingOnly = await createPage(t, { title: "Fresh" });
    const staleId = await createPage(t, { title: "Old" });
    await entry(staleId, "de", { title: "Alt" });
    await new Promise(resolve => setTimeout(resolve, 1100));
    await entry(staleId, "en", { title: "Old, changed" });

    const missing = await queue("locale=de&state=missing");
    expect(missing.items.map(d => d.id)).toEqual([missingOnly]);
    const outOfDate = await queue("locale=de&state=outOfDate");
    expect(outOfDate.items.map(d => d.id)).toEqual([staleId]);
    const all = await queue("locale=de&state=all");
    expect(all.items.map(d => d.id).sort()).toEqual(
      [missingOnly, staleId].sort()
    );
    // `all` names each field once, in its own state.
    const fresh = all.items.find(d => d.id === missingOnly);
    expect(fresh?.fields[0].state).toBe("missing");
    const old = all.items.find(d => d.id === staleId);
    expect(old?.fields[0].state).toBe("outOfDate");
  });

  it("keeps a source with no stamp column in all for its missing fields, and names it unanswerable", async () => {
    const t = await boot();
    const note = (await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "A note" },
    })) as unknown as { item: { id: string } };
    // A translations table made before the stamp column cannot tell what is
    // out of date, and can still tell what is missing.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery("ALTER TABLE dc_notes_locales DROP COLUMN _updated_at");
    expireCompanionReadiness(t.adapter as never);

    const { items, meta } = await queue("locale=de&state=all");
    const mine = items.find(d => d.collection === "notes");
    expect(mine).toMatchObject({ id: note.item.id });
    expect(mine?.fields).toEqual([
      { name: "body", label: "body", state: "missing" },
    ]);
    expect(meta.unanswerable).toEqual(["notes"]);
    expect(meta.notConsulted).toBeUndefined();
  });

  it("refuses at the gate in silence, keeps out the rows a rule refuses, and a field no one may read", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    // The internal field holds English text the caller may not read: the
    // predicate counts it, the answer must not name it.
    const id = await createPage(t, {
      title: "Public",
      summary: "Shown",
      internal: "Hidden work",
    });
    await createPage(t, { title: "Private page", team: "private" });
    // A document whose only untranslated field is the hidden one: its title
    // is written in German (a create fills a blank title from the slug, so
    // leaving it unwritten was never an option) and its summary holds no
    // English value. Nothing readable is missing, and the document has no
    // work this queue can offer.
    const hiddenOnly = await createPage(t, {
      title: "Only hidden",
      internal: "Hidden too",
    });
    await entry(hiddenOnly, "de", { title: "Nur versteckt" });
    await t.nextly.create({
      collection: "secrets",
      locale: "en",
      data: { title: "Secret" },
    });

    const { items } = await queue("locale=de&state=missing");
    // Only the public page. The secrets collection is not listed and not
    // named: the caller may not know it exists. The hidden-only document is
    // absent: work nobody may see is not work this queue offers.
    expect(items.map(d => `${d.collection}:${d.id}`)).toEqual([`pages:${id}`]);
    // The hidden field is absent by name, by value and by origin; the
    // readable missing fields are named beside it, in the schema's order.
    expect(items[0].fields).toEqual([
      { name: "title", label: "title", state: "missing" },
      { name: "summary", label: "summary", state: "missing" },
    ]);
  });

  it("counts no document whose only work is in a field the caller may not read", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const shown = await createPage(t, { title: "Shown" });
    // Its title written in German and its summary blank in English: its only
    // untranslated field is the one no reader may read.
    const hiddenOnly = await createPage(t, {
      title: "Only hidden",
      internal: "Hidden too",
    });
    await entry(hiddenOnly, "de", { title: "Nur versteckt" });

    const { items, meta } = await queue("locale=de&state=missing");
    expect(items.map(d => d.id)).toEqual([shown]);
    // Counted, the hidden-only document would tell its caller that the field
    // it may not read holds English text with no German beside it.
    expect(meta.total).toBe(1);
  });

  it("lists no field whose read rule withholds the language worked on, though it is the collection's only one", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "memos",
          localized: true,
          access: { read: () => true },
          fields: [
            // The only translatable field, refused in German: German is
            // withheld from every field the read keeps beside the row.
            text({
              name: "body",
              localized: true,
              access: { read: ({ locale }) => locale !== "de" },
            }),
          ],
        }),
        defineCollection({
          slug: "notes",
          localized: true,
          access: { read: () => true },
          fields: [text({ name: "body", localized: true })],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const t = current;
    await userWhoMay(t, "u1", "read", ["memos", "notes"]);
    await t.nextly.create({
      collection: "memos",
      locale: "en",
      data: { body: "Hidden in German" },
    });
    // The control: the same shape with no rule on its field is work.
    const note = (await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "Shown" },
    })) as unknown as { item: { id: string } };

    for (const state of ["missing", "all"]) {
      const { items } = await queue(`locale=de&state=${state}`);
      expect(items.map(d => `${d.collection}:${d.id}`)).toEqual([
        `notes:${note.item.id}`,
      ]);
      expect(items[0].fields).toEqual([
        { name: "body", label: "body", state: "missing" },
      ]);
    }
  });

  it("counts no document whose every field a collection read rule withholds, though the collection's own count finds it", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "memos",
          localized: true,
          // Readable in German, the language worked on, and in no other: the
          // English source is withheld from every field of every row, so no
          // field of theirs may be read, though each row itself may be.
          access: { read: ({ locale }) => locale !== "en" },
          fields: [text({ name: "body", localized: true })],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const t = current;
    await userWhoMay(t, "u1", "read", ["memos"]);
    for (const body of ["Withheld", "Withheld too"]) {
      await t.nextly.create({
        collection: "memos",
        locale: "en",
        data: { body },
      });
    }

    const { items, meta } = await queue("locale=de&state=missing");
    expect(items).toEqual([]);
    // The collection's own count finds both documents, whose German is blank.
    // Neither holds a field the caller may read, so neither is work: the
    // count is trusted for a page only that kept every row it read.
    expect(meta.total).toBe(0);
  });

  it("keeps a repeater a save leaves out in the out-of-date work, as a field kept whole", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "guides",
          localized: true,
          access: { read: () => true },
          fields: [
            text({ name: "title", localized: true }),
            repeater({ name: "steps", fields: [text({ name: "caption" })] }),
          ],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const t = current;
    await userWhoMay(t, "u1", "read", ["guides"]);
    const { entry } = writerOf(t, "guides");
    const id = await createIn(t, "guides", {
      title: "Start",
      steps: [{ id: "r1", caption: "Open" }],
    });
    await entry(id, "de", {
      title: "Anfang",
      steps: [{ id: "r1", caption: "Öffnen" }],
    });
    await new Promise(resolve => setTimeout(resolve, 1100));
    await entry(id, "en", {
      title: "Begin",
      steps: [{ id: "r1", caption: "Open it" }],
    });
    // Every record forgotten, as values written before any was kept: the
    // German is out of date by its stamp alone.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `DELETE FROM nextly_translation_provenance WHERE entry_id = '${id}'`
    );
    // The title alone is saved, which moves the language's stamp and leaves
    // the repeater out.
    await entry(id, "de", { title: "Anfang" });

    // To somebody who only reads, what the stamp alone said is not told.
    const reader = await queue("locale=de&state=outOfDate");
    expect(reader.items.find(d => d.id === id)).toBeUndefined();

    await grantTo(t, "u1", "update", ["guides"]);
    const { items } = await queue("locale=de&state=outOfDate");
    // The title is current now. The repeater was never looked at: each of its
    // texts is recorded as made from a source that moved, so it stays in the
    // out-of-date work rather than leaving it with the stamp.
    expect(items.find(d => d.id === id)?.fields).toEqual([
      expect.objectContaining({ name: "steps", state: "mayBeOutOfDate" }),
    ]);
  });

  it("leaves a field a held draft stands in out of the missing work", async () => {
    const t = await boot(true);
    // The caller may change the pages, so the held draft is theirs to see.
    await grantTo(t, "u1", "update", ["pages"]);
    const { entry } = writerOf(t);
    const id = await createPage(t, { title: "Drafted", summary: "S" });
    // A status-less edit of a drafts-held language is a working draft: the
    // live German row stays blank, and the draft is where the title stands.
    await entry(id, "de", { title: "Entwurf" });

    const { items } = await queue("locale=de&state=missing");
    const mine = items.find(d => d.id === id);
    // The title has drafted text waiting: someone has claimed it. The summary
    // is still untouched work.
    expect(mine?.fields.map(f => f.name)).toEqual(["summary"]);
  });

  it("offers the blank fields of a refused draft as the missing work they are", async () => {
    const t = await boot(false, true);
    const { entry } = writerOf(t, "articles");
    const id = await createIn(t, "articles", {
      title: "Drafted",
      summary: "S",
      status: "published",
    });
    // A status-less edit of a published language is held: the live German row
    // stays blank, and the draft is where the title stands, with a record of
    // its own.
    await entry(id, "de", { title: "Entwurf" });

    // The caller reads the articles and may not change them: the draft is not
    // theirs to see, and the live record answers. Both German fields are
    // blank there, so both are missing work — the title as much as the
    // summary. The language's own pending change (the draft the read knows
    // is waiting) must not stand in for a draft the caller may not see, or
    // the summary's missing work would vanish with the title's.
    const { items } = await queue("locale=de&state=missing");
    expect(items.find(d => d.id === id)?.fields).toEqual([
      { name: "title", label: "title", state: "missing" },
      { name: "summary", label: "summary", state: "missing" },
    ]);

    // The control: a caller who may update the document is told by the
    // draft's own record that the title stands in a draft, and the summary
    // alone is the missing work.
    await grantTo(t, "u1", "update", ["articles"]);
    const editor = await queue("locale=de&state=missing");
    expect(editor.items.find(d => d.id === id)?.fields).toEqual([
      { name: "summary", label: "summary", state: "missing" },
    ]);
  });

  it("lists a field whose held draft is out of date, though its live value is current", async () => {
    const t = await boot();
    // The caller may change the pages, so the held draft is theirs to see.
    await grantTo(t, "u1", "update", ["pages"]);
    const { entry } = writerOf(t);
    const id = await createPage(t, { title: "Held", summary: "S" });
    await entry(id, "de", { title: "Gehalten", summary: "S (de)" });
    // The German title's record becomes a held draft's: a draft made from the
    // English title as it first stood.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `UPDATE ${TRANSLATION_PROVENANCE_TABLE} SET part_state = 'draft' WHERE scope_slug = 'pages' AND entry_id = '${id}' AND locale = 'de' AND field_path = 'title'`
    );
    // The English title moves, leaving the draft behind it. The live German
    // title is then made from the new English: current, and nothing in the
    // live language is missing, so only the draft says there is work.
    await entry(id, "en", { title: "Held, changed" });
    await entry(id, "de", { title: "Gehalten, neu" });

    for (const state of ["outOfDate", "all"]) {
      const { items } = await queue(`locale=de&state=${state}`);
      expect(items.find(d => d.id === id)?.fields).toEqual([
        {
          name: "title",
          label: "title",
          state: "outOfDate",
          origin: "person",
          sourceLocale: "en",
        },
      ]);
    }
  });

  it("names no field by a held draft's record for a caller who may not update the document", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    const id = await createPage(t, { title: "Held", summary: "S" });
    await entry(id, "de", { title: "Gehalten", summary: "S (de)" });
    // As above: the German title's record is a held draft's, left behind by
    // the English title, while the live German title is current.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `UPDATE ${TRANSLATION_PROVENANCE_TABLE} SET part_state = 'draft' WHERE scope_slug = 'pages' AND entry_id = '${id}' AND locale = 'de' AND field_path = 'title'`
    );
    await entry(id, "en", { title: "Held, changed" });
    await entry(id, "de", { title: "Gehalten, neu" });

    // The caller reads the pages and may not change them: the draft is not
    // theirs to see, and only the live record answers. The live German title
    // is current, so no field of the document is work, and none is counted.
    for (const state of ["outOfDate", "all"]) {
      const { items, meta } = await queue(`locale=de&state=${state}`);
      expect(items.find(d => d.id === id)).toBeUndefined();
      expect(meta.total).toBe(0);
    }
    // The control: the same document to a caller who may update it.
    await grantTo(t, "u1", "update", ["pages"]);
    const { items } = await queue("locale=de&state=outOfDate");
    expect(items.find(d => d.id === id)?.fields).toEqual([
      {
        name: "title",
        label: "title",
        state: "outOfDate",
        origin: "person",
        sourceLocale: "en",
      },
    ]);
  });

  it("counts no held draft's match for a caller who may not see it, though the collection's count finds it", async () => {
    const t = await boot();
    const { entry } = writerOf(t, "notes");
    // The older document's only match is its held draft: the German body's
    // record becomes a held draft's, left behind by the English body, while
    // the live German body is made from the new English and is current. The
    // live rows hold no work, so only the draft says there is any.
    const heldOnly = (await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "Held" },
    })) as unknown as { item: { id: string } };
    await entry(heldOnly.item.id, "de", { body: "Gehalten" });
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `UPDATE ${TRANSLATION_PROVENANCE_TABLE} SET part_state = 'draft' WHERE scope_slug = 'notes' AND entry_id = '${heldOnly.item.id}' AND locale = 'de' AND field_path = 'body'`
    );
    await entry(heldOnly.item.id, "en", { body: "Held, changed" });
    await entry(heldOnly.item.id, "de", { body: "Gehalten, neu" });
    // The newer document's live German is out of date, and no draft stands on
    // it. A second between the writes, so it sorts first.
    await new Promise(resolve => setTimeout(resolve, 1100));
    const stale = (await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "Stale" },
    })) as unknown as { item: { id: string } };
    await entry(stale.item.id, "de", { body: "Veraltet" });
    await new Promise(resolve => setTimeout(resolve, 1100));
    await entry(stale.item.id, "en", { body: "Stale, changed" });

    // The caller reads the notes and may not change them (the boot grants the
    // read alone): the held draft is not theirs to see, so the draft-only
    // document is no work of theirs. The notes carry no field read rule, so
    // the collection's own count would be answered — and it finds both
    // documents, the draft-only one through the queue's own condition, on a
    // page this one does not hold, where the page's equalities cannot see
    // it. Counted, the total would promise a document no page offers this
    // caller: the stale one is the whole of the work they are shown, and the
    // total says so.
    const pages = await wholeQueue("locale=de&state=outOfDate&limit=1");
    expect(pages[0].items.map(d => d.id)).toEqual([stale.item.id]);
    expect(pages[0].meta.total).toBe(1);
    // The second page offers the draft-only document to no one here, and
    // counts what it found: nothing.
    expect(pages[1]?.items).toEqual([]);
    expect(pages[1]?.meta.total).toBe(0);
    // And the walk serves the stale document alone, once.
    expect(pages.flatMap(p => p.items).map(d => d.id)).toEqual([stale.item.id]);
  });

  it("names a page of three held drafts only by the document the caller may update", async () => {
    // One collection whose update rule answers a filter: the public pages may
    // be changed, the private ones may not. The draft check asks the page's
    // documents together, so this holds it to the one-document answer per
    // document: one answer for the page would show all three drafts or none.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "guides",
          localized: true,
          access: {
            read: () => true,
            update: () =>
              ({ team: { equals: "public" } }) as unknown as boolean,
          },
          fields: [
            text({ name: "title", localized: true }),
            text({ name: "summary", localized: true }),
            text({ name: "team", localized: false }),
          ],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const t = current;
    await userWhoMay(t, "u1", "read", ["guides"]);
    await grantTo(t, "u1", "update", ["guides"]);
    const { entry } = writerOf(t, "guides");
    const ids: string[] = [];
    for (const [title, team] of [
      ["Public", "public"],
      ["Held one", "private"],
      ["Held two", "private"],
    ] as const) {
      const id = await createIn(t, "guides", { title, summary: "S", team });
      await entry(id, "de", { title: `${title} (de)`, summary: "S (de)" });
      ids.push(id);
    }
    // Each German title's record becomes a held draft's, left behind by the
    // English title, while the live German title is made from the new English
    // and is current. On all three, only the draft says there is work.
    const sql = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    for (const id of ids) {
      await sql.executeQuery(
        `UPDATE ${TRANSLATION_PROVENANCE_TABLE} SET part_state = 'draft' WHERE scope_slug = 'guides' AND entry_id = '${id}' AND locale = 'de' AND field_path = 'title'`
      );
    }
    for (const id of ids) {
      await entry(id, "en", { title: "Moved" });
      await entry(id, "de", { title: "Neu" });
    }

    const { items, meta } = await queue("locale=de&state=outOfDate");
    // The public one's draft is the caller's to see, and its title is named
    // by the draft's record. The private ones the caller may not change, so
    // their live records stand, and those are current: no field of either is
    // work, and neither is counted.
    expect(items.map(d => d.id)).toEqual([ids[0]]);
    expect(items[0]?.fields).toEqual([
      {
        name: "title",
        label: "title",
        state: "outOfDate",
        origin: "person",
        sourceLocale: "en",
      },
    ]);
    expect(meta.total).toBe(1);
  });

  it("names no field by a Single's held draft record for a caller who may not update it", async () => {
    const t = await boot(false, true);
    const single = (locale: string, data: Record<string, unknown>) =>
      t.nextly.updateSingle({
        slug: "notice",
        locale,
        data: { ...data, _overwrite: true },
      } as never);
    await single("en", {
      headline: "Sale",
      smallPrint: "While stocks last",
      status: "published",
    });
    await single("de", { headline: "Angebot", status: "published" });
    // Over the live German, a save with no status is held: the small print is
    // a working draft, made from the English small print as it stood.
    await single("de", { smallPrint: "Solange der Vorrat reicht" });
    // The English small print moves, leaving the draft behind it.
    await single("en", {
      smallPrint: "While stocks last, changed",
      status: "published",
    });

    // The caller reads the notice and may not change it: the draft is not
    // theirs to see, and no field is named by its record.
    const { items } = await queue("locale=de&state=outOfDate");
    expect(items.find(d => d.collection === "notice")).toBeUndefined();
    // The control: the same Single to a caller who may update it, who is
    // told by the draft's record that the small print is behind its source.
    await grantTo(t, "u1", "update", ["notice"]);
    const editor = await queue("locale=de&state=outOfDate");
    expect(editor.items.find(d => d.collection === "notice")?.fields).toEqual([
      expect.objectContaining({
        name: "smallPrint",
        label: "smallPrint",
        state: "outOfDate",
        sourceLocale: "en",
      }),
    ]);
  });

  it("names a source whose held drafts cannot be read as not consulted, rather than offering its drafted fields", async () => {
    const t = await boot(true);
    const { entry } = writerOf(t);
    const id = await createPage(t, { title: "Drafted", summary: "S" });
    await entry(id, "de", { title: "Entwurf" });
    draftRead.fails.add("pages");

    const { items, meta } = await queue("locale=de&state=missing");
    // The drafted title must not come back as missing work: with its drafts
    // unknown, the source's answer is unknown, and it is named as such.
    expect(items.find(d => d.id === id)).toBeUndefined();
    expect(meta.notConsulted).toEqual(["pages"]);
  });

  it("leaves a drafted field out of the missing work where no origin is recorded, by its language's pending change", async () => {
    const t = await boot(false, true);
    const { entry } = writerOf(t, "articles");
    const id = await createIn(t, "articles", {
      title: "Drafted",
      summary: "S",
      status: "published",
    });
    // German was never written. Over the published document a save with no
    // status is held: the title is a working draft, and the live German row
    // stays blank.
    await entry(id, "de", { title: "Entwurf" });
    // A page whose German holds nothing waiting.
    const plain = await createPage(t, { title: "Plain", summary: "S" });
    // An installation whose table of where values came from is not there yet:
    // no held draft can be read from it.
    provenance.absent = true;

    // Somebody who only reads can write over nothing, and is not told that a
    // change waits: the live German holds neither field, so both are missing.
    const reader = await queue("locale=de&state=missing");
    const seen = reader.items.find(d => d.collection === "articles");
    expect(seen?.fields.map(f => [f.name, f.state])).toEqual([
      ["title", "missing"],
      ["summary", "missing"],
    ]);
    expect(JSON.stringify(reader)).not.toContain("Entwurf");

    await grantTo(t, "u1", "update", ["articles"]);
    const { items } = await queue("locale=de&state=missing");
    // German holds a change that is not published, and its blank title may
    // stand in that draft. Offered as missing, a translator would write over
    // text someone has waiting. With nothing recorded, so may any other blank
    // field of the language, so none of them is offered.
    expect(items.find(d => d.collection === "articles")).toBeUndefined();
    // A language with nothing waiting is asked as before.
    expect(items.find(d => d.id === plain)?.fields.map(f => f.name)).toEqual([
      "title",
      "summary",
    ]);
  });

  it("does the same for a Single whose language holds a change that is not published", async () => {
    const t = await boot(false, true);
    const single = (locale: string, data: Record<string, unknown>) =>
      t.nextly.updateSingle({
        slug: "notice",
        locale,
        data: { ...data, _overwrite: true },
      } as never);
    await single("en", {
      headline: "Sale",
      smallPrint: "While stocks last",
      status: "published",
    });
    await single("de", { headline: "Angebot", status: "published" });
    // Over the live German, a save with no status is held: the small print is
    // a working draft, and the live German small print stays blank.
    await single("de", { smallPrint: "Solange der Vorrat reicht" });
    provenance.absent = true;

    // To somebody who only reads, the small print is missing, and nothing says
    // that a change to it waits.
    const reader = await queue("locale=de&state=missing");
    const seen = reader.items.find(d => d.collection === "notice");
    expect(seen?.fields.map(f => [f.name, f.state])).toEqual([
      ["smallPrint", "missing"],
    ]);
    expect(JSON.stringify(reader)).not.toContain("Solange");

    await grantTo(t, "u1", "update", ["notice"]);
    const { items } = await queue("locale=de&state=missing");
    // Nothing in the Single is missing work.
    expect(items.find(d => d.collection === "notice")).toBeUndefined();
  });

  it("names a source whose answer is broken as not consulted, and answers for the rest", async () => {
    const t = await boot();
    await t.nextly.updateSingle({
      slug: "banner",
      locale: "en",
      data: { headline: "Sale", _overwrite: true },
    } as never);
    await createPage(t, { title: "Home" });
    lookup.fails.add("banner");

    const { items, meta } = await queue("locale=de&state=missing");
    expect(items.map(d => d.collection)).toEqual(["pages"]);
    expect(meta.notConsulted).toEqual(expect.arrayContaining(["banner"]));
  });

  it("says its counts are a floor where a source's stamp-column probe fails, whichever filter is asked", async () => {
    const t = await boot();
    await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "A note" },
    });
    probe.fails.add("dc_notes_locales");
    // The notes are left out of every read, and named; their work is not
    // counted, so no count can say there is none. A `missing` page probes
    // nothing for itself: its count probes, and is told the same.
    for (const state of ["all", "outOfDate", "missing"]) {
      const { meta } = await queue(`locale=de&state=${state}`);
      expect(meta.counts?.exact).toBe(false);
    }
  });

  it("says its counts are a floor where a source cannot tell what is out of date", async () => {
    const t = await boot();
    await t.nextly.create({
      collection: "notes",
      locale: "en",
      data: { body: "A note" },
    });
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery("ALTER TABLE dc_notes_locales DROP COLUMN _updated_at");
    expireCompanionReadiness(t.adapter as never);

    // Its missing half is counted; its out-of-date half cannot be asked.
    const { meta } = await queue("locale=de&state=missing");
    expect(meta.counts?.exact).toBe(false);
    expect(meta.counts?.missing).toBeGreaterThanOrEqual(1);
  });

  it("names a source whose stamp-column probe fails as not consulted, and resumes it where it stood", async () => {
    const t = await boot();
    const ids = [
      await createPage(t, { title: "A" }),
      await createPage(t, { title: "B" }),
    ];
    const notes: string[] = [];
    for (const body of ["One", "Two"]) {
      const created = (await t.nextly.create({
        collection: "notes",
        locale: "en",
        data: { body },
      })) as unknown as { item: { id: string } };
      notes.push(created.item.id);
    }
    // The pages stamped a minute back, so the notes sort first and the first
    // page is a note's.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery("UPDATE dc_pages SET updated_at = updated_at - 60");

    const query = "locale=de&state=all&limit=1";
    const first = await queue(query);
    expect(first.items.map(d => d.collection)).toEqual(["notes"]);
    // The notes' probe fails on the second page, after one of them was
    // served, while the pages keep the walk going. Nothing was learned of the
    // notes' schema, so no migration is advised.
    probe.fails.add("dc_notes_locales");
    const second = await queue(`${query}&cursor=${first.meta.nextCursor}`);
    expect(second.meta.notConsulted).toEqual(["notes"]);
    expect(second.meta.unanswerable).toBeUndefined();
    probe.fails.clear();

    const served = [...first.items, ...second.items];
    let next = second.meta.nextCursor;
    for (let guard = 0; next !== undefined && guard < 20; guard += 1) {
      const page = await queue(`${query}&cursor=${next}`);
      served.push(...page.items);
      next = page.meta.nextCursor;
    }
    // Every note served exactly once: the recovered source resumed after the
    // one it had served, rather than serving it again from its start.
    const noteIds = served.filter(d => d.collection === "notes").map(d => d.id);
    expect(noteIds.sort()).toEqual([...notes].sort());
    const pageIds = served.filter(d => d.collection === "pages").map(d => d.id);
    expect(pageIds.sort()).toEqual([...ids].sort());
  });

  it("lists no Single that has no document, and creates none by asking", async () => {
    const t = await boot();
    const id = await createPage(t, { title: "Home" });

    const { items } = await queue("locale=de&state=missing");
    expect(items.map(d => `${d.collection}:${d.id}`)).toEqual([`pages:${id}`]);
    // The read must not have brought the Single into being.
    const lookup2 = await import(
      "../../domains/singles/services/single-document-access"
    );
    await expect(lookup2.resolveSingleDocumentId("banner")).resolves.toBeNull();
  });

  it("neither probes nor names a Single the caller may not read", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "notes",
          localized: true,
          access: { read: () => true },
          fields: [text({ name: "body", localized: true })],
        }),
      ],
      singles: [
        defineSingle({
          slug: "banner",
          localized: true,
          fields: [text({ name: "headline", localized: true })],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const t = current;
    // The caller may read the notes and not the banner.
    await userWhoMay(t, "u1", "read", ["notes"]);
    await t.nextly.updateSingle({
      slug: "banner",
      locale: "en",
      data: { headline: "Sale", _overwrite: true },
    } as never);
    // The banner's translations table cannot tell what is out of date: a
    // probe of it would name the banner as unanswerable.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery("ALTER TABLE single_banner_locales DROP COLUMN _updated_at");
    expireCompanionReadiness(t.adapter as never);

    const { items, meta } = await queue("locale=de&state=all");
    expect(items.some(d => d.collection === "banner")).toBe(false);
    expect(meta.unanswerable).toBeUndefined();
    expect(meta.notConsulted).toBeUndefined();
  });

  it("names no Single the caller may not read when its document lookup fails", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "notes",
          localized: true,
          access: { read: () => true },
          fields: [text({ name: "body", localized: true })],
        }),
      ],
      singles: [
        defineSingle({
          slug: "banner",
          localized: true,
          fields: [text({ name: "headline", localized: true })],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    // The caller may read the notes and not the banner, whose document lookup
    // fails: a lookup asked of it would name it as not consulted.
    await userWhoMay(current, "u1", "read", ["notes"]);
    lookup.fails.add("banner");

    const { items, meta } = await queue("locale=de&state=missing");
    expect(items.some(d => d.collection === "banner")).toBe(false);
    expect(meta.notConsulted).toBeUndefined();
  });

  it("refuses a state the queue does not answer, and leaves the worklist's answer as it is", async () => {
    await boot();
    // The queue's own vocabulary is missing | outOfDate | all.
    const refused = await import("../translation-queue");
    const res = await refused.getTranslationQueue(
      new Request("http://t/api/translations/fields?locale=de&state=stale")
    );
    expect(res.status).toBe(400);

    // And the worklist still answers its own, unchanged.
    const { getTranslationWorklist } = await import("../translations");
    const listed = await getTranslationWorklist(
      new Request("http://t/api/translations?locale=de&state=missing")
    );
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      items: unknown[];
      meta: Record<string, unknown>;
    };
    expect(body.meta).toMatchObject({ page: 1, limit: 50 });
    expect(Array.isArray(body.items)).toBe(true);
  });

  it("refuses the queue's condition in a caller's own filter, where it would judge a field the caller may not read", async () => {
    const t = await boot();
    const { entry } = writerOf(t);
    // Only the field no one may read is untranslated here, so a list kept by
    // the queue's condition would tell its caller that field's German value
    // is missing.
    const hiddenOnly = await createPage(t, {
      title: "Only hidden",
      internal: "Hidden too",
    });
    await entry(hiddenOnly, "de", { title: "Nur versteckt" });
    const handler = t.getService(
      "collectionsHandler"
    ) as unknown as CollectionsHandler;

    const listed = await handler.listEntries({
      collectionName: "pages",
      user: { id: "u1" },
      where: { _translationQueue: { locale: "de", work: "missing" } } as never,
    });
    expect(listed).toMatchObject({
      success: false,
      statusCode: 400,
      publicData: {
        errors: [expect.objectContaining({ code: "FILTER_UNKNOWN_FIELD" })],
      },
    });
  });

  it("serves a Single's fields beside a collection's, out of date and missing alike", async () => {
    const t = await boot();
    await t.nextly.updateSingle({
      slug: "banner",
      locale: "en",
      data: { headline: "Sale", _overwrite: true },
    } as never);
    // The Single's headline translated, then its source changed: one
    // out-of-date field on a Single, beside the collection's missing ones.
    await t.nextly.updateSingle({
      slug: "banner",
      locale: "de",
      data: { headline: "Angebot", _overwrite: true },
    } as never);
    await new Promise(resolve => setTimeout(resolve, 1100));
    await t.nextly.updateSingle({
      slug: "banner",
      locale: "en",
      data: { headline: "Sale, changed", _overwrite: true },
    } as never);

    const { items } = await queue("locale=de&state=outOfDate");
    expect(items).toEqual([
      expect.objectContaining({
        kind: "single",
        collection: "banner",
        fields: [
          expect.objectContaining({ name: "headline", state: "outOfDate" }),
        ],
      }),
    ]);
  });
});

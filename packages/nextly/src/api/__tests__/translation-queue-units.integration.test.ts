/**
 * The translation queue lists each missing and out-of-date TEXT of a document, at any depth:
 * a text inside a group or a repeater row is a unit of its own, named by its path, and a text
 * the caller may not read is never one. It answers by the same reading the translation units
 * of a document answer by, so for one document the queue's units are exactly that document's
 * units that are missing or out of date.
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

// The count's cap, lowered by the test of a count that stops short.
const countCap = vi.hoisted(() => ({ value: undefined as number | undefined }));
// The page's read budget, lowered by the test of a page that stops at it.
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
      get QUEUE_COUNT_CAP() {
        return countCap.value ?? actual.QUEUE_COUNT_CAP;
      },
      get QUEUE_PAGE_READ_BUDGET() {
        return pageBudget.value ?? actual.QUEUE_PAGE_READ_BUDGET;
      },
    };
  }
);

import {
  grantTo,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { defineCollection, group, repeater, text } from "../../config";
import { registerHook, unregisterHook } from "../../hooks";
import type { HookHandler } from "../../hooks/types";
import type { DocumentCaller } from "../../domains/i18n/pipeline/document-access";
import { unitProvenancePath } from "../../domains/i18n/pipeline/unit-address";
import { translationUnits } from "../../domains/i18n/pipeline/units";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import type { CollectionsHandler } from "../../services/collections-handler";

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let current: TestNextly | undefined;
afterEach(async () => {
  countCap.value = undefined;
  pageBudget.value = undefined;
  await current?.destroy();
  current = undefined;
});

/** The caller the queue's route resolves, as the units read is asked of. */
const U1: DocumentCaller = {
  user: { id: "u1", email: "u@x.test", roles: [] },
};

interface QueueUnit {
  path: string;
  state: string;
}

interface QueueCounts {
  all: number;
  missing: number;
  outOfDate: number;
  exact: boolean;
}

interface QueueBody {
  items: { collection: string; id: string; units?: QueueUnit[] }[];
  meta: { nextCursor?: string; counts?: QueueCounts };
}

async function queue(query: string): Promise<QueueBody> {
  const { getTranslationQueue } = await import("../translation-queue");
  const res = await getTranslationQueue(
    new Request(`http://t/api/translations/fields?${query}`)
  );
  expect(res.status).toBe(200);
  return (await res.json()) as QueueBody;
}

/** Every page of `query`, following `meta.nextCursor` until it is gone. */
async function wholeQueue(query: string): Promise<QueueBody[]> {
  const pages: QueueBody[] = [];
  let next: string | undefined;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await queue(
      next === undefined ? query : `${query}&cursor=${next}`
    );
    pages.push(page);
    next = page.meta.nextCursor;
    if (next === undefined) return pages;
  }
  throw new Error("the queue never ended");
}

/**
 * The site the tests read. With `frenchWithheld`, French is a language too, and the group's
 * description is one no reader may read in it.
 */
async function boot(
  options: { frenchWithheld?: boolean } = {}
): Promise<TestNextly> {
  current = await createTestNextly({
    collections: [
      defineCollection({
        slug: "guides",
        localized: true,
        access: { read: () => true },
        fields: [
          text({ name: "title", localized: true }),
          // A text no reader may read, at the top level.
          text({
            name: "note",
            localized: true,
            access: { read: () => false },
          }),
          group({
            name: "seo",
            fields: [
              text({ name: "headline" }),
              options.frenchWithheld === true
                ? text({
                    name: "description",
                    access: { read: ({ locale }) => locale !== "fr" },
                  })
                : text({ name: "description" }),
            ],
          }),
          repeater({
            name: "steps",
            fields: [
              text({ name: "label" }),
              // A text no reader may read: never a unit of anyone's work.
              text({ name: "secret", access: { read: () => false } }),
            ],
          }),
        ],
      }),
    ],
    localization: {
      locales:
        options.frenchWithheld === true ? ["en", "de", "fr"] : ["en", "de"],
      defaultLocale: "en",
    },
  });
  await userWhoMay(current, "u1", "read", ["guides"]);
  return current;
}

function handlerOf(t: TestNextly): CollectionsHandler {
  return t.getService("collectionsHandler") as unknown as CollectionsHandler;
}

/** A trusted save of `data` in `locale`. */
async function save(
  t: TestNextly,
  id: string,
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  const result = await handlerOf(t).updateEntry(
    {
      collectionName: "guides",
      entryId: id,
      overrideAccess: true,
      locale,
      user: { id: "u1" },
    },
    { ...data, _overwrite: true }
  );
  expect(result).toMatchObject({ success: true });
}

async function guide(
  t: TestNextly,
  data: Record<string, unknown>
): Promise<string> {
  const created = (await t.nextly.create({
    collection: "guides",
    locale: "en",
    data,
  } as never)) as unknown as { item: { id: string } };
  return created.item.id;
}

/** The ids of a guide's step rows, in order. */
async function stepIds(t: TestNextly, id: string): Promise<string[]> {
  const read = await handlerOf(t).getEntry({
    collectionName: "guides",
    entryId: id,
    overrideAccess: true,
    locale: "en",
  });
  return (read.data as unknown as { steps: { id: string }[] }).steps.map(
    row => row.id
  );
}

/** Stamps every guide alike and `oldest` ten seconds earlier, whatever the clock's resolution. */
async function stampOldest(t: TestNextly, oldest: string[]): Promise<void> {
  const adapter = t.adapter as unknown as {
    executeQuery(statement: string): Promise<unknown>;
  };
  await adapter.executeQuery("UPDATE dc_guides SET updated_at = 1767225600");
  for (const id of oldest) {
    await adapter.executeQuery(
      `UPDATE dc_guides SET updated_at = 1767225590 WHERE id = '${id}'`
    );
  }
}

const seoPath = (field: string) =>
  unitProvenancePath([{ field: "seo" }, { field }]);
const stepPath = (row: string, field: string) =>
  unitProvenancePath([{ field: "steps" }, { row }, { field }]);

describe("the translation queue, per text at any depth", () => {
  it("lists a missing text inside a group and inside a repeater row, each as a unit of its own", async () => {
    const t = await boot();
    const id = await guide(t, {
      title: "Setup",
      seo: { headline: "Set up", description: "How to set up" },
      steps: [{ label: "Install", secret: "internal" }],
    });
    const [row] = await stepIds(t, id);
    // Every top-level field holds German, so only the texts inside are missing.
    await save(t, id, "de", {
      title: "Einrichtung",
      seo: { headline: "Einrichten" },
      steps: [{ id: row, secret: "intern" }],
    });

    const { items } = await queue("locale=de&state=missing");
    const listed = items.find(item => item.id === id);
    expect(listed?.units).toEqual(
      expect.arrayContaining([
        {
          path: seoPath("description"),
          state: "missing",
          label: expect.any(String),
        },
        {
          path: stepPath(row, "label"),
          state: "missing",
          label: expect.any(String),
        },
      ])
    );
    expect(listed?.units?.map(unit => unit.path)).not.toContain(
      seoPath("headline")
    );
  });

  it("lists no text the caller may not read, and no document whose only work is in one", async () => {
    const t = await boot();
    const id = await guide(t, {
      title: "Setup",
      seo: { headline: "Set up", description: "How" },
      steps: [{ label: "Install", secret: "internal" }],
    });
    const [row] = await stepIds(t, id);
    // Everything the caller may read holds German; only the unreadable text
    // owes work: written in German, then moved on in English, so its German
    // is out of date by its own record, which no default-language text decides.
    await save(t, id, "de", {
      title: "Einrichtung",
      seo: { headline: "Einrichten", description: "Wie" },
      steps: [{ id: row, label: "Installieren", secret: "intern" }],
    });
    await save(t, id, "en", {
      steps: [{ id: row, label: "Install", secret: "internal, revised" }],
    });

    const { items } = await queue("locale=de&state=all");
    expect(items.find(item => item.id === id)).toBeUndefined();
    for (const item of items) {
      expect(item.units?.map(unit => unit.path)).not.toContain(
        stepPath(row, "secret")
      );
    }
  });

  it("names for a document exactly its translation units that are missing or out of date", async () => {
    const t = await boot();
    const id = await guide(t, {
      title: "Setup",
      seo: { headline: "Set up", description: "How to set up" },
      steps: [{ label: "Install" }, { label: "Run" }],
    });
    const [first] = await stepIds(t, id);
    await save(t, id, "de", {
      title: "Einrichtung",
      steps: [{ id: first, label: "Installieren" }],
    });
    // The English title moves on, so its German is out of date.
    await save(t, id, "en", { title: "Setting up" });

    const units = (
      await translationUnits({ kind: "collection", slug: "guides", id }, U1, {
        locale: "de",
      })
    ).units;
    const owed = units
      .map(unit => ({
        path: unit.path,
        state:
          unit.outOfDate === true
            ? "outOfDate"
            : isBlank(unit.value)
              ? "missing"
              : null,
        source: unit.sources?.find(source => source.locale === "en")?.value,
      }))
      .filter(
        unit =>
          unit.state === "outOfDate" ||
          (unit.state === "missing" && !isBlank(unit.source))
      )
      .map(({ path, state }) => ({ path, state }))
      .sort((a, b) => a.path.localeCompare(b.path));

    const { items } = await queue("locale=de&state=all");
    const listed = (items.find(item => item.id === id)?.units ?? [])
      .map(({ path, state }) => ({ path, state }))
      .sort((a, b) => a.path.localeCompare(b.path));
    // The control: the document owes work at more than one depth.
    expect(owed.length).toBeGreaterThan(2);
    expect(listed).toEqual(owed);
  });
  it("counts each filter exactly as its pages hold, whichever filter is asked", async () => {
    const t = await boot();
    const ids: string[] = [];
    for (const [n, de] of [
      [1, { title: "Eins" }],
      [2, { title: "Zwei", seo: { headline: "K", description: "B" } }],
      [3, {}],
    ] as const) {
      const id = await guide(t, {
        title: `Guide ${n}`,
        seo: { headline: "H", description: "D" },
        steps: [{ label: "Step" }],
      });
      ids.push(id);
      if (Object.keys(de).length > 0) await save(t, id, "de", de);
    }
    // One English title moves on, so its German is out of date.
    await save(t, ids[1], "en", { title: "Guide two" });

    const unitsOver = async (state: string) =>
      (await wholeQueue(`locale=de&state=${state}&limit=1`))
        .flatMap(page => page.items)
        .flatMap(item => item.units ?? []);
    const first = await queue("locale=de&state=missing");
    expect(first.meta.counts).toEqual({
      all: (await unitsOver("all")).length,
      missing: (await unitsOver("missing")).length,
      outOfDate: (await unitsOver("outOfDate")).length,
      exact: true,
    });
    // The control: there is work of both kinds, and more than one page of it.
    expect(first.meta.counts?.missing).toBeGreaterThan(1);
    expect(first.meta.counts?.outOfDate).toBe(1);
    // The same numbers whichever filter the first page was asked under.
    for (const state of ["all", "outOfDate"]) {
      expect((await queue(`locale=de&state=${state}`)).meta.counts).toEqual(
        first.meta.counts
      );
    }
    // Only the first page of a run carries the counts. A page of one
    // document leaves a cursor, so the page after it is always asked.
    const paged = await queue("locale=de&state=missing&limit=1");
    expect(paged.meta.counts).toEqual(first.meta.counts);
    expect(paged.meta.nextCursor).toBeDefined();
    expect(
      (
        await queue(
          `locale=de&state=missing&limit=1&cursor=${paged.meta.nextCursor}`
        )
      ).meta.counts
    ).toBeUndefined();
  });

  it("adds nothing to any count for a document whose only missing work is in a text the caller may not read", async () => {
    const t = await boot();
    // Everything the caller may read holds German; the unreadable note does not.
    const hidden = await guide(t, {
      title: "Hidden",
      note: "Internal",
      seo: { headline: "H", description: "D" },
    });
    await save(t, hidden, "de", {
      title: "Versteckt",
      seo: { headline: "K", description: "B" },
    });
    // The control: one readable text missing elsewhere.
    const open = await guide(t, {
      title: "Open",
      seo: { headline: "H", description: "D" },
    });
    await save(t, open, "de", {
      title: "Offen",
      seo: { headline: "K" },
    });

    const { meta, items } = await queue("locale=de&state=all");
    expect(items.map(item => item.id)).toEqual([open]);
    expect(meta.counts).toEqual({
      all: 1,
      missing: 1,
      outOfDate: 0,
      exact: true,
    });
  });

  it("says its counts are a floor past the cap, and pages on all the same", async () => {
    const t = await boot();
    for (const n of [1, 2, 3]) {
      const id = await guide(t, {
        title: `Guide ${n}`,
        seo: { headline: "H", description: "D" },
      });
      await save(t, id, "de", { title: `Anleitung ${n}` });
    }
    countCap.value = 2;

    const pages = await wholeQueue("locale=de&state=missing&limit=1");
    expect(pages[0].meta.counts?.exact).toBe(false);
    // Two documents read, each owing its group's two texts.
    expect(pages[0].meta.counts?.missing).toBe(4);
    // Every document is still served, page by page.
    expect(pages.flatMap(page => page.items)).toHaveLength(3);
  });

  it("keeps its counts exact where the cap is met by a source read to its end", async () => {
    const t = await boot();
    for (const n of [1, 2]) {
      const id = await guide(t, {
        title: `Guide ${n}`,
        seo: { headline: "H", description: "D" },
      });
      await save(t, id, "de", { title: `Anleitung ${n}` });
    }
    countCap.value = 2;

    const { meta } = await queue("locale=de&state=missing");
    expect(meta.counts).toEqual({
      all: 4,
      missing: 4,
      outOfDate: 0,
      exact: true,
    });
  });
  it("lists no nested field only maybe out of date where it holds no text the caller may read", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "memos",
          localized: true,
          access: { read: () => true },
          fields: [
            text({ name: "title", localized: true }),
            // A group whose only text no reader may read.
            group({
              name: "meta",
              fields: [text({ name: "memo", access: { read: () => false } })],
            }),
          ],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const t = current;
    await userWhoMay(t, "u1", "read", ["memos"]);
    const write = async (
      id: string,
      locale: string,
      data: Record<string, unknown>
    ) =>
      expect(
        await handlerOf(t).updateEntry(
          {
            collectionName: "memos",
            entryId: id,
            overrideAccess: true,
            locale,
            user: { id: "u1" },
          },
          { ...data, _overwrite: true }
        )
      ).toMatchObject({ success: true });
    const created = (await t.nextly.create({
      collection: "memos",
      locale: "en",
      data: { title: "Start", meta: { memo: "internal" } },
    } as never)) as unknown as { item: { id: string } };
    const id = created.item.id;
    await write(id, "de", { title: "Anfang", meta: { memo: "intern" } });
    await new Promise(resolve => setTimeout(resolve, 1100));
    // The English group moves and its title does not, so the German title's
    // record says it is current.
    await write(id, "en", {
      title: "Start",
      meta: { memo: "internal, revised" },
    });
    // The group's records forgotten, as values written before any was kept:
    // its German is told only by its language's stamp, which is older than
    // the English, so the group may be out of date.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `DELETE FROM nextly_translation_provenance WHERE entry_id = '${id}' AND field_path LIKE 'meta%'`
    );
    // The control: the German is out of date by its language's answer, so the
    // group reaches the hedge, and only its unreadable text keeps it out.
    const status = await handlerOf(t).listEntries({
      collectionName: "memos",
      overrideAccess: true,
      locale: "de",
      translationStatus: true,
    });
    const overview = (
      status.data?.docs as
        | { _translations?: { de?: { stale?: boolean } } }[]
        | undefined
    )?.[0]?._translations?.de;
    expect(overview?.stale).toBe(true);

    const { items } = await queue("locale=de&state=all");
    // The group holds nothing the caller may read: listed, it would say there
    // is work there they cannot see.
    expect(items.find(item => item.id === id)).toBeUndefined();
  });
  it("lists a nested text whose held draft is out of date for a caller who may see the draft, though its live text is current", async () => {
    const t = await boot();
    const id = await guide(t, {
      title: "Guide",
      seo: { headline: "H", description: "D" },
    });
    await save(t, id, "de", {
      title: "Leitfaden",
      seo: { headline: "K", description: "B" },
    });
    // The German group's records become a held draft's: a draft made from the
    // English as it first stood.
    await (
      t.adapter as unknown as {
        executeQuery(statement: string): Promise<unknown>;
      }
    ).executeQuery(
      `UPDATE nextly_translation_provenance SET part_state = 'draft' WHERE entry_id = '${id}' AND locale = 'de' AND field_path LIKE 'seo%'`
    );
    // The English description moves, leaving the draft's behind it. The live
    // German group is then made from the new English: current, so only the
    // draft says there is work.
    await save(t, id, "en", { seo: { headline: "H", description: "D, new" } });
    await save(t, id, "de", { seo: { headline: "K", description: "B, neu" } });

    // A caller who may only read the guides is not shown the draft: the live
    // records answer, and they say nothing is out of date.
    const hidden = await queue("locale=de&state=outOfDate");
    expect(hidden.items.find(item => item.id === id)).toBeUndefined();

    // A caller who may change the guides sees the draft, and its description.
    await grantTo(t, "u1", "update", ["guides"]);
    for (const state of ["outOfDate", "all"]) {
      const { items } = await queue(`locale=de&state=${state}`);
      const mine = items.find(item => item.id === id);
      expect(
        (mine?.units ?? [])
          .filter(unit => unit.state === "outOfDate")
          .map(unit => unit.path)
      ).toEqual([seoPath("description")]);
    }
  });

  it("lists no text by a held draft's out-of-date record where the caller may not read the language it was made from", async () => {
    const t = await boot({ frenchWithheld: true });
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    // Two guides, alike: German made, then its group's records become a held
    // draft's. One draft is said to be made from the French, whose description
    // no reader may read; the other from the English, which they may.
    const fromFrench = await guide(t, {
      title: "From French",
      seo: { headline: "H", description: "D" },
    });
    const fromEnglish = await guide(t, {
      title: "From English",
      seo: { headline: "H", description: "D" },
    });
    for (const id of [fromFrench, fromEnglish]) {
      await save(t, id, "fr", { seo: { headline: "H", description: "D" } });
      await save(t, id, "de", {
        title: "Leitfaden",
        seo: { headline: "K", description: "B" },
      });
    }
    await adapter.executeQuery(
      `UPDATE nextly_translation_provenance SET part_state = 'draft' WHERE locale = 'de' AND field_path LIKE 'seo%'`
    );
    await adapter.executeQuery(
      `UPDATE nextly_translation_provenance SET source_locale = 'fr' WHERE entry_id = '${fromFrench}' AND locale = 'de' AND part_state = 'draft'`
    );
    // Each source's description moves, leaving each draft behind it; the live
    // German is made again from the new English, so only the drafts say there
    // is work.
    for (const id of [fromFrench, fromEnglish]) {
      await save(t, id, "fr", { seo: { headline: "H", description: "D, fr" } });
      await save(t, id, "en", {
        seo: { headline: "H", description: "D, new" },
      });
      await save(t, id, "de", {
        seo: { headline: "K", description: "B, neu" },
      });
    }
    // The caller may change the guides, so the drafts are theirs to see.
    await grantTo(t, "u1", "update", ["guides"]);

    const outOfDateIn = (body: QueueBody, id: string) =>
      (body.items.find(item => item.id === id)?.units ?? [])
        .filter(unit => unit.state === "outOfDate")
        .map(unit => unit.path);
    for (const state of ["outOfDate", "all"]) {
      const body = await queue(`locale=de&state=${state}`);
      // The draft made from the French says nothing to a caller who may not
      // read the French description: not listed, and not counted.
      expect(outOfDateIn(body, fromFrench)).toEqual([]);
      // The control: the draft made from the English names its description.
      expect(outOfDateIn(body, fromEnglish)).toEqual([seoPath("description")]);
      expect(body.meta.counts?.outOfDate).toBe(1);
    }
  });

  /**
   * Three guides, each owing its German group description: A the most recent,
   * then B, then C, stamped ten seconds apart.
   */
  async function threeOwingGuides(t: TestNextly): Promise<string[]> {
    const ids: string[] = [];
    for (const title of ["C", "B", "A"]) {
      const id = await guide(t, {
        title,
        seo: { headline: "H", description: "D" },
      });
      await save(t, id, "de", {
        title: `${title} (de)`,
        seo: { headline: "K" },
      });
      ids.push(id);
    }
    const [oldest, middle] = ids;
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    await adapter.executeQuery("UPDATE dc_guides SET updated_at = 1767225600");
    await adapter.executeQuery(
      `UPDATE dc_guides SET updated_at = 1767225580 WHERE id = '${oldest}'`
    );
    await adapter.executeQuery(
      `UPDATE dc_guides SET updated_at = 1767225590 WHERE id = '${middle}'`
    );
    return ids;
  }

  it("pages a kind whose texts nest from the rows its read returned, though a read hook turns the page around", async () => {
    const t = await boot();
    const [oldest, middle, newest] = await threeOwingGuides(t);
    // A read hook hands each page back oldest first; a read of one document
    // (the units read) is handed back as it is.
    const turnAround: HookHandler = ctx =>
      Array.isArray(ctx.data) ? [...ctx.data].reverse() : ctx.data;
    registerHook("afterRead", "guides", turnAround);
    try {
      const pages = await wholeQueue("locale=de&state=missing&limit=2");
      // The next page starts after B, the last row the read returned: taken
      // after the last row the hook left, it would start after A and list B
      // twice.
      expect(pages.flatMap(p => p.items).map(d => d.id)).toEqual([
        newest,
        middle,
        oldest,
      ]);
    } finally {
      unregisterHook("afterRead", "guides", turnAround);
    }
  });

  it("pages a kind whose texts nest from the rows its read returned, though a read hook hands back fewer", async () => {
    const t = await boot();
    const [oldest, , newest] = await threeOwingGuides(t);
    // A read hook hands back only the first row of each page.
    const firstOnly: HookHandler = ctx =>
      Array.isArray(ctx.data) ? ctx.data.slice(0, 1) : ctx.data;
    registerHook("afterRead", "guides", firstOnly);
    try {
      const pages = await wholeQueue("locale=de&state=missing&limit=2");
      // The read filled its limit with A and B and the hook kept A: the read
      // is not at its end, so C is reached. Counted after the hook, the read
      // would look short, the source finished, and C never listed.
      expect(pages.flatMap(p => p.items).map(d => d.id)).toEqual([
        newest,
        oldest,
      ]);
    } finally {
      unregisterHook("afterRead", "guides", firstOnly);
    }
  });

  it("reads on past rows with no work to fill a page", async () => {
    const t = await boot();
    const owed: string[] = [];
    for (const n of [1, 2]) {
      const id = await guide(t, {
        title: `Owed ${n}`,
        seo: { headline: "H", description: "D" },
      });
      await save(t, id, "de", { title: `Fällig ${n}`, seo: { headline: "K" } });
      owed.push(id);
    }
    for (const n of [1, 2, 3]) {
      const done = await guide(t, {
        title: `Done ${n}`,
        seo: { headline: "H", description: "D" },
      });
      await save(t, done, "de", {
        title: `Fertig ${n}`,
        seo: { headline: "K", description: "B" },
      });
    }
    await stampOldest(t, owed);

    const { items } = await queue("locale=de&state=missing&limit=2");
    // The three newest owe nothing; the page reads on and holds both that do.
    expect(items.map(item => item.id).sort()).toEqual([...owed].sort());
  });

  it("stops at its read budget with a cursor, and pages on to the work past it", async () => {
    const t = await boot();
    const owed = await guide(t, {
      title: "Owed",
      seo: { headline: "H", description: "D" },
    });
    await save(t, owed, "de", { title: "Fällig", seo: { headline: "K" } });
    for (const n of [1, 2, 3]) {
      const done = await guide(t, {
        title: `Done ${n}`,
        seo: { headline: "H", description: "D" },
      });
      await save(t, done, "de", {
        title: `Fertig ${n}`,
        seo: { headline: "K", description: "B" },
      });
    }
    await stampOldest(t, [owed]);
    pageBudget.value = 2;

    const pages = await wholeQueue("locale=de&state=missing&limit=2");
    // Two rows read, none with work: the page stops there and points onward.
    expect(pages[0].items).toEqual([]);
    expect(pages[0].meta.nextCursor).toBeDefined();
    expect(pages.flatMap(page => page.items).map(item => item.id)).toEqual([
      owed,
    ]);
  });
});

/** A value that holds no text, by the rule a translation's fallback reads: absent, null or "". */
function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

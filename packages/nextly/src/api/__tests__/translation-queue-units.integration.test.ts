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

import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { defineCollection, group, repeater, text } from "../../config";
import type { DocumentCaller } from "../../domains/i18n/pipeline/document-access";
import { unitProvenancePath } from "../../domains/i18n/pipeline/unit-address";
import { translationUnits } from "../../domains/i18n/pipeline/units";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import type { CollectionsHandler } from "../../services/collections-handler";

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let current: TestNextly | undefined;
afterEach(async () => {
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

interface QueueBody {
  items: { collection: string; id: string; units?: QueueUnit[] }[];
  meta: { nextCursor?: string };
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

async function boot(): Promise<TestNextly> {
  current = await createTestNextly({
    collections: [
      defineCollection({
        slug: "guides",
        localized: true,
        access: { read: () => true },
        fields: [
          text({ name: "title", localized: true }),
          group({
            name: "seo",
            fields: [text({ name: "headline" }), text({ name: "description" })],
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
    localization: { locales: ["en", "de"], defaultLocale: "en" },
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

  it("goes on past a page of documents with no work to a later one that holds some", async () => {
    const t = await boot();
    // The oldest holds work only inside its group; the two after it hold none.
    const owed = await guide(t, {
      title: "Owed",
      seo: { headline: "H", description: "D" },
    });
    await save(t, owed, "de", { title: "Fällig", seo: { headline: "K" } });
    for (const title of ["Done one", "Done two"]) {
      const done = await guide(t, {
        title,
        seo: { headline: "H", description: "D" },
      });
      await save(t, done, "de", {
        title: `${title} (de)`,
        seo: { headline: "K", description: "B" },
      });
    }

    // Stamped apart, so the one with work is the oldest whatever the clock's
    // resolution: the two newest fill the first page.
    const adapter = t.adapter as unknown as {
      executeQuery(statement: string): Promise<unknown>;
    };
    await adapter.executeQuery("UPDATE dc_guides SET updated_at = 1767225600");
    await adapter.executeQuery(
      `UPDATE dc_guides SET updated_at = 1767225590 WHERE id = '${owed}'`
    );

    const pages = await wholeQueue("locale=de&state=missing&limit=2");
    // The first page reads the two newest, which owe nothing, and still points onward.
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].items).toEqual([]);
    expect(pages[0].meta.nextCursor).toBeDefined();
    const listed = pages.flatMap(page => page.items);
    expect(listed.map(item => item.id)).toEqual([owed]);
    expect(listed[0].units?.map(unit => unit.path)).toEqual([
      seoPath("description"),
    ]);
  });

  it("lists no text the caller may not read, and no document whose only work is in one", async () => {
    const t = await boot();
    const id = await guide(t, {
      title: "Setup",
      seo: { headline: "Set up", description: "How" },
      steps: [{ label: "Install", secret: "internal" }],
    });
    const [row] = await stepIds(t, id);
    // Everything the caller may read holds German; only the unreadable text is missing.
    await save(t, id, "de", {
      title: "Einrichtung",
      seo: { headline: "Einrichten", description: "Wie" },
      steps: [{ id: row, label: "Installieren" }],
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
});

/** A value that holds no text, by the rule a translation's fallback reads: absent, null or "". */
function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

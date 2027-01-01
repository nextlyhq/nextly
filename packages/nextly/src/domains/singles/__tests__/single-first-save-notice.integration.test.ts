/**
 * A plugin hears the first time someone saves a Single, once, through
 * `ctx.hooks.onSingleFirstSave` and `single.firstSaved`, on every dialect.
 *
 * A read stores a Single's document too: the first one writes its defaults.
 * So the separating property is which write is told. A notice raised where the
 * row is inserted would come at a page view, or never, since the save that
 * follows inserts nothing. This one comes at the save, whether or not a read
 * stored the defaults before it, and never again.
 *
 * It must also stay silent where the row cannot say: one stored before the
 * columns it is judged by existed, or written straight into the database.
 *
 * @module domains/singles/__tests__/single-first-save-notice.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, expect, it, vi } from "vitest";

import { defineSingle, text } from "../../../config";
import {
  SingleEvents,
  type SingleFirstSavedPayload,
} from "../../../events/event-names";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentChangers } from "../../versions/document-changers";
import type { SingleEntryService } from "../services/single-entry-service";

/** One status and one language. */
const PLAIN = "plain";
/** Draft/Published, held drafts, two languages. */
const PREFS = "prefs";

/** What the watching plugin was told, by its hook and by the event. */
const told: SingleFirstSavedPayload[] = [];
const heard: SingleFirstSavedPayload[] = [];
/** Whether the second plugin refuses a first save. */
const refusing = { on: false };

let current: TestNextly | undefined;

afterEach(async () => {
  told.length = 0;
  heard.length = 0;
  refusing.on = false;
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    singles: [
      defineSingle({ slug: PLAIN, fields: [text({ name: "notice" })] }),
      defineSingle({
        slug: PREFS,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "siteName", localized: true }),
          text({ name: "contact", localized: false }),
        ],
      }),
    ],
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    plugins: [
      definePlugin({
        name: "@test/first-save-watcher",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          ctx.hooks.onSingleFirstSave({
            inTransaction: async ({ slug, id }) => {
              told.push({ slug, id });
            },
          });
          ctx.events.on(SingleEvents.FirstSaved, event => {
            heard.push(event.payload as SingleFirstSavedPayload);
          });
        },
      }),
      definePlugin({
        name: "@test/first-save-refuser",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          ctx.hooks.onSingleFirstSave({
            inTransaction: async () => {
              if (refusing.on) throw new Error("refused by the second plugin");
            },
          });
        },
      }),
    ],
  });
  // A PostgreSQL or MySQL leg that silently booted SQLite proves nothing.
  expect(current.adapter.dialect).toBe(dialect);
  return current;
}

const singlesOf = (t: TestNextly): SingleEntryService =>
  t.getService("singleEntryService");

/** Read the Single as a page does, which stores its defaults. */
async function read(t: TestNextly, slug: string): Promise<void> {
  await t.nextly.findSingle({
    slug,
    overrideAccess: true,
    status: "all",
  } as never);
}

/** Save it as a person does; the save must succeed. */
async function save(
  t: TestNextly,
  slug: string,
  data: Record<string, unknown>,
  locale?: string
): Promise<void> {
  const result = await singlesOf(t).update(
    slug,
    { ...data, _overwrite: true },
    {
      overrideAccess: true,
      actor: { type: "user", id: "editor" },
      ...(locale === undefined ? {} : { locale }),
    }
  );
  expect(result).toMatchObject({ success: true });
}

/** The Single's stored rows. */
const rowsOf = (t: TestNextly, slug: string) =>
  t.adapter.select<Record<string, unknown>>(`single_${slug}`, {});

/** Change its stored row past Nextly, as a script on the database does. */
async function changeStraight(
  t: TestNextly,
  slug: string,
  data: Record<string, unknown>
): Promise<void> {
  await t.adapter.transaction(tx =>
    tx.update(`single_${slug}`, data, {
      and: [{ column: "slug", op: "=", value: slug }],
    })
  );
}

/** Long enough for an event that should not come to have come. */
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

describeEachDialect("a plugin hears a Single's first save", dialect => {
  it("not at the read that stores the defaults, once at the save after it, and not again", async () => {
    const t = await boot(dialect);

    await read(t, PLAIN);
    const [row] = await rowsOf(t, PLAIN);
    expect(row).toBeDefined();
    await settle();
    expect(told).toEqual([]);
    expect(heard).toEqual([]);

    await save(t, PLAIN, { notice: "open" });
    const first = { slug: PLAIN, id: String(row?.id) };
    expect(told).toEqual([first]);
    await vi.waitFor(() => expect(heard).toEqual([first]));

    await save(t, PLAIN, { notice: "closed" });
    await read(t, PLAIN);
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("at a save nothing read before, and not at the next", async () => {
    const t = await boot(dialect);

    await save(t, PLAIN, { notice: "open" });
    await save(t, PLAIN, { notice: "closed" });

    const [row] = await rowsOf(t, PLAIN);
    const first = { slug: PLAIN, id: String(row?.id) };
    await vi.waitFor(() => expect(heard).toEqual([first]));
    await settle();
    expect(told).toEqual([first]);
    expect(heard).toHaveLength(1);
  });

  it("at a first save of a translation alone, and not at the saves after it", async () => {
    // Such a save leaves the document's own counter as it is, so the row
    // would read as never saved at the next one if the first did not say so.
    const t = await boot(dialect);
    await read(t, PREFS);

    await save(t, PREFS, { siteName: "Sitio" }, "es");
    expect(told).toHaveLength(1);
    // The document's own row did not change, so it names nobody and its
    // counter stands: a version read before this save is still current.
    const [row] = await rowsOf(t, PREFS);
    expect(row).toMatchObject({ _changed_by_kind: null, _changed_at: null });
    expect(Number(row?._revision)).toBe(1);

    await save(t, PREFS, { siteName: "Mi sitio" }, "es");
    await save(t, PREFS, { siteName: "Site" }, "en");
    await save(t, PREFS, { contact: "a@example.com" }, "en");
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("at a first save of a translation with nothing read before, and not at the next", async () => {
    const t = await boot(dialect);

    await save(t, PREFS, { siteName: "Sitio" }, "es");
    await save(t, PREFS, { siteName: "Mi sitio" }, "es");
    await save(t, PREFS, { contact: "a@example.com" }, "en");
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("at a first save kept as a draft, and not when it is published", async () => {
    const t = await boot(dialect);
    await read(t, PREFS);

    await save(t, PREFS, { contact: "a@example.com", status: "draft" }, "en");
    expect(told).toHaveLength(1);

    await save(t, PREFS, { status: "published" }, "en");
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("at a publish of every language, where that comes first", async () => {
    const t = await boot(dialect);
    await read(t, PREFS);

    const published = await singlesOf(t).publishAllLocales(PREFS, {
      overrideAccess: true,
      actor: { type: "user", id: "editor" },
      data: { _overwrite: true },
    });
    expect(published).toMatchObject({ success: true });
    expect(told).toHaveLength(1);

    await save(t, PREFS, { contact: "a@example.com" }, "en");
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("at an unpublish, where that comes first", async () => {
    const t = await boot(dialect);
    await read(t, PREFS);

    const taken = await singlesOf(t).publishParts(
      {
        slug: PREFS,
        overrideAccess: true,
        actor: { type: "user", id: "editor" },
        data: { _overwrite: true },
      },
      { direction: "unpublish", locales: "all" }
    );
    expect(taken).toMatchObject({ success: true });
    expect(told).toHaveLength(1);

    await save(t, PREFS, { contact: "a@example.com" }, "en");
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("shows nobody as who changed the Single after a read, and a translation's saver in its language alone", async () => {
    const t = await boot(dialect);
    await read(t, PREFS);
    const [row] = await rowsOf(t, PREFS);
    const changed = (locale: string) =>
      documentChangers({
        scopeKind: "single",
        slug: PREFS,
        entryId: String(row?.id),
        locale,
      });

    expect(await changed("en")).toMatchObject({
      updatedBy: null,
      updatedAt: null,
    });

    await save(t, PREFS, { siteName: "Sitio" }, "es");
    expect(await changed("en")).toMatchObject({
      updatedBy: null,
      updatedAt: null,
    });
    expect((await changed("es")).updatedBy).toMatchObject({ kind: "person" });
  });

  it.each([
    ["after a read stored the defaults", true],
    ["with nothing stored", false],
  ])("once for two first saves at one moment, %s", async (_case, stored) => {
    const t = await boot(dialect);
    if (stored) await read(t, PLAIN);

    await Promise.all([
      save(t, PLAIN, { notice: "one" }),
      save(t, PLAIN, { notice: "two" }),
    ]);

    await vi.waitFor(() => expect(heard).toHaveLength(1));
    await settle();
    expect(heard).toHaveLength(1);
  });

  it("not for a save a later plugin refuses, and still at the next one", async () => {
    const t = await boot(dialect);
    await read(t, PLAIN);
    refusing.on = true;

    const refused = await singlesOf(t)
      .update(
        PLAIN,
        { notice: "open", _overwrite: true },
        { overrideAccess: true }
      )
      .catch((error: unknown) => ({ success: false, error }));
    expect(refused).toMatchObject({ success: false });
    await settle();
    expect(heard).toEqual([]);

    refusing.on = false;
    await save(t, PLAIN, { notice: "open" });
    await vi.waitFor(() => expect(heard).toHaveLength(1));
  });

  it("not for a save its caller's transaction rolls back, and still at the next one", async () => {
    const t = await boot(dialect);
    await read(t, PLAIN);

    await expect(
      t.adapter.transaction(async () => {
        await save(t, PLAIN, { notice: "open" });
        throw new Error("the caller's transaction fails after the save");
      })
    ).rejects.toThrow("the caller's transaction fails after the save");
    await settle();
    expect(heard).toEqual([]);

    await save(t, PLAIN, { notice: "open" });
    await vi.waitFor(() => expect(heard).toHaveLength(1));
  });

  it("not for a row stored before the columns that say who saved it", async () => {
    // Such a row may have been saved: its times cannot tell, since a database
    // that keeps whole seconds gives a row saved as it was created equal ones.
    const t = await boot(dialect);
    await read(t, PLAIN);
    const [row] = await rowsOf(t, PLAIN);
    await changeStraight(t, PLAIN, {
      _changed_at: null,
      _changed_by_kind: null,
      updated_at: row?.created_at,
    });

    await save(t, PLAIN, { notice: "open" });
    await settle();
    expect(told).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("once after someone changed the stored defaults straight in the database", async () => {
    const t = await boot(dialect);
    await read(t, PLAIN);
    await changeStraight(t, PLAIN, { notice: "by hand" });
    await settle();
    expect(heard).toEqual([]);

    await save(t, PLAIN, { notice: "open" });
    await save(t, PLAIN, { notice: "closed" });
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    await settle();
    expect(heard).toHaveLength(1);
  });

  it("not for a row someone put straight in the database", async () => {
    const t = await boot(dialect);
    const now = new Date();
    await t.adapter.transaction(tx =>
      tx.insert(`single_${PLAIN}`, {
        id: crypto.randomUUID(),
        title: "Plain",
        slug: PLAIN,
        notice: "by hand",
        created_at: now,
        updated_at: now,
      })
    );

    await save(t, PLAIN, { notice: "open" });
    await settle();
    expect(told).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("not again where a script clears who saved it", async () => {
    const t = await boot(dialect);
    await read(t, PLAIN);
    await save(t, PLAIN, { notice: "open" });
    await vi.waitFor(() => expect(heard).toHaveLength(1));

    await changeStraight(t, PLAIN, { _changed_by_kind: null });
    await save(t, PLAIN, { notice: "closed" });
    await settle();
    expect(told).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });
});

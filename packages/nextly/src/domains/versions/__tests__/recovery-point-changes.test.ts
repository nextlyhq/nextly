/**
 * `changesSinceStartedFrom` judges the parts a starting version covers, as a
 * save from it would be judged: the document's own row always, and the
 * copy's language only where the version names it and its table is there.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { registry, ready, changesSince } = vi.hoisted(() => ({
  registry: vi.fn(),
  ready: vi.fn(),
  changesSince: vi.fn(),
}));

vi.mock("../../../di", () => ({
  getService: () => ({
    getCollectionBySlug: registry,
    getSingleBySlug: registry,
  }),
}));
vi.mock("../../i18n/runtime/companion-readiness", () => ({
  isCompanionReady: ready,
}));
vi.mock("../stale-version", async importOriginal => ({
  ...(await importOriginal<typeof import("../stale-version")>()),
  changesSinceVersion: changesSince,
}));

import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../i18n/per-language-storage";
import { changesSinceStartedFrom } from "../recovery-point-changes";

const adapter = { dialect: "sqlite" } as never;
const reader = { user: { id: "u1" } as never, trusted: false };
const CHANGED = { currentVersion: "8.en:3" };
/** A translatable field, so the collection has a translations table. */
const TITLE = [{ name: "title", type: "text" }];

beforeEach(() => {
  vi.clearAllMocks();
  _resetPerLanguageStorage();
  registry.mockResolvedValue({
    tableName: "dc_posts",
    localized: true,
    fields: TITLE,
  });
  ready.mockResolvedValue(true);
  changesSince.mockResolvedValue(CHANGED);
});

const since = (given: { main: number; languages: Record<string, number> }) =>
  changesSinceStartedFrom(adapter, {
    scopeKind: "collection",
    slug: "posts",
    entryId: "e1",
    given,
    locale: "en",
    reader,
  });

describe("changesSinceStartedFrom", () => {
  it("judges the copy's language beside the document's own row when the version names it", async () => {
    await expect(since({ main: 7, languages: { en: 2 } })).resolves.toEqual(
      CHANGED
    );
    expect(changesSince).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: "e1",
        at: {
          table: "dc_posts",
          languages: { table: "dc_posts_locales", locales: ["en"] },
        },
      })
    );
  });

  it("judges the copy's language for a collection not marked translated, whose values are kept per language", async () => {
    // Every installation keeps translatable values per language, so a save
    // of an untranslated post's text moves its default language's row alone.
    registry.mockResolvedValue({
      tableName: "dc_posts",
      localized: false,
      fields: TITLE,
    });
    await since({ main: 7, languages: { en: 2 } });
    expect(changesSince).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        at: {
          table: "dc_posts",
          languages: { table: "dc_posts_locales", locales: ["en"] },
        },
      })
    );
  });

  it("judges the own row alone for an untranslated collection laid out as an earlier release kept it", async () => {
    setPerLanguageStorage(false);
    registry.mockResolvedValue({
      tableName: "dc_posts",
      localized: false,
      fields: TITLE,
    });
    await since({ main: 7, languages: { en: 2 } });
    expect(changesSince).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        at: { table: "dc_posts", languages: undefined },
      })
    );
  });

  // An entity with no translatable field never has a translations table: a
  // save of it moves its own row alone, and nothing asks whether the table is
  // there, which would cost every read of it a statement.
  it("judges the own row alone, asking nothing, for a collection with no translatable field", async () => {
    registry.mockResolvedValue({
      tableName: "dc_usage",
      localized: false,
      fields: [{ name: "count", type: "number" }],
    });
    await since({ main: 7, languages: { en: 2 } });
    expect(ready).not.toHaveBeenCalled();
    expect(changesSince).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        at: { table: "dc_usage", languages: undefined },
      })
    );
  });

  it("judges the copy's language for a collection whose translatable field sits in a group with no name", async () => {
    // Such a group only lays its fields out: `title` is stored on the row and
    // kept per language like a top-level one.
    registry.mockResolvedValue({
      tableName: "dc_posts",
      localized: false,
      fields: [{ type: "group", fields: TITLE }],
    });
    await since({ main: 7, languages: { en: 2 } });
    expect(changesSince).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        at: {
          table: "dc_posts",
          languages: { table: "dc_posts_locales", locales: ["en"] },
        },
      })
    );
  });

  it("judges the document's own row alone when the version names no language", async () => {
    await since({ main: 7, languages: {} });
    expect(changesSince).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        at: { table: "dc_posts", languages: undefined },
      })
    );
  });

  it("answers nothing when nothing moved, or the document is gone", async () => {
    changesSince.mockResolvedValueOnce(null);
    await expect(since({ main: 7, languages: { en: 2 } })).resolves.toBe(
      undefined
    );
    changesSince.mockResolvedValueOnce("gone");
    await expect(since({ main: 7, languages: { en: 2 } })).resolves.toBe(
      undefined
    );
  });
});

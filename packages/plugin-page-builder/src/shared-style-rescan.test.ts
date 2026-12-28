/**
 * The removal's rescan, against fake stored documents: which rows still
 * reference a style, read through the blocks fields the builder opens, a page
 * at a time by id, in every stored form; and the refusal's words.
 */
import {
  DEFAULT_LIMITS,
  DOCUMENT_FORMAT_VERSION,
} from "@nextlyhq/blocks-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { classUsageOf } from "./class-usage";
import type { ClassUsageDirectApi } from "./class-usage-runtime";
import {
  REMOVAL_COUNT_MS,
  USES_NOT_CHECKED_MESSAGE,
  referencesAny,
  refuseStoredUses,
  stillUsedMessage,
  stoppedBy,
  storedUsesOf,
  type StoredDocuments,
} from "./shared-style-rescan";
import {
  storedDocumentsOf,
  storedSharedStyleUses,
} from "./shared-styles-routes";
import type { BuilderDocumentType } from "./site-style-route";
import { tokenUsageOf } from "./token-usage";

/** The shared styles' extractor, as the remove route hands it. */
const classes = (stored: unknown) => classUsageOf(stored).ids;

/** A stored block document whose one node carries `classes`. */
const blocks = (...classes: string[]) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "n",
      type: "core/heading",
      version: 1,
      props: { text: "n", level: 2 },
      classes,
    },
  ],
});

const pages: BuilderDocumentType = {
  slug: "pages",
  label: "Pages",
  paths: ["content"],
  fixedPaths: ["content"],
};

describe("whether a stored row references a style", () => {
  const ids = new Set(["c-card"]);

  it("reads a blocks field inside a group, and a group stored as text", () => {
    expect(
      referencesAny(
        { hero: { body: blocks("c-card") } },
        ["hero.body"],
        ids,
        classes
      )
    ).toBe(true);
    expect(
      referencesAny(
        { hero: JSON.stringify({ body: blocks("c-card") }) },
        ["hero.body"],
        ids,
        classes
      )
    ).toBe(true);
  });

  it("reads a blocks field in every row of a repeater, rows stored as text too", () => {
    // Only the second row uses the style: a reader of one row, or of none,
    // would take it for unused.
    const rows = [
      { id: "r1", body: blocks("c-hero") },
      { id: "r2", body: blocks("c-card") },
    ];
    expect(
      referencesAny({ sections: rows }, ["sections.body"], ids, classes)
    ).toBe(true);
    expect(
      referencesAny(
        { sections: JSON.stringify(rows) },
        ["sections.body"],
        ids,
        classes
      )
    ).toBe(true);
    expect(
      referencesAny(
        { sections: [{ id: "r1", body: blocks("c-hero") }] },
        ["sections.body"],
        ids,
        classes
      )
    ).toBe(false);
  });

  it("reads a blocks field in a repeater inside a row of another", () => {
    expect(
      referencesAny(
        {
          sections: [
            { id: "s1", columns: [{ id: "c1", body: blocks() }] },
            { id: "s2", columns: [{ id: "c2", body: blocks("c-card") }] },
          ],
        },
        ["sections.columns.body"],
        ids,
        classes
      )
    ).toBe(true);
  });

  it("reads only the fields named, and only the ids asked about", () => {
    expect(
      referencesAny({ other: blocks("c-card") }, ["content"], ids, classes)
    ).toBe(false);
    expect(
      referencesAny({ content: blocks("c-hero") }, ["content"], ids, classes)
    ).toBe(false);
  });
});

/**
 * Stored documents: `rows` per collection, by id order, `size` to a page,
 * and each row's other stored forms by its id.
 */
function storedOf(
  rows: Record<string, unknown>[],
  singles: { type: BuilderDocumentType; forms: unknown[] }[] = [],
  size = 2,
  forms: Record<string, unknown[] | Error> = {}
): { documents: StoredDocuments; cursors: (string | undefined)[] } {
  const cursors: (string | undefined)[] = [];
  const documents: StoredDocuments = {
    collections: async () => [pages],
    singles: async () => singles.map(single => single.type),
    rowsAfter: async (_type, after) => {
      cursors.push(after);
      const rest = rows.filter(
        row => after === undefined || String(row.id) > after
      );
      return { items: rest.slice(0, size), hasNext: rest.length > size };
    },
    rowsForms: async (_type, ids) =>
      new Map(
        ids.map(id => {
          const found = Object.hasOwn(forms, id) ? forms[id] : [];
          if (found instanceof Error) throw found;
          return [id, found ?? []] as const;
        })
      ),
    singleForms: async type =>
      singles.find(single => single.type.slug === type.slug)?.forms ?? [],
  };
  return { documents, cursors };
}

describe("every stored document still using a style", () => {
  it("stops the walk at its next read once its signal is aborted", async () => {
    const { documents, cursors } = storedOf([
      { id: "a", content: blocks() },
      { id: "b", content: blocks() },
      { id: "c", content: blocks("c-card") },
    ]);
    const stop = new AbortController();
    // Aborted while the first page is read: no later page is asked for.
    const stopping: StoredDocuments = {
      ...documents,
      rowsAfter: async (type, after) => {
        const page = await documents.rowsAfter(type, after);
        stop.abort();
        return page;
      },
    };
    await expect(
      storedUsesOf(["c-card"], stoppedBy(stopping, stop.signal), classes)
    ).rejects.toMatchObject({
      // Stopped at the first row's other forms, the next read after the abort;
      // a form that cannot be read is refused, with the stop as its cause.
      cause: { logContext: { reason: "stored-document-walk-stopped" } },
    });
    expect(cursors).toEqual([undefined]);
  });

  it("walks every page of a collection by id, and names each row using one", async () => {
    const { documents, cursors } = storedOf([
      { id: "a", content: blocks() },
      { id: "b", content: blocks("c-card") },
      { id: "c", content: blocks("c-hero") },
      { id: "d", content: blocks("c-card", "c-hero") },
      { id: "e", content: blocks() },
    ]);
    expect(await storedUsesOf(["c-card"], documents, classes)).toEqual([
      { kind: "collection", slug: "pages", id: "b" },
      { kind: "collection", slug: "pages", id: "d" },
    ]);
    // Resumed after the last id read, never by an offset.
    expect(cursors).toEqual([undefined, "b", "d"]);
  });

  it("reads a Single's draft as well as its document, and names it by label", async () => {
    const home: BuilderDocumentType = {
      slug: "home",
      label: "Home",
      paths: ["body"],
      fixedPaths: ["body"],
    };
    const { documents } = storedOf(
      [],
      [{ type: home, forms: [{ body: blocks() }, { body: blocks("c-card") }] }]
    );
    expect(await storedUsesOf(["c-card"], documents, classes)).toEqual([
      { kind: "single", slug: "home", id: "", label: "Home" },
    ]);
  });

  it("reads each document by the extractor it is handed: variables too", async () => {
    // The same rows, asked about a variable through the variable index's own
    // walk. The class extractor finds nothing here, which is the control.
    const usingBrand = {
      ...blocks(),
      nodes: [
        {
          ...blocks().nodes[0],
          styles: { base: { base: { color: { $token: "color.brand" } } } },
        },
      ],
    };
    const { documents } = storedOf([
      { id: "a", content: blocks("color.brand") },
      { id: "b", content: usingBrand },
    ]);
    const tokens = (stored: unknown) =>
      tokenUsageOf(stored, DEFAULT_LIMITS).ids;

    expect(await storedUsesOf(["color.brand"], documents, tokens)).toEqual([
      { kind: "collection", slug: "pages", id: "b" },
    ]);
    expect(
      await storedUsesOf(
        ["color.brand"],
        storedOf([{ id: "b", content: usingBrand }]).documents,
        classes
      )
    ).toEqual([]);
  });

  it("finds a use held only by a row's other stored forms, and reads them only when the listed one has none", async () => {
    const asked: string[] = [];
    const { documents } = storedOf(
      [
        { id: "a", content: blocks("c-card") },
        { id: "b", content: blocks() },
        { id: "c", content: blocks() },
      ],
      [],
      2,
      // `b`'s pending draft, or one of its languages, places the style.
      { b: [{ content: blocks() }, { content: blocks("c-card") }] }
    );
    const rowsForms = documents.rowsForms;
    documents.rowsForms = async (type, ids) => {
      asked.push(...ids);
      return rowsForms(type, ids);
    };
    expect(await storedUsesOf(["c-card"], documents, classes)).toEqual([
      { kind: "collection", slug: "pages", id: "a" },
      { kind: "collection", slug: "pages", id: "b" },
    ]);
    // `a` was found in the listed form, so its other forms were not read.
    expect(asked).toEqual(["b", "c"]);
  });

  it("refuses when a row's other form cannot be read, rather than taking it for unused", async () => {
    const { documents } = storedOf([{ id: "a", content: blocks() }], [], 2, {
      a: new Error("the draft read failed"),
    });
    await expect(
      storedUsesOf(["c-card"], documents, classes)
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      logContext: {
        reason: "shared-style-rescan-form-unreadable",
        ids: ["a"],
      },
    });
  });

  it("refuses a row with no id, rather than passing over it", async () => {
    const { documents } = storedOf([{ content: blocks("c-card") }]);
    await expect(
      storedUsesOf(["c-card"], documents, classes)
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
  });
});

describe("the stored documents, as the rescan reads them on a real site", () => {
  /** A site with one pages collection holding `content`, in these languages. */
  function siteOf(locales: readonly string[]) {
    return {
      self: { collections: {}, singles: {} },
      config:
        locales.length === 0
          ? {}
          : { localization: { locales: locales.map(code => ({ code })) } },
      services: {
        collections: {
          listCollections: async () => ({
            data: [
              {
                slug: "pages",
                label: "Pages",
                fields: [{ name: "content", type: "blocks" }],
              },
            ],
            pagination: { hasMore: false },
          }),
        },
        singles: { list: async () => ({ data: [], total: 0 }) },
      },
    };
  }

  /**
   * The Direct API over stored forms keyed `id|locale|form`, recording each
   * by-id read. A draft form is answered as the overlay answers one; any
   * form not stored answers the live row, as a read without a sidecar does.
   */
  function directApiOf(
    listed: Record<string, unknown>[],
    stored: Record<string, unknown>
  ) {
    const reads: string[] = [];
    const findByID: ClassUsageDirectApi["findByID"] = async args => {
      const key = `${args.id}|${args.locale ?? ""}|${args.draft === true ? "draft" : "published"}`;
      reads.push(`${key}|fallback:${String(args.fallbackLocale)}`);
      if (Object.hasOwn(stored, key)) {
        return {
          id: args.id,
          content: stored[key],
          ...(args.draft === true ? { _isWorkingDraft: true } : {}),
        };
      }
      return { id: args.id, content: blocks() };
    };
    return {
      reads,
      nextly: {
        find: async () => ({ items: listed, meta: { hasNext: false } }),
        findByID,
        findSingle: async () => null,
      },
    };
  }

  it("finds a style used only inside a repeater's row, on a collection whose only blocks field is there", async () => {
    // The collection declares no blocks field outside its repeater, so it is
    // a document the builder edits only through a row; a removal must still
    // see the row's use and be refused.
    const site = {
      self: { collections: {}, singles: {} },
      config: {},
      services: {
        collections: {
          listCollections: async () => ({
            data: [
              {
                slug: "landing",
                label: "Landing",
                fields: [
                  {
                    name: "sections",
                    type: "repeater",
                    fields: [
                      { name: "heading", type: "text" },
                      { name: "body", type: "blocks" },
                    ],
                  },
                ],
              },
            ],
            pagination: { hasMore: false },
          }),
        },
        singles: { list: async () => ({ data: [], total: 0 }) },
      },
    };
    const sections = [
      { id: "r1", heading: "One", body: blocks() },
      { id: "r2", heading: "Two", body: blocks("c-card") },
    ];
    const selects: unknown[] = [];
    const nextly = {
      find: async (args: { select?: unknown }) => {
        selects.push(args.select);
        return {
          items: [{ id: "l1", sections }],
          meta: { hasNext: false },
        };
      },
      findByID: (async args => ({
        id: args.id,
        sections,
      })) as ClassUsageDirectApi["findByID"],
      findSingle: async () => null,
    };
    expect(
      await storedUsesOf(
        ["c-card"],
        storedDocumentsOf(site as never, nextly as never),
        classes
      )
    ).toEqual([{ kind: "collection", slug: "landing", id: "l1" }]);
    // The repeater's column is the one read for its rows' blocks.
    expect(selects).toEqual([{ id: true, sections: true }]);
  });

  it("finds a use only a non-default language stores, reading each language with its fallback off", async () => {
    const { nextly, reads } = countingApiOf([{ id: "p1", content: blocks() }], {
      "p1|fr|published": blocks("c-card"),
    });
    expect(
      await storedUsesOf(
        ["c-card"],
        storedDocumentsOf(siteOf(["en", "fr"]) as never, nextly as never),
        classes
      )
    ).toEqual([{ kind: "collection", slug: "pages", id: "p1" }]);
    // The listing, then each language: its published form for the page of rows at once, and its
    // working draft by id.
    expect(reads).toEqual([
      "list",
      "list|en|published",
      "p1|en|draft|fallback:false",
      "list|fr|published",
      "p1|fr|draft|fallback:false",
    ]);
  });

  it("finds a use only a pending working draft holds, on a site without languages", async () => {
    const { nextly, reads } = directApiOf([{ id: "p1", content: blocks() }], {
      "p1||draft": blocks("c-card"),
    });
    expect(
      await storedUsesOf(
        ["c-card"],
        storedDocumentsOf(siteOf([]) as never, nextly),
        classes
      )
    ).toEqual([{ kind: "collection", slug: "pages", id: "p1" }]);
    // The listed row is the default form, so only the draft is read again.
    expect(reads).toEqual(["p1||draft|fallback:undefined"]);
  });

  /**
   * The Direct API over stored forms keyed `id|locale|form` as {@link directApiOf} answers them,
   * a list read by ids answering each row's form in the language asked, as the by-id read would,
   * and every read recorded.
   */
  function countingApiOf(
    listed: Record<string, unknown>[],
    stored: Record<string, unknown>
  ) {
    const { nextly, reads } = directApiOf(listed, stored);
    const find = async (args: {
      where?: { id?: { in?: unknown } };
      locale?: string;
    }) => {
      const asked = args.where?.id?.in;
      if (!Array.isArray(asked)) {
        reads.push("list");
        return { items: listed, meta: { hasNext: false } };
      }
      reads.push(`list|${args.locale ?? ""}|published`);
      return {
        items: asked.map(id => {
          const key = `${String(id)}|${args.locale ?? ""}|published`;
          return {
            id,
            content: Object.hasOwn(stored, key) ? stored[key] : blocks(),
          };
        }),
        meta: { hasNext: false },
      };
    };
    return { reads, nextly: { ...nextly, find } };
  }

  /** `count` listed pages, none of whose listed forms uses anything. */
  const listedPages = (count: number) =>
    Array.from({ length: count }, (_, at) => ({
      id: `p${String(at + 1)}`,
      content: blocks(),
    }));

  // A page's published forms are read for a whole page of rows at once, a list read per language;
  // only a working draft, which a list read cannot answer, is read page by page.
  it("reads a page of rows' other forms in one read per language, plus each page's drafts", async () => {
    const reads = async (count: number) => {
      const api = countingApiOf(listedPages(count), {});
      await storedUsesOf(
        ["c-card"],
        storedDocumentsOf(siteOf(["en", "fr"]) as never, api.nextly as never),
        classes
      );
      return api.reads.length;
    };
    // The listing, one published read per language, and a draft read per page and language.
    expect(await reads(5)).toBe(1 + 2 + 5 * 2);
    expect(await reads(50)).toBe(1 + 2 + 50 * 2);
  });

  // The control for the batching: every form that holds a use is still found, a working draft's
  // sidecar and a language's own form included, as each page read on its own finds them.
  it("finds the same uses in every form as reading each page alone does", async () => {
    const listed = [
      { id: "p1", content: blocks("c-card") },
      ...["p2", "p3", "p4", "p5", "p6"].map(id => ({ id, content: blocks() })),
    ];
    const stored = {
      "p2|fr|published": blocks("c-card"),
      "p3|en|draft": blocks("c-card"),
      "p4|fr|draft": blocks("c-card"),
      "p6|en|published": blocks("c-card"),
    };
    const api = countingApiOf(listed, stored);
    expect(
      await storedUsesOf(
        ["c-card"],
        storedDocumentsOf(siteOf(["en", "fr"]) as never, api.nextly as never),
        classes
      )
    ).toEqual(
      ["p1", "p2", "p3", "p4", "p6"].map(id => ({
        kind: "collection",
        slug: "pages",
        id,
      }))
    );
  });

  it("passes a row none of whose forms holds the style", async () => {
    // The control for the two above: every form is read, and none holds it.
    const { nextly } = directApiOf([{ id: "p1", content: blocks() }], {});
    expect(
      await storedUsesOf(
        ["c-card"],
        storedDocumentsOf(siteOf(["en", "fr"]) as never, nextly),
        classes
      )
    ).toEqual([]);
  });

  it("refuses when a form's read fails", async () => {
    const { nextly } = directApiOf([{ id: "p1", content: blocks() }], {});
    nextly.findByID = async () => {
      throw new Error("the companion table is unreadable");
    };
    await expect(
      storedUsesOf(
        ["c-card"],
        storedDocumentsOf(siteOf(["en"]) as never, nextly),
        classes
      )
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  });
});

describe("the shared styles' walk under the site's document limits", () => {
  // One flat page one node past the default node limit, whose only use of
  // the style is that last node: read under the defaults it is past the
  // walk, read under the site's raised limits it is the page's own node.
  const past = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: Array.from({ length: DEFAULT_LIMITS.maxNodes + 1 }, (_, at) => ({
      id: `n${at}`,
      type: "core/heading",
      version: 1,
      props: { text: "n", level: 2 },
      classes: at === DEFAULT_LIMITS.maxNodes ? ["c-card"] : [],
    })),
  };
  const raised = {
    ...DEFAULT_LIMITS,
    maxNodes: DEFAULT_LIMITS.maxNodes * 2,
  };

  it("finds a use held past the default node limit when the site raised it", async () => {
    const { documents } = storedOf([{ id: "a", content: past }]);
    expect(await storedSharedStyleUses(documents, raised)(["c-card"])).toEqual([
      { kind: "collection", slug: "pages", id: "a" },
    ]);
  });

  it("reads under the limits it is handed: the defaults stop short of that use", async () => {
    // The control: the same page under the defaults finds nothing, so the
    // use above is found by the limits passed and by nothing else.
    const { documents } = storedOf([{ id: "a", content: past }]);
    expect(
      await storedSharedStyleUses(documents, DEFAULT_LIMITS)(["c-card"])
    ).toEqual([]);
  });
});

describe("the words a removal is refused with", () => {
  it("names the first document the caller may open, and counts the rest", () => {
    expect(stillUsedMessage(3, "Home", 1)).toBe(
      "Still used on Home and 2 more. Remove it from those pages first."
    );
    expect(stillUsedMessage(1, "Home", 2)).toBe(
      "Still used on Home. Remove them from that page first."
    );
  });

  it("names nothing the caller may not open", () => {
    expect(stillUsedMessage(2, undefined, 1)).toBe(
      "Still used on 2 pages you can't open. Ask someone who can open them to remove it first."
    );
  });
});

describe("a removal's check of the stored pages, held to the removal's time box", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses, saying the pages could not all be checked, once the walk outlasts the box, and stops the walk", async () => {
    vi.useFakeTimers();
    let handed: AbortSignal | undefined;
    // A walk that never answers on its own: a stored-page read that stalls.
    const uses = (_ids: readonly string[], signal?: AbortSignal) => {
      handed = signal;
      return new Promise<never>(() => undefined);
    };
    const refused = refuseStoredUses(["c-hero"], { uses }, "classIds").then(
      () => undefined,
      (error: unknown) => error
    );
    await vi.advanceTimersByTimeAsync(REMOVAL_COUNT_MS - 1);
    expect(handed?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await refused).toMatchObject({
      code: "CONFLICT",
      publicMessage: USES_NOT_CHECKED_MESSAGE,
    });
    // Told to stop, so it reads nothing more once nobody waits for it.
    expect(handed?.aborted).toBe(true);
  });

  it("decides as before when the walk answers within the box: through on none, refused in use on one", async () => {
    await expect(
      refuseStoredUses(["c-hero"], { uses: async () => [] }, "classIds")
    ).resolves.toBeUndefined();
    await expect(
      refuseStoredUses(
        ["c-hero"],
        {
          uses: async () => [
            { kind: "collection", slug: "pages", id: "p1" } as never,
          ],
        },
        "classIds"
      )
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: { errors: [expect.objectContaining({ code: "IN_USE" })] },
    });
  });
});

/**
 * The calls core makes to a plugin's archive hook, against stub hooks.
 *
 * What these pin: an exported page comes back under the table's column
 * names with a secret column kept home from an export and carried in a
 * backup; what the plugin answers is checked before it is used (a column the
 * table lacks, a page longer than asked, a cursor that cannot be stored or
 * does not move); an import hands rows back under the plugin's keys with the
 * import's ids, leaves a same-site-only table out on another site, and
 * passes on the ids the plugin reports; and one plugin's failed rebuild does
 * not stop the next one's.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { loadDialectTables } from "../../../database/dialect-tables";
import type { ReferenceMap } from "../../../domains/data/references/reference-map";
import { createOutgoingFilter } from "../../../domains/data/secrets/outgoing-filter";
import type { ExtensionTable } from "../../../domains/schema/extension/types";
import type { PluginContext, PluginDefinition } from "../../plugin-context";
import {
  exportPluginRows,
  importPluginRows,
  prepareReferenceShapes,
  rebuildPluginData,
  type PluginContextOf,
  type PluginImportIds,
} from "../calls";
import { collectPluginArchives, type PluginArchives } from "../collect";
import type {
  PluginArchiveBatch,
  PluginArchiveDeclaration,
  PluginArchivePage,
  PluginArchiveRows,
  PluginDataImported,
} from "../types";

const PLUGIN = "@test/calls";
const CONTEXT = { marker: "the plugin's context" } as unknown as PluginContext;
const contextOf: PluginContextOf = name =>
  name === PLUGIN ? CONTEXT : undefined;

const notesTable: ExtensionTable = {
  name: "p__notes",
  authored: "notes",
  owner: { kind: "plugin", id: PLUGIN },
  columns: [
    {
      key: "id",
      name: "id",
      kind: "varchar",
      nullable: false,
      primaryKey: true,
    },
    { key: "title", name: "title", kind: "text", nullable: false },
    { key: "apiToken", name: "api_token", kind: "text", nullable: true },
  ],
  indexes: [],
};

beforeAll(async () => {
  await loadDialectTables("postgresql");
});

/** Collect a plugin whose `notes` export answers `answer` and records its calls. */
function hooked(
  answer: (page: PluginArchivePage) => unknown,
  options: {
    imported?: (batch: PluginArchiveBatch) => unknown;
    sameSiteOnly?: true;
    rebuild?: PluginArchiveDeclaration["rebuild"];
  } = {}
): { archives: PluginArchives; seen: unknown[] } {
  const seen: unknown[] = [];
  const archive = {
    tables: {
      notes: {
        labels: { id: "content", title: "content", apiToken: "secret" },
        ...(options.sameSiteOnly ? { sameSiteOnly: true as const } : {}),
        export: async (ctx: PluginContext, page: PluginArchivePage) => {
          seen.push({ ctx, page });
          return answer(page) as PluginArchiveRows;
        },
        import: async (ctx: PluginContext, batch: PluginArchiveBatch) => {
          seen.push({ ctx, batch });
          return options.imported?.(batch) as undefined;
        },
      },
    },
    ...(options.rebuild ? { rebuild: options.rebuild } : {}),
  } satisfies PluginArchiveDeclaration;
  const archives = collectPluginArchives({
    plugins: [
      {
        name: PLUGIN,
        version: "1.0.0",
        nextly: "*",
        contributes: { archive },
      },
    ],
    schema: { tables: [notesTable], entityColumns: new Map() },
  });
  return { archives, seen };
}

function filterFor(archives: PluginArchives, backup = false) {
  return createOutgoingFilter({
    dialect: "postgresql",
    profile: backup
      ? { kind: "backup" }
      : { kind: "export", includePersonal: false },
    otherTables: archives.labels.otherTables,
  });
}

const ROW = { id: "n1", title: "First", apiToken: "tok-secret-value-0001" };

async function exported(
  answer: (page: PluginArchivePage) => unknown,
  page: Omit<PluginArchivePage, "profile"> = { cursor: null, limit: 10 },
  backup = false
) {
  const { archives } = hooked(answer);
  const [archive] = archives.plugins;
  return exportPluginRows({
    archive,
    table: archive.tables[0],
    page,
    contextOf,
    filter: filterFor(archives, backup),
  });
}

/** The reason a call was refused with, or a marker when it was not. */
async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return (error as { logContext?: { reason?: unknown } }).logContext?.reason;
  }
  return "not refused";
}

describe("exportPluginRows", () => {
  it("hands the hook the plugin's context and the page, and answers its rows under their column names", async () => {
    const { archives, seen } = hooked(() => ({ rows: [ROW], cursor: "n1" }));
    const [archive] = archives.plugins;
    const page = { cursor: null, limit: 10 };
    const out = await exportPluginRows({
      archive,
      table: archive.tables[0],
      page,
      contextOf,
      filter: filterFor(archives, true),
    });

    // Told the profile the filter applies, beside where the page starts.
    expect(seen).toEqual([
      { ctx: CONTEXT, page: { ...page, profile: { kind: "backup" } } },
    ]);
    expect(out).toEqual({
      table: "p__notes",
      rows: [{ id: "n1", title: "First", api_token: ROW.apiToken }],
      cursor: "n1",
    });
  });

  it("keeps a secret column home from an export, and carries its neighbours", async () => {
    const out = await exported(() => ({ rows: [ROW], cursor: null }));

    expect(out.rows).toEqual([{ id: "n1", title: "First" }]);
  });

  it("refuses a row with a column the table does not declare", async () => {
    expect(
      await refusal(() =>
        exported(() => ({ rows: [{ ...ROW, body: "x" }], cursor: null }))
      )
    ).toBe("archive-row-unknown-column");
  });

  it("refuses a page longer than it asked for, and takes one exactly as long", async () => {
    const two = [ROW, { ...ROW, id: "n2" }];
    expect(
      await refusal(() =>
        exported(() => ({ rows: two, cursor: null }), {
          cursor: null,
          limit: 1,
        })
      )
    ).toBe("archive-page-over-limit");
    expect(
      await refusal(() =>
        exported(() => ({ rows: two, cursor: null }), {
          cursor: null,
          limit: 2,
        })
      )
    ).toBe("not refused");
  });

  it("refuses a cursor JSON would change, and one that does not move", async () => {
    expect(
      await refusal(() => exported(() => ({ rows: [], cursor: new Date(0) })))
    ).toBe("archive-cursor-not-json");
    expect(
      await refusal(() =>
        exported(() => ({ rows: [], cursor: { after: "n1" } }), {
          cursor: { after: "n1" },
          limit: 10,
        })
      )
    ).toBe("archive-cursor-did-not-move");
    // The same cursor value on the first page is progress, not a loop.
    expect(
      await refusal(() =>
        exported(() => ({ rows: [], cursor: { after: "n1" } }))
      )
    ).toBe("not refused");
  });

  it("judges progress against the cursor it asked with, whatever the hook does to that object", async () => {
    // The hook advances the very object it was handed and answers it.
    const advancing = (page: PluginArchivePage) => {
      const cursor = page.cursor as { after: number };
      cursor.after += 1;
      return { rows: [], cursor };
    };
    expect(
      await refusal(() =>
        exported(advancing, { cursor: { after: 1 }, limit: 10 })
      )
    ).toBe("not refused");
    // The same keys in another order are the same cursor: no progress.
    expect(
      await refusal(() =>
        exported(() => ({ rows: [], cursor: { group: "a", after: 1 } }), {
          cursor: { after: 1, group: "a" },
          limit: 10,
        })
      )
    ).toBe("archive-cursor-did-not-move");
    // Array order still counts.
    expect(
      await refusal(() =>
        exported(() => ({ rows: [], cursor: [2, 1] }), {
          cursor: [1, 2],
          limit: 10,
        })
      )
    ).toBe("not refused");
  });

  it("refuses a limit that is not a positive whole number, and a plugin that is not running", async () => {
    expect(
      await refusal(() =>
        exported(() => ({ rows: [], cursor: null }), { cursor: null, limit: 0 })
      )
    ).toBe("archive-page-limit-invalid");
    const { archives } = hooked(() => ({ rows: [], cursor: null }));
    const [archive] = archives.plugins;
    expect(
      await refusal(() =>
        exportPluginRows({
          archive,
          table: archive.tables[0],
          page: { cursor: null, limit: 1 },
          contextOf: () => undefined,
          filter: filterFor(archives),
        })
      )
    ).toBe("archive-plugin-not-running");
  });
});

describe("importPluginRows", () => {
  const references: ReferenceMap = {
    ids: new Map([
      ["items", new Map([["old-item", "new-item"]])],
      [
        "media",
        new Map([
          [
            "0193a1b2-0000-7000-8000-00000000000a",
            "0193a1b2-0000-7000-8000-00000000000b",
          ],
        ]),
      ],
    ]),
    addresses: new Map([
      ["https://cdn.example/a.png", "https://cdn.example/b.png"],
    ]),
  };
  const ids: PluginImportIds = {
    references,
    rows: new Map([["counters", new Map([["3", 40]])]]),
  };

  it("hands the hook its rows under the table's keys, keeping a column it no longer declares by name", async () => {
    const { archives, seen } = hooked(() => ({ rows: [], cursor: null }));
    const [archive] = archives.plugins;
    await importPluginRows({
      archive,
      table: archive.tables[0],
      rows: [{ id: "n1", api_token: "t", retired: 1 }],
      ids,
      sameSite: false,
      contextOf,
    });

    expect(seen).toHaveLength(1);
    const { ctx, batch } = seen[0] as {
      ctx: unknown;
      batch: PluginArchiveBatch;
    };
    expect(ctx).toBe(CONTEXT);
    expect(batch.rows).toEqual([{ id: "n1", apiToken: "t", retired: 1 }]);
  });

  it("refuses a row where a column the table no longer has is named as one of its keys", async () => {
    const { archives, seen } = hooked(() => ({ rows: [], cursor: null }));
    const [archive] = archives.plugins;

    // `api_token` becomes `apiToken`, and an archived `apiToken` column
    // would then hide or replace it.
    expect(
      await refusal(() =>
        importPluginRows({
          archive,
          table: archive.tables[0],
          rows: [{ id: "n1", api_token: "current", apiToken: "retired" }],
          ids,
          sameSite: true,
          contextOf,
        })
      )
    ).toBe("archive-row-key-collision");
    expect(seen).toEqual([]);
  });

  it("answers ids through the import's maps, and keeps what they do not name", async () => {
    let lookups: unknown[] = [];
    const { archives } = hooked(() => ({ rows: [], cursor: null }), {
      imported: batch => {
        lookups = [
          batch.ids.id("items", "old-item"),
          batch.ids.id("items", "kept-item"),
          batch.ids.address("https://cdn.example/a.png"),
          batch.ids.address(
            "/api/media/0193a1b2-0000-7000-8000-00000000000a/file.png"
          ),
          batch.ids.address("/elsewhere.png"),
          batch.ids.row("counters", 3),
          batch.ids.row("counters", 4),
        ];
      },
    });
    const [archive] = archives.plugins;
    await importPluginRows({
      archive,
      table: archive.tables[0],
      rows: [],
      ids,
      sameSite: false,
      contextOf,
    });

    expect(lookups).toEqual([
      "new-item",
      "kept-item",
      "https://cdn.example/b.png",
      "/api/media/0193a1b2-0000-7000-8000-00000000000b/file.png",
      "/elsewhere.png",
      40,
      undefined,
    ]);
  });

  it("looks up a collection the plugin contributes by the slug this site gives it", async () => {
    let found: unknown;
    const { archives } = hooked(() => ({ rows: [], cursor: null }), {
      imported: batch => {
        found = [
          batch.ids.id("items", "old-item"),
          batch.ids.id("renamed-items", "old-item"),
        ];
      },
    });
    const archive = {
      ...archives.plugins[0],
      collections: { items: "renamed-items" },
    };
    await importPluginRows({
      archive,
      table: archive.tables[0],
      rows: [],
      ids: {
        references: {
          ids: new Map([
            ["renamed-items", new Map([["old-item", "new-item"]])],
          ]),
        },
        rows: new Map(),
      },
      sameSite: false,
      contextOf,
    });

    // By the slug it declares, or as the site names it.
    expect(found).toEqual(["new-item", "new-item"]);
  });

  it("leaves a same-site-only table out on another site, and writes it on its own", async () => {
    const { archives, seen } = hooked(() => ({ rows: [], cursor: null }), {
      sameSiteOnly: true,
    });
    const [archive] = archives.plugins;
    const args = {
      archive,
      table: archive.tables[0],
      rows: [{ id: "n1" }],
      ids,
      contextOf,
    };

    expect(await importPluginRows({ ...args, sameSite: false })).toEqual({
      written: false,
      ids: [],
    });
    expect(seen).toEqual([]);
    expect(await importPluginRows({ ...args, sameSite: true })).toEqual({
      written: true,
      ids: [],
    });
    expect(seen).toHaveLength(1);
  });

  it("passes on the ids the hook reports, and refuses a malformed report", async () => {
    const reporting = (answer: unknown) => {
      const { archives } = hooked(() => ({ rows: [], cursor: null }), {
        imported: () => answer,
      });
      const [archive] = archives.plugins;
      return importPluginRows({
        archive,
        table: archive.tables[0],
        rows: [],
        ids,
        sameSite: true,
        contextOf,
      });
    };

    expect(
      await reporting({
        ids: [
          [3, 40],
          ["a", "b"],
        ],
      })
    ).toEqual({
      written: true,
      ids: [
        [3, 40],
        ["a", "b"],
      ],
    });
    expect(await refusal(() => reporting({ ids: [[3]] }))).toBe(
      "archive-import-ids-invalid"
    );
    expect(await refusal(() => reporting({ ids: "3:40" }))).toBe(
      "archive-import-ids-invalid"
    );
    // A hole in the list is checked like any other pair.
    expect(await refusal(() => reporting({ ids: new Array(1) }))).toBe(
      "archive-import-ids-invalid"
    );
    // An answer that is not a report would read as "no ids changed".
    expect(await refusal(() => reporting(40))).toBe(
      "archive-import-answer-invalid"
    );
    expect(await refusal(() => reporting(null))).toBe(
      "archive-import-answer-invalid"
    );
    expect(await reporting(undefined)).toEqual({ written: true, ids: [] });
    expect(await reporting({})).toEqual({ written: true, ids: [] });
  });
});

describe("prepareReferenceShapes", () => {
  const SHAPES = "@test/shapes";
  const shapesContext = { marker: "shapes" } as unknown as PluginContext;

  /** A plugin adding a field type whose shape reads lookups, and one that reads none. */
  function shaping(prepare: (ctx: PluginContext) => Promise<unknown>) {
    return collectPluginArchives({
      plugins: [
        {
          name: SHAPES,
          version: "1.0.0",
          nextly: "*",
          contributes: {
            fieldTypes: [
              { type: "links", storage: "json", component: "x/admin#Links" },
              { type: "plain", storage: "json", component: "x/admin#Plain" },
            ],
            archive: {
              references: {
                // Names an item only where the lookups say so.
                links: {
                  prepare,
                  visit(value, at, lookups) {
                    const kinds = lookups as ReadonlySet<string>;
                    const link = value as { kind: string; id: string };
                    if (!kinds.has(link.kind)) return value;
                    const next = at({ collection: "items", id: link.id });
                    return next === undefined ? value : { ...link, id: next };
                  },
                },
                plain: {
                  visit(value, at, lookups) {
                    return lookups === undefined ? value : "lookups were read";
                  },
                },
              },
            },
          },
        },
      ],
      schema: null,
    });
  }

  it("asks no context of a turned-off plugin whose collection declares a visit that prepares", async () => {
    const archives = collectPluginArchives({
      plugins: [
        {
          name: SHAPES,
          version: "1.0.0",
          nextly: "*",
          enabled: false,
          contributes: {
            collections: [
              { slug: "items", fields: [{ name: "links", type: "json" }] },
            ] as unknown as NonNullable<
              PluginDefinition["contributes"]
            >["collections"],
            archive: {
              collections: {
                items: {
                  label: "content",
                  references: {
                    links: { prepare: async () => "never", visit: v => v },
                  },
                },
              },
            },
          },
        },
      ],
      schema: null,
    });
    const contextOf = vi.fn<PluginContextOf>(() => undefined);

    const prepared = await prepareReferenceShapes({ archives, contextOf });

    expect(contextOf).not.toHaveBeenCalled();
    // Its visit is left out, so nothing of it is prepared.
    expect([...prepared.fields.collections.keys()]).toEqual([]);
  });

  it("reads a shape's lookups once per run, with its plugin's context, and hands them to every visit", async () => {
    const calls: unknown[] = [];
    const archives = shaping(async ctx => {
      calls.push(ctx);
      return new Set(["item"]);
    });
    const prepared = await prepareReferenceShapes({
      archives,
      contextOf: name => (name === SHAPES ? shapesContext : undefined),
    });
    const links = prepared.fieldTypes.get("links");
    const rewrite = (value: unknown) =>
      links?.visit(value, reference =>
        "id" in reference && reference.id === "old" ? "new" : undefined
      );

    expect(rewrite({ kind: "item", id: "old" })).toEqual({
      kind: "item",
      id: "new",
    });
    expect(rewrite({ kind: "item", id: "other" })).toEqual({
      kind: "item",
      id: "other",
    });
    // A kind the lookups do not name holds no item.
    expect(rewrite({ kind: "note", id: "old" })).toEqual({
      kind: "note",
      id: "old",
    });
    // Three values, one read.
    expect(calls).toEqual([shapesContext]);
  });

  it("visits a shape without prepare with no lookups, and asks no context for it", async () => {
    const archives = shaping(async () => new Set<string>());
    let asked = 0;
    const prepared = await prepareReferenceShapes({
      archives,
      contextOf: name => {
        asked += 1;
        return name === SHAPES ? shapesContext : undefined;
      },
    });

    expect(prepared.fieldTypes.get("plain")?.visit("v", () => undefined)).toBe(
      "v"
    );
    // Asked once, for the one shape that reads lookups.
    expect(asked).toBe(1);
  });

  it("refuses a shape that reads lookups when its plugin is not running", async () => {
    const archives = shaping(async () => new Set<string>());

    expect(
      await refusal(() =>
        prepareReferenceShapes({ archives, contextOf: () => undefined })
      )
    ).toBe("archive-plugin-not-running");
  });
});

describe("rebuildPluginData", () => {
  const imported: PluginDataImported = { runId: "run-1", kind: "restore" };

  it("calls each plugin's rebuild once with its own context and the run, and goes on past a failure", async () => {
    const calls: Array<{ plugin: string; ctx: unknown; event: unknown }> = [];
    const contexts = new Map<string, PluginContext>([
      ["@test/fails", { marker: "fails" } as unknown as PluginContext],
      ["@test/passes", { marker: "passes" } as unknown as PluginContext],
    ]);
    const rebuilding = (
      name: string,
      rebuild: PluginArchiveDeclaration["rebuild"]
    ) => ({
      name,
      version: "1.0.0",
      nextly: "*",
      contributes: { archive: { rebuild } },
    });
    const archives = collectPluginArchives({
      plugins: [
        rebuilding("@test/fails", (ctx, event) => {
          calls.push({ plugin: "@test/fails", ctx, event });
          // Not an Error, and not even turnable into text.
          throw Object.create(null);
        }),
        rebuilding("@test/passes", (ctx, event) => {
          calls.push({ plugin: "@test/passes", ctx, event });
        }),
      ],
      schema: { tables: [], entityColumns: new Map() },
    });

    const outcome = await rebuildPluginData({
      archives,
      imported,
      contextOf: name => contexts.get(name),
    });

    expect(calls).toEqual([
      {
        plugin: "@test/fails",
        ctx: contexts.get("@test/fails"),
        event: imported,
      },
      {
        plugin: "@test/passes",
        ctx: contexts.get("@test/passes"),
        event: imported,
      },
    ]);
    expect(outcome).toEqual({
      rebuilt: ["@test/passes"],
      failed: [
        {
          plugin: "@test/fails",
          reason: "the rebuild failed with a value that is not an error",
        },
      ],
    });
  });

  it("records a rebuild's error by its message", async () => {
    const { archives } = hooked(() => ({ rows: [], cursor: null }), {
      rebuild: () => {
        throw new Error("index unavailable");
      },
    });

    expect(await rebuildPluginData({ archives, imported, contextOf })).toEqual({
      rebuilt: [],
      failed: [{ plugin: PLUGIN, reason: "index unavailable" }],
    });
  });

  it("reports a plugin that is not running rather than skipping it in silence", async () => {
    const { archives } = hooked(() => ({ rows: [], cursor: null }), {
      rebuild: () => {},
    });

    expect(
      await rebuildPluginData({
        archives,
        imported,
        contextOf: () => undefined,
      })
    ).toEqual({
      rebuilt: [],
      failed: [{ plugin: PLUGIN, reason: "the plugin is not running" }],
    });
  });
});

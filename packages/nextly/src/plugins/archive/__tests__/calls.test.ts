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
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../database/dialect-tables";
import type { ReferenceMap } from "../../../domains/data/references/reference-map";
import { createOutgoingFilter } from "../../../domains/data/secrets/outgoing-filter";
import type { ExtensionTable } from "../../../domains/schema/extension/types";
import type { PluginContext } from "../../plugin-context";
import {
  exportPluginRows,
  importPluginRows,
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
  page: PluginArchivePage = { cursor: null, limit: 10 },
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

    expect(seen).toEqual([{ ctx: CONTEXT, page }]);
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
  });
});

describe("rebuildPluginData", () => {
  const imported: PluginDataImported = { runId: "run-1", kind: "restore" };

  it("calls each plugin's rebuild once with its context and the run, and goes on past a failure", async () => {
    const calls: unknown[] = [];
    const failing = hooked(() => ({ rows: [], cursor: null }), {
      rebuild: () => {
        throw new Error("index unavailable");
      },
    }).archives;
    const passing = hooked(() => ({ rows: [], cursor: null }), {
      rebuild: (ctx, event) => {
        calls.push({ ctx, event });
      },
    }).archives;
    const both: PluginArchives = {
      ...passing,
      plugins: [
        { ...failing.plugins[0], plugin: PLUGIN },
        { ...passing.plugins[0], plugin: PLUGIN },
      ],
    };

    const outcome = await rebuildPluginData({
      archives: both,
      imported,
      contextOf,
    });

    expect(calls).toEqual([{ ctx: CONTEXT, event: imported }]);
    expect(outcome).toEqual({
      rebuilt: [PLUGIN],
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

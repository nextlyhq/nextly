/**
 * A fixture plugin's own data out of one site through its archive hook, and
 * into another, on every dialect; and a plugin with a table and no hook,
 * listed as not included.
 *
 * The source site holds an entry of the plugin's collection, counters with
 * number ids, and notes naming the entry, a media address and a counter,
 * each with a secret token and an unlabelled column. Its tables are exported
 * a page of two rows at a time through the outgoing filter, as an export to
 * another site is. The target site already has a counter of the same slug
 * under another id, and an import that gave the entry a new id and the file
 * a new address. Importing the pages there must:
 *
 * - match the counter by its natural key and give the others theirs, so the
 *   notes name the counters by the ids they have on the target;
 * - rewrite each note's entry and address by the import's ids;
 * - write no token and no unlabelled value, since neither left the source;
 * - leave the same rows when a batch is written twice;
 *
 * and the rebuild must make the derived table again from the notes.
 */
import { randomUUID } from "node:crypto";

import { asc } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";

import { getInitializedPluginContext } from "../../../di/register";
import {
  listContentReferences,
  rewriteContentReferences,
} from "../../../domains/data/references/content-references";
import type { ReferenceMap } from "../../../domains/data/references/reference-map";
import { createOutgoingFilter } from "../../../domains/data/secrets/outgoing-filter";
import { findSeededSecrets } from "../../../domains/data/secrets/scan";
import { getActiveExtensionSchema } from "../../../domains/schema/extension/active-schema";
import type { FieldConfig } from "../../../collections/fields/types";
import {
  archivePlugin,
  ARCHIVE_PLUGIN,
  counters,
  keptElsewhere,
  NO_HOOK_PLUGIN,
  noHookPlugin,
  notes,
  noteUsage,
} from "../../__tests__/fixtures/archive-plugin";
import { describeEachDialect } from "../../__tests__/helpers/dialect-matrix";
import type { PluginContext, PluginDefinition } from "../../plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../test-nextly";
import {
  exportPluginRows,
  importPluginRows,
  rebuildPluginData,
  type ExportedPluginRows,
} from "../calls";
import { collectPluginArchives, type PluginArchives } from "../collect";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const PLUGINS = [archivePlugin, noHookPlugin];
const OLD_ADDRESS = "https://cdn.example/old.png";
const NEW_ADDRESS = "https://cdn.example/new.png";

async function boot(
  dialect: TestDialect,
  plugins: PluginDefinition[] = PLUGINS
): Promise<{
  app: TestNextly;
  ctx: PluginContext;
  archives: PluginArchives;
}> {
  const app = await createTestNextly({ dialect, plugins });
  current = app;
  const ctx = getInitializedPluginContext(ARCHIVE_PLUGIN);
  const schema = getActiveExtensionSchema(dialect);
  if (!ctx || !schema) throw new Error("the fixture plugin did not start");
  return {
    app,
    ctx,
    archives: collectPluginArchives({ plugins, schema }),
  };
}

async function addItem(app: TestNextly, title: string): Promise<string> {
  const created = await app.nextly.create({
    collection: "archive-items",
    data: { title },
  });
  return (created.item as { id: string }).id;
}

/** Every page of every archived table, read `limit` rows at a time. */
async function exportAll(
  archives: PluginArchives,
  filter: ReturnType<typeof createOutgoingFilter>,
  limit: number
): Promise<Array<ExportedPluginRows & { name: string }>> {
  const pages: Array<ExportedPluginRows & { name: string }> = [];
  for (const archive of archives.plugins) {
    for (const table of archive.tables) {
      let cursor: ExportedPluginRows["cursor"] = null;
      do {
        const page = await exportPluginRows({
          archive,
          table,
          page: { cursor, limit },
          contextOf: getInitializedPluginContext,
          filter,
        });
        pages.push({ ...page, name: table.name });
        cursor = page.cursor;
      } while (cursor !== null && pages.length < 50);
    }
  }
  return pages;
}

/** Hand each exported page to its table's import, in order, keeping the ids it reports. */
async function importAll(
  archives: PluginArchives,
  pages: ReadonlyArray<ExportedPluginRows & { name: string }>,
  references: ReferenceMap
): Promise<Map<string, Map<string, string | number>>> {
  const rows = new Map<string, Map<string, string | number>>();
  const [archive] = archives.plugins;
  for (const page of pages) {
    const table = archive.tables.find(each => each.name === page.name);
    if (!table) throw new Error(`no table ${page.name}`);
    const done = await importPluginRows({
      archive,
      table,
      rows: page.rows,
      ids: { references, rows },
      sameSite: false,
      contextOf: getInitializedPluginContext,
    });
    const own = rows.get(table.name) ?? new Map<string, string | number>();
    for (const [from, to] of done.ids) own.set(String(from), to);
    rows.set(table.name, own);
  }
  return rows;
}

/** The target's counters by id and notes by title, as the import left them. */
async function targetState(ctx: PluginContext) {
  const counterRows = await ctx.db
    .select(counters)
    .orderBy(asc(ctx.db.table(counters).id))
    .all();
  const noteRows = await ctx.db
    .select(notes)
    .orderBy(asc(ctx.db.table(notes).title))
    .all();
  return {
    counters: counterRows.map(row => ({
      id: row.id,
      slug: row.slug,
      value: row.value,
    })),
    notes: noteRows.map(row => ({
      id: row.id,
      title: row.title,
      itemId: row.itemId,
      imageUrl: row.imageUrl,
      apiToken: row.apiToken,
      counterId: row.counterId,
      scratch: row.scratch,
    })),
  };
}

describeEachDialect("a plugin's archive hook", dialect => {
  it("lists a plugin with a table and no hook as not included, and archives the others", async () => {
    const { archives, app } = await boot(dialect);

    expect(archives.notIncluded).toEqual([
      {
        plugin: NO_HOOK_PLUGIN,
        tables: [`nohook__${keptElsewhere.name}`],
        reason: "no-archive-hook",
      },
    ]);
    // The hooked plugin's tables are archived or derived, all of them.
    expect(archives.plugins.map(each => each.plugin)).toEqual([ARCHIVE_PLUGIN]);
    expect(archives.plugins[0].tables.map(each => each.table)).toEqual([
      "arch__counters",
      "arch__notes",
    ]);
    expect([...archives.derivedTables]).toEqual(["arch__note_usage"]);
    // Its collections go in like any other, but for the one it derives.
    expect([...archives.derivedCollections]).toEqual(["archive-cache"]);
    // The column it adds to users carries its label to the outgoing filter.
    expect(archives.labels.contributedColumns.users).toEqual([
      { name: "loyalty_points", label: "personal" },
    ]);

    // And an archive is still made with the no-hook plugin installed.
    await addItem(app, "One");
    const pages = await exportAll(
      archives,
      createOutgoingFilter({
        dialect,
        profile: { kind: "export", includePersonal: false },
        otherTables: archives.labels.otherTables,
      }),
      2
    );
    expect(pages.map(page => page.table)).toEqual([
      "arch__counters",
      "arch__notes",
    ]);
  });

  it("takes its tables out a page at a time, leaves secrets home, and brings them into another site by its ID map", async () => {
    // --- The source site.
    const source = await boot(dialect);
    const itemId = await addItem(source.app, "Linked item");
    await source.ctx.db.insert(counters, [
      { slug: "visits", value: 10 },
      { slug: "downloads", value: 5 },
    ]);
    const byslug = new Map(
      (await source.ctx.db.select(counters).all()).map(row => [
        row.slug,
        row.id,
      ])
    );
    const tokens = [1, 2, 3].map(n => `note-token-${n}-${randomUUID()}`);
    const sourceNotes = [
      {
        id: randomUUID(),
        title: "Alpha",
        itemId,
        imageUrl: OLD_ADDRESS,
        apiToken: tokens[0],
        counterId: byslug.get("visits") ?? null,
        scratch: "kept-home-scratch-value-1",
      },
      {
        id: randomUUID(),
        title: "Beta beta",
        itemId: null,
        imageUrl: null,
        apiToken: tokens[1],
        counterId: byslug.get("downloads") ?? null,
        scratch: null,
      },
      {
        id: randomUUID(),
        title: "Gamma",
        itemId,
        imageUrl: "/elsewhere.png",
        apiToken: tokens[2],
        counterId: null,
        scratch: null,
      },
    ];
    await source.ctx.db.insert(notes, sourceNotes);

    const exportFilter = createOutgoingFilter({
      dialect,
      profile: { kind: "export", includePersonal: false },
      otherTables: source.archives.labels.otherTables,
    });
    const pages = await exportAll(source.archives, exportFilter, 2);
    // Paged: two counters fill one page and an empty one ends it; three
    // notes take two pages.
    expect(pages.map(page => [page.name, page.rows.length])).toEqual([
      ["counters", 2],
      ["counters", 0],
      ["notes", 2],
      ["notes", 1],
    ]);
    // No token left, in any encoding; the unlabelled column stayed home and
    // the filter says so.
    const seeds = tokens.map((value, n) => ({ label: `token ${n}`, value }));
    const parts = pages.map((page, n) => ({
      where: `${page.table}#${n}`,
      content: JSON.stringify(page.rows),
    }));
    expect(findSeededSecrets(parts, seeds)).toEqual([]);
    expect(JSON.stringify(pages)).not.toContain("kept-home-scratch-value");
    expect(exportFilter.warnings()).toEqual([
      { table: "arch__notes", column: "scratch" },
    ]);
    // The control: the same pages as a backup carries them hold every token,
    // so the scan above could see them.
    const backupPages = await exportAll(
      source.archives,
      createOutgoingFilter({
        dialect,
        profile: { kind: "backup" },
        otherTables: source.archives.labels.otherTables,
      }),
      2
    );
    const backupParts = backupPages.map((page, n) => ({
      where: `${page.table}#${n}`,
      content: JSON.stringify(page.rows),
    }));
    expect(
      new Set(findSeededSecrets(backupParts, seeds).map(seen => seen.label))
    ).toEqual(new Set(seeds.map(seed => seed.label)));
    await source.app.destroy();
    current = undefined;

    // --- The target site: a counter of the same slug under another id, and
    // an import that gave the entry a new id and the file a new address.
    const target = await boot(dialect);
    await target.ctx.db.insert(counters, [
      { slug: "unrelated", value: 1 },
      { slug: "visits", value: 1 },
    ]);
    const newItemId = await addItem(target.app, "Linked item");
    const references: ReferenceMap = {
      ids: new Map([["archive-items", new Map([[itemId, newItemId]])]]),
      addresses: new Map([[OLD_ADDRESS, NEW_ADDRESS]]),
    };

    await importAll(target.archives, pages, references);
    const first = await targetState(target.ctx);
    expect(first.counters.map(row => [row.slug, row.value])).toEqual([
      ["unrelated", 1],
      ["visits", 10],
      ["downloads", 5],
    ]);
    const idOf = new Map(first.counters.map(row => [row.slug, row.id]));
    // Not the source's ids: the target counts its own.
    expect(idOf.get("visits")).not.toBe(byslug.get("visits"));
    expect(first.notes).toEqual([
      {
        id: sourceNotes[0].id,
        title: "Alpha",
        itemId: newItemId,
        imageUrl: NEW_ADDRESS,
        apiToken: null,
        counterId: idOf.get("visits"),
        scratch: null,
      },
      {
        id: sourceNotes[1].id,
        title: "Beta beta",
        itemId: null,
        imageUrl: null,
        apiToken: null,
        counterId: idOf.get("downloads"),
        scratch: null,
      },
      {
        id: sourceNotes[2].id,
        title: "Gamma",
        itemId: newItemId,
        imageUrl: "/elsewhere.png",
        apiToken: null,
        counterId: null,
        scratch: null,
      },
    ]);
    // Written again, as a run that stopped part-way writes its batch again:
    // the same rows, unchanged.
    await importAll(target.archives, pages, references);
    expect(await targetState(target.ctx)).toEqual(first);

    // --- The rebuild makes the derived table again from what was imported.
    expect(await target.ctx.db.select(noteUsage).all()).toEqual([]);
    const outcome = await rebuildPluginData({
      archives: target.archives,
      imported: { runId: "run-under-test", kind: "import" },
      contextOf: getInitializedPluginContext,
    });
    expect(outcome).toEqual({ rebuilt: [ARCHIVE_PLUGIN], failed: [] });
    const usage = await target.ctx.db.select(noteUsage).all();
    expect(usage.map(row => [row.noteId, row.titleLength]).sort()).toEqual(
      sourceNotes.map(note => [note.id, note.title.length]).sort()
    );
  });

  it("finds and rewrites the references its field type declares, through the walker, under an app's rename", async () => {
    // The app renames the plugin's collection; the plugin's visit still
    // names it by the slug it declares.
    const renamed = archivePlugin.rename?.({
      "archive-items": "renamed-items",
    });
    if (!renamed) throw new Error("the fixture plugin cannot be renamed");
    const { archives } = await boot(dialect, [renamed, noHookPlugin]);
    // A plugin's field type is outside core's field-type union, so a field
    // of it is written here as untyped config, as a stored schema reads.
    const fields = [
      { name: "links", type: "item-links" },
    ] as unknown as FieldConfig[];
    const values = { links: [{ id: "item-a", label: "A" }, { id: "item-b" }] };
    const context = { pluginShapes: archives.referenceShapes };

    expect(listContentReferences(fields, values, context)).toEqual([
      {
        kind: "link",
        fieldPath: "links",
        collection: "renamed-items",
        id: "item-a",
      },
      {
        kind: "link",
        fieldPath: "links",
        collection: "renamed-items",
        id: "item-b",
      },
    ]);
    expect(
      rewriteContentReferences(
        fields,
        values,
        { ids: new Map([["renamed-items", new Map([["item-a", "item-z"]])]]) },
        context
      )
    ).toEqual({ links: [{ id: "item-z", label: "A" }, { id: "item-b" }] });
  });
});

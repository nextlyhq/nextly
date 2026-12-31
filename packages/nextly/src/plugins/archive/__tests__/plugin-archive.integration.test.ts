/**
 * A fixture plugin's archive hook collected on a booted site, on every
 * dialect: a plugin with a table and no hook listed as not included while
 * the archive is still made, and the references a plugin field type
 * declares found and rewritten by the walker under an app's rename, the
 * lookups its shape reads from the plugin's own data read once per run.
 *
 * The round trip through export, import and rebuild runs through
 * `archiveTestKit`, as a plugin package's own test would, in
 * `archive-test-kit.integration.test.ts`.
 */
import { afterEach, expect, it } from "vitest";

import { getInitializedPluginContext } from "../../../di/register";
import {
  listContentReferences,
  rewriteContentReferences,
} from "../../../domains/data/references/content-references";
import { createOutgoingFilter } from "../../../domains/data/secrets/outgoing-filter";
import { getActiveExtensionSchema } from "../../../domains/schema/extension/active-schema";
import type { FieldConfig } from "../../../collections/fields/types";
import {
  archivePlugin,
  ARCHIVE_PLUGIN,
  itemLinksPrepared,
  keptElsewhere,
  NO_HOOK_PLUGIN,
  noHookPlugin,
  options,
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
  prepareReferenceShapes,
  type ExportedPluginRows,
} from "../calls";
import { collectPluginArchives, type PluginArchives } from "../collect";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const PLUGINS = [archivePlugin, noHookPlugin];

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
      "arch__options",
      "arch__undo_fragments",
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
      "arch__options",
      "arch__undo_fragments",
    ]);
  });

  it("finds and rewrites the references its field type declares, through the walker, under an app's rename, its lookups read once", async () => {
    // The app renames the plugin's collection; the plugin's visit still
    // names it by the slug it declares.
    const renamed = archivePlugin.rename?.({
      "archive-items": "renamed-items",
    });
    if (!renamed) throw new Error("the fixture plugin cannot be renamed");
    const { archives, ctx } = await boot(dialect, [renamed, noHookPlugin]);
    // Only the plugin's own data says the `featured` kind holds an item.
    await ctx.db.insert(options, [
      { key: "link-kind:featured", value: "item" },
    ]);
    const before = itemLinksPrepared.count;
    const prepared = await prepareReferenceShapes({
      archives,
      contextOf: getInitializedPluginContext,
    });
    // A plugin's field type is outside core's field-type union, so a field
    // of it is written here as untyped config, as a stored schema reads.
    const fields = [
      { name: "links", type: "item-links" },
    ] as unknown as FieldConfig[];
    const values = {
      links: [
        { id: "item-a", label: "A" },
        { id: "item-b" },
        { kind: "featured", value: "item-c" },
        { kind: "plain", value: "item-d" },
      ],
    };
    const context = { pluginShapes: prepared.fieldTypes };

    expect(listContentReferences(fields, values, context)).toEqual(
      ["item-a", "item-b", "item-c"].map(id => ({
        kind: "link",
        fieldPath: "links",
        collection: "renamed-items",
        id,
      }))
    );
    expect(
      rewriteContentReferences(
        fields,
        values,
        {
          ids: new Map([
            [
              "renamed-items",
              new Map([
                ["item-a", "item-z"],
                ["item-c", "item-y"],
                ["item-d", "item-x"],
              ]),
            ],
          ]),
        },
        context
      )
    ).toEqual({
      links: [
        { id: "item-z", label: "A" },
        { id: "item-b" },
        { kind: "featured", value: "item-y" },
        { kind: "plain", value: "item-d" },
      ],
    });
    // Two walks of four links each, and the lookups read once.
    expect(itemLinksPrepared.count - before).toBe(1);
  });
});

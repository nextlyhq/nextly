/**
 * A site whose visitors may not read its pages, on every configured dialect.
 * Its components store refuses the starter footer's Pages column, a list of
 * the pages sorted by a field visitors cannot see. The seed still gives the
 * site its starter header and footer and its default Layout, the footer
 * without that column and the rest of it as designed, and a start of the
 * site unchanged since writes nothing.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { deleteUnplacedComponent } from "../component-delete/system-delete";
import { fenceStore } from "../host-rewrite/fence";
import { layoutRemovalStore } from "../layout-removal/store";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { startupSettled } from "../__tests__/entry-page-claims-harness";
import { settleDefaultLayout } from "../__tests__/settle-default-layout";
import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "../__tests__/site-database-harness";
import {
  isWrite,
  recordStatements,
  writtenTable,
} from "../__tests__/statement-recorder";

import { ensureDefaultLayout, type EnsureDefaultDeps } from "./ensure-default";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { starterDocument } from "./starter-documents";
import { starterRecordStore } from "./starter-record";
import { readLayoutSettings } from "./store";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

/** The tables a write of the seed lands in, its own and core's beside it. */
const SEED_WRITES =
  /^(dc_nx_pb_|page_builder__|nextly_content_events$|nextly_media_usage$|nextly_cache_tag_expiries$)/;

type Row = Record<string, unknown>;

/** What a probe plugin reaches: the page builder's own tables. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof layoutRemovalStore>[1];
}

function probePlugin(probe: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/hidden-pages-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      probe.db = ctx.db;
      probe.dialect = ctx.dialect;
    },
  });
}

/** Every node of a document, depth first. */
function nodesOf(document: unknown): Row[] {
  const found: Row[] = [];
  const walk = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes as Row[]) {
      found.push(node);
      for (const slot of Object.values((node.slots ?? {}) as Row)) walk(slot);
    }
  };
  walk((document as { nodes?: unknown }).nodes);
  return found;
}

describe.each(getConfiguredTestDialects())(
  "the starter of a site whose visitors may not read its pages (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;
    let uninstall: (() => void) | undefined;
    const probe: Probe = {};

    afterEach(async () => {
      uninstall?.();
      uninstall = undefined;
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
      vi.unstubAllEnvs();
    });

    /** What the installed plugin seeds with, over the probe's tables. */
    function deps(t: TestNextly): EnsureDefaultDeps {
      const db = probe.db;
      const on = probe.dialect;
      if (db === undefined || on === undefined) {
        throw new Error("the probe did not boot");
      }
      return {
        nextly: t.nextly,
        slugs: SLUGS,
        pagesSlug: PAGES_SLUG,
        removals: layoutRemovalStore(db, on),
        warn: () => {},
        starter: {
          components: COMPONENTS_SLUG,
          record: starterRecordStore(db, on),
          removeComponent: (nextly, id) =>
            deleteUnplacedComponent(
              { nextly, runs: fenceStore(db, on), components: COMPONENTS_SLUG },
              id
            ),
        },
      };
    }

    /**
     * Start the site on `on`, as a deploy does, with no grant to the Public
     * role: its visitors may not read the pages.
     */
    async function start(on: SiteDatabase): Promise<TestNextly> {
      await current?.destroy();
      current = await createTestNextly({
        adapter: await adapterOn(on),
        plugins: [pageBuilder(), probePlugin(probe)],
      });
      return current;
    }

    async function components(t: TestNextly): Promise<Row[]> {
      const found = await t.nextly.find({
        collection: COMPONENTS_SLUG,
        status: "all",
        limit: 100,
        depth: 0,
        overrideAccess: true,
      });
      return found.items as Row[];
    }

    it("gets its starter and default Layout, the footer without its Pages column, and an unchanged start writes nothing", async () => {
      const on = await siteDatabase(dialect, "pb_starter_hidden");
      database = on;
      const t = await start(on);
      await t.nextly.create({
        collection: PAGES_SLUG,
        data: {
          title: "About",
          slug: "about",
          content: { formatVersion: 1, kind: "page", nodes: [] },
          status: "published",
        },
        overrideAccess: true,
      });
      // The boot's own run waited out, then the default the site starts from.
      expect(
        await settleDefaultLayout(() => ensureDefaultLayout(deps(t)))
      ).toMatch(/^(seeded|kept)$/);

      const made = await components(t);
      const footer = made.find(row => row.title === "Starter footer");
      expect(
        made
          .map(row => row.title)
          .sort((a, b) => String(a).localeCompare(String(b)))
      ).toEqual(["Starter footer", "Starter header"]);
      // The footer as designed but for its Pages column: no list of pages,
      // and nothing else of it changed.
      expect(footer?.content).toEqual(
        starterDocument("footer", PAGES_SLUG, [], { withPagesColumn: false })
      );
      expect(
        nodesOf(footer?.content).some(
          node => node.type === "core/collection-loop"
        )
      ).toBe(false);
      expect(JSON.stringify(footer?.content)).not.toContain('"Pages"');
      // And the site's default Layout is the seed.
      const settings = await readLayoutSettings(t.nextly, SLUGS);
      expect(settings.seededLayout).not.toBeNull();
      expect(settings.defaultLayout).toBe(settings.seededLayout);

      // The start after it, which catches the address store up with the
      // page made above, as any start after a change does.
      await startupSettled(await start(on));

      // The start after that, recorded: nothing changed, so nothing is
      // written, the seed's own run included.
      const adapter = await adapterOn(on);
      const recorder = await recordStatements(adapter, dialect);
      uninstall = recorder.uninstall;
      await current?.destroy();
      current = await createTestNextly({
        adapter,
        plugins: [pageBuilder(), probePlugin(probe)],
      });
      expect(await ensureDefaultLayout(deps(current))).toBe("kept");
      recorder.uninstall();
      uninstall = undefined;
      const writes = recorder.calls
        .filter(
          call =>
            isWrite(call.text) &&
            SEED_WRITES.test(writtenTable(call.text) ?? "")
        )
        .map(call => call.text);
      expect(writes).toEqual([]);
      expect(
        (await components(current)).map(row => String(row.id)).sort()
      ).toEqual(made.map(row => String(row.id)).sort());
    }, 300_000);
  }
);

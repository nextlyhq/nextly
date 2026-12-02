/**
 * A fresh site's starter header and footer, against a real instance on every
 * configured dialect.
 *
 * What separates a correct release from a plausible broken one:
 * - a fresh site's default is "Main", holding a published "Starter header"
 *   and "Starter footer", each marked for its area, and the record of both;
 * - a page drawn through the real published route shows the site's name (or
 *   "Your site name"), "Contact us", its pages oldest first in the footer
 *   (four) and "© <year> <name>";
 * - the header's page links are one Menu holding the published pages the
 *   site had when the seed ran (five at most, oldest first), drawn as links
 *   with a "☰" button for phones; with no pages yet, the Menu holds no links
 *   and draws nothing on the page;
 * - a starter header stored before the Menu, untouched or edited, stays as
 *   stored, byte for byte, through every later run, and draws as before;
 * - the starter is made once: a repair that re-seeds a lost default makes an
 *   empty set and no component, and a site drawing its own header and footer
 *   gets an empty Main and no starter;
 * - a seed failing at any write leaves no set, component or record behind,
 *   and the next run makes exactly one starter;
 * - two runs racing to make the starter end with one: the record's insert
 *   decides, and the loser removes what it made.
 *
 * @module default-layout/starter-seed.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";
import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { Suspense, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { defineCollection, text } from "nextly/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { deleteUnplacedComponent } from "../component-delete/system-delete";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { fenceStore } from "../host-rewrite/fence";
import { readLayoutChoices } from "../layout-choices-route";
import { layoutRemovalStore } from "../layout-removal/store";
import { DEFAULT_COMPONENT_STORE } from "../library-route";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";
import { siteOptions } from "../schema/tables";
import { settleDefaultLayout } from "../__tests__/settle-default-layout";
import { headerBeforeTheMenu } from "../__tests__/starter-header-before-menu";

import { ensureDefaultLayout, type EnsureDefaultDeps } from "./ensure-default";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import {
  STARTER_OPTION,
  starterFingerprint,
  starterRecordStore,
  type StarterRecord,
  type StarterRecordStore,
} from "./starter-record";
import type { StarterParts } from "./starter-seed";
import {
  readLayoutSettings,
  writeLayoutSettings,
  type DefaultLayoutDirectApi,
} from "./store";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

type Row = Record<string, unknown>;

/** What a probe plugin reaches: the page builder's own tables. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof layoutRemovalStore>[1];
}

function probePlugin(probe: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/starter-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      probe.db = ctx.db;
      probe.dialect = ctx.dialect;
    },
  });
}

/** A host's screen sizes: Desktop, then a tablet's and a phone's. */
const SCREEN_SIZES = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};

/** A host-owned component store, named by `componentReadiness`. */
const HOST_STORE = "site_components";

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h1" },
});

describe.each(getConfiguredTestDialects())(
  "a fresh site's starter header and footer (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    const probe: Probe = {};

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    function db(): PluginDatabase {
      if (probe.db === undefined) throw new Error("the probe did not boot");
      return probe.db;
    }

    function dialectOf(): Parameters<typeof layoutRemovalStore>[1] {
      if (probe.dialect === undefined) throw new Error("no dialect");
      return probe.dialect;
    }

    /** The parts the installed plugin seeds with, over the probe's tables. */
    function starterParts(
      record: StarterRecordStore = starterRecordStore(db(), dialectOf())
    ): StarterParts {
      return {
        components: COMPONENTS_SLUG,
        record,
        removeComponent: (nextly, id) =>
          deleteUnplacedComponent(
            {
              nextly,
              runs: fenceStore(db(), dialectOf()),
              components: COMPONENTS_SLUG,
            },
            id
          ),
      };
    }

    function deps(
      t: TestNextly,
      overrides: Partial<EnsureDefaultDeps> = {}
    ): EnsureDefaultDeps {
      return {
        nextly: t.nextly,
        slugs: SLUGS,
        pagesSlug: PAGES_SLUG,
        removals: layoutRemovalStore(db(), dialectOf()),
        warn: () => {},
        starter: starterParts(),
        ...overrides,
      };
    }

    /**
     * A fresh site, its boot's own seed settled: drawing its header and
     * footer with the page builder, in code, or with its components in a
     * collection of its own.
     */
    async function boot(
      mode: "page-builder" | "code" | "host-store" = "page-builder"
    ): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        plugins: [
          pageBuilder(
            mode === "code"
              ? { siteHeaderFooter: "code" }
              : mode === "host-store"
                ? {
                    componentReadiness: {
                      collection: HOST_STORE,
                      field: "blocks",
                    },
                  }
                : {}
          ),
          probePlugin(probe),
        ],
        ...(mode === "host-store"
          ? {
              collections: [
                // A host's own store, as a site keeps its components: its own
                // fields, none of the plugin's (no slug, no area, no status).
                defineCollection({
                  slug: HOST_STORE,
                  fields: [
                    text({ name: "title" }),
                    {
                      name: "blocks",
                      type: BLOCKS_TYPE,
                      blocks: { kinds: ["component"] },
                    } as never,
                  ],
                }),
              ],
            }
          : {}),
      });
      // The boot's own run, which `onReady` starts without awaiting, waited
      // out (`settleDefaultLayout`), and the default then settled with what
      // the installed plugin seeds with: a starter only where the plugin
      // draws the header and footer from its own store (which
      // `install.test.ts` pins).
      const t = current;
      await settleDefaultLayout(() =>
        ensureDefaultLayout(
          deps(t, mode === "page-builder" ? {} : { starter: undefined })
        )
      );
      return current;
    }

    async function all(t: TestNextly, collection: string): Promise<Row[]> {
      const found = await t.nextly.find({
        collection,
        status: "all",
        limit: 100,
        depth: 0,
        overrideAccess: true,
      });
      return found.items as Row[];
    }

    async function recordRow(): Promise<string | null> {
      const row = await db()
        .select(siteOptions)
        .where(eq(db().table(siteOptions).name, STARTER_OPTION))
        .first();
      const value = (row as { value?: unknown } | null)?.value;
      return typeof value === "string" ? value : null;
    }

    /**
     * Put a code-mode site back to "never seeded": no seed or default
     * recorded, no starter, no components. The empty Main its boot made
     * stays, holding the name, so the next seed is "Main 2".
     */
    async function asNeverSeeded(
      t: TestNextly,
      { components }: { components: "none" | "kept" } = { components: "none" }
    ): Promise<void> {
      await writeLayoutSettings(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        { seededLayout: null, defaultLayout: null }
      );
      if (components === "kept") return;
      expect(await all(t, COMPONENTS_SLUG)).toEqual([]);
      expect(await recordRow()).toBeNull();
    }

    /** Unpublish a set past every hook, as an import or a script might. */
    async function unpublishPastHooks(
      t: TestNextly,
      id: string
    ): Promise<void> {
      const entries = (
        t.getService("collectionsHandler") as unknown as {
          getEntryService(): {
            updateEntries(
              params: { collectionName: string; overrideAccess?: boolean },
              entries: { id: string; data: Record<string, unknown> }[],
              options?: { skipHooks?: boolean }
            ): Promise<{ successful: number; failed: number }>;
          };
        }
      ).getEntryService();
      const result = await entries.updateEntries(
        { collectionName: LAYOUTS_SLUG, overrideAccess: true },
        [{ id, data: { status: "draft", _overwrite: true } }],
        { skipHooks: true }
      );
      expect(result.successful, JSON.stringify(result)).toBe(1);
    }

    /** Remove a set past every hook, as an import or a script might. */
    async function removeSetPastHooks(
      t: TestNextly,
      id: string
    ): Promise<void> {
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(LAYOUTS_SLUG))!
        .tableName;
      await t.adapter.delete(table, {
        and: [{ column: "id", op: "=", value: id }],
      });
    }

    /** The default set, as stored. */
    async function defaultSet(t: TestNextly): Promise<Row> {
      const { defaultLayout } = await readLayoutSettings(t.nextly, SLUGS);
      const row = (await all(t, LAYOUTS_SLUG)).find(
        item => item.id === defaultLayout
      );
      if (row === undefined) throw new Error("no default set");
      return row;
    }

    /** The areas of a set, as `{ area: componentId }`. */
    function areasOf(set: Row): Record<string, string> {
      const areas = (set.areas ?? []) as { area: string; component: unknown }[];
      return Object.fromEntries(
        areas.map(({ area, component }) => [
          area,
          typeof component === "object" && component !== null
            ? String((component as { id: unknown }).id)
            : String(component),
        ])
      );
    }

    /**
     * A published page, a second after the last: some databases keep
     * creation times to the second, and "oldest first" needs them apart.
     */
    async function page(t: TestNextly, title: string): Promise<void> {
      await new Promise(resolve => setTimeout(resolve, 1100));
      await t.nextly.create({
        collection: PAGES_SLUG,
        data: {
          title,
          slug: title.toLowerCase(),
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [heading(`${title}-body`, `Body of ${title}`)],
          },
          status: "published",
        },
        overrideAccess: true,
      });
    }

    /** A draft page, a second after the last, as {@link page} makes one. */
    async function draftPage(t: TestNextly, title: string): Promise<void> {
      await new Promise(resolve => setTimeout(resolve, 1100));
      await t.nextly.create({
        collection: PAGES_SLUG,
        data: {
          title,
          slug: title.toLowerCase(),
          content: { formatVersion: 1, kind: "page", nodes: [] },
          status: "draft",
        },
        overrideAccess: true,
      });
    }

    /** The ids of the pages with these titles, in this order. */
    async function idsOfPages(
      t: TestNextly,
      titles: readonly string[]
    ): Promise<string[]> {
      const pages = await all(t, PAGES_SLUG);
      return titles.map(title => {
        const found = pages.find(item => item.title === title);
        if (found === undefined) throw new Error(`no page ${title}`);
        return String(found.id);
      });
    }

    /** The recorded starter header's row, as stored. */
    async function starterHeader(t: TestNextly): Promise<Row> {
      const record = await starterRecordStore(db(), dialectOf()).read();
      if (record === null || record === "made") throw new Error("no record");
      const found = (await all(t, COMPONENTS_SLUG)).find(
        c => String(c.id) === record.header.id
      );
      if (found === undefined) throw new Error("no starter header");
      return found;
    }

    /** Every node of a stored document, depth first. */
    function nodesIn(content: unknown): Row[] {
      const found: Row[] = [];
      const walk = (nodes: unknown): void => {
        if (!Array.isArray(nodes)) return;
        for (const node of nodes as Row[]) {
          found.push(node);
          for (const slot of Object.values((node.slots ?? {}) as Row)) {
            walk(slot);
          }
        }
      };
      walk((content as { nodes?: unknown } | null)?.nodes);
      return found;
    }

    function menuOf(component: Row): Row | undefined {
      return nodesIn(component.content).find(node => node.type === "core/menu");
    }

    function childIds(component: Row, id: string): unknown[] {
      const parent = nodesIn(component.content).find(node => node.id === id);
      return (
        ((parent?.slots as Row | undefined)?.children ?? []) as Row[]
      ).map(child => child.id);
    }

    /**
     * Make the site's starter header what the seed stored before the Menu:
     * the list of pages, recorded as the untouched starter; edited, with a
     * heading of the author's added and published. Answers its id.
     */
    async function storeAsBeforeTheMenu(
      t: TestNextly,
      edited: boolean
    ): Promise<string> {
      const store = starterRecordStore(db(), dialectOf());
      const record = await store.read();
      if (record === null || record === "made") throw new Error("no record");
      const old = headerBeforeTheMenu(PAGES_SLUG) as unknown as {
        nodes: Row[];
      };
      const updated = await t.nextly.update({
        collection: COMPONENTS_SLUG,
        id: record.header.id,
        data: { content: old, status: "published", _overwrite: true },
        overrideAccess: true,
      });
      const stored = (updated.item as { content?: unknown }).content;
      await store.release(record);
      expect(
        await store.claim({
          ...record,
          header: {
            id: record.header.id,
            fingerprint: starterFingerprint(stored),
          },
        })
      ).toBe(true);
      if (edited) {
        await t.nextly.update({
          collection: COMPONENTS_SLUG,
          id: record.header.id,
          data: {
            content: { ...old, nodes: [heading("mine", "Mine"), ...old.nodes] },
            status: "published",
            _overwrite: true,
          },
          overrideAccess: true,
        });
      }
      return record.header.id;
    }

    /** A component's row as the database holds it, every column. */
    async function rawComponentRow(t: TestNextly, id: string): Promise<Row> {
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(COMPONENTS_SLUG))!
        .tableName;
      const rows = await t.adapter.select<Row>(table, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      expect(rows).toHaveLength(1);
      return rows[0]!;
    }

    async function render(t: TestNextly, slug: string): Promise<string> {
      const route = createPublicBlocksPage({
        collections: [PAGES_SLUG],
        field: "content",
        nextly: t.nextly as never,
        blocks: createBlockResolver(coreBlocks),
        layouts: pageBuilderLayouts({ nextly: t.nextly }),
        // A host's screen sizes, as a site's route states them: what a
        // Menu's "☰" shows below.
        styleContext: { breakpoints: SCREEN_SIZES },
      });
      // Streamed, so the page's async blocks (the links, the lists) draw.
      let element = (await route.ContentPage({
        params: { slug: [slug] },
      })) as ReactElement<{ children: ReactElement }>;
      if (element.type === Suspense) {
        const body = element.props.children;
        const Body = body.type as (props: unknown) => Promise<ReactElement>;
        element = (await Body(body.props)) as typeof element;
      }
      const stream = await renderToReadableStream(element, {
        onError(error) {
          throw error;
        },
      });
      await stream.allReady;
      return await new Response(stream).text();
    }

    /** The text of the `<header>` or `<footer>` a page drew. */
    function partOf(html: string, tag: "header" | "footer"): string {
      // The region the layout draws, whose own element is a header or footer.
      const found = new RegExp(
        `<${tag} data-nextly-region="${tag}">[\\s\\S]*</${tag}></div></${tag}>`
      ).exec(html);
      if (found === null) throw new Error(`no <${tag}> in the page`);
      return found[0];
    }

    /** The words of some markup, in order, without its tags. */
    function words(html: string): string {
      return html
        .replace(/<style[^>]*>[\s\S]*?<\/style>/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
    }

    it("gives a fresh site Main as its default, holding a published Starter header and Starter footer", async () => {
      const t = await boot();
      const main = await defaultSet(t);
      expect(main).toMatchObject({
        title: "Main",
        slug: "main",
        status: "published",
      });
      const { seededLayout } = await readLayoutSettings(t.nextly, SLUGS);
      expect(seededLayout).toBe(main.id);

      const components = await all(t, COMPONENTS_SLUG);
      expect(
        components
          .map(c => [c.title, c.slug, c.area, c.status])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      ).toEqual([
        ["Starter footer", "starter-footer", "footer", "published"],
        ["Starter header", "starter-header", "header", "published"],
      ]);
      const byTitle = new Map(components.map(c => [c.title, String(c.id)]));
      expect(areasOf(main)).toEqual({
        header: byTitle.get("Starter header"),
        footer: byTitle.get("Starter footer"),
      });
      const record = await starterRecordStore(db(), dialectOf()).read();
      expect(record).toMatchObject({
        set: main.id,
        header: { id: byTitle.get("Starter header") },
        footer: { id: byTitle.get("Starter footer") },
      });
    });

    it(
      "draws the starter of a site with no pages yet around a page: the name, Contact us, the footer's pages and the year, and no menu",
      { timeout: 30_000 },
      async () => {
        const t = await boot();
        // The boot's seed found no page: its Menu holds no links, never
        // written, and asks the builder for samples.
        expect(menuOf(await starterHeader(t))?.props).toEqual({
          samplesWhenEmpty: true,
        });
        for (const title of ["Home", "About", "Work"]) await page(t, title);
        const year = String(new Date().getUTCFullYear());

        // No site name yet. The empty Menu draws nothing: no landmark, no
        // sample link.
        const unnamed = await render(t, "home");
        const header = partOf(unnamed, "header");
        expect(words(header)).toBe("Your site name Contact us");
        expect(header).not.toContain("<nav");
        expect(header).not.toContain("Sample");
        expect(header).toContain('href="/"');
        expect(header).toContain('href="/contact"');
        expect(words(partOf(unnamed, "footer"))).toBe(
          `Your site name Pages Home About Work © ${year} Your site name`
        );

        // A name, and more pages than the footer shows.
        const settings = t.getService("generalSettingsService") as {
          updateSettings(data: Record<string, unknown>): Promise<unknown>;
        };
        await settings.updateSettings({ applicationName: "Acme Studio" });
        for (const title of ["Team", "Blog", "Jobs"]) await page(t, title);
        const named = await render(t, "about");
        expect(words(partOf(named, "header"))).toBe("Acme Studio Contact us");
        expect(words(partOf(named, "footer"))).toBe(
          `Acme Studio Pages Home About Work Team © ${year} Acme Studio`
        );
      }
    );

    it(
      "seeds a new site's header with one Menu holding its published pages, oldest first, between the name and Contact us",
      { timeout: 30_000 },
      async () => {
        const t = await boot("code");
        await asNeverSeeded(t);
        // Oldest of all, but a draft: not a page a visitor reads.
        await draftPage(t, "Plan");
        for (const title of ["Home", "About", "Work"]) await page(t, title);
        expect(await ensureDefaultLayout(deps(t))).toBe("seeded");

        const header = await starterHeader(t);
        const menu = menuOf(header);
        const pageIds = await idsOfPages(t, ["Home", "About", "Work"]);
        expect(
          (menu?.props as { links: Row[] }).links.map(link => [
            link.entryCollection,
            link.entryId,
            link.label,
            link.href,
          ])
        ).toEqual(pageIds.map(id => [PAGES_SLUG, id, undefined, undefined]));
        // The Menu's own defaults: no fixed colour or size, no setting.
        expect(menu?.styles).toBeUndefined();
        expect(Object.keys(menu?.props as Row)).toEqual(["links"]);
        // Between the site's name and Contact us.
        expect(childIds(header, "starter-header-start")).toEqual([
          "starter-header-name",
          menu?.id,
        ]);
        expect(childIds(header, "starter-header-bar")[1]).toBe(
          "starter-header-contact"
        );

        const drawn = partOf(await render(t, "home"), "header");
        // The ☰ button's word and the panel's Close come first in the
        // markup; on a wide screen CSS shows the links in place instead.
        expect(words(drawn)).toBe(
          "Your site name Menu Close Home About Work Contact us"
        );
        // The pages as links, by their titles, in the site's main menu.
        expect(drawn).toContain('aria-label="Main menu"');
        for (const slug of ["home", "about", "work"]) {
          expect(drawn).toContain(`href="/${slug}"`);
        }
        // "☰" at the first screen size below Desktop, opening the links as
        // a panel, with no script.
        expect(drawn).toContain('data-nx-menu-phone="1024"');
        expect(drawn).toMatch(/<button[^>]*popovertarget="nx-menu-header-/i);
        expect(drawn).toContain("data-nx-menu-bars");
        expect(drawn).not.toContain("<script");
        // The page being read is marked.
        expect(drawn).toMatch(/aria-current="page"[^>]*>Home</);
      }
    );

    it(
      "leaves a starter header stored before the Menu as stored, untouched or edited, through every later run, and draws it as before",
      { timeout: 60_000 },
      async () => {
        for (const edited of [false, true]) {
          const t = await boot("code");
          await asNeverSeeded(t);
          for (const title of ["Home", "About", "Work"]) await page(t, title);
          expect(await ensureDefaultLayout(deps(t))).toBe("seeded");
          // As the seed stored it before the Menu: the list of pages, recorded
          // as the starter (and, edited, a heading of the author's added).
          const before = await storeAsBeforeTheMenu(t, edited);
          const row = await rawComponentRow(t, before);

          // Every later run: the boot's own, the sweep's, the repair's.
          for (let run = 0; run < 3; run += 1) {
            expect(await ensureDefaultLayout(deps(t))).toBe("kept");
          }

          expect(await rawComponentRow(t, before)).toEqual(row);
          expect(menuOf(await starterHeader(t))).toBeUndefined();
          const drawn = partOf(await render(t, "about"), "header");
          expect(words(drawn)).toBe(
            edited
              ? "Mine Your site name Home About Work Contact us"
              : "Your site name Home About Work Contact us"
          );
          expect(drawn).not.toContain("<nav");
          await current?.destroy();
          current = undefined;
        }
      }
    );

    it("keeps a starter Menu its author emptied as an empty list, written, and draws no menu on the published page", async () => {
      const t = await boot();
      const header = await starterHeader(t);
      // An author added a link, then removed it: the list is written, empty.
      const emptied = JSON.parse(
        JSON.stringify(header.content),
        (_key, value: unknown) =>
          typeof value === "object" &&
          value !== null &&
          (value as Row).type === "core/menu"
            ? {
                ...(value as Row),
                props: { samplesWhenEmpty: true, links: [] },
              }
            : value
      ) as unknown;
      await t.nextly.update({
        collection: COMPONENTS_SLUG,
        id: String(header.id),
        data: { content: emptied, status: "published", _overwrite: true },
        overrideAccess: true,
      });
      expect(menuOf(await starterHeader(t))?.props).toEqual({
        samplesWhenEmpty: true,
        links: [],
      });
      await page(t, "Home");
      const drawn = partOf(await render(t, "home"), "header");
      expect(words(drawn)).toBe("Your site name Contact us");
      expect(drawn).not.toContain("<nav");
    });

    /**
     * The Direct API reading past access: what the editor is told is the
     * question here, not who may read it, which the route's own tests pin.
     */
    function asTheSystem(t: TestNextly): never {
      return new Proxy(t.nextly, {
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver) as unknown;
          if (typeof value !== "function") return value;
          return (args: Record<string, unknown>) =>
            (value as (a: unknown) => unknown).call(target, {
              ...args,
              overrideAccess: true,
              user: undefined,
            });
        },
      }) as never;
    }

    it("tells the editor the regions show the untouched starter, until a change to one is published", async () => {
      const t = await boot();
      const record = await starterRecordStore(db(), dialectOf()).read();
      if (record === null || record === "made") throw new Error("no record");
      const choices = () =>
        readLayoutChoices(
          {
            caller: { can: async () => true, identity: async () => ({}) },
            self: { collections: {}, singles: {} },
          } as never,
          asTheSystem(t),
          {
            selected: null,
            store: DEFAULT_COMPONENT_STORE,
            limits: DEFAULT_LIMITS,
            starter: () => starterRecordStore(db(), dialectOf()).read(),
          }
        );
      const before = (await choices()).meta.regionComponents;
      expect(before[record.header.id]?.untouchedStarter).toBe("header");
      expect(before[record.footer.id]?.untouchedStarter).toBe("footer");

      const header = (await all(t, COMPONENTS_SLUG)).find(
        c => c.id === record.header.id
      );
      const content = header?.content as { nodes: Row[] };
      await t.nextly.update({
        collection: COMPONENTS_SLUG,
        id: record.header.id,
        data: {
          content: { ...content, nodes: [heading("mine", "My header")] },
          status: "published",
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const after = (await choices()).meta.regionComponents;
      expect(after[record.header.id]?.untouchedStarter).toBeUndefined();
      expect(after[record.footer.id]?.untouchedStarter).toBe("footer");
    });

    it("re-seeds a lost default as an empty set, and never makes a second starter", async () => {
      const t = await boot();
      const main = await defaultSet(t);
      // Deleted by a path that runs no hooks, as an import or a script might.
      await removeSetPastHooks(t, String(main.id));
      const idsOf = async () =>
        (await all(t, COMPONENTS_SLUG)).map(c => String(c.id)).sort();
      const starter = await idsOf();
      expect(starter).toHaveLength(2);
      expect(await ensureDefaultLayout(deps(t))).toBe("seeded");

      const reseeded = await defaultSet(t);
      expect(reseeded.id).not.toBe(main.id);
      expect(reseeded.title).toBe("Main");
      expect(areasOf(reseeded)).toEqual({});
      // The same two components: none replaced, none added.
      expect(await idsOf()).toEqual(starter);
      expect(await ensureDefaultLayout(deps(t))).toBe("kept");
    });

    it("gives a site drawing its own header and footer an empty Main and no starter", async () => {
      const t = await boot("code");
      const main = await defaultSet(t);
      expect(main).toMatchObject({ title: "Main", status: "published" });
      expect(areasOf(main)).toEqual({});
      expect(await all(t, COMPONENTS_SLUG)).toEqual([]);
      expect(await recordRow()).toBeNull();
    });

    it("leaves nothing half-made when any write of the seed fails, and makes one starter on the next run", async () => {
      const t = await boot("code");
      await asNeverSeeded(t);
      const sets = (await all(t, LAYOUTS_SLUG)).length;

      // The read of the pages the header's Menu links to, then each of the
      // seed's writes, failed in turn: the two components, the set, the
      // record and the settings.
      const steps = [
        "pages",
        "header",
        "footer",
        "set",
        "record",
        "settings",
      ] as const;
      for (const failing of steps) {
        let createCount = 0;
        const failingApi = new Proxy(t.nextly, {
          get(target, key, receiver) {
            if (key === "create") {
              return async (args: { collection: string }) => {
                createCount += 1;
                const step =
                  args.collection === LAYOUTS_SLUG
                    ? "set"
                    : createCount === 1
                      ? "header"
                      : "footer";
                if (step === failing) throw new Error(`the ${step} failed`);
                return target.create(args as never);
              };
            }
            if (key === "find" && failing === "pages") {
              return async (args: { collection: string }) => {
                if (args.collection === PAGES_SLUG) {
                  throw new Error("the pages failed");
                }
                return target.find(args as never);
              };
            }
            if (key === "updateSingle" && failing === "settings") {
              return async () => {
                throw new Error("the settings failed");
              };
            }
            return Reflect.get(target, key, receiver) as unknown;
          },
        }) as DefaultLayoutDirectApi;
        const real = starterRecordStore(db(), dialectOf());
        const record: StarterRecordStore = {
          ...real,
          claim: async made => {
            if (failing === "record") throw new Error("the record failed");
            return real.claim(made);
          },
        };
        await expect(
          ensureDefaultLayout(
            deps(t, { nextly: failingApi, starter: starterParts(record) })
          )
        ).rejects.toThrow(`the ${failing} failed`);
        expect(await all(t, COMPONENTS_SLUG), failing).toEqual([]);
        expect((await all(t, LAYOUTS_SLUG)).length, failing).toBe(sets);
        expect(await recordRow(), failing).toBeNull();
        expect(
          (await readLayoutSettings(t.nextly, SLUGS)).seededLayout,
          failing
        ).toBeNull();
      }

      expect(await ensureDefaultLayout(deps(t))).toBe("seeded");
      expect((await all(t, COMPONENTS_SLUG)).length).toBe(2);
      expect((await all(t, LAYOUTS_SLUG)).length).toBe(sets + 1);
      expect(await recordRow()).not.toBeNull();
    });

    it("ends two runs racing to make the starter with exactly one: the record's insert decides", async () => {
      const t = await boot("code");
      await asNeverSeeded(t);
      const store = starterRecordStore(db(), dialectOf());

      // Two inserts at once: one lands.
      const a: StarterRecord = {
        set: "a-set",
        header: { id: "a-h", fingerprint: "1" },
        footer: { id: "a-f", fingerprint: "1" },
      };
      const b: StarterRecord = {
        set: "b-set",
        header: { id: "b-h", fingerprint: "2" },
        footer: { id: "b-f", fingerprint: "2" },
      };
      const landed = await Promise.all([store.claim(a), store.claim(b)]);
      expect(landed.filter(Boolean)).toHaveLength(1);
      await store.release(landed[0] === true ? a : b);
      expect(await recordRow()).toBeNull();

      // The other process's claim lands just before this run's.
      const sets = (await all(t, LAYOUTS_SLUG)).length;
      const losing: StarterRecordStore = {
        ...store,
        claim: async made => {
          expect(await store.claim(a)).toBe(true);
          return store.claim(made);
        },
      };
      expect(
        await ensureDefaultLayout(deps(t, { starter: starterParts(losing) }))
      ).toBe("kept");
      expect(await all(t, COMPONENTS_SLUG)).toEqual([]);
      expect((await all(t, LAYOUTS_SLUG)).length).toBe(sets);
      expect(await store.read()).toEqual(a);
    });

    it("gives a site whose components live in its own collection an empty Main, writing nothing there", async () => {
      const t = await boot("host-store");
      const main = await defaultSet(t);
      expect(main).toMatchObject({ title: "Main", status: "published" });
      expect(areasOf(main)).toEqual({});
      expect(await all(t, HOST_STORE)).toEqual([]);
      expect(await all(t, COMPONENTS_SLUG)).toEqual([]);
      expect(await recordRow()).toBeNull();
    });

    it("lets a run that finds the starter claimed, its seed not yet recorded, stop: the one default is the starter's", async () => {
      const t = await boot("code");
      await asNeverSeeded(t);
      const sets = (await all(t, LAYOUTS_SLUG)).length;

      // The winner pauses between its claim and its settings write.
      let claimed = (): void => {};
      const winnerClaimed = new Promise<void>(resolve => {
        claimed = resolve;
      });
      let finish = (): void => {};
      const loserDone = new Promise<void>(resolve => {
        finish = resolve;
      });
      const paused = new Proxy(t.nextly, {
        get(target, key, receiver) {
          if (key === "updateSingle") {
            return async (args: Parameters<typeof target.updateSingle>[0]) => {
              claimed();
              await loserDone;
              return target.updateSingle(args);
            };
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      }) as DefaultLayoutDirectApi;
      // The other process has passed its settings check before the claim,
      // and reads the starter's record only once the claim has landed.
      const real = starterRecordStore(db(), dialectOf());
      const late: StarterRecordStore = {
        ...real,
        read: async () => {
          await winnerClaimed;
          return real.read();
        },
        readClaim: async () => {
          await winnerClaimed;
          return real.readClaim();
        },
      };
      // Another process: its own copy of the seed, which no in-process join
      // ties to this one's.
      vi.resetModules();
      const { ensureDefaultLayout: otherProcess } = await import(
        "./ensure-default"
      );

      const winner = ensureDefaultLayout(deps(t, { nextly: paused }));
      const loser = otherProcess(deps(t, { starter: starterParts(late) }));
      expect(await loser).toBe("kept");
      finish();
      expect(await winner).toBe("seeded");

      const record = await real.read();
      if (record === null || record === "made") throw new Error("no record");
      const main = await defaultSet(t);
      expect(main.id).toBe(record.set);
      expect(areasOf(main)).toEqual({
        header: record.header.id,
        footer: record.footer.id,
      });
      expect((await all(t, LAYOUTS_SLUG)).length).toBe(sets + 1);
      expect(await all(t, COMPONENTS_SLUG)).toHaveLength(2);
    });

    it("records the set of a seed that stopped after its claim, once the claim is old, and re-seeds empty when that set is gone", async () => {
      const t = await boot("code");
      await asNeverSeeded(t);
      expect(await ensureDefaultLayout(deps(t))).toBe("seeded");
      const record = await starterRecordStore(db(), dialectOf()).read();
      if (record === null || record === "made") throw new Error("no record");
      // The run stopped between its claim and its settings write, and its
      // set was unpublished since, past every hook.
      await asNeverSeeded(t, { components: "kept" });
      await unpublishPastHooks(t, record.set);
      const sets = (await all(t, LAYOUTS_SLUG)).length;

      // Fresh: another run may still be finishing, so nothing is made.
      expect(await ensureDefaultLayout(deps(t))).toBe("kept");
      expect(
        (await readLayoutSettings(t.nextly, SLUGS)).seededLayout
      ).toBeNull();
      // Old: the stopped run's set is the seed and the default.
      const later = () => new Date(Date.now() + 60 * 60_000);
      expect(await ensureDefaultLayout(deps(t, { now: later }))).toBe(
        "repointed"
      );
      expect(await readLayoutSettings(t.nextly, SLUGS)).toMatchObject({
        seededLayout: record.set,
        defaultLayout: record.set,
      });
      // Published again before it became the default, so pages draw it.
      expect(
        (await all(t, LAYOUTS_SLUG)).find(row => row.id === record.set)?.status
      ).toBe("published");
      expect((await all(t, LAYOUTS_SLUG)).length).toBe(sets);

      // A claim whose set was lost: an empty re-seed, and no second starter.
      await removeSetPastHooks(t, record.set);
      await asNeverSeeded(t, { components: "kept" });
      expect(await ensureDefaultLayout(deps(t, { now: later }))).toBe("seeded");
      expect(areasOf(await defaultSet(t))).toEqual({});
      expect(await all(t, COMPONENTS_SLUG)).toHaveLength(2);
    });

    it("lifts a failed system delete's fence, so the component can still be deleted like any other", async () => {
      const t = await boot("code");
      const create = async (slug: string) =>
        String(
          (
            await t.nextly.create({
              collection: COMPONENTS_SLUG,
              data: {
                title: slug,
                slug,
                content: {
                  formatVersion: 1,
                  kind: "component",
                  nodes: [heading(`${slug}-h`, slug)],
                },
                status: "published",
              },
              overrideAccess: true,
            })
          ).item.id
        );
      const runs = fenceStore(db(), dialectOf());
      const failing = (when: "before" | "after") =>
        new Proxy(t.nextly, {
          get(target, key, receiver) {
            if (key === "delete") {
              return async (args: Parameters<typeof target.delete>[0]) => {
                if (when === "after") await target.delete(args);
                throw new Error("the delete failed");
              };
            }
            return Reflect.get(target, key, receiver) as unknown;
          },
        }) as DefaultLayoutDirectApi;
      const remove = (nextly: DefaultLayoutDirectApi, id: string) =>
        deleteUnplacedComponent(
          { nextly, runs, components: COMPONENTS_SLUG },
          id
        );

      // Refused before it committed: the component stays, and nothing holds it.
      const kept = await create("kept");
      await expect(remove(failing("before"), kept)).rejects.toThrow(
        "the delete failed"
      );
      expect((await all(t, COMPONENTS_SLUG)).map(c => c.id)).toContain(kept);
      expect(await runs.runFor(kept, "delete")).toBeNull();
      expect([...(await runs.fenced([kept]))]).toEqual([]);
      // So a later delete opens its own run and finishes.
      await remove(t.nextly, kept);
      expect((await all(t, COMPONENTS_SLUG)).map(c => c.id)).not.toContain(
        kept
      );

      // The move to the delete step refused: nothing is left open either.
      const stuck = await create("stuck");
      await expect(
        deleteUnplacedComponent(
          {
            nextly: t.nextly,
            runs: {
              ...runs,
              advance: () => Promise.reject(new Error("the advance failed")),
            },
            components: COMPONENTS_SLUG,
          },
          stuck
        )
      ).rejects.toThrow("the advance failed");
      expect(await runs.runFor(stuck, "delete")).toBeNull();
      await remove(t.nextly, stuck);
      expect((await all(t, COMPONENTS_SLUG)).map(c => c.id)).not.toContain(
        stuck
      );

      // Committed, then failed: done, with its tombstone.
      const gone = await create("gone");
      await remove(failing("after"), gone);
      expect((await all(t, COMPONENTS_SLUG)).map(c => c.id)).not.toContain(
        gone
      );
      expect((await runs.runFor(gone, "delete"))?.phase).toBe("deleted");
    });
  }
);

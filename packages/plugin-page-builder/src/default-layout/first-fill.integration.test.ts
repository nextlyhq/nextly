/**
 * The first header or footer an author publishes takes the starter's place
 * in the site's default for that part, once, against a real instance on
 * every configured dialect.
 *
 * What separates a correct release from a plausible broken one:
 * - a first published header (and footer) replaces the untouched starter in
 *   the site's defaults, and the starter stays in Components, published;
 * - it fills a part the site has no default for too, and a component made
 *   published first and marked "Use as: Header" later counts as its first
 *   publish as a header;
 * - a second header published later, a draft, a starter the author edited,
 *   a default already chosen and a site drawing its own header change
 *   nothing;
 * - two publishes racing for one part fill it exactly once, and a header's
 *   fill and a footer's racing each keep the other's;
 * - the publisher is told once.
 *
 * @module default-layout/first-fill.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { StoredSiteParts } from "@nextlyhq/blocks-engine";
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { PAGES_SLUG } from "../collections/pages";
import { deleteUnplacedComponent } from "../component-delete/system-delete";
import { fenceStore } from "../host-rewrite/fence";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";

import { ensureDefaultLayout } from "./ensure-default";
import { fillMarkStore, type FillMarkStore } from "./fill-mark";
import { fillDefaultOnFirstPublish } from "./first-fill";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { starterRecordStore, type StarterRecord } from "./starter-record";
import type { StarterParts } from "./starter-seed";
import {
  readLayoutSettings,
  sitePartFields,
  writeLayoutSettings,
} from "./store";

const SLUGS = {
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

type Row = Record<string, unknown>;

/** What a probe plugin reaches: the page builder's own tables. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof fillMarkStore>[1];
}

function probePlugin(
  probe: Probe,
  race?: {
    armed: () => boolean;
    fire: () => Promise<void>;
  }
): PluginDefinition {
  return definePlugin({
    name: "@test/first-fill-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      probe.db = ctx.db;
      probe.dialect = ctx.dialect;
      if (race !== undefined) {
        // The hook a race test interposes through: it fires on the
        // components' own writes, once, when the test has armed it.
        for (const phase of ["afterCreate", "afterUpdate"] as const) {
          ctx.hooks.on(phase, COMPONENTS_SLUG, async () => {
            if (race.armed()) await race.fire();
          });
        }
      }
    },
  });
}

/** The author every publish here is made as, unless a test says otherwise. */
const AUTHOR = { id: "author-1" };

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h1" },
});

/** A component document holding one heading. */
const documentOf = (id: string, text: string) => ({
  formatVersion: 1,
  kind: "component",
  nodes: [heading(id, text)],
});

describe.each(getConfiguredTestDialects())(
  "the first published header or footer fills the default (%s)",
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

    function dialectOf(): Parameters<typeof fillMarkStore>[1] {
      if (probe.dialect === undefined) throw new Error("no dialect");
      return probe.dialect;
    }

    function marks(): FillMarkStore {
      return fillMarkStore(db(), dialectOf());
    }

    /** The parts the installed plugin seeds its starter with. */
    function starterParts(): StarterParts {
      return {
        components: COMPONENTS_SLUG,
        record: starterRecordStore(db(), dialectOf()),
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

    async function starter(): Promise<StarterRecord> {
      const record = await starterRecordStore(db(), dialectOf()).read();
      if (record === null || record === "made") throw new Error("no starter");
      return record;
    }

    /** A fresh site, its boot's own seed settled. */
    async function boot(
      mode: "page-builder" | "code" = "page-builder",
      race?: {
        armed: () => boolean;
        fire: () => Promise<void>;
      }
    ): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        plugins: [
          pageBuilder(mode === "code" ? { siteHeaderFooter: "code" } : {}),
          probePlugin(probe, race),
        ],
      });
      // The boot waited for its own seed, so the default is settled here,
      // with what the installed plugin seeds with.
      await ensureDefaultLayout({
        nextly: current.nextly,
        slugs: SLUGS,
        pagesSlug: PAGES_SLUG,
        warn: () => {},
        ...(mode === "code" ? {} : { starter: starterParts() }),
      });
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

    /** The site's default header and footer, as the settings store them. */
    async function defaults(t: TestNextly): Promise<StoredSiteParts> {
      return (await readLayoutSettings(t.nextly, SLUGS)).parts;
    }

    /** Create a component, as the Direct API does for any caller. */
    async function component(
      t: TestNextly,
      title: string,
      data: { area?: "header" | "footer"; status: "published" | "draft" }
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: COMPONENTS_SLUG,
        data: {
          title,
          slug: title.toLowerCase().replace(/\s+/g, "-"),
          content: documentOf(`${title}-node`, title),
          ...(data.area === undefined ? {} : { area: data.area }),
          status: data.status,
        },
        overrideAccess: true,
        user: AUTHOR,
      });
      return String((created.item as Row).id);
    }

    async function publish(
      t: TestNextly,
      id: string,
      data: Record<string, unknown> = {}
    ): Promise<void> {
      await t.nextly.update({
        collection: COMPONENTS_SLUG,
        id,
        data: { ...data, status: "published", _overwrite: true },
        overrideAccess: true,
        user: AUTHOR,
      });
    }

    it("puts the first published header and footer in the site's defaults, once, and keeps the starter published", async () => {
      const t = await boot();
      const record = await starter();

      const header = await component(t, "Acme header", {
        area: "header",
        status: "published",
      });
      expect(await defaults(t)).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: record.footer.id,
        noDefaultFooter: false,
      });

      const footer = await component(t, "Acme footer", {
        area: "footer",
        status: "published",
      });
      expect(await defaults(t)).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: footer,
        noDefaultFooter: false,
      });

      // The starter stays in Components, published, so it can be chosen again.
      const components = new Map(
        (await all(t, COMPONENTS_SLUG)).map(row => [row.id, row])
      );
      expect(components.get(record.header.id)?.status).toBe("published");
      expect(components.get(record.footer.id)?.status).toBe("published");

      // A second header and footer, published later, change nothing.
      await component(t, "Second header", {
        area: "header",
        status: "published",
      });
      await component(t, "Second footer", {
        area: "footer",
        status: "published",
      });
      expect(await defaults(t)).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: footer,
        noDefaultFooter: false,
      });
      expect(await marks().read()).toEqual({
        header: { component: header, tell: AUTHOR.id },
        footer: { component: footer, tell: AUTHOR.id },
      });
    });

    it("waits for a draft header's publish, and counts a component marked as the header after it was published", async () => {
      const t = await boot();
      const record = await starter();

      const draft = await component(t, "Draft header", {
        area: "header",
        status: "draft",
      });
      expect((await defaults(t)).defaultHeader).toBe(record.header.id);
      await publish(t, draft);
      expect((await defaults(t)).defaultHeader).toBe(draft);

      // Made from a selection: created published, with no use yet.
      const made = await component(t, "Made footer", { status: "published" });
      expect((await defaults(t)).defaultFooter).toBe(record.footer.id);
      await publish(t, made, { area: "footer" });
      expect((await defaults(t)).defaultFooter).toBe(made);
    });

    it("fills a part the site has no default for", async () => {
      const t = await boot();
      const record = await starter();
      // The site's header is not chosen: the part is open, its footer the
      // starter still.
      await writeLayoutSettings(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        { defaultHeader: null, noDefaultHeader: false }
      );
      expect((await defaults(t)).defaultHeader).toBeNull();

      const header = await component(t, "Acme header", {
        area: "header",
        status: "published",
      });
      expect(await defaults(t)).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: record.footer.id,
        noDefaultFooter: false,
      });
    });

    it("never replaces a starter the author edited and published", async () => {
      const t = await boot();
      const record = await starter();
      await publish(t, record.header.id, {
        content: documentOf("mine", "My header"),
      });

      await component(t, "Acme header", {
        area: "header",
        status: "published",
      });
      expect((await defaults(t)).defaultHeader).toBe(record.header.id);
      // The part was not filled, so nothing is marked.
      expect((await marks().read()).header).toBeUndefined();

      // A footer still fills: the edit was the header's.
      const footer = await component(t, "Acme footer", {
        area: "footer",
        status: "published",
      });
      expect((await defaults(t)).defaultFooter).toBe(footer);
    });

    it("never touches a default that is already chosen, None among them", async () => {
      const t = await boot();
      // A header of the site's own, chosen as its default while the footer
      // is None. Created by a script: nobody published it, so it filled
      // nothing.
      const own = await t.nextly.create({
        collection: COMPONENTS_SLUG,
        data: {
          title: "Own header",
          slug: "own-header",
          content: documentOf("own-header-node", "Own header"),
          area: "header",
          status: "published",
        },
        overrideAccess: true,
      });
      const ownId = String((own.item as Row).id);
      await writeLayoutSettings(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        {
          defaultHeader: ownId,
          noDefaultHeader: false,
          // Both of the footer's fields, as one choice: None.
          defaultFooter: null,
          noDefaultFooter: true,
        }
      );

      await component(t, "Acme footer", {
        area: "footer",
        status: "published",
      });
      await component(t, "Acme header", {
        area: "header",
        status: "published",
      });
      expect(await defaults(t)).toEqual({
        defaultHeader: ownId,
        noDefaultHeader: false,
        defaultFooter: null,
        noDefaultFooter: true,
      });
      expect(await marks().read()).toEqual({});
    });

    it("lets exactly one of two racing first headers fill the site's header", async () => {
      const t = await boot();
      const [a, b] = await Promise.all([
        component(t, "Header A", { area: "header", status: "published" }),
        component(t, "Header B", { area: "header", status: "published" }),
      ]);
      const filled = (await defaults(t)).defaultHeader;
      expect([a, b]).toContain(filled);
      expect(await marks().read()).toEqual({
        header: { component: filled, tell: AUTHOR.id },
      });
    });

    it("keeps an administrator's choice made while the starter was being made", async () => {
      const race = {
        armedNow: false,
        fired: false,
        adminHeader: "",
        armed: () => race.armedNow && !race.fired,
        fire: async () => {
          race.fired = true;
          const adminHeader = await component(current!, "Admin header", {
            area: "header",
            status: "published",
          });
          race.adminHeader = adminHeader;
          await writeLayoutSettings(
            current!.nextly,
            SLUGS,
            "overwrite",
            sitePartFields("header", { kind: "component", id: adminHeader })
          );
        },
      };
      const t = await boot("page-builder", race);
      const record = await starter();

      // Take the starter the boot made back off the site: its defaults
      // cleared, its record released, its components removed — so the next
      // seed makes a starter of its own, and the administrator's choice
      // lands inside that making, after the seed read the settings and
      // before it chooses.
      await starterRecordStore(db(), dialectOf()).release(record);
      await writeLayoutSettings(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        {
          defaultHeader: null,
          noDefaultHeader: false,
          defaultFooter: null,
          noDefaultFooter: false,
        }
      );
      await deleteUnplacedComponent(
        {
          nextly: t.nextly,
          runs: fenceStore(db(), dialectOf()),
          components: COMPONENTS_SLUG,
        },
        record.header.id
      );
      await deleteUnplacedComponent(
        {
          nextly: t.nextly,
          runs: fenceStore(db(), dialectOf()),
          components: COMPONENTS_SLUG,
        },
        record.footer.id
      );
      expect(await defaults(t)).toEqual({
        defaultHeader: null,
        noDefaultHeader: false,
        defaultFooter: null,
        noDefaultFooter: false,
      });

      race.armedNow = true;
      const outcome = await ensureDefaultLayout({
        nextly: t.nextly,
        slugs: SLUGS,
        pagesSlug: PAGES_SLUG,
        warn: () => {},
        starter: starterParts(),
      });

      // The administrator's choice is kept, the starter this seed made is
      // gone, and the seed answers as if the site had been seeded already.
      expect(race.fired).toBe(true);
      expect(outcome).toBe("kept");
      expect(await defaults(t)).toEqual({
        defaultHeader: race.adminHeader,
        noDefaultHeader: false,
        defaultFooter: null,
        noDefaultFooter: false,
      });
      const left = await all(t, COMPONENTS_SLUG);
      expect(left.map(row => row.title as string).sort()).toEqual([
        "Admin header",
      ]);
      expect(await starterRecordStore(db(), dialectOf()).read()).toBeNull();
    });

    it("lets one fill land when two pass every check at the same moment: the mark's insert decides", async () => {
      const t = await boot();
      const record = await starter();
      // Drafts, so no publish fills on its own; then both fills at once, each
      // past its checks before either claims.
      const a = await component(t, "Header A", {
        area: "header",
        status: "draft",
      });
      const b = await component(t, "Header B", {
        area: "header",
        status: "draft",
      });
      const deps = {
        nextly: t.nextly,
        slugs: SLUGS,
        components: COMPONENTS_SLUG,
        componentField: "content",
        marks: marks(),
        starter: starterRecordStore(db(), dialectOf()),
      };
      const filled = await Promise.all([
        fillDefaultOnFirstPublish(deps, {
          id: a,
          area: "header",
          by: AUTHOR.id,
        }),
        fillDefaultOnFirstPublish(deps, {
          id: b,
          area: "header",
          by: AUTHOR.id,
        }),
      ]);
      expect(filled.filter(Boolean)).toHaveLength(1);
      const winner = filled[0] ? a : b;
      expect(await defaults(t)).toEqual({
        defaultHeader: winner,
        noDefaultHeader: false,
        defaultFooter: record.footer.id,
        noDefaultFooter: false,
      });
      expect((await marks().read()).header?.component).toBe(winner);
    });

    it("keeps both when a first header and a first footer fill the site's defaults at once", async () => {
      const t = await boot();
      const [header, footer] = await Promise.all([
        component(t, "Acme header", { area: "header", status: "published" }),
        component(t, "Acme footer", { area: "footer", status: "published" }),
      ]);
      expect(await defaults(t)).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: footer,
        noDefaultFooter: false,
      });
    });

    it("fills nothing for a publish nobody made, and tells the person who published, once", async () => {
      const t = await boot();
      const record = await starter();
      // A seed or a script: the Direct API with no user.
      await t.nextly.create({
        collection: COMPONENTS_SLUG,
        data: {
          title: "Seeded header",
          slug: "seeded-header",
          content: documentOf("seeded-node", "Seeded header"),
          area: "header",
          status: "published",
        },
        overrideAccess: true,
      });
      expect((await defaults(t)).defaultHeader).toBe(record.header.id);
      expect(await marks().read()).toEqual({});

      const footer = await component(t, "Acme footer", {
        area: "footer",
        status: "published",
      });
      expect((await defaults(t)).defaultFooter).toBe(footer);
      expect(await marks().take("author-2")).toEqual([]);
      // Two asks at once, as two tabs might: one of them is told.
      const [first, second] = await Promise.all([
        marks().take(AUTHOR.id),
        marks().take(AUTHOR.id),
      ]);
      expect([...first, ...second]).toEqual([
        { area: "footer", component: footer },
      ]);
      expect(await marks().take(AUTHOR.id)).toEqual([]);
    });

    it("fills nothing on a site that draws its own header and footer", async () => {
      const t = await boot("code");
      await component(t, "Acme header", {
        area: "header",
        status: "published",
      });
      expect(await defaults(t)).toEqual({
        defaultHeader: null,
        noDefaultHeader: false,
        defaultFooter: null,
        noDefaultFooter: false,
      });
      expect(await marks().read()).toEqual({});
    });
  }
);

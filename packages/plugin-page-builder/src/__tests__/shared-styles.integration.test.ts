/**
 * Shared styles over HTTP and the Direct API, on a real site: a locked style
 * holds for every Design manager without the lock permission, a lock moves and
 * a style leaves only through their own routes, usage counts gated content and
 * says when it is a floor, where-used names only what the caller may read,
 * a removal's in-use refusal names only what the caller may read too,
 * removal reads the stored pages again rather than trusting an index zero,
 * and a page may not add a reference to a style the site does not define.
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { DOCUMENT_FORMAT_VERSION } from "@nextlyhq/blocks-engine";
import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocksField";
import {
  PAGE_BUILDER_PLUGIN_NAME,
  sharedStyleUsagePath,
  type SharedStyleUsageHere,
} from "../library-contract";
import { pageBuilder } from "../plugin";
import {
  REMOVAL_COUNT_MS,
  USES_NOT_CHECKED_MESSAGE,
} from "../shared-style-rescan";
import {
  lockSharedStyle,
  removeSharedStyles,
  siteStyleClassStore,
  type SharedStyleUsageSource,
} from "../shared-styles-routes";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import { USAGE_BACKFILL_JOB } from "../usage-backfill-job";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
/** Where the class usage index's rows live. */
const CLASS_ROWS = "page_builder__class_usage";

const card = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 0,
  styles: { base: { base: { color: "#111111" } } },
};
const hero = {
  id: "c-hero",
  slug: "hero",
  orderIndex: 1,
  styles: { base: { base: { color: "#222222" } } },
};
const spare = {
  id: "c-spare",
  slug: "spare",
  orderIndex: 2,
  styles: { base: { base: { color: "#333333" } } },
};

type Node = Record<string, unknown>;

const text = (id: string, extra: Node = {}): Node => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: id, level: 2 },
  ...extra,
});

const pageOf = (nodes: Node[]) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

/** A page whose only use of `classId` sits on a node a condition gates. */
const gatedUse = (classId: string) =>
  pageOf([
    text("always"),
    text("gated", {
      classes: [classId],
      visibility: {
        conditions: [[{ field: "title", op: "eq", value: "Nobody" }]],
      },
    }),
  ]);

/** The plugin's own backfill job, as it contributes it. */
function backfillTick(plugin: PluginDefinition): () => Promise<unknown> {
  const job = plugin.contributes?.jobs?.find(
    entry => entry.slug === USAGE_BACKFILL_JOB
  );
  if (job === undefined) throw new Error("the page builder has no backfill");
  return async () =>
    job.handler(
      null as never,
      {
        user: null,
        now: new Date(),
        deadline: new Date(Date.now() + 60_000),
        content: {},
      } as never
    );
}

/** The slice of the Direct API the routes' class store reads and writes. */
type ClassApi = Parameters<typeof siteStyleClassStore>[1];

/**
 * The usage index's answer for a site whose styles nothing uses. The index
 * itself is driven over HTTP above; these cases are about the Single's write.
 */
const NOTHING_USED: SharedStyleUsageSource = {
  health: async () => ({
    coversExistingDocuments: true,
    anyUndetermined: false,
  }),
  documentsUsingEach: async ids =>
    new Map(ids.map(id => [id, { collections: [], complete: true }])),
  kindOf: () => "pages",
};

/** A route's request, as its handler is handed it. */
const routeRequest = (body: unknown) =>
  new Request(`${ORIGIN}/x`, { method: "POST", body: JSON.stringify(body) });

describe.each(getConfiguredTestDialects())(
  "shared styles (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /**
     * A site storing `card` (locked), `hero` and `spare`, set as the system;
     * with a Single, `landing`, holding two blocks fields when asked.
     */
    async function boot(withLanding = false) {
      const plugin = pageBuilder();
      current = await createTestNextly({
        dialect,
        plugins: [plugin],
        seedPublic: true,
        ...(withLanding
          ? {
              singles: [
                {
                  slug: "landing",
                  // Two Page Builder fields, so the Single names the one it
                  // opens on, or the boot refuses it.
                  admin: { mainField: "content" },
                  fields: [
                    { name: "title", type: "text" },
                    { name: "content", type: BLOCKS_TYPE },
                    { name: "aside", type: BLOCKS_TYPE },
                  ],
                } as never,
              ],
            }
          : {}),
      });
      const t = current;
      // The site's first user is its owner, granted everything. Made first, so
      // every person below holds only what the test gives them.
      await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      // As nobody, which the Single's guard trusts: a lock set here is the
      // fixture, not the behaviour under test.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          classes: [{ ...card, locked: true }, hero, spare],
          _overwrite: true,
        },
        overrideAccess: true,
      });
      return { t, tick: backfillTick(plugin) };
    }

    let people = 0;
    let roles = 0;

    /** A signed-in person holding exactly the permissions named. */
    async function holding(t: TestNextly, ...slugs: string[]): Promise<string> {
      people += 1;
      const created = await t.nextly.users.create({
        email: `styles-${people}@example.com`,
        password: "Password123!",
        data: { name: `Person ${people}`, isActive: true },
      });
      const userId = created.item.id;
      const permissions = await t.nextly.permissions.find({ limit: 500 });
      const ids = slugs.map(slug => {
        const found = permissions.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return found.id;
      });
      roles += 1;
      const role = await t.nextly.roles.create({
        data: {
          name: `Styles ${roles}`,
          slug: `s-${roles}`,
          permissionIds: ids,
        },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: created.item.email,
          name: `Person ${people}`,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** One request through the real dispatcher, as a browser would make it. */
    async function call(
      method: "GET" | "POST" | "PATCH",
      path: string,
      cookie: string,
      body?: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const [pathname, query] = path.split("?");
      const params = (pathname ?? "").split("/").filter(Boolean);
      const response = await createDynamicHandlers()[method](
        new Request(
          `${ORIGIN}/api/${params.join("/")}${query === undefined ? "" : `?${query}`}`,
          {
            method,
            headers: {
              cookie: `${cookie}; nextly_csrf=${CSRF}`,
              "x-csrf-token": CSRF,
              origin: ORIGIN,
              "content-type": "application/json",
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }
        ),
        { params: Promise.resolve({ params }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      };
    }

    const route = (sub: string) =>
      `plugins/${PAGE_BUILDER_PLUGIN_NAME}/shared-styles/${sub}`;
    const SINGLE = `singles/${SITE_STYLE_SLUG}`;

    /** A page's stored content, set past every check on the page's row. */
    async function plantContent(
      t: TestNextly,
      id: string,
      content: unknown
    ): Promise<void> {
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug("pages"))?.tableName;
      if (table === undefined) throw new Error("the pages table is missing");
      await t.adapter.update(
        table,
        // SQLite stores a JSON column as text; the others take the value.
        { content: dialect === "sqlite" ? JSON.stringify(content) : content },
        { and: [{ column: "id", op: "=", value: id }] }
      );
    }

    /** The stored class list, read as the system. */
    async function stored(t: TestNextly): Promise<Record<string, unknown>[]> {
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const raw = doc?.classes;
      const list = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
      return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
    }

    const lockedCard = { ...card, locked: true };
    const DESIGN = [
      "read-site-style",
      "update-site-style",
      ...PAGE_EDITOR_PERMISSIONS,
    ];

    it("holds a locked style against a Design manager without the lock permission", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const writes = [
        // A property change, a rename, and a removal.
        [
          { ...lockedCard, styles: { base: { base: { color: "#ff0000" } } } },
          hero,
          spare,
        ],
        [{ ...lockedCard, slug: "promo" }, hero, spare],
        [hero, spare],
      ];
      for (const classes of writes) {
        const answer = await call("PATCH", SINGLE, designer, {
          classes,
          _overwrite: true,
        });
        expect(answer.status).toBe(409);
        expect(JSON.stringify(answer.body)).toContain(
          "Card is locked, so it can't be changed, renamed or removed. Unlock it first."
        );
      }
      const unlock = await call("POST", route("lock"), designer, {
        classId: "c-card",
        locked: false,
      });
      expect(unlock.status).toBe(403);
      expect(await stored(t)).toEqual([lockedCard, hero, spare]);
    });

    it("lets a manager holding the lock permission unlock, change and lock again", async () => {
      const { t } = await boot();
      const keeper = await holding(
        t,
        ...DESIGN,
        "lock-page-builder-shared-styles"
      );
      const unlock = await call("POST", route("lock"), keeper, {
        classId: "c-card",
        locked: false,
      });
      expect(unlock.status).toBe(200);
      const red = { ...card, styles: { base: { base: { color: "#ff0000" } } } };
      const change = await call("PATCH", SINGLE, keeper, {
        classes: [red, hero, spare],
        _overwrite: true,
      });
      expect(change.status).toBe(200);
      const lock = await call("POST", route("lock"), keeper, {
        classId: "c-card",
        locked: true,
      });
      expect(lock.status).toBe(200);
      expect(await stored(t)).toEqual([{ ...red, locked: true }, hero, spare]);
    });

    it("moves a lock through its route with the lock permission alone, and through no other write", async () => {
      const { t } = await boot();
      const lockOnly = await holding(t, "lock-page-builder-shared-styles");
      expect(
        (
          await call("POST", route("lock"), lockOnly, {
            classId: "c-hero",
            locked: true,
          })
        ).status
      ).toBe(200);
      const designer = await holding(t, ...DESIGN);
      const flip = await call("PATCH", SINGLE, designer, {
        classes: [
          lockedCard,
          { ...hero, locked: true },
          { ...spare, locked: true },
        ],
        _overwrite: true,
      });
      expect(flip.status).toBe(400);
      expect(JSON.stringify(flip.body)).toContain(
        "A shared style is locked and unlocked with its own action"
      );
      expect((await stored(t)).map(entry => entry.locked === true)).toEqual([
        true,
        true,
        false,
      ]);
    });

    it("lets a signed-in write remove an unlocked style, as undo does, but never a locked one", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      // Undoing a style just made writes the section back without it.
      const undone = await call("PATCH", SINGLE, designer, {
        classes: [lockedCard, hero],
        _overwrite: true,
      });
      expect(undone.status).toBe(200);
      expect((await stored(t)).map(entry => entry.id)).toEqual([
        "c-card",
        "c-hero",
      ]);
      const dropped = await call("PATCH", SINGLE, designer, {
        classes: [hero],
        _overwrite: true,
      });
      expect(dropped.status).toBe(409);
      expect((await stored(t)).map(entry => entry.id)).toEqual([
        "c-card",
        "c-hero",
      ]);
    });

    it("counts a style used only inside gated content, as a floor until the index is whole", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Gated", slug: "gated", content: gatedUse("c-hero") },
        overrideAccess: true,
      });
      const reader = await holding(t, "read-site-style");
      const ask = async () =>
        (await call("GET", `${route("usage")}?id=c-hero&id=c-spare`, reader))
          .body;
      expect(await ask()).toMatchObject({
        whole: false,
        mayLock: false,
        styles: {
          "c-hero": {
            documents: 1,
            byKind: { pages: 1, components: 0, patterns: 0, layouts: 0 },
            complete: false,
          },
          "c-spare": { documents: 0, complete: false },
        },
      });
      await tick();
      expect(await ask()).toMatchObject({
        whole: true,
        styles: {
          "c-hero": { documents: 1, complete: true },
          "c-spare": { documents: 0, complete: true },
        },
      });
    });

    /** The usage read for `c-hero`, naming what the editor has open. */
    const usageAsked = (here: SharedStyleUsageHere) =>
      `plugins/${PAGE_BUILDER_PLUGIN_NAME}${sharedStyleUsagePath(["c-hero"], here)}`;

    it("counts the blocks wearing a style on the pages, and the open page's share apart", async () => {
      const { t, tick } = await boot();
      const styled = (id: string) => text(id, { classes: ["c-hero"] });
      const home = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: pageOf([styled("a"), styled("b")]),
        },
        overrideAccess: true,
      });
      await t.nextly.create({
        collection: "pages",
        data: { title: "About", slug: "about", content: pageOf([styled("c")]) },
        overrideAccess: true,
      });
      await tick();
      const reader = await holding(t, "read-site-style", "read-pages");
      const homeId = String(home.item.id);
      const ask = async () =>
        (
          await call(
            "GET",
            usageAsked({
              document: { collection: "pages", id: homeId },
              field: "content",
              variant: "published",
            }),
            reader
          )
        ).body;
      expect(await ask()).toMatchObject({
        whole: true,
        styles: {
          "c-hero": {
            documents: 2,
            byKind: { pages: 2, components: 0, patterns: 0, layouts: 0 },
            blocks: 3,
            here: { saved: 2, alongside: 0, elsewhere: 0, kind: "pages" },
            complete: true,
          },
        },
      });

      // A save brings the count up to date at once, with no rebuild.
      await t.nextly.update({
        collection: "pages",
        id: homeId,
        data: { content: pageOf([styled("a"), text("b")]), _overwrite: true },
        overrideAccess: true,
      });
      await t.events.settle();
      expect(await ask()).toMatchObject({
        styles: {
          "c-hero": {
            documents: 2,
            blocks: 2,
            here: { saved: 1, alongside: 0, elsewhere: 0, kind: "pages" },
            complete: true,
          },
        },
      });
    });

    it("tells the open page's share only to a caller who may read that page", async () => {
      const { t, tick } = await boot();
      const home = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: pageOf([text("a", { classes: ["c-hero"] })]),
        },
        overrideAccess: true,
      });
      await tick();
      const path = usageAsked({
        document: { collection: "pages", id: String(home.item.id) },
        field: "content",
        variant: "published",
      });
      // Site styles alone: the counts, and nothing of the page it named,
      // its parts answered as unknown.
      const styleReader = await holding(t, "read-site-style");
      const hidden = await call("GET", path, styleReader);
      expect(hidden.status).toBe(200);
      expect(hidden.body).toMatchObject({
        styles: {
          "c-hero": {
            documents: 1,
            blocks: 1,
            here: {
              saved: null,
              alongside: null,
              elsewhere: null,
              kind: "pages",
            },
          },
        },
      });
      const pageReader = await holding(t, "read-site-style", "read-pages");
      const told = await call("GET", path, pageReader);
      expect(told.body).toMatchObject({
        styles: {
          "c-hero": {
            here: { saved: 1, alongside: 0, elsewhere: 0, kind: "pages" },
          },
        },
      });
    });

    it("counts a published page and its pending draft as one page, its largest copy", async () => {
      const { t, tick } = await boot();
      const styled = (id: string) => text(id, { classes: ["c-hero"] });
      const live = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Live",
          slug: "live",
          status: "published",
          content: pageOf([styled("a"), styled("b"), styled("c")]),
        },
        overrideAccess: true,
      });
      const id = String(live.item.id);
      await tick();
      const reader = await holding(t, "read-site-style", "read-pages");
      const ask = async (here: Omit<SharedStyleUsageHere, "document">) =>
        (
          await call(
            "GET",
            usageAsked({ document: { collection: "pages", id }, ...here }),
            reader
          )
        ).body;
      // Published, no draft yet: the live page keeps its 3 beside the edit.
      expect(
        await ask({ field: "content", variant: "published", keepsSaved: true })
      ).toMatchObject({
        styles: {
          "c-hero": {
            blocks: 3,
            here: { saved: 3, alongside: 0, elsewhere: 3, kind: "pages" },
          },
        },
      });
      // An edit saved without publishing: a pending draft over the live row.
      await t.nextly.update({
        collection: "pages",
        id,
        data: { content: pageOf([styled("a"), text("b")]), _overwrite: true },
        overrideAccess: true,
      });
      await t.events.settle();
      // The draft open: whatever it holds live, the published page keeps 3.
      expect(await ask({ field: "content", variant: "draft" })).toMatchObject({
        styles: {
          "c-hero": {
            documents: 1,
            blocks: 3,
            here: { saved: 3, alongside: 0, elsewhere: 3, kind: "pages" },
            complete: true,
          },
        },
      });
    });

    it("keeps the open document's other blocks field apart from the one open", async () => {
      const { t, tick } = await boot(true);
      const styled = (id: string) => text(id, { classes: ["c-hero"] });
      await t.nextly.updateSingle({
        slug: "landing",
        data: {
          title: "Landing",
          content: pageOf([styled("a"), styled("b")]),
          aside: pageOf([styled("c")]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      await t.events.settle();
      await tick();
      const reader = await holding(t, "read-site-style", "read-landing");
      const answer = await call(
        "GET",
        usageAsked({
          document: { single: "landing" },
          field: "content",
          variant: "published",
        }),
        reader
      );
      // 3 blocks on the one page; with `content` open, `aside`'s 1 stays.
      expect(answer.body).toMatchObject({
        styles: {
          "c-hero": {
            documents: 1,
            blocks: 3,
            here: { saved: 3, alongside: 1, elsewhere: 0, kind: "pages" },
            complete: true,
          },
        },
      });
    });

    it("names where a style is used only to a caller who may read the page", async () => {
      const { t } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: gatedUse("c-hero") },
        overrideAccess: true,
      });
      const where = `${route("where-used")}?id=c-hero`;
      const pageReader = await holding(t, "read-site-style", "read-pages");
      const named = await call("GET", where, pageReader);
      expect(named.status).toBe(200);
      expect(named.body).toMatchObject({
        items: [{ title: "Home", collection: "pages", kind: "pages" }],
        meta: { total: 1, hiddenCount: 0 },
      });
      const styleReader = await holding(t, "read-site-style");
      const hidden = await call("GET", where, styleReader);
      expect(hidden.body).toMatchObject({
        items: [],
        meta: { total: 0, hiddenCount: 1 },
      });
    });

    it("judges a removal on whole counts, counting the pages first, and never removes a used one", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Gated", slug: "gated", content: gatedUse("c-hero") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const remove = (ids: string[]) =>
        call("POST", route("remove"), designer, { ids });

      // Nothing has counted the page: the removal counts it first, and finds
      // the use, rather than refusing as not counted.
      const early = await remove(["c-hero"]);
      expect(early.status).toBe(400);
      expect(JSON.stringify(early.body)).toContain('"code":"IN_USE"');

      await tick();
      // CONTROL: the index now reads as whole, so what follows is the count's
      // answer and not a site that never could be.
      const usage = await call("GET", `${route("usage")}?id=c-spare`, designer);
      expect(usage.body).toMatchObject({ whole: true });

      const used = await remove(["c-hero", "c-spare"]);
      // The in-use refusal, whichever check found the use.
      expect(used.status).toBe(400);
      expect(JSON.stringify(used.body)).toContain('"code":"IN_USE"');
      expect(JSON.stringify(used.body)).toContain(
        "hero is used on 1 document."
      );
      expect(await stored(t)).toHaveLength(3);

      const locked = await remove(["c-card"]);
      expect(locked.status).toBe(409);

      const unused = await remove(["c-spare"]);
      expect(unused.status).toBe(200);
      expect((await stored(t)).map(entry => entry.id)).toEqual([
        "c-card",
        "c-hero",
      ]);
    });

    it("removes an unused style on a site with no scheduler, counting the pages first, and keeps a used one", async () => {
      // No `tick`: only the removal itself can count the page.
      const { t } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Gated", slug: "gated", content: gatedUse("c-hero") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const usage = () =>
        call("GET", `${route("usage")}?id=c-hero`, designer).then(
          answer => answer.body
        );
      // CONTROL: nothing has counted the page yet.
      expect(await usage()).toMatchObject({ whole: false, counting: true });

      const unused = await call("POST", route("remove"), designer, {
        ids: ["c-spare"],
      });
      expect(unused.status).toBe(200);
      expect(await usage()).toMatchObject({ whole: true });

      const used = await call("POST", route("remove"), designer, {
        ids: ["c-hero"],
      });
      expect(used.status).toBe(400);
      expect((await stored(t)).map(entry => entry.id)).toEqual([
        "c-card",
        "c-hero",
      ]);
    });

    it("names where a used style is in its removal's refusal, only as far as the caller may read", async () => {
      const { t, tick } = await boot();
      for (const [title, slug] of [
        ["Home", "home"],
        ["About", "about"],
      ]) {
        await t.nextly.create({
          collection: "pages",
          data: { title, slug, content: gatedUse("c-hero") },
          overrideAccess: true,
        });
      }
      await t.nextly.create({
        collection: "patterns",
        data: {
          title: "Banner",
          slug: "banner",
          granularity: "section",
          content: {
            ...pageOf([text("banner", { classes: ["c-hero"] })]),
            kind: "pattern",
          },
          status: "published",
        },
        overrideAccess: true,
      });
      await tick();
      const refusalOf = async (cookie: string): Promise<string> => {
        const answer = await call("POST", route("remove"), cookie, {
          ids: ["c-hero"],
        });
        expect(answer.status).toBe(400);
        const body = JSON.stringify(answer.body);
        expect(body).toContain('"code":"IN_USE"');
        return body;
      };

      // CONTROL: a Design manager who may open none of them is told how many.
      const counted = await refusalOf(await holding(t, ...DESIGN));
      expect(counted).toContain("hero is used on 3 documents.");

      // One who may read pages but not saved sections: the pages by title,
      // the section counted.
      const pages = await refusalOf(await holding(t, ...DESIGN, "read-pages"));
      expect(pages).toMatch(
        /hero is used on 3 documents: (Home, About|About, Home) and 1 more\./
      );
      expect(pages).not.toContain("Banner");

      // One who may read both: all three by title, the pages first, as the
      // where-used list orders them by collection.
      const both = await refusalOf(
        await holding(t, ...DESIGN, "read-pages", "read-patterns")
      );
      expect(both).toMatch(
        /hero is used on 3 documents: (Home, About|About, Home) and Banner\./
      );
      expect(await stored(t)).toHaveLength(3);
    });

    it("counts the pages now for a Design manager, with no scheduler, and refuses a reader", async () => {
      // No `tick`: nothing drains the queue in this run, as on a site with no
      // scheduler, so only the count route can make the index whole.
      const { t } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Gated", slug: "gated", content: gatedUse("c-hero") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const reader = await holding(t, "read-site-style");
      const usage = (cookie: string) =>
        call("GET", `${route("usage")}?id=c-hero`, cookie);

      // CONTROL: not whole before, and the panel is told who may count.
      expect((await usage(designer)).body).toMatchObject({
        whole: false,
        counting: true,
        mayCount: true,
      });
      expect((await usage(reader)).body).toMatchObject({ mayCount: false });

      const refused = await call("POST", route("count"), reader, {});
      expect(refused.status).toBe(403);
      expect((await usage(designer)).body).toMatchObject({ whole: false });

      const counted = await call("POST", route("count"), designer, {});
      expect(counted.status).toBe(200);
      expect(counted.body).toMatchObject({
        item: { ran: true, whole: true, counting: false },
      });
      expect((await usage(designer)).body).toMatchObject({
        whole: true,
        styles: { "c-hero": { documents: 1, complete: true } },
      });
    });

    it("reads usage with the lock permission alone, and refuses a caller holding neither", async () => {
      const { t } = await boot();
      const usage = `${route("usage")}?id=c-hero`;
      const lockOnly = await holding(t, "lock-page-builder-shared-styles");
      const locker = await call("GET", usage, lockOnly);
      expect(locker.status).toBe(200);
      expect(locker.body).toMatchObject({
        mayLock: true,
        styles: { "c-hero": { documents: 0 } },
      });
      expect(
        (await call("GET", `${route("where-used")}?id=c-hero`, lockOnly)).status
      ).toBe(200);

      const pageReader = await holding(t, "read-pages");
      expect((await call("GET", usage, pageReader)).status).toBe(403);
      expect(
        (await call("GET", `${route("where-used")}?id=c-hero`, pageReader))
          .status
      ).toBe(403);
    });

    it("refuses removing a style a stored page still uses though the index counts none", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: pageOf([text("a", { classes: ["c-spare"] })]),
        },
        overrideAccess: true,
      });
      await tick();
      // The row two interleaved saves can lose, lost here directly.
      const spareRows = {
        and: [{ column: "classId", op: "=" as const, value: "c-spare" }],
      };
      const rows = await t.adapter.select(CLASS_ROWS, { where: spareRows });
      expect(rows.length).toBeGreaterThan(0);
      await t.adapter.delete(CLASS_ROWS, spareRows);
      const designer = await holding(t, ...DESIGN, "read-pages");
      // CONTROL: the index is whole and counts the style on nothing, so the
      // refusal below comes from the stored page and not from the index.
      const usage = await call("GET", `${route("usage")}?id=c-spare`, designer);
      expect(usage.body).toMatchObject({
        whole: true,
        styles: { "c-spare": { documents: 0, complete: true } },
      });

      const refused = await call("POST", route("remove"), designer, {
        ids: ["c-spare"],
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain(
        "Still used on Home. Remove it from that page first."
      );
      expect((await stored(t)).map(entry => entry.id)).toContain("c-spare");

      // A designer who may not read the page is told how many, never which.
      const blind = await holding(t, ...DESIGN);
      const unnamed = await call("POST", route("remove"), blind, {
        ids: ["c-spare"],
      });
      expect(unnamed.status).toBe(400);
      expect(JSON.stringify(unnamed.body)).toContain(
        "Still used on 1 page you can't open."
      );
      expect(JSON.stringify(unnamed.body)).not.toContain("Home");
    });

    /**
     * The routes' class store over the Direct API, with another save of the
     * Single made just before each of the route's first `times` writes: a
     * fixed interleave, not a race. That save renames hero, a style the
     * route does not touch.
     */
    function interleaved(t: TestNextly, times: number) {
      const real = t.nextly as unknown as ClassApi;
      const writes = { count: 0 };
      let renames = 0;
      const api: ClassApi = {
        findSingle: args => real.findSingle(args),
        updateSingle: async args => {
          writes.count += 1;
          if (writes.count <= times) {
            renames += 1;
            const classes = await stored(t);
            await t.nextly.updateSingle({
              slug: SITE_STYLE_SLUG,
              data: {
                classes: classes.map(entry =>
                  entry.id === "c-hero"
                    ? { ...entry, label: `Hero ${renames}` }
                    : entry
                ),
                _overwrite: true,
              },
              overrideAccess: true,
            });
          }
          return real.updateSingle(args);
        },
      };
      const store = siteStyleClassStore(
        { self: { singles: {}, collections: {} }, user: null } as never,
        api
      );
      return { store, writes };
    }

    it("locks a style when another save lands first, keeping that save's change", async () => {
      const { t } = await boot();
      const { store, writes } = interleaved(t, 1);
      const answer = await lockSharedStyle(
        routeRequest({ classId: "c-spare", locked: true }),
        store,
        new Set()
      );
      expect(answer.status).toBe(200);
      // Refused once as made from a replaced version, then made again.
      expect(writes.count).toBe(2);
      expect(await stored(t)).toEqual([
        lockedCard,
        { ...hero, label: "Hero 1" },
        { ...spare, locked: true },
      ]);
    });

    it("removes a style when another save lands first, keeping that save's change", async () => {
      const { t } = await boot();
      const { store, writes } = interleaved(t, 1);
      // Each walk notes hero's stored label as it runs, so the second walk
      // is seen to come after the other save rather than merely to happen.
      const heroLabels: unknown[] = [];
      const stillUsed = {
        uses: vi.fn(async (_ids: readonly string[]) => {
          heroLabels.push(
            (await stored(t)).find(entry => entry.id === "c-hero")?.label
          );
          return [];
        }),
        firstReadable: async () => undefined,
      };
      const answer = await removeSharedStyles(
        routeRequest({ ids: ["c-spare"] }),
        store,
        NOTHING_USED,
        new Set(),
        stillUsed
      );
      expect(answer.status).toBe(200);
      expect(writes.count).toBe(2);
      expect(await stored(t)).toEqual([
        lockedCard,
        { ...hero, label: "Hero 1" },
      ]);
      // The stored documents are walked once per attempt: a page saved
      // between the two may use the style without the index counting it.
      expect(stillUsed.uses.mock.calls.map(call => call[0])).toEqual([
        ["c-spare"],
        ["c-spare"],
      ]);
      expect(heroLabels).toEqual([undefined, "Hero 1"]);
    });

    it(
      "refuses a removal whose check of the stored pages outlasts the removal's time box, removing nothing",
      async () => {
        const { t } = await boot();
        const { store, writes } = interleaved(t, 0);
        let handed: AbortSignal | undefined;
        // A stored-page read that stalls: the walk never answers on its own.
        const stillUsed = {
          uses: (_ids: readonly string[], signal?: AbortSignal) => {
            handed = signal;
            return new Promise<never>(() => undefined);
          },
          firstReadable: async () => undefined,
        };
        const started = Date.now();
        await expect(
          removeSharedStyles(
            routeRequest({ ids: ["c-spare"] }),
            store,
            NOTHING_USED,
            new Set(),
            stillUsed
          )
        ).rejects.toMatchObject({
          code: "CONFLICT",
          publicMessage: USES_NOT_CHECKED_MESSAGE,
        });
        // Answered at the box, not held by the read.
        expect(Date.now() - started).toBeLessThan(REMOVAL_COUNT_MS + 3_000);
        // The walk was told to stop, and nothing was written.
        expect(handed?.aborted).toBe(true);
        expect(writes.count).toBe(0);
        expect(await stored(t)).toEqual([lockedCard, hero, spare]);
      },
      REMOVAL_COUNT_MS + 30_000
    );

    it("refuses a lock as stale after three writes when the Single keeps changing, storing nothing of it", async () => {
      const { t } = await boot();
      const { store, writes } = interleaved(t, Number.POSITIVE_INFINITY);
      await expect(
        lockSharedStyle(
          routeRequest({ classId: "c-spare", locked: true }),
          store,
          new Set()
        )
      ).rejects.toMatchObject({ code: "STALE_VERSION", statusCode: 409 });
      expect(writes.count).toBe(3);
      // Every other save is kept; the lock is not.
      expect(await stored(t)).toEqual([
        lockedCard,
        { ...hero, label: "Hero 3" },
        spare,
      ]);
    });

    it("refuses a page that adds a class the site does not define, and keeps one it already held", async () => {
      const { t } = await boot();
      const added = t.nextly.create({
        collection: "pages",
        data: {
          title: "New",
          slug: "new",
          content: pageOf([text("a", { classes: ["c-missing"] })]),
        },
        overrideAccess: true,
      });
      await expect(added).rejects.toMatchObject({
        publicData: {
          errors: [expect.objectContaining({ code: "unknown-class" })],
        },
      });

      // A page holding `spare` after the library dropped it: the page's
      // reference is to a class the site lacks. Dropped while nothing uses
      // it, since a removal is refused while a page does, then planted in the
      // page's stored row past every check, as a page stored before the
      // removal rules existed holds it.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { classes: [lockedCard, hero], _overwrite: true },
        overrideAccess: true,
      });
      const created = await t.nextly.create({
        collection: "pages",
        data: { title: "Old", slug: "old", content: pageOf([text("a")]) },
        overrideAccess: true,
      });
      await plantContent(
        t,
        String(created.item.id),
        pageOf([text("a", { classes: ["c-spare"] })])
      );
      const kept = await t.nextly.update({
        collection: "pages",
        id: String(created.item.id),
        data: {
          title: "Old, renamed",
          content: pageOf([text("a", { classes: ["c-spare"] })]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      expect(kept.item).toMatchObject({ title: "Old, renamed" });
    });

    describe("text styles", () => {
      const eyebrow = {
        id: "t-eyebrow",
        slug: "eyebrow",
        label: "Eyebrow",
        orderIndex: 3,
        role: "text",
        styles: {
          base: { base: { fontSize: "12px", textTransform: "uppercase" } },
        },
      };
      const following = {
        tokens: [],
        siteText: { h1: { fontSize: "40px", textStyle: "t-eyebrow" } },
      };

      /** The site above, plus "Eyebrow" with Heading 1 following it. */
      async function bootWithEyebrow() {
        const booted = await boot();
        await booted.t.nextly.updateSingle({
          slug: SITE_STYLE_SLUG,
          data: {
            classes: [lockedCard, hero, spare, eyebrow],
            tokens: following,
            _overwrite: true,
          },
          overrideAccess: true,
        });
        return booted;
      }

      it("refuses removing a text style a Site text row follows, by the route and by a save, naming the row", async () => {
        const { t, tick } = await bootWithEyebrow();
        await tick();
        const designer = await holding(t, ...DESIGN);
        const byRoute = await call("POST", route("remove"), designer, {
          ids: ["t-eyebrow"],
        });
        expect(byRoute.status).toBe(400);
        expect(JSON.stringify(byRoute.body)).toContain('"code":"IN_USE"');
        expect(JSON.stringify(byRoute.body)).toContain(
          "Eyebrow is used by Site text: Heading 1."
        );
        const bySave = await call("PATCH", SINGLE, designer, {
          classes: [lockedCard, hero, spare],
          _overwrite: true,
        });
        expect(bySave.status).toBe(400);
        expect(JSON.stringify(bySave.body)).toContain(
          "Eyebrow is used by Site text: Heading 1."
        );
        expect((await stored(t)).map(entry => entry.id)).toContain("t-eyebrow");

        // Pointing the row elsewhere in the same save lets it go.
        const moved = await call("PATCH", SINGLE, designer, {
          classes: [lockedCard, hero, spare],
          tokens: { tokens: [], siteText: { h1: { fontSize: "40px" } } },
          _overwrite: true,
        });
        expect(moved.status).toBe(200);
        expect((await stored(t)).map(entry => entry.id)).not.toContain(
          "t-eyebrow"
        );
      });

      it("locks a text style as a shared style, and the lock holds it against removal", async () => {
        const { t, tick } = await bootWithEyebrow();
        await tick();
        const keeper = await holding(
          t,
          ...DESIGN,
          "lock-page-builder-shared-styles"
        );
        const lock = await call("POST", route("lock"), keeper, {
          classId: "t-eyebrow",
          locked: true,
        });
        expect(lock.status).toBe(200);
        const removal = await call("POST", route("remove"), keeper, {
          ids: ["t-eyebrow"],
        });
        expect(removal.status).toBe(409);
        expect(JSON.stringify(removal.body)).toContain("Eyebrow is locked.");
      });

      it("refuses a role that may not manage the site's design", async () => {
        const { t } = await bootWithEyebrow();
        const reader = await holding(t, "read-site-style");
        const removal = await call("POST", route("remove"), reader, {
          ids: ["t-eyebrow"],
        });
        expect(removal.status).toBe(403);
        const change = await call("PATCH", SINGLE, reader, {
          classes: [lockedCard, hero, spare, { ...eyebrow, label: "Kicker" }],
          _overwrite: true,
        });
        expect(change.status).toBe(403);
        expect(
          (await stored(t)).find(entry => entry.id === "t-eyebrow")
        ).toMatchObject({
          label: "Eyebrow",
        });
      });

      it("keeps a text style through a save, and refuses one holding a colour", async () => {
        const { t } = await bootWithEyebrow();
        const designer = await holding(t, ...DESIGN);
        const renamed = await call("PATCH", SINGLE, designer, {
          classes: [lockedCard, hero, spare, { ...eyebrow, label: "Kicker" }],
          _overwrite: true,
        });
        expect(renamed.status).toBe(200);
        expect(
          (await stored(t)).find(entry => entry.id === "t-eyebrow")
        ).toMatchObject({
          label: "Kicker",
          role: "text",
        });
        const coloured = await call("PATCH", SINGLE, designer, {
          classes: [
            lockedCard,
            hero,
            spare,
            {
              ...eyebrow,
              styles: {
                base: { base: { fontSize: "12px", color: "#ff0000" } },
              },
            },
          ],
          _overwrite: true,
        });
        expect(coloured.status).toBe(400);
        expect(JSON.stringify(coloured.body)).toContain(
          '"color\\" is not typography'
        );
      });
    });
  }
);

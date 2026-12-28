/**
 * Variables over HTTP, on a real site: the usage read counts the pages and
 * shared styles naming a variable, and says when it is a floor; a variable in
 * use is refused removal on the remove route and on a whole-section write of
 * the site style alike; the stored pages are read again rather than an index
 * zero trusted; once nothing uses it, it is removed; a page may not add a
 * reference to a variable the site does not define; and a role that may read
 * Design but not change it is refused every variable change, on the Single's
 * write and the remove route alike, while it can still read them.
 */

import { randomUUID } from "node:crypto";

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  DEFAULT_LIMITS,
  DOCUMENT_FORMAT_VERSION,
  dtcgToTokens,
  NEXTLY_EXTENSION,
  resolverToTokens,
  tokensToDtcg,
  tokensToResolver,
} from "@nextlyhq/blocks-engine";
import { getCachedNextly, type PluginDefinition } from "@nextlyhq/plugin-sdk";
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
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import {
  REMOVAL_COUNT_MS,
  USES_NOT_CHECKED_MESSAGE,
  type StoredDocuments,
} from "../shared-style-rescan";
import type { SharedStyleUsageSource } from "../shared-styles-routes";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import { USAGE_BACKFILL_JOB } from "../usage-backfill-job";
import {
  removeVariables,
  siteStyleVariableStore,
  variableRemovalChecks,
} from "../variables-routes";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
/** Where the variable usage index's rows live. */
const TOKEN_ROWS = "page_builder__token_usage";
/** Where the usage backfill records its run. */
const RUNS = "page_builder__usage_runs";

/** A colour variable the site added, by id. */
const variable = (id: string, label: string) => ({
  id,
  name: `color.${id.replace(/^t-/, "")}`,
  label,
  kind: "color",
  values: { light: "#123456" },
});
/** A stored variable, with or without a dark value. */
type StoredVariable = Omit<ReturnType<typeof variable>, "values"> & {
  values: { light: string; dark?: string };
};
const accent = variable("t-accent", "Accent");
const styled = variable("t-styled", "Styled");
const spare = variable("t-spare", "Spare");

/** A shared style whose own colour is `styled`. */
const card = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 0,
  styles: { base: { base: { color: { $token: "t-styled" } } } },
};

/** A page whose one heading's colour names `identity`, or nothing. */
const pageUsing = (identity?: string) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "a",
      type: "core/heading",
      version: 1,
      props: { text: "a", level: 2 },
      ...(identity === undefined
        ? {}
        : { styles: { base: { base: { color: { $token: identity } } } } }),
    },
  ],
});

/** Words taking the site colour `identity`, or the text's own colour. */
const wordsIn = (identity?: string) => ({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          {
            type: "text",
            text: "Words",
            format: 0,
            style:
              identity === undefined ? "" : `color: site-color(${identity});`,
          },
        ],
      },
    ],
  },
});

/** A passage whose words, and whose binding's fallback, take these colours. */
const passageOf = (words?: string, fallback?: string) => ({
  id: "words",
  type: "core/rich-text",
  version: 1,
  props: { content: wordsIn(words) },
  ...(fallback === undefined
    ? {}
    : {
        bindings: { content: { $bind: "intro", fallback: wordsIn(fallback) } },
      }),
});

/** A collection with a passage of its own, which a block's can be bound to. */
const ARTICLES = "articles";
const articles = {
  slug: ARTICLES,
  fields: [
    { name: "title", type: "text" },
    { name: "intro", type: "richText" },
    { name: "content", type: BLOCKS_TYPE },
  ],
};

/** A page whose one box's shadow names `property` through `var()`. */
const pageWithShadow = (property: string) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "a",
      type: "core/box",
      version: 1,
      props: {},
      styles: {
        base: { base: { boxShadow: `0 1px 2px var(${property})` } },
      },
    },
  ],
});

/** A shadow variable whose value names `property` through `var()`. */
const lift = (property: string) => ({
  id: "t-lift",
  name: "shadow.lift",
  label: "Lift",
  kind: "shadow",
  values: { light: `0 1px 2px var(${property})` },
});

/**
 * A page past the walk's node bound, so the index cannot read it whole, whose
 * last node, the one past the bound, is `last`.
 */
const oversizedEndingIn = (last: object) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    ...Array.from({ length: DEFAULT_LIMITS.maxNodes }, (_, at) => ({
      id: `n${at}`,
      type: "core/heading",
      version: 1,
      props: { text: "a", level: 2 },
    })),
    last,
  ],
});

/** Such a page whose last node's own colour names `identity`, or nothing. */
const oversizedUsing = (identity?: string) =>
  oversizedEndingIn(pageUsing(identity).nodes[0]);

/** A collection whose blocks sit in a field under a named group. */
const LANDING = "landing";
const landing = {
  slug: LANDING,
  fields: [
    { name: "title", type: "text" },
    {
      name: "hero",
      type: "group",
      fields: [{ name: "body", type: BLOCKS_TYPE }],
    },
  ],
};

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

/** The context a plugin's `init` is handed, which `onMigrate` is handed too. */
type PluginContextOf = Parameters<NonNullable<PluginDefinition["init"]>>[0];

/** The slice of the Direct API the remove route's store reads and writes. */
type VariableApi = Parameters<typeof siteStyleVariableStore>[1];

/**
 * The usage index's answer, and the stored documents, of a site whose
 * variables no page uses. The index and the rescan are driven over HTTP
 * above; these cases are about the Single's write and the shared styles.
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
const NO_DOCUMENTS: StoredDocuments = {
  collections: async () => [],
  singles: async () => [],
  rowsAfter: async () => ({ items: [], hasNext: false }),
  rowsForms: async () => new Map(),
  singleForms: async () => [],
};

/** The removal's checks over those: the shared styles are the site's own. */
const CHECKS = variableRemovalChecks({
  usage: NOTHING_USED,
  blocks: () => [],
  documents: async () => NO_DOCUMENTS,
  limits: DEFAULT_LIMITS,
  pathOf: id => id,
});

describe.each(getConfiguredTestDialects())(
  "variables (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /**
     * A site storing three variables and a shared style naming one, with any
     * collections of its own beside the page builder's.
     */
    async function boot(collections: unknown[] = []) {
      const built = pageBuilder();
      // The plugin's own context, as `nextly migrate` hands its `onMigrate`:
      // the one `init` is handed, kept as it is.
      let context: PluginContextOf | undefined;
      const plugin: PluginDefinition = {
        ...built,
        init: ctx => {
          context = ctx;
          return built.init?.(ctx);
        },
      };
      current = await createTestNextly({
        dialect,
        plugins: [plugin],
        seedPublic: true,
        ...(collections.length === 0
          ? {}
          : { collections: collections as never[] }),
      });
      const t = current;
      // The site's first user is its owner, granted everything. Made first, so
      // every person below holds only what the test gives them.
      await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      // As nobody, which the Single's guard trusts: the fixture, not the
      // behaviour under test.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: { tokens: [accent, styled, spare] },
          classes: [card],
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const contextOf = (): PluginContextOf => {
        if (context === undefined)
          throw new Error("the plugin never initialised");
        return context;
      };
      return { t, tick: backfillTick(plugin), plugin, contextOf };
    }

    let people = 0;
    let roles = 0;

    /** A signed-in person holding exactly the permissions named. */
    async function holding(t: TestNextly, ...slugs: string[]): Promise<string> {
      people += 1;
      const created = await t.nextly.users.create({
        email: `variables-${people}@example.com`,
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
          name: `Variables ${roles}`,
          slug: `v-${roles}`,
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
      `plugins/${PAGE_BUILDER_PLUGIN_NAME}/variables/${sub}`;
    const SINGLE = `singles/${SITE_STYLE_SLUG}`;
    const DESIGN = [
      "read-site-style",
      "update-site-style",
      ...PAGE_EDITOR_PERMISSIONS,
    ];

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

    /** The stored variables' ids, read as the system. */
    async function storedIds(t: TestNextly): Promise<string[]> {
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const raw = doc?.tokens;
      const section = (typeof raw === "string" ? JSON.parse(raw) : raw) as
        | { tokens?: { id?: string }[] }
        | undefined;
      return (section?.tokens ?? []).map(entry => String(entry.id));
    }

    it("counts a variable's pages and shared styles, as a floor until every page is counted", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      const reader = await holding(t, "read-site-style", "read-pages");
      const usage = `${route("usage")}?id=t-accent&id=t-styled&id=t-spare`;

      const early = await call("GET", usage, reader);
      expect(early.status).toBe(200);
      expect(early.body).toMatchObject({
        whole: false,
        mayCount: false,
        variables: { "t-accent": { documents: 1, complete: false } },
      });

      await tick();
      expect((await call("GET", usage, reader)).body).toMatchObject({
        whole: true,
        variables: {
          "t-accent": {
            documents: 1,
            byKind: { pages: 1, components: 0, patterns: 0, layouts: 0 },
            sharedStyles: [],
            complete: true,
          },
          "t-styled": { documents: 0, sharedStyles: ["c-card"] },
          "t-spare": { documents: 0, sharedStyles: [], complete: true },
        },
      });

      // Where it is used: the shared style first, then the readable pages.
      const where = await call(
        "GET",
        `${route("where-used")}?id=t-styled`,
        reader
      );
      expect(where.body).toMatchObject({
        items: [
          {
            id: "c-card",
            title: "Card",
            collection: SITE_STYLE_SLUG,
            kind: "shared-style",
          },
        ],
        meta: { total: 1, hiddenCount: 0 },
      });
      const home = await call(
        "GET",
        `${route("where-used")}?id=t-accent`,
        reader
      );
      expect(home.body).toMatchObject({
        items: [{ title: "Home", collection: "pages", kind: "pages" }],
      });

      // A caller who may not read Design is refused the counts.
      const outsider = await holding(t, "read-pages");
      expect((await call("GET", usage, outsider)).status).toBe(403);
    });

    it("removes an unused variable on a site no scheduler counted, counting the pages in the request", async () => {
      const { t } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      // CONTROL: nothing has counted the page, so the index is not whole and
      // a removal has to count before it can judge.
      const before = await call(
        "GET",
        `${route("usage")}?id=t-spare`,
        designer
      );
      expect(before.body).toMatchObject({ whole: false });

      const removed = await call("POST", route("remove"), designer, {
        ids: ["t-spare"],
      });
      expect(removed.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);
      // The removal's own count left every page counted.
      const after = await call(
        "GET",
        `${route("usage")}?id=t-accent`,
        designer
      );
      expect(after.body).toMatchObject({
        whole: true,
        variables: { "t-accent": { documents: 1, complete: true } },
      });
    });

    it("refuses a used variable on a site no scheduler counted, once the request has counted the pages", async () => {
      const { t } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const refused = await call("POST", route("remove"), designer, {
        ids: ["t-accent"],
      });
      // Refused as in use, on the count the request made, not as uncounted.
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('"code":"IN_USE"');
      expect(JSON.stringify(refused.body)).toContain(
        "Accent is used on 1 document."
      );
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);
    });

    it("counts the pages left uncounted after a migrate, and a second count at once stops quietly", async () => {
      const { t, plugin, contextOf } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const usage = () =>
        call("GET", `${route("usage")}?id=t-accent`, designer);
      // CONTROL: nothing has counted the page yet.
      expect((await usage()).body).toMatchObject({ whole: false });

      // Two migrates' hooks at once, as two deploys, or a deploy beside a
      // running app, can run them: neither fails, and the pages are counted.
      const onMigrate = plugin.onMigrate;
      if (onMigrate === undefined) throw new Error("no onMigrate declared");
      await Promise.all([
        onMigrate(contextOf(), { applied: 0 }),
        onMigrate(contextOf(), { applied: 0 }),
      ]);
      expect((await usage()).body).toMatchObject({
        whole: true,
        variables: { "t-accent": { documents: 1, complete: true } },
      });
    });

    it("counts the pages left uncounted after an install, as after a migrate", async () => {
      const { t, plugin, contextOf } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const usage = () =>
        call("GET", `${route("usage")}?id=t-accent`, designer);
      // CONTROL: nothing has counted the page yet.
      expect((await usage()).body).toMatchObject({ whole: false });

      // A first deploy migrates before the plugin is installed, which skips
      // its `onMigrate`: the install counts the pages instead.
      const onInstall = plugin.onInstall;
      if (onInstall === undefined) throw new Error("no onInstall declared");
      await onInstall(contextOf());
      expect((await usage()).body).toMatchObject({
        whole: true,
        variables: { "t-accent": { documents: 1, complete: true } },
      });
    });

    describe("where the index cannot become whole", () => {
      it("removes a variable an oversized page does not use, and refuses one used past the walk's bound, naming the page", async () => {
        const { t, tick } = await boot();
        const created = await t.nextly.create({
          collection: "pages",
          data: { title: "Big", slug: "big", content: pageUsing() },
          overrideAccess: true,
        });
        // Larger than any page the editor saves: stored past its checks.
        await plantContent(
          t,
          String(created.item.id),
          oversizedUsing("t-accent")
        );
        await tick();
        const designer = await holding(t, ...DESIGN, "read-pages");
        // CONTROL: every page walked, and the index still cannot be whole.
        expect(
          (await call("GET", `${route("usage")}?id=t-spare`, designer)).body
        ).toMatchObject({ whole: false });

        const removed = await call("POST", route("remove"), designer, {
          ids: ["t-spare"],
        });
        expect(removed.status).toBe(200);
        expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);

        const refused = await call("POST", route("remove"), designer, {
          ids: ["t-accent"],
        });
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain('"code":"IN_USE"');
        expect(JSON.stringify(refused.body)).toContain(
          "Accent is used on Big."
        );
        expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);
      });

      it("refuses removing a colour only words past the walk's bound take, on both writes, and says so to the clean-up", async () => {
        const { t, tick } = await boot();
        const created = await t.nextly.create({
          collection: "pages",
          data: { title: "Big", slug: "big", content: pageUsing() },
          overrideAccess: true,
        });
        await plantContent(
          t,
          String(created.item.id),
          oversizedEndingIn(passageOf("t-accent"))
        );
        await tick();
        const designer = await holding(t, ...DESIGN, "read-pages");
        // CONTROL: the index counts no use of it, and says it is not whole.
        expect(
          (await call("GET", `${route("usage")}?id=t-accent`, designer)).body
        ).toMatchObject({
          whole: false,
          variables: { "t-accent": { documents: 0 } },
        });

        const removed = await call("POST", route("remove"), designer, {
          ids: ["t-accent"],
        });
        // A whole-section save leaving it out, as the panel or an undo makes.
        const section = await call("PATCH", SINGLE, designer, {
          tokens: { tokens: [styled, spare] },
          _overwrite: true,
        });
        // Only the route names the page: it knows the caller may open it.
        for (const [refused, where] of [
          [removed, "Big"],
          [section, "1 page"],
        ] as const) {
          expect(refused.status).toBe(400);
          expect(JSON.stringify(refused.body)).toContain('"code":"IN_USE"');
          expect(JSON.stringify(refused.body)).toContain(
            `Accent is used on ${where}.`
          );
        }

        // What the clean-up asks before it calls a variable unused.
        expect(
          (
            await call(
              "GET",
              `${route("uncounted")}?id=t-accent&id=t-spare`,
              designer
            )
          ).body
        ).toEqual({ checked: true, used: ["t-accent"] });
        expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);
      });

      it("refuses a variable a block under a named group uses, naming the page, and removes one it does not", async () => {
        const { t, tick } = await boot([landing]);
        await t.nextly.create({
          collection: LANDING,
          data: { title: "Pricing", hero: { body: pageUsing("t-accent") } },
          overrideAccess: true,
        } as never);
        await tick();
        const designer = await holding(t, ...DESIGN, `read-${LANDING}`);
        // CONTROL: the group's blocks are out of the index's reach.
        expect(
          (await call("GET", `${route("usage")}?id=t-accent`, designer)).body
        ).toMatchObject({ whole: false });

        const refused = await call("POST", route("remove"), designer, {
          ids: ["t-accent"],
        });
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain('"code":"IN_USE"');
        expect(JSON.stringify(refused.body)).toContain(
          "Accent is used on Pricing."
        );

        const removed = await call("POST", route("remove"), designer, {
          ids: ["t-spare"],
        });
        expect(removed.status).toBe(200);
        expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);
      });

      it("refuses a removal, naming the page, where a page the index does not cover cannot be read", async () => {
        const { t, tick } = await boot([landing]);
        await t.nextly.create({
          collection: LANDING,
          data: { title: "About", hero: { body: pageUsing() } },
          overrideAccess: true,
        } as never);
        const pricing = await t.nextly.create({
          collection: LANDING,
          data: { title: "Pricing", hero: { body: pageUsing() } },
          overrideAccess: true,
        } as never);
        const pricingId = String(pricing.item.id);
        await tick();
        const designer = await holding(t, ...DESIGN, `read-${LANDING}`);

        // The database fails the system's read of that one page; the
        // caller's read of its title, a different query, still answers.
        const direct = await getCachedNextly();
        const findByID = direct.findByID.bind(direct);
        const failing = vi
          .spyOn(direct, "findByID")
          .mockImplementation(async args =>
            (args as { collection?: string; id?: unknown }).collection ===
              LANDING && String((args as { id?: unknown }).id) === pricingId
              ? Promise.reject(new Error("the read failed"))
              : findByID(args as never)
          );
        try {
          const refused = await call("POST", route("remove"), designer, {
            ids: ["t-spare"],
          });
          expect(refused.status).toBe(409);
          expect(JSON.stringify(refused.body)).toContain(
            "Pricing could not be read to check whether it uses the variable"
          );
          expect(JSON.stringify(refused.body)).not.toContain("IN_USE");
        } finally {
          failing.mockRestore();
        }
        expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);

        // CONTROL: read again, the same page lets the removal through.
        const removed = await call("POST", route("remove"), designer, {
          ids: ["t-spare"],
        });
        expect(removed.status).toBe(200);
      });
    });

    it("refuses removing a variable in use on every path, and removes it once nothing uses it", async () => {
      const { t, tick } = await boot();
      const created = await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      const designer = await holding(t, ...DESIGN);
      const remove = (ids: string[]) =>
        call("POST", route("remove"), designer, { ids });

      await tick();
      // CONTROL: the index now reads as whole, so what follows is the count's
      // answer and not a site that never could be.
      const usage = await call("GET", `${route("usage")}?id=t-spare`, designer);
      expect(usage.body).toMatchObject({ whole: true });

      const onPage = await remove(["t-accent"]);
      expect(onPage.status).toBe(400);
      expect(JSON.stringify(onPage.body)).toContain('"code":"IN_USE"');
      expect(JSON.stringify(onPage.body)).toContain(
        "Accent is used on 1 document."
      );
      const byStyle = await remove(["t-styled"]);
      expect(byStyle.status).toBe(400);
      expect(JSON.stringify(byStyle.body)).toContain(
        "Styled is used by the shared style Card."
      );

      // The Variables panel's whole-section save, or an undo, dropping it.
      const section = await call("PATCH", SINGLE, designer, {
        tokens: { tokens: [styled, spare] },
        _overwrite: true,
      });
      expect(section.status).toBe(400);
      expect(JSON.stringify(section.body)).toContain('"code":"IN_USE"');
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);

      // CONTROL: the same save keeping every variable is not refused.
      const kept = await call("PATCH", SINGLE, designer, {
        tokens: { tokens: [{ ...accent, label: "Accent 2" }, styled, spare] },
        _overwrite: true,
      });
      expect(kept.status).toBe(200);

      // The page stops using it; its save updates the index.
      await t.nextly.update({
        collection: "pages",
        id: String(created.item.id),
        data: { content: pageUsing(), _overwrite: true },
        overrideAccess: true,
      });
      const gone = await remove(["t-accent", "t-spare"]);
      expect(gone.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-styled"]);
    });

    /** The stored tokens section, read as the system, as JSON to compare. */
    async function storedSection(t: TestNextly): Promise<string> {
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const raw = doc?.tokens;
      return JSON.stringify(typeof raw === "string" ? JSON.parse(raw) : raw);
    }

    it("refuses every variable change to a role that may read Design but not change it, and lets it read", async () => {
      const { t, tick } = await boot();
      // Whole, so a removal below is judged on who asks and not refused as
      // not counted yet.
      await tick();
      const reader = await holding(t, "read-site-style");
      const designer = await holding(t, ...DESIGN);

      // The Variables panel's whole-section save, as each action makes it,
      // each built from the set as the previous accepted step left it.
      let shown: StoredVariable[] = [accent, styled, spare];
      const added = variable("t-added", "Added");
      const steps: [string, StoredVariable[]][] = [];
      const step = (name: string, next: StoredVariable[]) => {
        steps.push([name, next]);
        shown = next;
      };
      step("adds a variable", [...shown, added]);
      step(
        "changes a value",
        shown.map(entry =>
          entry.id === "t-accent"
            ? { ...entry, values: { light: "#654321" } }
            : entry
        )
      );
      step(
        "sets a dark value",
        shown.map(entry =>
          entry.id === "t-spare"
            ? { ...entry, values: { light: "#123456", dark: "#abcdef" } }
            : entry
        )
      );
      step(
        "clears the dark value",
        shown.map(entry =>
          entry.id === "t-spare"
            ? { ...entry, values: { light: "#123456" } }
            : entry
        )
      );
      step(
        "removes a variable nothing uses",
        shown.filter(entry => entry.id !== "t-added")
      );

      for (const [name, tokens] of steps) {
        const before = await storedSection(t);
        const body = { tokens: { tokens }, _overwrite: true };
        const refused = await call("PATCH", SINGLE, reader, body);
        expect(refused.status, `the reader ${name}`).toBe(403);
        expect(await storedSection(t), `the reader ${name}`).toBe(before);
        // CONTROL: the same save by a Design manager is stored, so the
        // refusal above is about who asked and not about the save.
        const accepted = await call("PATCH", SINGLE, designer, body);
        expect(accepted.status, `the designer ${name}`).toBe(200);
        expect(
          JSON.parse(await storedSection(t)),
          `the designer ${name}`
        ).toMatchObject({ tokens });
      }

      // The remove route declares Design's update: refused before its write.
      const removal = { ids: ["t-spare"] };
      const routeRefused = await call("POST", route("remove"), reader, removal);
      expect(routeRefused.status).toBe(403);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);
      // CONTROL: the same removal by a Design manager goes ahead.
      const routeRemoved = await call(
        "POST",
        route("remove"),
        designer,
        removal
      );
      expect(routeRemoved.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);

      // Still read, so the panel can show the variables read-only: the
      // Single itself and how widely each is used.
      const read = await call("GET", SINGLE, reader);
      expect(read.status).toBe(200);
      // SQLite hands the section back as text, so it is matched as text.
      expect(JSON.stringify(read.body)).toContain("t-styled");
      const usage = await call("GET", `${route("usage")}?id=t-styled`, reader);
      expect(usage.status).toBe(200);
      expect(usage.body).toMatchObject({
        variables: { "t-styled": { sharedStyles: ["c-card"] } },
      });
    });

    it("cleans up unused colours, keeping one a page started using since the list was read, naming where", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      // CONTROL: the panel lists both as unused when the clean-up opens.
      const listed = await call(
        "GET",
        `${route("usage")}?id=t-spare&id=t-accent`,
        designer
      );
      expect(listed.body).toMatchObject({
        variables: {
          "t-spare": { documents: 0 },
          "t-accent": { documents: 0 },
        },
      });
      // Then a page starts using Accent, before the author confirms.
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });

      const cleaned = await call("POST", route("clean-up"), designer, {
        ids: ["t-spare", "t-accent"],
      });
      expect(cleaned.status).toBe(200);
      // Counted first in the request, as no scheduler counted the page.
      expect(cleaned.body).toMatchObject({
        item: {
          removed: ["t-spare"],
          kept: [
            {
              id: "t-accent",
              name: "Accent",
              reason: "Accent is used on 1 document.",
            },
          ],
        },
      });
      // What went, as stored, for the editor's Undo to put back exactly.
      expect(cleaned.body).toMatchObject({
        item: {
          taken: [{ id: "t-spare", entry: spare, at: 2, orderAt: null }],
          section: { tokens: [accent, styled] },
        },
      });
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);
    });

    it("never leaves a page using a colour the clean-up removed, when the two race", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const [cleaned, page] = await Promise.allSettled([
        call("POST", route("clean-up"), designer, {
          ids: ["t-spare", "t-accent"],
        }),
        t.nextly.create({
          collection: "pages",
          data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
          overrideAccess: true,
        }),
      ]);
      expect(cleaned.status).toBe("fulfilled");
      const answer =
        cleaned.status === "fulfilled"
          ? cleaned.value
          : { status: 0, body: {} };
      expect(answer.status).toBe(200);
      const stored = await storedIds(t);
      // Spare goes whichever wins: Accent's refusal never rolls it back.
      expect(stored).not.toContain("t-spare");
      if (page.status === "fulfilled") {
        // The page first: Accent is kept, named as in use.
        expect(stored).toContain("t-accent");
        expect(answer.body).toMatchObject({
          item: { removed: ["t-spare"], kept: [{ id: "t-accent" }] },
        });
      } else {
        // The clean-up first: the page is refused its use of what is gone.
        expect(page.reason).toMatchObject({ code: "VALIDATION_ERROR" });
        expect(stored).not.toContain("t-accent");
        expect(answer.body).toMatchObject({
          item: { removed: ["t-spare", "t-accent"], kept: [] },
        });
      }
    });

    it("hides the built-in colours for a Design manager, and refuses it to a role that may read Design but not change it", async () => {
      const { t } = await boot();
      const reader = await holding(t, "read-site-style");
      const designer = await holding(t, ...DESIGN);
      const tokens = [accent, styled, spare];
      const hidden = {
        tokens: { tokens, builtInColoursShown: false },
        _overwrite: true,
      };
      const before = await storedSection(t);
      const refused = await call("PATCH", SINGLE, reader, hidden);
      expect(refused.status).toBe(403);
      expect(await storedSection(t)).toBe(before);
      // CONTROL: the same save by a Design manager is stored, so the refusal
      // above is about who asked and not about the setting.
      const accepted = await call("PATCH", SINGLE, designer, hidden);
      expect(accepted.status).toBe(200);
      expect(JSON.parse(await storedSection(t))).toEqual({
        tokens,
        builtInColoursShown: false,
      });
      // Shown again: the reader is refused that too.
      const shown = { tokens: { tokens }, _overwrite: true };
      const shownRefused = await call("PATCH", SINGLE, reader, shown);
      expect(shownRefused.status).toBe(403);
      expect(JSON.parse(await storedSection(t))).toMatchObject({
        builtInColoursShown: false,
      });
      // Anything but true or false is refused, and nothing is stored.
      const settled = await storedSection(t);
      const malformed = await call("PATCH", SINGLE, designer, {
        tokens: { tokens, builtInColoursShown: "no" },
        _overwrite: true,
      });
      expect(malformed.status).toBe(400);
      expect(JSON.stringify(malformed.body)).toContain(
        "Whether the built-in colours are shown must be true or false."
      );
      expect(await storedSection(t)).toBe(settled);
      // Read by every author who may read Design, so all of them see it.
      const read = await call("GET", SINGLE, reader);
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.body)).toMatch(
        /\\?"builtInColoursShown\\?":false/
      );
    });

    it("stores an import's variables, text styles and Site text in that order, and takes them back in the reverse", async () => {
      // The order the editor's import writes in, against the site's own
      // guards: a text style naming a variable the site doesn't hold is
      // refused, and so is removing a text style a row still follows.
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const fresh = {
        id: "t-fresh",
        name: "font-size.fresh",
        kind: "dimension",
        values: { light: "1.25rem" },
      };
      const eyebrow = {
        id: "ts-eyebrow",
        slug: "eyebrow",
        label: "Eyebrow",
        orderIndex: 0,
        role: "text",
        styles: { base: { base: { fontSize: { $token: "t-fresh" } } } },
      };
      const rows = { h3: { textStyle: "ts-eyebrow" } };
      // The site as booted, which every write keeps beside the import's.
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const read = (raw: unknown): unknown =>
        typeof raw === "string" ? JSON.parse(raw) : raw;
      const site = (read(doc?.tokens) ?? { tokens: [] }) as {
        tokens: unknown[];
      };
      const classes = (read(doc?.classes) ?? []) as unknown[];
      const variables = { ...site, tokens: [...site.tokens, fresh] };
      const write = async (body: Record<string, unknown>) =>
        (await call("PATCH", SINGLE, designer, { ...body, _overwrite: true }))
          .status;
      // Text styles first would be refused: their variable isn't stored yet.
      expect(await write({ classes: [...classes, eyebrow] })).toBe(400);
      expect(await write({ tokens: variables })).toBe(200);
      expect(await write({ classes: [...classes, eyebrow] })).toBe(200);
      expect(await write({ tokens: { ...variables, siteText: rows } })).toBe(
        200
      );
      // Undo, newest first. The text style can't go while a row follows it.
      expect(await write({ classes })).toBe(400);
      expect(await write({ tokens: variables })).toBe(200);
      expect(await write({ classes })).toBe(200);
      expect(await write({ tokens: site })).toBe(200);
    });

    it("stores a shadow another tool's file aliases whole, its layer colour an alias too", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const px = (value: number) => ({ value, unit: "px" });
      const read = dtcgToTokens({
        color: {
          brand: {
            $type: "color",
            $value: {
              colorSpace: "srgb",
              components: [0.2, 0.4, 0.6],
              hex: "#336699",
            },
          },
        },
        shadow: {
          card: {
            $type: "shadow",
            $value: {
              color: "{color.brand}",
              offsetX: px(0),
              offsetY: px(1),
              blur: px(2),
              spread: px(0),
            },
          },
          raised: { $type: "shadow", $value: "{shadow.card}" },
        },
      });
      expect(read.issues).toEqual([]);
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const raw = doc?.tokens;
      const site = ((typeof raw === "string" ? JSON.parse(raw) : raw) ?? {
        tokens: [],
      }) as { tokens: unknown[] };
      const written = await call("PATCH", SINGLE, designer, {
        tokens: { ...site, tokens: [...site.tokens, ...read.tokens] },
        _overwrite: true,
      });
      expect(written.status).toBe(200);
      const stored = JSON.parse(await storedSection(t)) as {
        tokens: { name: string; values: { light: string } }[];
      };
      expect(
        stored.tokens.find(token => token.name === "shadow.raised")?.values
      ).toEqual({ light: "0px 1px 2px 0px #336699" });
    });

    it("stores the usable text styles of a file whose other text style holds a value the site refuses", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const style = (id: string, size: string) => ({
        id,
        slug: id,
        label: id,
        orderIndex: 0,
        role: "text",
        styles: { base: { base: { fontSize: size } } },
      });
      const file = tokensToDtcg(
        { tokens: [] },
        { textStyles: [style("good", "1.25rem"), style("odd", "2rem")] }
      ).document;
      // The file as another copy left it: one style's size is no size.
      const own = (file.$extensions as Record<string, Record<string, unknown>>)[
        NEXTLY_EXTENSION
      ] as { textStyles: { styles: unknown }[] };
      (own.textStyles[1] as { styles: unknown }).styles = {
        base: { base: { fontSize: "none" } },
      };
      const read = dtcgToTokens(JSON.parse(JSON.stringify(file)));
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const raw = doc?.classes;
      const classes = ((typeof raw === "string" ? JSON.parse(raw) : raw) ??
        []) as unknown[];
      const written = await call("PATCH", SINGLE, designer, {
        classes: [...classes, ...(read.textStyles ?? [])],
        _overwrite: true,
      });
      expect(written.status).toBe(200);
      const after = await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      });
      const stored = (after as Record<string, unknown> | null)?.classes;
      const ids = (
        (typeof stored === "string" ? JSON.parse(stored) : stored) as {
          id: string;
        }[]
      ).map(entry => entry.id);
      expect(ids).toContain("good");
      expect(ids).not.toContain("odd");
    });

    it("stores dark shadows naming colour variables exactly as exported, through their theme file", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const variables = [
        {
          name: "color.brand",
          kind: "color",
          values: { light: "#336699", dark: "#99bbdd" },
        },
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#111111", dark: "#eeeeee" },
        },
        {
          name: "shadow.raised",
          kind: "shadow",
          values: {
            light:
              "0 1px 2px var(--site-color-brand), inset 0 4px 8px 1px var(--site-color-ink)",
            dark: "0 2px 4px var(--site-color-ink), 0 8px 16px var(--site-color-brand)",
          },
        },
      ];
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const raw = doc?.tokens;
      const site = ((typeof raw === "string" ? JSON.parse(raw) : raw) ?? {
        tokens: [],
      }) as { tokens: unknown[] };
      // Exported as the editor exports, then read back as an import reads.
      const set = { tokens: variables } as Parameters<typeof tokensToDtcg>[0];
      const file = tokensToDtcg(set).document;
      const { resolver } = tokensToResolver(set, "site.tokens.json");
      const read = resolverToTokens(
        JSON.parse(JSON.stringify(resolver)),
        new Map([["site.tokens.json", JSON.parse(JSON.stringify(file))]])
      );
      expect(read.issues).toEqual([]);
      const written = await call("PATCH", SINGLE, designer, {
        tokens: { ...site, tokens: [...site.tokens, ...read.tokens] },
        _overwrite: true,
      });
      expect(written.status).toBe(200);
      const stored = JSON.parse(await storedSection(t)) as {
        tokens: { name: string; values: unknown }[];
      };
      expect(
        stored.tokens.find(token => token.name === "shadow.raised")?.values
      ).toEqual(variables[2]?.values);
    });

    it("refuses a design token import's writes to a role that may read Design but not change it", async () => {
      const { t } = await boot();
      const reader = await holding(t, "read-site-style");
      const designer = await holding(t, ...DESIGN);
      // The two writes an import makes: the variables merged with the
      // site's own design data, and the class list with the file's text
      // styles.
      const tokens = {
        tokens: [
          { ...accent, group: "Brand" },
          styled,
          spare,
          {
            id: "t-roomy",
            name: "space.roomy",
            kind: "dimension",
            fluid: { small: 16, large: 24 },
            values: { light: "clamp(1rem, 0.6087rem + 1.7391vw, 1.5rem)" },
          },
        ],
        siteText: { body: { fontSize: "1.0625rem" } },
        order: ["t-accent"],
        fluidRange: { min: 320, max: 1440 },
        builtInColoursShown: false,
      };
      const textStyle = {
        id: "ts-eyebrow",
        slug: "eyebrow",
        label: "Eyebrow",
        orderIndex: 0,
        role: "text",
        styles: { base: { base: { fontSize: "0.75rem" } } },
      };
      const storedClasses = async () => {
        const doc = (await t.nextly.findSingle({
          slug: SITE_STYLE_SLUG,
          overrideAccess: true,
        })) as Record<string, unknown> | null;
        const raw = doc?.classes;
        return JSON.stringify(typeof raw === "string" ? JSON.parse(raw) : raw);
      };
      const writes = [
        { tokens, _overwrite: true },
        // Composed against the site's classes, as the class writer does.
        { classes: [card, textStyle], _overwrite: true },
      ];
      for (const body of writes) {
        const before = [await storedSection(t), await storedClasses()];
        const refused = await call("PATCH", SINGLE, reader, body);
        expect(refused.status).toBe(403);
        expect([await storedSection(t), await storedClasses()]).toEqual(before);
        // CONTROL: the same write by a Design manager is stored.
        const accepted = await call("PATCH", SINGLE, designer, body);
        expect(accepted.status).toBe(200);
      }
      expect(JSON.parse(await storedSection(t))).toMatchObject(tokens);
      expect(JSON.parse(await storedClasses())).toMatchObject([
        card,
        textStyle,
      ]);
    });

    it("refuses the clean-up to a role that may read Design but not change it", async () => {
      const { t } = await boot();
      const reader = await holding(t, "read-site-style");
      const designer = await holding(t, ...DESIGN);
      const body = { ids: ["t-spare"] };
      const refused = await call("POST", route("clean-up"), reader, body);
      expect(refused.status).toBe(403);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);
      // CONTROL: the same clean-up by a Design manager goes ahead.
      const cleaned = await call("POST", route("clean-up"), designer, body);
      expect(cleaned.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled"]);
    });

    it("refuses removing a variable a stored page still uses though the index counts none", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-spare") },
        overrideAccess: true,
      });
      await tick();
      // The row two interleaved saves can lose, lost here directly.
      const spareRows = {
        and: [{ column: "tokenId", op: "=" as const, value: "t-spare" }],
      };
      const rows = await t.adapter.select(TOKEN_ROWS, { where: spareRows });
      expect(rows.length).toBeGreaterThan(0);
      await t.adapter.delete(TOKEN_ROWS, spareRows);
      const designer = await holding(t, ...DESIGN, "read-pages");
      // CONTROL: the index is whole and counts the variable on nothing, so
      // the refusal below comes from the stored page and not from the index.
      const usage = await call("GET", `${route("usage")}?id=t-spare`, designer);
      expect(usage.body).toMatchObject({
        whole: true,
        variables: { "t-spare": { documents: 0, complete: true } },
      });

      const refused = await call("POST", route("remove"), designer, {
        ids: ["t-spare"],
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain(
        "Still used on Home. Remove it from that page first."
      );
      expect(await storedIds(t)).toContain("t-spare");
    });

    it(
      "refuses a removal whose check of the stored pages stalls past the removal's time box, removing nothing",
      async () => {
        const { t, tick } = await boot();
        await t.nextly.create({
          collection: "pages",
          data: { title: "Home", slug: "home", content: pageUsing() },
          overrideAccess: true,
        });
        await tick();
        const designer = await holding(t, ...DESIGN, "read-pages");
        // CONTROL: the index is whole, so no page is listed or read past it
        // but by the walk of the stored pages, the read stalled below.
        const usage = await call(
          "GET",
          `${route("usage")}?id=t-spare`,
          designer
        );
        expect(usage.body).toMatchObject({ whole: true });

        // The walk's read of the pages' rows never answers: a read stalled on
        // the database. Every other read answers as before.
        const direct = await getCachedNextly();
        const find = direct.find.bind(direct);
        const stalled = vi
          .spyOn(direct, "find")
          .mockImplementation(async args =>
            (args as { collection?: string }).collection === "pages"
              ? new Promise<never>(() => undefined)
              : find(args as never)
          );
        try {
          const started = Date.now();
          const refused = await call("POST", route("remove"), designer, {
            ids: ["t-spare"],
          });
          expect(refused.status).toBe(409);
          expect(JSON.stringify(refused.body)).toContain(
            USES_NOT_CHECKED_MESSAGE
          );
          expect(JSON.stringify(refused.body)).not.toContain("IN_USE");
          // Answered at the box, not held by the read.
          expect(Date.now() - started).toBeLessThan(REMOVAL_COUNT_MS + 3_000);
        } finally {
          stalled.mockRestore();
        }
        expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);

        // CONTROL: with the read answering, the same removal goes through.
        const removed = await call("POST", route("remove"), designer, {
          ids: ["t-spare"],
        });
        expect(removed.status).toBe(200);
      },
      REMOVAL_COUNT_MS + 60_000
    );

    it("refuses removing a colour only words use, wherever the words are, on every path and past a lost index row", async () => {
      const { t, tick } = await boot([articles]);
      const used = [
        variable("t-words", "Words"),
        variable("t-fallback", "Fallback"),
        variable("t-variant", "Variant"),
      ];
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: { tokens: [...used, spare] },
          // Without the one shared style, which names a variable left out here.
          classes: [],
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const pageOf = (...colours: Parameters<typeof passageOf>) => ({
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [passageOf(...colours)],
      });
      const componentOf = (colour?: string) => ({
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "component",
        nodes: [passageOf()],
        exposed: [
          {
            id: "title",
            label: "Title",
            nodeId: "words",
            propPath: "content",
            type: "richText",
          },
        ],
        variants: {
          loud: { label: "Loud", overrides: { title: wordsIn(colour) } },
        },
      });
      const made = async (
        collection: string,
        title: string,
        content: unknown
      ): Promise<string> => {
        const created = await t.nextly.create({
          collection,
          data: {
            title,
            ...(collection === ARTICLES ? {} : { slug: title.toLowerCase() }),
            content,
          },
          overrideAccess: true,
        });
        return String(created.item.id);
      };
      const home = await made(
        ARTICLES,
        "Home",
        pageOf("t-words", "t-fallback")
      );
      const promo = await made("components", "Promo", componentOf("t-variant"));
      await tick();
      const designer = await holding(
        t,
        ...DESIGN,
        `read-${ARTICLES}`,
        "read-components"
      );
      const remove = (id: string) =>
        call("POST", route("remove"), designer, { ids: [id] });

      for (const { id, label } of used) {
        const refused = await remove(id);
        expect(refused.status, label).toBe(400);
        expect(JSON.stringify(refused.body)).toContain(
          `${label} is used on 1 document.`
        );
        // A whole-section save leaving it out, as the panel or an undo makes.
        const section = await call("PATCH", SINGLE, designer, {
          tokens: {
            tokens: [...used.filter(entry => entry.id !== id), spare],
          },
          _overwrite: true,
        });
        expect(section.status, label).toBe(400);
        expect(JSON.stringify(section.body)).toContain('"code":"IN_USE"');
      }

      // The index loses its rows: the stored documents alone now say so.
      for (const { id } of used) {
        await t.adapter.delete(TOKEN_ROWS, {
          and: [{ column: "tokenId", op: "=", value: id }],
        });
      }
      for (const { id, label } of used) {
        const refused = await remove(id);
        expect(refused.status, label).toBe(400);
        expect(JSON.stringify(refused.body)).toContain(
          `Still used on ${id === "t-variant" ? "Promo" : "Home"}.`
        );
      }
      const ids = used.map(entry => entry.id);
      expect(await storedIds(t)).toEqual([...ids, "t-spare"]);

      // CONTROL: the same words in the text's own colour let all three go.
      for (const [collection, id, content] of [
        [ARTICLES, home, pageOf()],
        ["components", promo, componentOf()],
      ] as const) {
        await t.nextly.update({
          collection,
          id,
          data: { content, _overwrite: true },
          overrideAccess: true,
        });
      }
      const gone = await call("POST", route("remove"), designer, { ids });
      expect(gone.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-spare"]);
    });

    /**
     * The remove route's store over the Direct API, with `foreign` saved to
     * the Single just before the route's first write: a fixed interleave,
     * not a race.
     */
    function interleaved(t: TestNextly, foreign: Record<string, unknown>) {
      const real = t.nextly as unknown as VariableApi;
      const writes = { count: 0 };
      const api: VariableApi = {
        findSingle: args => real.findSingle(args),
        updateSingle: async args => {
          writes.count += 1;
          if (writes.count === 1) {
            await t.nextly.updateSingle({
              slug: SITE_STYLE_SLUG,
              data: { ...foreign, _overwrite: true },
              overrideAccess: true,
            });
          }
          return real.updateSingle(args);
        },
      };
      const store = siteStyleVariableStore(
        { self: { singles: {}, collections: {} }, user: null } as never,
        api,
        undefined
      );
      return { store, writes };
    }

    const removeRequest = (ids: string[]) =>
      new Request(`${ORIGIN}/x`, {
        method: "POST",
        body: JSON.stringify({ ids }),
      });

    it("removes a variable when another save adds one first, keeping both changes", async () => {
      const { t } = await boot();
      const added = variable("t-added", "Added");
      const { store, writes } = interleaved(t, {
        tokens: { tokens: [accent, styled, spare, added] },
      });
      const answer = await removeVariables(
        removeRequest(["t-spare"]),
        store,
        new Set(),
        CHECKS
      );
      expect(answer.status).toBe(200);
      // Refused once as made from a replaced version, then made again.
      expect(writes.count).toBe(2);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-added"]);
    });

    it("refuses a removal as in use when a shared style saved first starts using the variable", async () => {
      const { t } = await boot();
      const naming = {
        id: "c-new",
        slug: "new",
        label: "New",
        orderIndex: 1,
        styles: { base: { base: { color: { $token: "t-spare" } } } },
      };
      const { store, writes } = interleaved(t, { classes: [card, naming] });
      await expect(
        removeVariables(removeRequest(["t-spare"]), store, new Set(), CHECKS)
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            {
              path: "t-spare",
              code: "IN_USE",
              message: "Spare is used by the shared style New.",
            },
          ],
        },
      });
      // Judged again on the newest read, so its write was never made.
      expect(writes.count).toBe(1);
      expect(await storedIds(t)).toEqual(["t-accent", "t-styled", "t-spare"]);
    });

    it("fills the variable index for pages the backfill walks again", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: { title: "Home", slug: "home", content: pageUsing("t-accent") },
        overrideAccess: true,
      });
      await tick();
      // A page stored before the variable index counted: its rows absent,
      // and the run marked dirty with a new token, as a failed maintenance
      // write leaves it, so the next pass walks every scope again.
      await t.adapter.delete(TOKEN_ROWS, {
        and: [{ column: "tokenId", op: "=" as const, value: "t-accent" }],
      });
      await t.adapter.update(
        RUNS,
        { token: randomUUID(), dirty: true },
        { and: [{ column: "name", op: "=" as const, value: "usage" }] }
      );
      const reader = await holding(t, "read-site-style");
      const usage = `${route("usage")}?id=t-accent`;
      // CONTROL: the row is gone, so a count of 1 below is the backfill's.
      expect((await call("GET", usage, reader)).body).toMatchObject({
        whole: false,
        variables: { "t-accent": { documents: 0 } },
      });

      await tick();
      expect((await call("GET", usage, reader)).body).toMatchObject({
        whole: true,
        variables: { "t-accent": { documents: 1, complete: true } },
      });
    });

    it("counts a colour only a block's shadow names through var(), refusing its removal until the page stops", async () => {
      const { t, tick } = await boot();
      const created = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: pageWithShadow("--site-t-accent"),
        },
        overrideAccess: true,
      });
      await tick();
      const designer = await holding(t, ...DESIGN, "read-pages");
      const usage = await call(
        "GET",
        `${route("usage")}?id=t-accent`,
        designer
      );
      expect(usage.body).toMatchObject({
        whole: true,
        variables: { "t-accent": { documents: 1, complete: true } },
      });

      const refused = await call("POST", route("remove"), designer, {
        ids: ["t-accent"],
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('"code":"IN_USE"');
      expect(JSON.stringify(refused.body)).toContain(
        "Accent is used on 1 document."
      );
      expect(await storedIds(t)).toContain("t-accent");

      // The page stops naming it; its save updates the index.
      await t.nextly.update({
        collection: "pages",
        id: String(created.item.id),
        data: { content: pageUsing(), _overwrite: true },
        overrideAccess: true,
      });
      const removed = await call("POST", route("remove"), designer, {
        ids: ["t-accent"],
      });
      expect(removed.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-styled", "t-spare"]);
    });

    it("refuses removing a colour a shadow variable names, and removes the two together", async () => {
      const { t, tick } = await boot();
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: { tokens: [accent, styled, spare, lift("--site-t-accent")] },
          _overwrite: true,
        },
        overrideAccess: true,
      });
      await tick();
      const designer = await holding(t, ...DESIGN, "read-pages");

      const refused = await call("POST", route("remove"), designer, {
        ids: ["t-accent"],
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain(
        "Accent is used by the variable Lift."
      );
      // The whole-section save dropping it alone, likewise.
      const section = await call("PATCH", SINGLE, designer, {
        tokens: { tokens: [styled, spare, lift("--site-t-accent")] },
        _overwrite: true,
      });
      expect(section.status).toBe(400);
      expect(JSON.stringify(section.body)).toContain('"code":"IN_USE"');
      expect(await storedIds(t)).toEqual([
        "t-accent",
        "t-styled",
        "t-spare",
        "t-lift",
      ]);

      const both = await call("POST", route("remove"), designer, {
        ids: ["t-accent", "t-lift"],
      });
      expect(both.status).toBe(200);
      expect(await storedIds(t)).toEqual(["t-styled", "t-spare"]);
    });

    it("neither refuses nor counts a var() a page names that is no variable of the site's", async () => {
      const { t, tick } = await boot();
      // A `var()` is CSS, never a reference a page's write is refused for,
      // under the judgement that refuses a `$token` naming no variable (the
      // last case here).
      const created = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: pageWithShadow("--not-a-site-variable"),
        },
        overrideAccess: true,
      });
      expect(created.item).toMatchObject({ title: "Home" });
      await tick();
      // CONTROL: the page was walked, and its property recorded under its
      // own key, so the zero counts below are not a page left unread.
      const rows = await t.adapter.select(TOKEN_ROWS, {
        where: {
          and: [
            {
              column: "tokenId",
              op: "=" as const,
              value: "var:--not-a-site-variable",
            },
          ],
        },
      });
      expect(rows.length).toBeGreaterThan(0);
      const designer = await holding(t, ...DESIGN, "read-pages");
      const usage = await call(
        "GET",
        `${route("usage")}?id=t-accent&id=t-styled&id=t-spare`,
        designer
      );
      expect(usage.body).toMatchObject({
        whole: true,
        variables: {
          "t-accent": { documents: 0, complete: true },
          "t-styled": { documents: 0 },
          "t-spare": { documents: 0, complete: true },
        },
      });
      const removed = await call("POST", route("remove"), designer, {
        ids: ["t-spare"],
      });
      expect(removed.status).toBe(200);
    });

    it("walks again a page the index read before it counted var(), so its shadow's colour counts", async () => {
      const { t, tick } = await boot();
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          content: pageWithShadow("--site-t-accent"),
        },
        overrideAccess: true,
      });
      await tick();
      // The index as the release before left it: the page walked, its run
      // finished under the previous revision of the walk, and no row for the
      // property its shadow names.
      const propertyRows = {
        and: [
          {
            column: "tokenId",
            op: "=" as const,
            value: "var:--site-t-accent",
          },
        ],
      };
      expect(
        (await t.adapter.select(TOKEN_ROWS, { where: propertyRows })).length
      ).toBeGreaterThan(0);
      await t.adapter.delete(TOKEN_ROWS, propertyRows);
      const usageRun = {
        and: [{ column: "name", op: "=" as const, value: "usage" }],
      };
      const [run] = (await t.adapter.select(RUNS, { where: usageRun })) as {
        generation: string;
      }[];
      // Stamped with the walk's current revision, whatever it is now; set
      // back to 2, the last revision that did not count var().
      expect(run?.generation).toMatch(/^\d+\|/);
      expect(run?.generation).not.toMatch(/^[12]\|/);
      await t.adapter.update(
        RUNS,
        { generation: (run?.generation ?? "").replace(/^\d+\|/, "2|") },
        usageRun
      );
      const reader = await holding(t, "read-site-style");
      const usage = `${route("usage")}?id=t-accent`;
      // CONTROL: the row is gone, and work recorded under the previous
      // revision is not taken as this walk's.
      expect((await call("GET", usage, reader)).body).toMatchObject({
        whole: false,
        variables: { "t-accent": { documents: 0 } },
      });

      await tick();
      expect((await call("GET", usage, reader)).body).toMatchObject({
        whole: true,
        variables: { "t-accent": { documents: 1, complete: true } },
      });
    });

    it("refuses a page that adds a variable the site does not define, and keeps one it already held", async () => {
      const { t } = await boot();
      const added = t.nextly.create({
        collection: "pages",
        data: { title: "New", slug: "new", content: pageUsing("t-missing") },
        overrideAccess: true,
      });
      await expect(added).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      });

      // A page holding `spare` after the site removed it: the page's
      // reference is to a variable the site lacks. Removed while nothing uses
      // it, since a removal is refused while a page does, then planted in the
      // page's stored row past every check, as a page stored before the
      // removal rules existed holds it.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: { tokens: [accent, styled] }, _overwrite: true },
        overrideAccess: true,
      });
      const created = await t.nextly.create({
        collection: "pages",
        data: { title: "Old", slug: "old", content: pageUsing() },
        overrideAccess: true,
      });
      await plantContent(t, String(created.item.id), pageUsing("t-spare"));
      const kept = await t.nextly.update({
        collection: "pages",
        id: String(created.item.id),
        data: {
          title: "Old, renamed",
          content: pageUsing("t-spare"),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      expect(kept.item).toMatchObject({ title: "Old, renamed" });
    });

    /** A type size the site added, with the line height it pairs with. */
    const display = [
      {
        id: "t-display",
        name: "font-size.display",
        label: "Display",
        kind: "dimension",
        values: { light: "3rem" },
      },
      {
        id: "t-display-line",
        name: "line-height.display",
        kind: "number",
        values: { light: "1.05" },
      },
    ];
    /** Heading 1 pointed at that type size. */
    const headingOnDisplay = {
      h1: {
        fontSize: { $token: "t-display" },
        lineHeight: { $token: "t-display-line" },
      },
    };

    it("refuses a Site text change to a role that may read Design but not change it, and stores it for one that may", async () => {
      const { t } = await boot();
      const reader = await holding(t, "read-site-style");
      const designer = await holding(t, ...DESIGN);
      const body = {
        tokens: {
          tokens: [accent, styled, spare],
          siteText: { h2: { fontSize: "40px", lineHeight: 1.1 } },
        },
        _overwrite: true,
      };
      const before = await storedSection(t);
      const refused = await call("PATCH", SINGLE, reader, body);
      expect(refused.status).toBe(403);
      expect(await storedSection(t)).toBe(before);
      // CONTROL: the same save by a Design manager is stored.
      const accepted = await call("PATCH", SINGLE, designer, body);
      expect(accepted.status).toBe(200);
      expect(JSON.parse(await storedSection(t))).toMatchObject({
        siteText: { h2: { fontSize: "40px", lineHeight: 1.1 } },
      });
    });

    it("refuses a Site text row it cannot store, naming the row", async () => {
      const { t } = await boot();
      const designer = await holding(t, ...DESIGN);
      const refused = await call("PATCH", SINGLE, designer, {
        tokens: {
          tokens: [accent, styled, spare],
          siteText: { h1: { fontSize: "huge" } },
        },
        _overwrite: true,
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain("Heading 1");
    });

    it("refuses removing a type size a Site text row uses, on the remove route and on a whole-section save, naming the row", async () => {
      const { t, tick } = await boot();
      await tick();
      const designer = await holding(t, ...DESIGN);
      const withRow = {
        tokens: {
          tokens: [accent, styled, spare, ...display],
          siteText: headingOnDisplay,
        },
        _overwrite: true,
      };
      expect((await call("PATCH", SINGLE, designer, withRow)).status).toBe(200);
      const before = await storedSection(t);

      const removed = await call("POST", route("remove"), designer, {
        ids: ["t-display", "t-display-line"],
      });
      expect(removed.status).toBe(409);
      expect(JSON.stringify(removed.body)).toContain(
        "Display is used by Site text: Heading 1."
      );
      expect(await storedSection(t)).toBe(before);

      const dropped = await call("PATCH", SINGLE, designer, {
        tokens: { tokens: [accent, styled, spare], siteText: headingOnDisplay },
        _overwrite: true,
      });
      expect(dropped.status).toBe(400);
      expect(JSON.stringify(dropped.body)).toContain(
        "Display is used by Site text: Heading 1."
      );
      expect(await storedSection(t)).toBe(before);

      // CONTROL: once the row points elsewhere, the same removal goes.
      expect(
        (
          await call("PATCH", SINGLE, designer, {
            tokens: {
              tokens: [accent, styled, spare, ...display],
              siteText: { h1: { fontSize: "40px" } },
            },
            _overwrite: true,
          })
        ).status
      ).toBe(200);
      const gone = await call("POST", route("remove"), designer, {
        ids: ["t-display", "t-display-line"],
      });
      expect(gone.status).toBe(200);
    });
  }
);

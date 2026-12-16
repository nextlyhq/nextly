/**
 * Delete component, end to end against a real database per dialect, through
 * its routes as a signed-in person.
 *
 * What only a server shows: that a used component is refused from every
 * route (the plugin's, core's REST and core's Direct API), naming where it is
 * used, with no page changed; that a page holding it only in unpublished
 * changes, or that chose it as its own header, uses it; that a Layout or the
 * site's default header stops it; that a component nothing uses is checked
 * under the fence and deleted; that nobody else can carry a delete on, and
 * nobody without the right can start one; that an unpublish of a used one is
 * refused, the index's "none" confirmed by reading every document; and that a
 * save already in flight when the delete runs never leaves a copy of the
 * deleted component, in either commit order and however long it was held (the
 * fence inside the write's own transaction, and the deleted component's
 * tombstone).
 *
 * @module __tests__/component-delete-job.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
} from "@nextlyhq/blocks-engine";
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import {
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
  textarea,
} from "nextly/config";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { asDocument } from "../component-store-source";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  writeSitePartDefault,
} from "../default-layout/store";
import {
  DELETE_BUSY_REASON,
  type ComponentDeleteResult,
} from "../component-delete/contract";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { COMPONENT_DELETE_JOB } from "../component-delete/sweep";
import { USAGE_BACKFILL_JOB } from "../usage-backfill-job";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const HARNESS = "@t/delete-harness";
const NOTES = "notes";
/** The plugin's run table, as its adapter names it. */
const RUNS = "page_builder__component_deletions";
/** The slug of a field group made in the admin, after start. */
const ADMIN_GROUP = "promo";

type Node = Record<string, unknown>;

const heading = (id: string, text: string): Node => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

const copyOf = (id: string, componentId: string): Node => ({
  id,
  type: COMPONENT_INSTANCE_TYPE,
  version: 1,
  props: { componentId },
});

const pageDoc = (nodes: Node[]) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

/** What the harness's hooks do, switched by each test as it runs. */
interface Switches {
  /** Hold the next note write with this title after its validation. */
  holdAfterValidation?: {
    title: string;
    reached: () => void;
    release: Promise<void>;
  };
  /**
   * Run once, on the next read of a Layout: the final walk reads the Layouts
   * after it has read every document, and before the run is done.
   */
  onLayoutRead?: () => Promise<void>;
  /**
   * The ids a site's `beforeDelete` hook on components was run for: a hook
   * with a side effect, which a check of whether a delete is allowed must
   * never run.
   */
  deleteHookRanFor?: string[];
  /** Run once, on the next read of a component that a read hook sees. */
  onComponentRead?: () => Promise<void>;
  /**
   * Hold the next Layout write with this title after the page builder's own
   * checks before the write: a Layout save that has passed them.
   */
  holdLayoutBeforeWrite?: {
    title: string;
    reached: () => void;
    release: Promise<void>;
  };
  /**
   * Hold the next Layout write with this title inside its transaction, after
   * the page builder's own handlers there: a Layout save that has judged its
   * components and not committed yet.
   */
  holdLayoutInTransaction?: {
    title: string;
    reached: () => void;
    release: Promise<void>;
  };
}

/** A plugin whose hooks time an author's save against the delete. */
function harness(switches: Switches): PluginDefinition {
  return definePlugin({
    name: HARNESS,
    version: "1.0.0",
    nextly: ">=0.0.0",
    init(ctx) {
      // `beforeChange` runs after field validation and before the write's
      // transaction opens: a save held here has passed the reference fence.
      ctx.hooks.on("beforeChange", NOTES, async context => {
        const hold = switches.holdAfterValidation;
        const title = (context as { data?: { title?: unknown } }).data?.title;
        if (hold === undefined || title !== hold.title) return;
        switches.holdAfterValidation = undefined;
        hold.reached();
        await hold.release;
      });
      ctx.hooks.on("beforeDelete", COMPONENTS_SLUG, context => {
        const id = (context as { data?: { id?: unknown } }).data?.id;
        switches.deleteHookRanFor?.push(String(id));
      });
      ctx.hooks.on("afterRead", COMPONENTS_SLUG, async () => {
        const run = switches.onComponentRead;
        if (run === undefined) return;
        switches.onComponentRead = undefined;
        await run();
      });
      // Registered after the page builder's, so each runs after its checks.
      ctx.hooks.on("beforeChange", LAYOUTS_SLUG, async context => {
        const hold = switches.holdLayoutBeforeWrite;
        const title = (context as { data?: { title?: unknown } }).data?.title;
        if (hold === undefined || title !== hold.title) return;
        switches.holdLayoutBeforeWrite = undefined;
        hold.reached();
        await hold.release;
      });
      ctx.hooks.onInTransaction(LAYOUTS_SLUG, async write => {
        const hold = switches.holdLayoutInTransaction;
        const title = (write.data as { title?: unknown } | undefined)?.title;
        if (hold === undefined || title !== hold.title) return;
        switches.holdLayoutInTransaction = undefined;
        hold.reached();
        await hold.release;
      });
      ctx.hooks.on("afterRead", LAYOUTS_SLUG, async () => {
        const run = switches.onLayoutRead;
        if (run === undefined) return;
        switches.onLayoutRead = undefined;
        await run();
      });
    },
  });
}

/**
 * A plugin limiting deletes of components to the one whose slug is
 * `deletable`: a rule over the row, which the type-level question answers
 * yes for.
 */
function oneDeletableComponent(): PluginDefinition {
  return definePlugin({
    name: "@t/one-deletable-component",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    contributes: {
      transforms: [
        {
          target: COMPONENTS_SLUG,
          transform: entity => ({
            ...entity,
            access: {
              ...((entity as { access?: Record<string, unknown> }).access ??
                {}),
              delete: () =>
                ({ slug: { equals: "deletable" } }) as unknown as boolean,
            },
          }),
        },
      ],
    },
  });
}

/**
 * The field groups, Singles and languages a site of each shape declares: a
 * settings Single as a seeded site has it (translated, with drafts, a shared
 * name, a translated tagline and an SEO field group of plain fields), and a
 * Single embedding a field group whose definition holds a blocks field.
 */
function siteShapes(site: {
  settings?: boolean;
  blocksInGroup?: boolean;
  adminGroup?: "plain" | "blocks";
}) {
  const groups = [
    ...(site.settings === true
      ? [
          defineFieldGroup({
            slug: "seo",
            fields: [
              text({ name: "metaTitle" }),
              textarea({ name: "metaDescription" }),
            ],
          }),
        ]
      : []),
    ...(site.blocksInGroup === true
      ? [
          defineFieldGroup({
            slug: "herobox",
            fields: [
              text({ name: "title" }),
              { name: "content", type: BLOCKS_TYPE } as never,
            ],
          }),
        ]
      : []),
  ];
  const singles = [
    ...(site.settings === true
      ? [
          defineSingle({
            slug: "site-settings",
            versions: { drafts: true },
            localized: true,
            fields: [
              text({ name: "siteName", required: true, localized: false }),
              textarea({ name: "tagline" }),
              fieldGroup({ name: "seo", component: "seo" }),
            ],
          }),
        ]
      : []),
    ...(site.blocksInGroup === true
      ? [
          defineSingle({
            slug: "homeband",
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "hero", component: "herobox" }),
            ],
          }),
        ]
      : []),
    ...(site.adminGroup === undefined
      ? []
      : [
          defineSingle({
            slug: "promoband",
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "promo", component: ADMIN_GROUP }),
            ],
          }),
        ]),
  ];
  return {
    ...(groups.length === 0 ? {} : { fieldGroups: groups }),
    ...(singles.length === 0 ? {} : { singles }),
    ...(site.settings === true
      ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
      : {}),
  };
}

/** A plugin letting components be created under an id the caller names. */
function componentIdsNamed(): PluginDefinition {
  return definePlugin({
    name: "@t/component-ids-named",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    contributes: {
      transforms: [
        {
          target: COMPONENTS_SLUG,
          transform: entity => ({
            ...entity,
            db: {
              ...((entity as { db?: Record<string, unknown> }).db ?? {}),
              allowIdOnCreate: true,
            },
          }),
        },
      ],
    },
  });
}

/** The plugin's own job of this slug, run once as the runner would. */
function jobTick(
  plugin: PluginDefinition,
  slug: string
): () => Promise<unknown> {
  const job = plugin.contributes?.jobs?.find(entry => entry.slug === slug);
  if (job === undefined) throw new Error(`the page builder has no ${slug}`);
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

/** The plugin's own backfill job, so the usage index is whole. */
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

/** What one route call answered. */
interface Answer {
  readonly status: number;
  readonly item: ComponentDeleteResult;
  readonly message: string;
  readonly body: unknown;
}

describe.each(getConfiguredTestDialects())(
  "Delete component (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(
      switches: Switches = {},
      site: {
        rowRule?: boolean;
        /** A Single shaped like a site's settings: no blocks field at all. */
        settings?: boolean;
        /** A Single embedding a field group whose definition holds blocks. */
        blocksInGroup?: boolean;
        /** Components may be created under an id the caller names. */
        reuseIds?: boolean;
        /**
         * A Single embedding a field group made in the admin after start:
         * one of plain fields, or one holding a blocks field.
         */
        adminGroup?: "plain" | "blocks";
      } = {}
    ) {
      const plugin = pageBuilder();
      current = await createTestNextly({
        dialect,
        plugins: [
          plugin,
          harness(switches),
          ...(site.rowRule === true ? [oneDeletableComponent()] : []),
          ...(site.reuseIds === true ? [componentIdsNamed()] : []),
        ],
        seedPublic: true,
        collections: [
          {
            slug: NOTES,
            fields: [
              { name: "title", type: "text" },
              { name: "content", type: BLOCKS_TYPE },
            ],
          } as never,
        ],
        ...siteShapes(site),
      });
      const t = current;
      // The first user is the super admin: the person deleting, here.
      const owner = await person(t, "owner");
      return {
        t,
        cookie: await sessionOf(t, owner),
        backfill: backfillTick(plugin),
        sweep: jobTick(plugin, COMPONENT_DELETE_JOB),
        anAuthor: async (name: string, grants: string[]) => {
          const id = await person(t, name);
          await grant(t, id, grants);
          return sessionOf(t, id);
        },
      };
    }

    async function person(t: TestNextly, name: string): Promise<string> {
      const created = await t.nextly.users.create({
        email: `${name}-${Date.now()}@example.com`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return created.item.id;
    }

    async function grant(t: TestNextly, userId: string, slugs: string[]) {
      const permissions = await t.nextly.permissions.find({ limit: 500 });
      const ids = slugs.map(slug => {
        const found = permissions.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return found.id;
      });
      const role = await t.nextly.roles.create({
        data: {
          name: `Delete role ${String(Math.random()).slice(2, 10)}`,
          slug: `delete-role-${String(Math.random()).slice(2, 10)}`,
          permissionIds: ids,
        },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
    }

    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** One call of the delete route, as the session's owner. */
    async function call(
      cookie: string,
      componentId: string,
      method: "POST" | "GET",
      body?: unknown
    ): Promise<Answer> {
      const handlers = createDynamicHandlers();
      const sub = ["components", componentId, "delete"];
      const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}`;
      const request = new Request(url, {
        method,
        headers: {
          cookie: `${cookie}; nextly_csrf=${CSRF}`,
          "x-csrf-token": CSRF,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      });
      const context = {
        params: Promise.resolve({
          params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
        }),
      };
      const response =
        method === "POST"
          ? await handlers.POST(request, context)
          : await handlers.GET(request, context);
      const text = await response.text();
      const parsed = (text === "" ? {} : JSON.parse(text)) as {
        item?: ComponentDeleteResult;
        message?: string;
      };
      return {
        status: response.status,
        item: parsed.item as ComponentDeleteResult,
        message: parsed.message ?? "",
        body: parsed,
      };
    }

    const dryRun = (cookie: string, id: string) =>
      call(cookie, id, "POST", { dryRun: true });

    /** Every slice of a dry run, to the last, or until one is refused. */
    async function dryRunToTheEnd(cookie: string, id: string): Promise<Answer> {
      let answered = await dryRun(cookie, id);
      for (let n = 0; n < 10 && answered.item.status === "counting"; n += 1) {
        answered = await call(cookie, id, "POST", {
          dryRun: true,
          after: answered.item.plan?.next,
        });
      }
      return answered;
    }

    /**
     * A field group made as the admin makes one: through its own route, on a
     * development server. There a Builder save runs its migration at once, so
     * the group's table exists for the Single's save that follows. Anywhere
     * else the save only writes the migration, for the deploy's
     * `nextly migrate` to apply, and the table would not exist yet.
     */
    async function adminGroup(cookie: string, fields: unknown[]) {
      const handlers = createDynamicHandlers();
      vi.stubEnv("NODE_ENV", "development");
      let response: Response;
      try {
        response = await handlers.POST(
          new Request(`${ORIGIN}/api/field-groups`, {
            method: "POST",
            headers: {
              cookie: `${cookie}; nextly_csrf=${CSRF}`,
              "x-csrf-token": CSRF,
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              slug: ADMIN_GROUP,
              label: "Promo",
              fields,
            }),
          }),
          { params: Promise.resolve({ params: ["field-groups"] }) }
        );
      } finally {
        // Only the save runs as development: the delete under test runs as
        // the rest of the file does.
        vi.unstubAllEnvs();
      }
      expect(response.status, await response.clone().text()).toBe(201);
    }

    /** Step the delete until it stops running, at most a few calls. */
    async function deleteToTheEnd(cookie: string, id: string): Promise<Answer> {
      for (let step = 0; step < 8; step += 1) {
        const answered = await call(cookie, id, "POST", {});
        expect(answered.status, JSON.stringify(answered.body)).toBe(200);
        if (!["preflight", "running"].includes(answered.item.status)) {
          return answered;
        }
      }
      throw new Error("the delete did not finish in eight calls");
    }

    /** A published component drawing one heading. */
    async function card(
      t: TestNextly,
      title = "Card",
      slug = `card-${String(Math.random()).slice(2, 10)}`
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: COMPONENTS_SLUG,
        data: {
          title,
          slug,
          status: "published",
          content: {
            formatVersion: DOCUMENT_FORMAT_VERSION,
            kind: "component",
            nodes: [heading("t", `${title} title`)],
          },
        },
        overrideAccess: true,
      });
      return String(created.item.id);
    }

    async function note(
      t: TestNextly,
      title: string,
      nodes: Node[]
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: NOTES,
        data: { title, content: pageDoc(nodes) },
        overrideAccess: true,
      });
      return String(created.item.id);
    }

    async function nodesOf(
      t: TestNextly,
      collection: string,
      id: string,
      draft = false
    ): Promise<Node[]> {
      const row = (await t.nextly.findByID({
        collection,
        id,
        overrideAccess: true,
        status: "all",
        depth: 0,
        ...(draft ? { draft: true } : {}),
      })) as unknown as Record<string, unknown>;
      return (asDocument(row.content)?.nodes ?? []) as Node[];
    }

    async function exists(t: TestNextly, id: string): Promise<boolean> {
      const found = await t.nextly.find({
        collection: COMPONENTS_SLUG,
        where: { id: { equals: id } },
        status: "all",
        limit: 1,
        depth: 0,
        overrideAccess: true,
      });
      return found.items.length > 0;
    }

    const copies = (nodes: Node[], componentId: string) =>
      nodes.filter(
        node =>
          node.type === COMPONENT_INSTANCE_TYPE &&
          (node.props as { componentId?: unknown }).componentId === componentId
      ).length;

    const texts = (nodes: Node[]) =>
      nodes.map(node => (node.props as { text?: unknown }).text);

    /** Whether a new copy of the component may be added: the fence is down. */
    const addsACopy = (t: TestNextly, id: string) =>
      note(t, `New ${String(Math.random()).slice(2, 8)}`, [copyOf("n1", id)]);

    /** Notes enough that the check takes more than one step. */
    async function manyNotes(t: TestNextly): Promise<void> {
      for (let n = 0; n < 30; n += 1) {
        await note(t, `Plain ${String(n)}`, [heading(`h${String(n)}`, "x")]);
      }
    }

    /** A core REST delete of a component, as the session's owner. */
    async function restDelete(
      cookie: string,
      id: string
    ): Promise<{ status: number; message: string }> {
      const path = ["collections", COMPONENTS_SLUG, "entries", id];
      const response = await createDynamicHandlers().DELETE(
        new Request(`${ORIGIN}/api/${path.join("/")}`, {
          method: "DELETE",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
          },
        }),
        { params: Promise.resolve({ params: path }) }
      );
      const text = await response.text();
      const parsed = (text === "" ? {} : JSON.parse(text)) as {
        error?: { message?: string };
      };
      return { status: response.status, message: parsed.error?.message ?? "" };
    }

    /** A published page placing `cardId`, with an edit saved as a pending draft. */
    async function pageWithDraft(
      t: TestNextly,
      live: Node[],
      draft: Node[]
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Live",
          slug: `live-${String(Math.random()).slice(2, 10)}`,
          status: "published",
          content: pageDoc(live),
        },
        overrideAccess: true,
      });
      const pageId = String(created.item.id);
      // An edit saved without publishing: a pending draft over the live row.
      await t.nextly.update({
        collection: "pages",
        id: pageId,
        data: { content: pageDoc(draft), _overwrite: true },
        overrideAccess: true,
      });
      return pageId;
    }

    /** A Layout naming the component in its header, as the system saves it. */
    const headerLayout = (t: TestNextly, title: string, componentId: string) =>
      t.nextly.create({
        collection: LAYOUTS_SLUG,
        data: {
          title,
          slug: title.toLowerCase().replace(/[^a-z]+/g, "-"),
          areas: [{ area: "header", component: componentId }],
          status: "published",
        },
        overrideAccess: true,
      });

    /** The Layouts whose stored areas name the component. */
    async function layoutsNaming(t: TestNextly, componentId: string) {
      const found = await t.nextly.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        depth: 0,
        overrideAccess: true,
      });
      return (found.items as { title?: unknown; areas?: unknown }[])
        .filter(
          row =>
            Array.isArray(row.areas) &&
            row.areas.some(
              (area: { component?: unknown }) => area.component === componentId
            )
        )
        .map(row => row.title);
    }

    /** A save of a note held after its validation, released by hand. */
    function holdNoteSave(switches: Switches, title: string) {
      let reached!: () => void;
      const atHold = new Promise<void>(resolve => {
        reached = resolve;
      });
      let release!: () => void;
      switches.holdAfterValidation = {
        title,
        reached,
        release: new Promise<void>(resolve => {
          release = resolve;
        }),
      };
      return { atHold, release: () => release() };
    }

    it("answers where it is used, changing nothing", async () => {
      const { t, cookie } = await boot();
      const used = await card(t);
      const spare = await card(t, "Spare");
      await note(t, "Holding", [copyOf("i1", used)]);

      const plan = await dryRun(cookie, used);

      expect(plan.status, JSON.stringify(plan.body)).toBe(200);
      expect(plan.item).toMatchObject({
        status: "used",
        mayDelete: true,
        run: null,
        plan: {
          using: {
            named: [expect.objectContaining({ slug: NOTES, title: "Holding" })],
            unreadable: 0,
            more: 0,
          },
        },
      });
      // Nothing was fenced: a new copy may still be added.
      await expect(addsACopy(t, used)).resolves.toEqual(expect.any(String));
      expect((await call(cookie, used, "GET")).item.status).toBe("idle");
      // CONTROL: a component nothing uses reads as such.
      expect((await dryRun(cookie, spare)).item.status).toBe("none");
    });

    it("refuses deleting a used component from every route, naming where it is used, and changes no page", async () => {
      const { t, cookie, backfill } = await boot();
      const cardId = await card(t);
      const id = await note(t, "Holding", [
        heading("own", "Own"),
        copyOf("i1", cardId),
      ]);
      await backfill();

      // The plugin's route, which the admin's document Delete and list row
      // action call.
      const stepped = await call(cookie, cardId, "POST", {});
      // Core's REST delete.
      const rest = await restDelete(cookie, cardId);
      // Core's Direct API delete.
      const direct = await t.nextly
        .delete({
          collection: COMPONENTS_SLUG,
          id: cardId,
          overrideAccess: true,
        })
        .then(
          () => undefined,
          (error: unknown) => error
        );

      expect(stepped.status, JSON.stringify(stepped.body)).toBe(200);
      expect(stepped.item).toMatchObject({
        status: "used",
        run: null,
        plan: {
          using: {
            named: [expect.objectContaining({ title: "Holding" })],
          },
        },
      });
      // On how many pages, by the count the Components list says.
      expect(stepped.item.pages).toEqual({ count: 1, complete: true });
      expect(rest.status).toBe(409);
      expect(rest.message).toContain('1 document uses it: "Holding"');
      // Made as the system, with nobody to name the documents to: counted.
      expect(direct).toMatchObject({ code: "CONFLICT" });
      expect(String((direct as Error).message)).toContain("1 document uses it");
      // The page still holds its copy, untouched, and the component stays.
      const nodes = await nodesOf(t, NOTES, id);
      expect(copies(nodes, cardId)).toBe(1);
      expect(texts(nodes)).toEqual(["Own", undefined]);
      expect(await exists(t, cardId)).toBe(true);
      // The fence came down again.
      await expect(addsACopy(t, cardId)).resolves.toEqual(expect.any(String));
    });

    it("refuses a component only a page's unpublished changes hold", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      const pageId = await pageWithDraft(
        t,
        [heading("l", "Live")],
        [copyOf("i1", cardId)]
      );

      const answered = await deleteToTheEnd(cookie, cardId);

      expect(answered.item.status, JSON.stringify(answered.body)).toBe("used");
      expect(copies(await nodesOf(t, "pages", pageId, true), cardId)).toBe(1);
      expect(await exists(t, cardId)).toBe(true);
    });

    it("refuses a component a page chose as its own header, naming the page", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t, "Promo header");
      const spare = await card(t, "Spare");
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Pricing",
          slug: "pricing",
          status: "published",
          header: cardId,
          content: pageDoc([heading("h", "Pricing")]),
        },
        overrideAccess: true,
      });
      // A page that switched its footer off, though its field still names
      // the spare: it draws no component there.
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Plain",
          slug: "plain",
          status: "published",
          footer: spare,
          noFooter: true,
          content: pageDoc([heading("h", "Plain")]),
        },
        overrideAccess: true,
      });

      const plan = await dryRunToTheEnd(cookie, cardId);
      const started = await deleteToTheEnd(cookie, cardId);

      expect(plan.item.status, JSON.stringify(plan.body)).toBe("used");
      expect(plan.item.plan?.using.named).toEqual([
        expect.objectContaining({ slug: "pages", title: "Pricing" }),
      ]);
      expect(started.item.status, JSON.stringify(started.body)).toBe("used");
      // Core's REST delete names the page too.
      const rest = await restDelete(cookie, cardId);
      expect(rest.status).toBe(409);
      expect(rest.message).toContain('"Pricing"');
      expect(await exists(t, cardId)).toBe(true);
      // CONTROL: a footer switched off is no use.
      const done = await deleteToTheEnd(cookie, spare);
      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
    });

    it("refuses while a Layout uses it, changing nothing", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      await headerLayout(t, "Marketing", cardId);

      const plan = await dryRun(cookie, cardId);
      const started = await call(cookie, cardId, "POST", {});

      expect(plan.item.status).toBe("refused");
      expect(plan.item.layouts?.named).toEqual([
        expect.objectContaining({ title: "Marketing" }),
      ]);
      expect(started.item.status, JSON.stringify(started.body)).toBe("refused");
      expect(await exists(t, cardId)).toBe(true);
      // The fence came down again.
      await expect(addsACopy(t, cardId)).resolves.toEqual(expect.any(String));
    });

    it("refuses while the site uses it as its default header", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      const spare = await card(t, "Spare");
      const slugs = {
        layouts: LAYOUTS_SLUG,
        settings: PAGE_BUILDER_SETTINGS_SLUG,
      };
      await writeSitePartDefault(
        t.nextly,
        slugs,
        await readLayoutSettings(t.nextly, slugs),
        "header",
        { kind: "component", id: cardId }
      );

      const plan = await dryRunToTheEnd(cookie, cardId);
      const started = await call(cookie, cardId, "POST", {});
      const rest = await restDelete(cookie, cardId);

      expect(plan.item.status, JSON.stringify(plan.body)).toBe("refused");
      expect(plan.item.left?.map(left => left.reason)).toContain(
        "site-default"
      );
      expect(started.item.status, JSON.stringify(started.body)).toBe("refused");
      expect(rest.status).toBe(409);
      expect(await exists(t, cardId)).toBe(true);
      // CONTROL: a component the site does not use as a default still goes.
      const done = await deleteToTheEnd(cookie, spare);
      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
    });

    it("deletes a component nothing uses, and its tombstone refuses a stale save holding it", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      const other = await card(t, "Other");
      const id = await note(t, "Holding", [copyOf("i1", other)]);

      const done = await deleteToTheEnd(cookie, cardId);

      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
      expect(await exists(t, cardId)).toBe(false);
      // Nothing else changed.
      expect(copies(await nodesOf(t, NOTES, id), other)).toBe(1);
      expect(await exists(t, other)).toBe(true);
      // The tombstone answers for the gone component, and a save from a
      // stale copy holding it is refused.
      expect((await call(cookie, cardId, "GET")).item.status).toBe("done");
      await expect(addsACopy(t, cardId)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      });
    });

    it("lets only the person who started a delete carry it on", async () => {
      const { t, cookie, anAuthor } = await boot();
      const cardId = await card(t);
      await manyNotes(t);
      const other = await anAuthor("other", [
        "read-components",
        "delete-components",
        "read-notes",
      ]);

      const started = await call(cookie, cardId, "POST", {});
      const refused = await call(other, cardId, "POST", {});
      const seen = await call(other, cardId, "GET");

      expect(started.item.status, JSON.stringify(started.body)).toBe(
        "preflight"
      );
      expect(refused.status).toBe(409);
      // Told apart from any other conflict by its code, not its words.
      expect(refused.body).toMatchObject({
        error: { data: { errors: [{ code: DELETE_BUSY_REASON }] } },
      });
      expect(seen.item).toMatchObject({
        status: "preflight",
        run: { yours: false },
      });
      // CONTROL: the person who started it carries it to the end.
      expect((await deleteToTheEnd(cookie, cardId)).item.status).toBe("done");
    });

    it("tells a person without the right to delete components so, and refuses them", async () => {
      const { t, anAuthor } = await boot();
      const cardId = await card(t);
      const reader = await anAuthor("reader", ["read-components"]);
      // May update components but not publish them: a rename changes what
      // visitors see, so it needs both, as core's field rewrite judges it.
      const editor = await anAuthor("editor", [
        "read-components",
        "update-components",
        ...PAGE_EDITOR_PERMISSIONS,
      ]);

      const plan = await dryRun(reader, cardId);
      const started = await call(reader, cardId, "POST", {});

      expect(plan.status, JSON.stringify(plan.body)).toBe(200);
      expect(plan.item.mayDelete).toBe(false);
      expect(started.status).toBe(403);
      expect(await exists(t, cardId)).toBe(true);
    });

    it("refuses an unused component's own delete made any other way, pointing at Delete component", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);

      await expect(
        t.nextly.delete({
          collection: COMPONENTS_SLUG,
          id: cardId,
          overrideAccess: true,
        })
      ).rejects.toThrow("Delete component");
      expect((await restDelete(cookie, cardId)).status).toBe(409);
      expect(await exists(t, cardId)).toBe(true);
    });

    it("refuses unpublishing a component a document places, naming it", async () => {
      const { t, backfill } = await boot();
      const used = await card(t);
      const spare = await card(t, "Spare");
      await note(t, "Holding", [copyOf("i1", used)]);
      await backfill();
      const unpublish = (id: string) =>
        t.nextly.update({
          collection: COMPONENTS_SLUG,
          id,
          data: { status: "draft", _overwrite: true },
          overrideAccess: true,
        });

      await expect(unpublish(used)).rejects.toThrow(
        "can't be unpublished because 1 document uses it"
      );
      // CONTROL: one nothing places unpublishes.
      await expect(unpublish(spare)).resolves.toBeDefined();
    });

    it("refuses unpublishing a component a page holds that the index does not name", async () => {
      const { t, backfill } = await boot();
      const cardId = await card(t);
      await note(t, "Holding", [copyOf("i1", cardId)]);
      await backfill();
      // The index rows gone, as a failed maintenance write leaves them: the
      // index names nobody, and only reading the pages finds the copy.
      await t.adapter.delete("page_builder__component_usage", {
        and: [{ column: "entity", op: "=", value: NOTES }],
      });

      await expect(
        t.nextly.update({
          collection: COMPONENTS_SLUG,
          id: cardId,
          data: { status: "draft", _overwrite: true },
          overrideAccess: true,
        })
      ).rejects.toThrow("can't be unpublished because 1 document uses it");
    });

    it("refuses a save adding a copy, validated before the delete, that lands after it", async () => {
      const switches: Switches = {};
      const { t, cookie, sweep } = await boot(switches);
      const cardId = await card(t);
      const id = await note(t, "Plain", [heading("p", "Plain")]);
      const held = holdNoteSave(switches, "Edited");
      // Validated before any run opened, so the fence never saw it.
      const save = t.nextly
        .update({
          collection: NOTES,
          id,
          data: {
            title: "Edited",
            content: pageDoc([copyOf("i1", cardId)]),
            _overwrite: true,
          },
          overrideAccess: true,
        })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      await held.atHold;

      const done = await deleteToTheEnd(cookie, cardId);
      // The delete made an hour ago, as far as the row says, and the sweep
      // run since: nothing about the tombstone is kept by a clock.
      await t.adapter.update(
        RUNS,
        { cursor: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
        { and: [{ column: "componentId", op: "=", value: cardId }] }
      );
      await sweep();
      held.release();
      const refused = await save;

      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
      expect(refused).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(copies(await nodesOf(t, NOTES, id), cardId)).toBe(0);
      expect(await exists(t, cardId)).toBe(false);
    });

    it("stops the delete when a save adding a copy lands during its last check", async () => {
      const switches: Switches = {};
      const { t, cookie } = await boot(switches);
      const cardId = await card(t);
      const id = await note(t, "Plain", [heading("p", "Plain")]);
      // A Layout not using the card, so the check's read of the Layouts reads
      // a row and the read hook runs.
      await t.nextly.create({
        collection: LAYOUTS_SLUG,
        data: { title: "Plain", slug: "plain", areas: [], status: "published" },
        overrideAccess: true,
      });
      const held = holdNoteSave(switches, "Edited");
      // Validated before the run opened: it adds a copy the fence never saw.
      const save = t.nextly.update({
        collection: NOTES,
        id,
        data: {
          title: "Edited",
          content: pageDoc([copyOf("i1", cardId)]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      await held.atHold;
      // Once the check has read every document, the save lands: only the
      // fence in its own transaction can tell the run.
      switches.onLayoutRead = async () => {
        held.release();
        await save;
      };

      const answered = await deleteToTheEnd(cookie, cardId);

      expect(answered.item.status, JSON.stringify(answered.body)).toBe("used");
      expect(answered.item.plan?.using.named).toEqual([
        expect.objectContaining({ title: "Edited" }),
      ]);
      expect(copies(await nodesOf(t, NOTES, id), cardId)).toBe(1);
      expect(await exists(t, cardId)).toBe(true);
    });

    it("deletes nothing for a person a rule lets delete other components but not this one", async () => {
      const switches: Switches = { deleteHookRanFor: [] };
      const { t, anAuthor } = await boot(switches, { rowRule: true });
      const kept = await card(t, "Kept");
      const deletable = await card(t, "Deletable", "deletable");
      const designer = await anAuthor("designer", [
        "read-components",
        "delete-components",
        "read-notes",
      ]);

      const plan = await dryRun(designer, kept);
      const started = await call(designer, kept, "POST", {});

      expect(plan.item.mayDelete).toBe(false);
      expect(started.status, JSON.stringify(started.body)).toBe(403);
      expect(await exists(t, kept)).toBe(true);
      expect((await call(designer, kept, "GET")).item.status).toBe("idle");
      // Asking ran no delete hook: the check is the gate alone.
      expect(switches.deleteHookRanFor).toEqual([]);
      // CONTROL: the component the rule allows is deleted, its hook run by
      // that delete alone.
      expect((await dryRun(designer, deletable)).item.mayDelete).toBe(true);
      expect((await deleteToTheEnd(designer, deletable)).item.status).toBe(
        "done"
      );
      expect(await exists(t, deletable)).toBe(false);
      expect(switches.deleteHookRanFor).toEqual([deletable]);
    });

    it("answers a dry run over a slice at a time, never 'none' before the last", async () => {
      const { t, cookie } = await boot();
      const spare = await card(t, "Spare");
      await manyNotes(t);

      const first = await dryRun(cookie, spare);
      const second = await call(cookie, spare, "POST", {
        dryRun: true,
        after: first.item.plan?.next,
      });

      expect(first.item).toMatchObject({
        status: "counting",
        plan: { complete: false },
      });
      expect(typeof first.item.plan?.next).toBe("string");
      expect(second.item).toMatchObject({
        status: "none",
        plan: { complete: true, next: null },
      });
    });

    it("refuses a Layout save adding the component while its delete runs, and the delete still finishes", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      await manyNotes(t);
      expect((await call(cookie, cardId, "POST", {})).item.status).toBe(
        "preflight"
      );

      const refused = await headerLayout(t, "Late", cardId).then(
        () => undefined,
        (error: unknown) => error
      );
      const done = await deleteToTheEnd(cookie, cardId);

      expect(refused).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(String((refused as Error).message)).not.toBe("");
      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
      expect(await exists(t, cardId)).toBe(false);
      expect(await layoutsNaming(t, cardId)).toEqual([]);
    });

    it("refuses a Layout save held past its checks that lands after the delete", async () => {
      const switches: Switches = {};
      const { t, cookie } = await boot(switches);
      const cardId = await card(t);
      let reached!: () => void;
      const atHold = new Promise<void>(resolve => {
        reached = resolve;
      });
      let release!: () => void;
      switches.holdLayoutBeforeWrite = {
        title: "Held",
        reached,
        release: new Promise<void>(resolve => {
          release = resolve;
        }),
      };
      // Checked before the delete starts, against a component that exists.
      const save = headerLayout(t, "Held", cardId).then(
        () => undefined,
        (error: unknown) => error
      );
      await atHold;

      const done = await deleteToTheEnd(cookie, cardId);
      release();
      const refused = await save;

      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
      expect(refused).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(await exists(t, cardId)).toBe(false);
      expect(await layoutsNaming(t, cardId)).toEqual([]);
    });

    it("keeps the tombstone when a stale step of the same person is refused after the delete", async () => {
      const switches: Switches = {};
      const { t, cookie } = await boot(switches);
      const cardId = await card(t);
      await manyNotes(t);
      expect((await call(cookie, cardId, "POST", {})).item.status).toBe(
        "preflight"
      );
      // The stale step has read the run, still checking, and pauses on its
      // first read of the component while a second step of the same person
      // carries the delete to the end. Then the stale one goes on: the
      // component is gone, so it may not delete it, and the run answers.
      let finished: Answer | undefined;
      switches.onComponentRead = async () => {
        finished = await deleteToTheEnd(cookie, cardId);
      };

      const stale = await call(cookie, cardId, "POST", {});

      expect(finished?.item.status).toBe("done");
      expect(stale.status, JSON.stringify(stale.body)).toBe(200);
      expect(stale.item.status).toBe("done");
      expect(await exists(t, cardId)).toBe(false);
      expect((await call(cookie, cardId, "GET")).item.status).toBe("done");
      await expect(addsACopy(t, cardId)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      });
    });

    it("is stopped by no document whose field groups hold no blocks, a settings Single like a seeded site's", async () => {
      const { t, cookie } = await boot({}, { settings: true });
      // The settings saved, in both languages, its SEO group filled.
      await t.nextly.updateSingle({
        slug: "site-settings",
        data: {
          _overwrite: true,
          siteName: "Site",
          tagline: "Hello",
          seo: { metaTitle: "Site", metaDescription: "A site" },
        },
        locale: "en",
        overrideAccess: true,
      });
      await t.nextly.updateSingle({
        slug: "site-settings",
        data: { _overwrite: true, tagline: "Hallo" },
        locale: "de",
        overrideAccess: true,
      });
      const spare = await card(t, "Spare");

      const answered = await dryRunToTheEnd(cookie, spare);
      const done = await deleteToTheEnd(cookie, spare);

      expect(answered.item.status, JSON.stringify(answered.body)).toBe("none");
      expect(answered.item.left).toBeUndefined();
      expect(done.item.status, JSON.stringify(done.body)).toBe("done");
      expect(await exists(t, spare)).toBe(false);
    });

    it("still refuses for a document whose field group holds a blocks field it can't read", async () => {
      const { t, cookie } = await boot({}, { blocksInGroup: true });
      await t.nextly.updateSingle({
        slug: "homeband",
        data: { _overwrite: true, title: "Home" },
        overrideAccess: true,
      });
      const spare = await card(t, "Spare");

      const answered = await dryRunToTheEnd(cookie, spare);

      // Doubt counts as use: a blocks value stored apart from the row, which
      // no read of the row reaches, is a host that can't be judged.
      expect(answered.item.status, JSON.stringify(answered.body)).toBe(
        "refused"
      );
      expect(answered.item.left).toEqual([
        expect.objectContaining({ reason: "unreadable" }),
      ]);
    });

    it("is stopped by no document whose field group, made in the admin, holds no blocks", async () => {
      const { t, cookie } = await boot({}, { adminGroup: "plain" });
      await adminGroup(cookie, [{ name: "headline", type: "text" }]);
      await t.nextly.updateSingle({
        slug: "promoband",
        data: { _overwrite: true, title: "Promo", promo: { headline: "Sale" } },
        overrideAccess: true,
      });
      const spare = await card(t, "Spare");

      const answered = await dryRunToTheEnd(cookie, spare);

      expect(answered.item.status, JSON.stringify(answered.body)).toBe("none");
      expect(answered.item.left).toBeUndefined();
    });

    it("still refuses for a document whose field group, made in the admin, holds a blocks field", async () => {
      const { t, cookie } = await boot({}, { adminGroup: "blocks" });
      // The same group as above, judged by its real definition: this one
      // holds a blocks field, whose values no read of the row reaches.
      await adminGroup(cookie, [
        { name: "headline", type: "text" },
        { name: "body", type: BLOCKS_TYPE },
      ]);
      await t.nextly.updateSingle({
        slug: "promoband",
        data: { _overwrite: true, title: "Promo" },
        overrideAccess: true,
      });
      const spare = await card(t, "Spare");

      const answered = await dryRunToTheEnd(cookie, spare);

      expect(answered.item.status, JSON.stringify(answered.body)).toBe(
        "refused"
      );
      expect(answered.item.left).toEqual([
        expect.objectContaining({ reason: "unreadable" }),
      ]);
    });

    it("refuses a save adding a copy while its check runs, and the delete still finishes", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      await manyNotes(t);
      const late = await note(t, "Late", [heading("l", "Late")]);

      const first = await call(cookie, cardId, "POST", {});
      // A save placing the component in the last document, after the first
      // slice was judged and before the check reaches it. Validated while the
      // fence is up, it is refused there: the fence stops a new copy.
      const added = await t.nextly
        .update({
          collection: NOTES,
          id: late,
          data: {
            title: "Late, edited",
            content: pageDoc([copyOf("l1", cardId)]),
            _overwrite: true,
          },
          overrideAccess: true,
        })
        .then(
          () => undefined,
          (error: unknown) => error
        );

      expect(first.item.status, JSON.stringify(first.body)).toBe("preflight");
      expect(added).toMatchObject({ code: "VALIDATION_ERROR" });
      // CONTROL: carried on, the check reaches the end and the delete does.
      expect((await deleteToTheEnd(cookie, cardId)).item.status).toBe("done");
    });

    it("reports a delete stopped at its delete as checking, and carries it on", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      await manyNotes(t);
      expect((await call(cookie, cardId, "POST", {})).item.status).toBe(
        "preflight"
      );
      // As a request that stopped after moving the run to its delete, and
      // before the delete committed, leaves it.
      await t.adapter.update(
        RUNS,
        { phase: "deleting", cursor: null },
        { and: [{ column: "componentId", op: "=", value: cardId }] }
      );

      const seen = await call(cookie, cardId, "GET");
      const resumed = await call(cookie, cardId, "POST", {});

      expect(seen.item.status, JSON.stringify(seen.body)).toBe("preflight");
      expect(resumed.item.status, JSON.stringify(resumed.body)).toBe("done");
      expect(await exists(t, cardId)).toBe(false);
    });

    it("checks again, converting nothing, a run an earlier version left converting", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      const spare = await card(t, "Spare");
      const id = await note(t, "Holding", [copyOf("i1", cardId)]);
      await manyNotes(t);
      // A run of the owner's, to learn how the table records them.
      expect((await call(cookie, spare, "POST", {})).item.status).toBe(
        "preflight"
      );
      const [mine] = await t.adapter.select<{ startedBy: string }>(RUNS, {
        where: { and: [{ column: "componentId", op: "=", value: spare }] },
      });
      // As an earlier version's run, mid-way through turning copies into
      // plain blocks, left it.
      await t.adapter.insert(RUNS, {
        id: globalThis.crypto.randomUUID(),
        componentId: cardId,
        purpose: "delete",
        startedBy: mine?.startedBy ?? "",
        phase: "converting",
        cursor: null,
      });

      const answered = await deleteToTheEnd(cookie, cardId);

      expect(answered.item.status, JSON.stringify(answered.body)).toBe("used");
      expect(copies(await nodesOf(t, NOTES, id), cardId)).toBe(1);
      expect(await exists(t, cardId)).toBe(true);
      expect((await call(cookie, cardId, "GET")).item.status).toBe("idle");
    });

    /** The phase of the component's delete run, or null when none is open. */
    async function runPhase(t: TestNextly, componentId: string) {
      const rows = await t.adapter.select<{ phase: string }>(RUNS, {
        where: {
          and: [{ column: "componentId", op: "=", value: componentId }],
        },
      });
      return rows[0]?.phase ?? null;
    }

    // SQLite admits one writer at a time, so a Layout write open in its
    // transaction holds every other write back and this order cannot arise.
    it.skipIf(dialect === "sqlite")(
      "waits for a Layout save open in its transaction before deleting, then keeps the component that Layout names",
      async () => {
        const switches: Switches = {};
        const { t, cookie } = await boot(switches);
        const cardId = await card(t);
        // A Layout not using the card, so every scan of the Layouts reads a
        // row and the read hook runs.
        await t.nextly.create({
          collection: LAYOUTS_SLUG,
          data: {
            title: "Plain",
            slug: "plain",
            areas: [],
            status: "published",
          },
          overrideAccess: true,
        });
        let reached!: () => void;
        const atHold = new Promise<void>(resolve => {
          reached = resolve;
        });
        let release!: () => void;
        switches.holdLayoutInTransaction = {
          title: "Racing",
          reached,
          release: new Promise<void>(resolve => {
            release = resolve;
          }),
        };
        // The Layout save judges the card inside its transaction before the
        // delete opens its run, and stays open.
        const save = headerLayout(t, "Racing", cardId);
        await atHold;
        // Released at the component delete's own check of the Layouts, once
        // its run is at `deleting`: a delete not ordered after the save would
        // have read the Layouts already and go on to delete the card.
        // Released after a while otherwise, which is where a delete that
        // waits for the save stands.
        const atLastCheck = async (): Promise<void> => {
          if ((await runPhase(t, cardId)) !== "deleting") {
            switches.onLayoutRead = atLastCheck;
            return;
          }
          release();
          await save;
        };
        switches.onLayoutRead = atLastCheck;
        const timer = setTimeout(() => release(), 2000);

        // Stepped by hand: the step that reaches the component's own delete
        // answers that delete's refusal.
        let answered: Answer | undefined;
        try {
          for (let step = 0; step < 8; step += 1) {
            answered = await call(cookie, cardId, "POST", {});
            if (
              answered.status !== 200 ||
              answered.item.status !== "preflight"
            ) {
              break;
            }
          }
        } finally {
          clearTimeout(timer);
        }
        await save;

        expect(answered?.status, JSON.stringify(answered?.body)).toBe(409);
        const refusal = answered?.body as
          | { error?: { message?: string } }
          | undefined;
        expect(refusal?.error?.message).toContain(
          'the header & footer "Racing" uses it'
        );
        expect(await exists(t, cardId)).toBe(true);
        expect(await layoutsNaming(t, cardId)).toEqual(["Racing"]);
      }
    );

    /** One POST to another of the plugin's component routes. */
    async function postTo(
      cookie: string,
      sub: string[],
      body: unknown
    ): Promise<{ status: number; body: unknown }> {
      const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}`;
      const response = await createDynamicHandlers().POST(
        new Request(url, {
          method: "POST",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: text === "" ? {} : JSON.parse(text),
      };
    }

    it("renames a component on its live copy and its pending draft, publishing nothing", async () => {
      const { t, cookie, anAuthor } = await boot();
      const cardId = await card(t, "Promo");
      // A pending edit of the component, saved without publishing.
      await t.nextly.update({
        collection: COMPONENTS_SLUG,
        id: cardId,
        data: { description: "A newer description", _overwrite: true },
        overrideAccess: true,
      });
      const reader = await anAuthor("reader", ["read-components"]);
      // May update components but not publish them: a rename changes what
      // visitors see, so it needs both, as core's field rewrite judges it.
      const editor = await anAuthor("editor", [
        "read-components",
        "update-components",
        ...PAGE_EDITOR_PERMISSIONS,
      ]);

      const renamed = await postTo(cookie, ["components", cardId, "rename"], {
        title: "Site header",
      });
      const refused = await postTo(reader, ["components", cardId, "rename"], {
        title: "Nope",
      });
      const unpublishable = await postTo(
        editor,
        ["components", cardId, "rename"],
        { title: "Nope either" }
      );

      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
      const live = (await t.nextly.findByID({
        collection: COMPONENTS_SLUG,
        id: cardId,
        overrideAccess: true,
        status: "all",
        depth: 0,
      })) as unknown as Record<string, unknown>;
      const draft = (await t.nextly.findByID({
        collection: COMPONENTS_SLUG,
        id: cardId,
        overrideAccess: true,
        status: "all",
        depth: 0,
        draft: true,
      })) as unknown as Record<string, unknown>;
      expect(live).toMatchObject({ title: "Site header", status: "published" });
      expect(draft).toMatchObject({
        title: "Site header",
        description: "A newer description",
        _isWorkingDraft: true,
      });
      // The component's history says who renamed it, from what, to what.
      const { items } = await t.nextly.contentEvents.list({
        subject: { kind: "collection", slug: COMPONENTS_SLUG, id: cardId },
      } as never);
      expect(
        (items as unknown as Record<string, unknown>[]).filter(
          event => event.kind === "field-rewritten"
        )
      ).toEqual([
        expect.objectContaining({
          actorKind: "person",
          note: 'Renamed from "Promo" to "Site header".',
          payload: expect.objectContaining({ field: "title" }),
        }),
      ]);
      // Without the right to change components, nothing is renamed; nor
      // without the right to publish them.
      expect(refused.status).toBe(403);
      expect(unpublishable.status, JSON.stringify(unpublishable.body)).toBe(
        403
      );
      expect(
        (
          (await t.nextly.findByID({
            collection: COMPONENTS_SLUG,
            id: cardId,
            overrideAccess: true,
            status: "all",
            depth: 0,
          })) as unknown as Record<string, unknown>
        ).title
      ).toBe("Site header");
    });

    it("refuses a cursor sent with a step of the delete", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);

      const refused = await call(cookie, cardId, "POST", { after: "x" });

      expect(refused.status).toBe(400);
      expect((await call(cookie, cardId, "GET")).item.status).toBe("idle");
    });

    it("refuses changing the component itself while its check runs", async () => {
      const { t, cookie } = await boot();
      const cardId = await card(t);
      await manyNotes(t);
      expect((await call(cookie, cardId, "POST", {})).item.status).toBe(
        "preflight"
      );

      await expect(
        t.nextly.update({
          collection: COMPONENTS_SLUG,
          id: cardId,
          data: { title: "Renamed", _overwrite: true },
          overrideAccess: true,
        })
      ).rejects.toThrow("This component is being deleted");
    });

    it("refuses creating a component under the id of one it deleted", async () => {
      const { t, cookie } = await boot({}, { reuseIds: true });
      const cardId = await card(t);
      expect((await deleteToTheEnd(cookie, cardId)).item.status).toBe("done");
      const again = () =>
        t.nextly.create({
          collection: COMPONENTS_SLUG,
          data: {
            id: cardId,
            title: "Again",
            slug: `again-${String(Math.random()).slice(2, 10)}`,
            status: "published",
            content: {
              formatVersion: DOCUMENT_FORMAT_VERSION,
              kind: "component",
              nodes: [heading("t", "Again")],
            },
          },
          overrideAccess: true,
        });

      await expect(again()).rejects.toThrow(
        "A component with this id was deleted; choose a new id."
      );
      expect(await exists(t, cardId)).toBe(false);
    });
  }
);

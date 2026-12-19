/**
 * Saving a breakpoint set that removes a breakpoint strips every value stored
 * under it from the whole site: pages (their live rows and working drafts),
 * components, patterns, the shared styles, locked blocks and contentOnly
 * slots included; one removal is open at a time; an id being removed cannot
 * be defined again until its removal is done; a removal its save did not
 * finish is carried on by its own route; and every removal is audited. On
 * every configured dialect.
 *
 * And the window a save's validation leaves open: a save judged against the
 * set before the removal, committed after the removal's walk passed that
 * document, holds the removed values again. Two tests name it, one for a
 * write whose hooks run (re-queued after commit) and one for a write inside a
 * transaction (caught by the final walk), and in both the document ends
 * stripped.
 *
 * And what a done removal is owed afterwards: a write bringing its values back
 * opens it again whatever it was a moment before (the run store decides, at
 * the moment it acts), the removal job carries a reopened run on with nobody
 * asking, and a breakpoint defined again since keeps its values.
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  DOCUMENT_FORMAT_VERSION,
  expandSlotDefaults,
  fluidValue,
  makeNode,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  definePlugin,
  NextlyError,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { group, text } from "nextly/config";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FRAGMENTS_KEPT_DAYS,
  fragmentStore,
  type FragmentStore,
} from "../breakpoint-removal/fragments";
import { BREAKPOINT_REMOVAL_JOB } from "../breakpoint-removal/job";
import {
  removalRunStore,
  type RemovalRunStore,
} from "../breakpoint-removal/run-store";
import {
  BREAKPOINT_REMOVAL_SERVICE,
  type BreakpointRemovalService,
} from "../breakpoint-removal/service";
import { asDocument } from "../component-store-source";
import { blocks } from "../fields/blocksHelper";
import { documentKeyOf, type RewriteReport } from "../host-rewrite/contract";
import { documentHasWorkingDraft } from "../host-rewrite/site";
import {
  PAGE_BUILDER_PLUGIN_NAME,
  type SiteSettingsRead,
} from "../library-contract";
import { blockRegistry, blocksOf } from "../index";
import { pageBuilder } from "../plugin";
import { breakpointRemovalFragments } from "../schema/tables";
import { BREAKPOINT_REMOVAL_UNDONE_AUDIT } from "../site-breakpoint-undo";
import { BREAKPOINT_REMOVED_AUDIT } from "../site-settings";
import type { SiteStyleData } from "../site-style";
import {
  SITE_SETTINGS_WRITE_CONTEXT,
  SITE_STYLE_SLUG,
} from "../site-style-storage";
import { readStoredJson } from "../stored-json";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

type Node = Record<string, unknown>;

const DESKTOP = { id: "desktop", label: "Desktop" };
const TABLET = { id: "tablet", label: "Tablet", maxWidth: 900 };
const MOBILE = { id: "mobile", label: "Mobile", maxWidth: 600 };

const heading = (id: string, extra: Node = {}): Node => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: id, level: 2 },
  ...extra,
});

/** A colour at Mobile beside one at Tablet, which the removal keeps. */
const styledAtMobile: Node = {
  styles: {
    base: { tablet: { color: "#444444" }, mobile: { color: "#222222" } },
    hover: { mobile: { color: "#333333" } },
  },
};

/** What `styledAtMobile` leaves once Mobile is removed. */
const styledAfter: Node = {
  styles: { base: { tablet: { color: "#444444" } } },
};

/** The set an undo of Mobile's removal stores, as it records it. */
const WITH_MOBILE = { viewport: [TABLET, MOBILE], container: [] };

const doc = (kind: "page" | "component" | "pattern", nodes: Node[]) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind,
  nodes,
});

/**
 * A card whose body slot is locked contentOnly, registered into the site's
 * registry as each site boots: the registry refuses a name registered twice.
 */
const sealedCardBlocks = definePlugin({
  name: "bp",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init: ctx => {
    const base = {
      version: 1,
      description: "A block.",
      example: { props: {} },
      render: () => null,
    };
    blockRegistry(ctx).register([
      {
        ...base,
        name: "bp/headline",
        props: { text: { type: "text", role: "content" } },
        defaultProps: { text: "Title" },
      },
      {
        ...base,
        name: "bp/sealed-card",
        slots: {
          body: {
            defaultBlock: [{ type: "bp/headline" }],
            lock: "contentOnly",
          },
        },
      },
    ] as never);
  },
});

/** The page builder of the site booted last, whose blocks a card is made of. */
let builder: ReturnType<typeof pageBuilder>;

/** The sealed card as inserting it places it. */
function sealedCard(): BlockNode {
  return makeNode(
    "bp/sealed-card",
    1,
    {},
    expandSlotDefaults(
      "bp/sealed-card",
      blocksOf(builder).blockSource(),
      blocksOf(builder).nestingSource()
    )
  );
}

/**
 * A plugin that depends on the page builder, which is what lets it reach the
 * page builder's tables through its own `ctx.db`: the test's way to the run
 * store, as the write report calls it.
 */
function probePlugin(holder: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/breakpoint-removal-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      holder.runs = removalRunStore(ctx.db, ctx.dialect);
      holder.fragments = fragmentStore(ctx.db);
      ctx.hooks.on("beforeUpdate", "pages", context =>
        holder.pageSaving?.(
          (context.originalData as { slug?: unknown } | undefined)?.slug
        )
      );
      ctx.hooks.on("afterUpdate", "pages", () => holder.pageSaved?.());
      holder.age = async (runId, days) => {
        const t = ctx.db.table(breakpointRemovalFragments);
        await ctx.db
          .update(breakpointRemovalFragments, {
            createdAt: new Date(Date.now() - days * 24 * 60 * 60 * 1000),
          })
          .where(eq(t.runId, runId));
      };
      // A store whose first read of every run lands another save's write
      // before it answers: how a test races a retirement.
      holder.raced = afterRead => {
        let done = false;
        const db = new Proxy(ctx.db, {
          get(target, key, receiver) {
            const value: unknown = Reflect.get(target, key, receiver);
            if (key !== "select" || typeof value !== "function") return value;
            return (...args: unknown[]) => {
              const query = Reflect.apply(value, target, args) as {
                all: () => Promise<unknown[]>;
              };
              return new Proxy(query, {
                get(q, k, r) {
                  const member: unknown = Reflect.get(q, k, r);
                  if (k !== "all" || typeof member !== "function") {
                    return typeof member === "function"
                      ? member.bind(q)
                      : member;
                  }
                  return async () => {
                    const rows = (await Reflect.apply(
                      member,
                      q,
                      []
                    )) as unknown[];
                    if (!done) {
                      done = true;
                      await afterRead();
                    }
                    return rows;
                  };
                },
              });
            };
          },
        });
        return removalRunStore(db, ctx.dialect);
      };
    },
  });
}

/** What the probe hands the tests, and what a test has it do. */
interface Probe {
  /** Called as each page is saved, the walk's own saves included. */
  pageSaved?: () => void;
  /** Called with a page's slug before it is saved; throwing fails the save. */
  pageSaving?: (slug: unknown) => void;
  runs?: RemovalRunStore;
  fragments?: FragmentStore;
  /** Make every kept row of a removal `days` old. */
  age?: (runId: string, days: number) => Promise<void>;
  raced?: (afterRead: () => Promise<void>) => RemovalRunStore;
}

/** The plugin's removal job, as a jobs pass runs it. */
function removalJobPass(plugin: PluginDefinition): () => Promise<unknown> {
  const job = plugin.contributes?.jobs?.find(
    entry => entry.slug === BREAKPOINT_REMOVAL_JOB
  );
  if (job === undefined) throw new Error("the page builder has no removal job");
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

describe.each(getConfiguredTestDialects())(
  "removing a breakpoint strips what it held (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(siteStyle?: SiteStyleData): Promise<{
      t: TestNextly;
      svc: BreakpointRemovalService;
      fragments: () => {
        store: FragmentStore;
        age: (runId: string, days: number) => Promise<void>;
      };
      cookie: string;
      runs: () => RemovalRunStore;
      raced: (afterRead: () => Promise<void>) => RemovalRunStore;
      jobPass: () => Promise<unknown>;
      owner: string;
      probe: Probe;
    }> {
      const plugin = pageBuilder(siteStyle === undefined ? {} : { siteStyle });
      builder = plugin;
      const probe: Probe = {};
      current = await createTestNextly({
        dialect,
        plugins: [plugin, probePlugin(probe), sealedCardBlocks],
        seedPublic: true,
        // Entries whose blocks sit inside a group, which the walk reads but
        // does not write.
        collections: [
          {
            slug: "features",
            fields: [
              text({ name: "title" }),
              group({ name: "hero", fields: [blocks({ name: "body" })] }),
            ],
          } as never,
        ],
      });
      const t = current;
      // The site's first user is its owner, granted everything. Made first, so
      // the person below holds only what the test gives them.
      const owner = await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET, MOBILE], container: [] },
          classes: [
            {
              id: "c-card",
              slug: "card",
              label: "Card",
              orderIndex: 0,
              locked: true,
              styles: {
                base: { base: { color: "#111111" }, mobile: { color: "#222" } },
              },
            },
            {
              id: "c-band",
              slug: "band",
              orderIndex: 1,
              styles: { base: { mobile: { color: "#555555" } } },
            },
          ],
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      const svc = plugin.contributes?.services?.[
        BREAKPOINT_REMOVAL_SERVICE
      ]?.() as BreakpointRemovalService;
      return {
        t,
        svc,
        fragments: () => {
          if (probe.fragments === undefined || probe.age === undefined) {
            throw new Error("no probe");
          }
          return { store: probe.fragments, age: probe.age };
        },
        cookie: await manager(t),
        runs: () => {
          if (probe.runs === undefined) throw new Error("no probe");
          return probe.runs;
        },
        raced: afterRead => {
          if (probe.raced === undefined) throw new Error("no probe");
          return probe.raced(afterRead);
        },
        jobPass: removalJobPass(plugin),
        owner: await sessionOf(owner.item.id, owner.item.email, "Owner"),
        probe,
      };
    }

    /** A signed-in person who may manage the site and nothing else. */
    async function manager(t: TestNextly): Promise<string> {
      const created = await t.nextly.users.create({
        email: "manager@example.com",
        password: "Password123!",
        data: { name: "Manager", isActive: true },
      });
      const userId = created.item.id;
      const permissions = await t.nextly.permissions.find({ limit: 500 });
      const found = permissions.items.find(
        item => item.slug === "manage-page-builder-site"
      );
      if (found === undefined) throw new Error("the permission is not seeded");
      const role = await t.nextly.roles.create({
        data: { name: "Manager", slug: "manager", permissionIds: [found.id] },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
      return sessionOf(userId, created.item.email, "Manager");
    }

    /** A signed-in session cookie for a user. */
    async function sessionOf(
      userId: string,
      email: string,
      name: string
    ): Promise<string> {
      const token = await signAccessToken(
        buildClaims({
          userId,
          email,
          name,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** Discard a page's working draft, as the editor does, through core's route. */
    async function discardDraft(cookie: string, id: string): Promise<number> {
      const path = [
        "collections",
        "pages",
        "entries",
        id,
        "versions",
        "working-draft",
      ];
      // The author discards whatever the draft holds now.
      const response = await createDynamicHandlers().DELETE(
        new Request(`${ORIGIN}/api/${path.join("/")}?_overwrite=true`, {
          method: "DELETE",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
          },
        }),
        { params: Promise.resolve({ params: path }) }
      );
      await response.text();
      return response.status;
    }

    /** The list a save is made from: the stored one, or `null` for the code's. */
    async function storedList(): Promise<unknown> {
      const row = (await current?.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | undefined;
      return readStoredJson(row?.breakpoints) ?? null;
    }

    /**
     * One of the plugin's site routes, through the real dispatcher. A save of
     * the screen sizes goes with the list it was made from, as Settings sends.
     */
    async function post(
      cookie: string,
      route: string[],
      body: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const path = [
        "plugins",
        ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
        ...route,
      ];
      const response = await createDynamicHandlers().POST(
        new Request(`${ORIGIN}/api/${path.join("/")}`, {
          method: "POST",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify(
            route.join("/") === "site/breakpoints"
              ? { base: await storedList(), ...(body as object) }
              : body
          ),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      };
    }

    /**
     * A save the person confirmed after the dry run, as the editor sends it:
     * the dry run first, then the confirmation with the version it answered.
     */
    const save = async (cookie: string, viewport: unknown[]) => {
      const breakpoints = { viewport, container: [] };
      const checked = await post(cookie, ["site", "breakpoints"], {
        breakpoints,
        dryRun: true,
      });
      const version = (checked.body.item as { version?: unknown } | undefined)
        ?.version;
      return post(cookie, ["site", "breakpoints"], {
        breakpoints,
        confirmRemoval: true,
        ...(typeof version === "string" ? { version } : {}),
      });
    };

    /** A stored blocks value's nodes, in one form. */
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

    async function create(
      t: TestNextly,
      collection: string,
      data: Record<string, unknown>
    ): Promise<string> {
      const created = await t.nextly.create({
        collection,
        data,
        overrideAccess: true,
      });
      return String(created.item.id);
    }

    /** The site style's stored shared styles, by id. */
    async function storedClasses(
      t: TestNextly
    ): Promise<Map<string, Record<string, unknown>>> {
      const row = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as { classes?: unknown };
      const list = (
        typeof row.classes === "string" ? JSON.parse(row.classes) : row.classes
      ) as Record<string, unknown>[];
      return new Map(list.map(entry => [String(entry.id), entry]));
    }

    /** Plant a value into a page's live row past every check, as a fixture. */
    async function plant(
      t: TestNextly,
      id: string,
      content: unknown
    ): Promise<void> {
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug("pages"))!.tableName;
      await t.adapter.update(
        table,
        // SQLite stores a JSON column as text; the others take the value.
        { content: dialect === "sqlite" ? JSON.stringify(content) : content },
        { and: [{ column: "id", op: "=", value: id }] }
      );
    }

    /** Walk a run to its end, a document at a time. */
    async function walkToTheEnd(
      svc: BreakpointRemovalService,
      runId: string
    ): Promise<RewriteReport[]> {
      const reports: RewriteReport[] = [];
      for (let call = 0; call < 200; call += 1) {
        const report = await svc.walk(runId, { maxDocuments: 1 });
        reports.push(report);
        if (report.finished) return reports;
      }
      throw new Error("the walk did not finish");
    }

    /**
     * Write Mobile's values back into a page inside a transaction, which the
     * save check skips, as a write validated before a removal and committed
     * after it would.
     */
    async function writeBackInATransaction(
      t: TestNextly,
      id: string,
      node: Node = heading("a", styledAtMobile)
    ): Promise<void> {
      const service = t.getService("collectionService") as unknown as {
        updateMany: (
          slug: string,
          entries: Array<{ id: string; data: Record<string, unknown> }>,
          ctx: Record<string, unknown>
        ) => Promise<{ successful: number; failed: number }>;
      };
      const result = await service.updateMany(
        "pages",
        [
          {
            id,
            data: { content: doc("page", [node]), _overwrite: true },
          },
        ],
        { overrideAccess: true }
      );
      expect(result.successful).toBe(1);
    }

    /** Carry a removal on through its route, as the person managing the site. */
    const carryOn = (cookie: string, runId: string) =>
      post(cookie, ["site", "breakpoints", "removal"], { runId });

    /** The removal's audit rows, or another kind's. */
    async function auditRows(
      t: TestNextly,
      kind: string = BREAKPOINT_REMOVED_AUDIT
    ): Promise<Array<Record<string, unknown>>> {
      const rows = await t.adapter.select<{ metadata: unknown }>("audit_log", {
        where: {
          and: [{ column: "kind", op: "=", value: kind }],
        },
      });
      return rows.map(
        row =>
          (typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata) as Record<string, unknown>
      );
    }

    it("strips pages, drafts, components, patterns, shared styles and locks, and audits it", async () => {
      const { t, svc, cookie } = await boot();
      const live = await create(t, "pages", {
        title: "Home",
        slug: "home",
        status: "published",
        content: doc("page", [
          heading("a", styledAtMobile),
          heading("locked", { ...styledAtMobile, locked: true }),
          heading("hidden", { visibility: { devices: { mobile: false } } }),
        ]),
      });
      const draftOnly = await create(t, "pages", {
        title: "Draft",
        slug: "draft",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const withDraft = await create(t, "pages", {
        title: "Pending",
        slug: "pending",
        status: "published",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      // An edit saved without publishing: a pending draft over the live row.
      await t.nextly.update({
        collection: "pages",
        id: withDraft,
        data: {
          content: doc("page", [heading("a", styledAtMobile), heading("b")]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const card = sealedCard();
      expect(card.slots?.body).toHaveLength(1);
      const sealed = await create(t, "pages", {
        title: "Sealed",
        slug: "sealed",
        content: doc("page", [structuredClone(card) as unknown as Node]),
      });
      // A contentOnly child styled at Mobile, which no save could have put
      // there after its creation: planted as a page stored before the lock.
      card.slots!.body![0]!.styles = styledAtMobile.styles as never;
      await plant(t, sealed, doc("page", [card as unknown as Node]));
      const component = await create(t, "components", {
        title: "Promo",
        slug: "promo",
        status: "published",
        content: doc("component", [heading("x", styledAtMobile)]),
      });
      const pattern = await create(t, "patterns", {
        title: "Hero",
        slug: "hero",
        granularity: "section",
        content: doc("pattern", [heading("p", styledAtMobile)]),
      });

      const saved = await save(cookie, [TABLET]);

      expect(saved.status).toBe(200);
      const item = saved.body.item as Record<string, unknown>;
      expect(item.removal).toMatchObject({ finished: true, left: 1 });
      // The live page, its locked block, its hide; still published.
      const home = await nodesOf(t, "pages", live);
      expect(home[0]).toEqual(heading("a", styledAfter));
      expect(home[1]).toEqual(
        heading("locked", { ...styledAfter, locked: true })
      );
      // Mobile was the narrowest device, so its hide leaves nothing behind.
      expect(home[2]).toEqual(heading("hidden"));
      const homeRow = (await t.nextly.findByID({
        collection: "pages",
        id: live,
        overrideAccess: true,
        depth: 0,
      })) as { status?: unknown };
      expect(homeRow.status).toBe("published");
      // A page never published, and a pending draft over a live row: the
      // draft is stripped, the live row is reported left for its author.
      expect((await nodesOf(t, "pages", draftOnly))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect((await nodesOf(t, "pages", withDraft, true))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect((await nodesOf(t, "pages", withDraft))[0]).toEqual(
        heading("a", styledAtMobile)
      );
      // The contentOnly child.
      const sealedAfter = (
        await nodesOf(t, "pages", sealed)
      )[0] as unknown as BlockNode;
      expect(sealedAfter.slots?.body?.[0]?.styles).toEqual(styledAfter.styles);
      // A component and a pattern.
      expect((await nodesOf(t, "components", component))[0]).toEqual(
        heading("x", styledAfter)
      );
      expect((await nodesOf(t, "patterns", pattern))[0]).toEqual(
        heading("p", styledAfter)
      );
      // The shared styles, the locked one still locked.
      const classes = await storedClasses(t);
      expect(classes.get("c-card")).toMatchObject({
        locked: true,
        styles: { base: { base: { color: "#111111" } } },
      });
      expect(classes.get("c-band")?.styles).toEqual({});
      // Done: no removal is open, and the run is kept as the record.
      expect(await svc.openRun()).toBeNull();
      const runId = (item.removal as { runId: string }).runId;
      expect(await svc.runById(runId)).toMatchObject({
        open: false,
        phase: "done",
        removedIds: ["mobile"],
        before: { viewport: [TABLET, MOBILE], container: [] },
      });
      // One audit row, with what the removal dropped.
      const audit = await auditRows(t);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        runId,
        breakpointId: "mobile",
        breakpointLabel: "Mobile",
        sharedStyles: 2,
        components: 1,
        patterns: 1,
        complete: true,
      });
      expect(audit[0]?.pages).toBeGreaterThanOrEqual(4);
    });

    it("keeps what each strip took out, every form and the shared styles, before taking it out", async () => {
      const { t, cookie, fragments } = await boot();
      const live = await create(t, "pages", {
        title: "Home",
        slug: "home",
        status: "published",
        content: doc("page", [
          heading("a", styledAtMobile),
          heading("hidden", { visibility: { devices: { mobile: false } } }),
          heading("plain"),
        ]),
      });
      const withDraft = await create(t, "pages", {
        title: "Pending",
        slug: "pending",
        status: "published",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      await t.nextly.update({
        collection: "pages",
        id: withDraft,
        data: {
          content: doc("page", [heading("a", styledAtMobile), heading("b")]),
          _overwrite: true,
        },
        overrideAccess: true,
      });

      const saved = await save(cookie, [TABLET]);
      expect(saved.status).toBe(200);
      const runId = (
        (saved.body.item as Record<string, unknown>).removal as {
          runId: string;
        }
      ).runId;
      const kept = await fragments().store.forRun(runId);
      const at = (id: string, form: string) =>
        kept.filter(row => row.host?.id === id && row.form === form);
      const mobileOf = {
        styles: {
          base: { mobile: { color: "#222222" } },
          hover: { mobile: { color: "#333333" } },
        },
      };
      // The live page: each block that held something, by its id; the
      // block that held nothing is not there.
      expect(at(live, "published")).toEqual([
        expect.objectContaining({
          runId,
          host: expect.objectContaining({ id: live, path: ["content"] }),
          fragment: {
            nodes: {
              a: mobileOf,
              hidden: {
                visibility: {
                  before: { devices: { mobile: false } },
                  after: (await nodesOf(t, "pages", live))[1]?.visibility,
                },
              },
            },
          },
        }),
      ]);
      // A pending draft over a live row: the draft is stripped and kept; the
      // live row is left as it is, so nothing of it is kept.
      expect(at(withDraft, "draft")).toEqual([
        expect.objectContaining({ fragment: { nodes: { a: mobileOf } } }),
      ]);
      expect(at(withDraft, "published")).toEqual([]);
      // The shared styles, as the set's write took them out.
      expect(kept.filter(row => row.form === "site")).toEqual([
        expect.objectContaining({
          host: null,
          fragment: {
            classes: {
              "c-card": { base: { mobile: { color: "#222" } } },
              "c-band": { base: { mobile: { color: "#555555" } } },
            },
            overridden: [],
          },
        }),
      ]);
    });

    it("deletes what removals took out once past the window they can be undone in, in the removal job", async () => {
      const { t, cookie, fragments, jobPass } = await boot();
      await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (
        (saved.body.item as Record<string, unknown>).removal as {
          runId: string;
        }
      ).runId;
      const { store, age } = fragments();
      const kept = (await store.forRun(runId)).length;
      expect(kept).toBeGreaterThan(1);
      // CONTROL: a day short of the window, a pass keeps them.
      await age(runId, FRAGMENTS_KEPT_DAYS - 1);
      await jobPass();
      expect(await store.forRun(runId)).toHaveLength(kept);
      // Past it, a pass deletes them.
      await age(runId, FRAGMENTS_KEPT_DAYS + 1);
      await jobPass();
      expect(await store.forRun(runId)).toEqual([]);
    });

    it("discards a row by its id, and forgets every row of a removal that was dropped", async () => {
      const { svc, fragments } = await boot();
      const run = await svc.begin(["mobile"], null, "user:test");
      const row = {
        runId: run.id,
        host: null,
        form: "site" as const,
        fragment: { classes: {}, overridden: [] },
      };
      const first = await svc.keepFragment(row);
      await svc.keepFragment(row);
      const { store } = fragments();
      expect(await store.forRun(run.id)).toHaveLength(2);
      // Its write was not made: that row alone goes.
      await svc.discardFragment(first);
      expect(await store.forRun(run.id)).toHaveLength(1);
      // The removal is dropped: nothing it kept is owed back.
      await svc.abandon(run.id);
      expect(await store.forRun(run.id)).toEqual([]);
      expect(await svc.runById(run.id)).toBeNull();
    });

    it("refuses a second removal while one is open", async () => {
      const { svc, cookie } = await boot();
      // Open for a breakpoint the set below does not define again.
      await svc.begin(["wide"], null, "user:someone");

      const second = await save(cookie, [TABLET]);

      expect(second.status).toBe(409);
      expect(JSON.stringify(second.body)).toContain(
        "Another screen size removal is still running. Try again when it has finished."
      );
    });

    it("refuses a set defining a breakpoint still being removed, and allows it once done", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const run = await svc.begin(["mobile"], null, "user:someone");
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      await svc.publish(run.id);

      const readded = await save(cookie, [TABLET, MOBILE]);
      expect(readded.status).toBe(409);
      expect(JSON.stringify(readded.body)).toContain(
        "A screen size in this set is still being removed."
      );

      await walkToTheEnd(svc, run.id);
      const again = await save(cookie, [TABLET, MOBILE]);
      expect(again.status).toBe(200);
      // Defined again, Mobile starts empty.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
    });

    it("carries on a removal its save did not finish, through its own route", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      // A removal whose save stored the set and ran out of time to walk.
      const run = await svc.begin(["mobile"], null, "user:someone");
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      await svc.publish(run.id);

      const carried = await post(cookie, ["site", "breakpoints", "removal"], {
        runId: run.id,
      });

      expect(carried.status).toBe(200);
      expect(carried.body.item).toMatchObject({
        runId: run.id,
        finished: true,
      });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect(await svc.openRun()).toBeNull();
    });

    it("closes a published removal whose breakpoints the site still defines, stripping nothing", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      // A save that stopped before storing its set: its run published by
      // the removal job once it was past being prepared.
      const run = await svc.begin(["mobile"], null, "user:someone");
      await svc.publish(run.id);

      const carried = await post(cookie, ["site", "breakpoints", "removal"], {
        runId: run.id,
      });

      expect(carried.status).toBe(200);
      expect(carried.body.item).toMatchObject({ finished: true, left: 0 });
      // Closed and kept as the record, so the open slot is free.
      expect(await svc.runById(run.id)).toMatchObject({ open: false });
      expect(await svc.openRun()).toBeNull();
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
    });

    it("strips a page re-queued by a save committed after the walk passed it", async () => {
      const { t, svc } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const run = await svc.begin(["mobile"], null, "user:someone");
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      await svc.publish(run.id);
      // Walked until the converting walk has passed the page.
      for (let call = 0; call < 50; call += 1) {
        await svc.walk(run.id, { maxDocuments: 1 });
        if ((await svc.runById(run.id))?.phase === "final") break;
      }
      expect((await svc.runById(run.id))?.phase).toBe("final");
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );

      // The racing save commits, bringing the removed values back: one
      // validated before the set was stored, as a write inside a transaction
      // is not judged against it, whose hooks still run after commit.
      await writeBackInATransaction(t, id);
      // CONTROL: the page holds them again.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
      // Re-queued after commit: the run is back on its converting walk.
      expect((await svc.runById(run.id))?.phase).toBe("converting");

      const reports = await walkToTheEnd(svc, run.id);

      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect(reports.flatMap(report => report.rewritten)).toContainEqual(
        expect.objectContaining({ slug: "pages", id })
      );
    });

    it("strips a page a write with no hooks put the removed values back into, in the final walk", async () => {
      const { t, svc } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const run = await svc.begin(["mobile"], null, "user:someone");
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      await svc.publish(run.id);
      // Walked until the page is stripped and the run is not yet done.
      for (let call = 0; call < 50; call += 1) {
        const report = await svc.walk(run.id, { maxDocuments: 1 });
        expect(report.finished).toBe(false);
        if (report.rewritten.some(host => host.id === id)) break;
      }
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );

      // A write whose hooks did not run (as a bulk import's may not) brings
      // the removed values back after the walk passed the page: nothing
      // re-queues it, and its progress row still says it was stripped.
      await plant(t, id, doc("page", [heading("a", styledAtMobile)]));
      // CONTROL: the page holds them again.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );

      const reports = await walkToTheEnd(svc, run.id);

      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect(
        reports.flatMap(report => report.caughtByFinalWalk)
      ).toContainEqual(expect.objectContaining({ slug: "pages", id }));
      expect(await svc.openRun()).toBeNull();
    });

    it("keeps a breakpoint a left draft still holds from being added again until it is carried on", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Pending",
        slug: "pending",
        status: "published",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      // An edit saved without publishing: a pending draft over the live row.
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", [heading("a", styledAtMobile), heading("b")]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const saved = await save(cookie, [TABLET]);
      expect(saved.body.item).toMatchObject({
        removal: { finished: true, left: 1 },
      });
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      // CONTROL: done, with the live row under the draft still holding Mobile.
      expect(await svc.runById(runId)).toMatchObject({ open: false });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );

      const refused = await save(cookie, [TABLET, MOBILE]);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain(
        "Some pages still hold styles for that screen size (a draft is waiting to be published). Publish or discard those drafts, then add it again."
      );

      // The author publishes the draft, which the removal had stripped.
      const draft = await nodesOf(t, "pages", id, true);
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", draft),
          status: "published",
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const carried = await carryOn(cookie, runId);
      expect(carried.status).toBe(200);
      expect(carried.body.item).toMatchObject({ finished: true, left: 0 });

      const readded = await save(cookie, [TABLET, MOBILE]);
      expect(readded.status).toBe(200);
      // Defined again, Mobile starts empty on the live row.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
    });

    it("opens a done removal again for a write that brings its values back, and strips it when carried on", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      expect(await svc.runById(runId)).toMatchObject({ open: false });

      await writeBackInATransaction(t, id);
      // CONTROL: the page holds Mobile's values again.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
      // The done run is open again, back on its converting walk.
      expect(await svc.runById(runId)).toMatchObject({
        open: true,
        phase: "converting",
      });

      const carried = await carryOn(cookie, runId);
      expect(carried.body.item).toMatchObject({ finished: true });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect(await svc.runById(runId)).toMatchObject({ open: false });
    });

    it("leaves a done removal closed for values under a breakpoint the site defines again", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a")]),
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(200);

      // Styles at Mobile, which the site defines again: the site's own.
      await writeBackInATransaction(t, id);

      expect(await svc.runById(runId)).toMatchObject({ open: false });
      expect(await svc.holding()).toEqual([]);
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
    });

    it("records a write brought back while another removal is open as left, which keeps the breakpoint out", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      const other = await svc.begin(["wide"], null, "user:someone");

      await writeBackInATransaction(t, id);

      // The open slot is taken, so the done run records the page as left.
      expect(await svc.runById(runId)).toMatchObject({ open: false });
      await svc.abandon(other.id);
      const refused = await save(cookie, [TABLET, MOBILE]);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain(
        "Some content still holds styles for that screen size"
      );

      const carried = await carryOn(cookie, runId);
      expect(carried.body.item).toMatchObject({ finished: true, left: 0 });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(200);
    });

    it("strips only the breakpoints still removed from a run opened again after one was defined again", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      // Tablet and Mobile removed together, then Tablet defined again.
      const saved = await save(cookie, [DESKTOP]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      expect(await svc.runById(runId)).toMatchObject({
        open: false,
        removedIds: ["tablet", "mobile"],
      });
      expect((await save(cookie, [DESKTOP, TABLET])).status).toBe(200);

      // A write validated before the removal brings both back.
      await writeBackInATransaction(t, id);
      // CONTROL: opened again, for Mobile, which the site does not define.
      expect(await svc.runById(runId)).toMatchObject({ open: true });
      // The set defining Tablet already is not taken for a re-add of it.
      expect((await save(cookie, [DESKTOP, TABLET])).status).toBe(200);

      const carried = await carryOn(cookie, runId);

      expect(carried.body.item).toMatchObject({ finished: true });
      // Mobile stripped; Tablet's value, under a breakpoint the site emits
      // again, kept.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect(await svc.runById(runId)).toMatchObject({ open: false });
    });

    it("opens a run again for a write committed after the run closed, deciding when it acts", async () => {
      const { t, svc, cookie, runs } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const run = await svc.begin(["mobile"], null, "user:someone");
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      await svc.publish(run.id);
      const key = documentKeyOf({ kind: "collection", slug: "pages", id });
      // Re-queued while the run is open.
      expect(await runs().requeueDocument(run.id, key)).toBe("requeued");
      // The run closes, as its final walk would between a write report's
      // read of the runs and its act: the report still finds it open.
      await walkToTheEnd(svc, run.id);
      expect(await svc.runById(run.id)).toMatchObject({ open: false });
      // A write the walk did not see brings the values back.
      await plant(t, id, doc("page", [heading("a", styledAtMobile)]));

      expect(await runs().requeueDocument(run.id, key)).toBe("reopened");

      expect(await svc.runById(run.id)).toMatchObject({
        open: true,
        phase: "converting",
      });
      const carried = await carryOn(cookie, run.id);
      expect(carried.body.item).toMatchObject({ finished: true });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
    });

    it("carries a run a write opened again on in the removal job, with nobody asking", async () => {
      const { t, svc, cookie, jobPass } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      await writeBackInATransaction(t, id);
      // CONTROL: opened again, and the page holds Mobile's values.
      expect(await svc.runById(runId)).toMatchObject({ open: true });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );

      await jobPass();

      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
      expect(await svc.runById(runId)).toMatchObject({ open: false });
      expect(await svc.openRun()).toBeNull();
    });

    it("stores a set removing a breakpoint without stripping anything when the removal is not confirmed", async () => {
      const { t, cookie, runs } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });

      const saved = await post(cookie, ["site", "breakpoints"], {
        breakpoints: { viewport: [TABLET], container: [] },
      });

      expect(saved.status).toBe(200);
      expect(saved.body.item).not.toHaveProperty("removal");
      const stored = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as { breakpoints?: unknown };
      const breakpoints =
        typeof stored.breakpoints === "string"
          ? (JSON.parse(stored.breakpoints) as unknown)
          : stored.breakpoints;
      expect(breakpoints).toEqual({ viewport: [TABLET], container: [] });
      // Nothing opened, and nothing stripped: the page and the shared style
      // keep their Mobile values.
      expect(await runs().runs()).toEqual([]);
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
      expect(JSON.stringify((await storedClasses(t)).get("c-band"))).toContain(
        "mobile"
      );
    });

    it("lets a breakpoint a published draft resolved be added again once the removal job has run", async () => {
      const { t, svc, cookie, jobPass } = await boot();
      const id = await create(t, "pages", {
        title: "Pending",
        slug: "pending",
        status: "published",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", [heading("a", styledAtMobile), heading("b")]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      // CONTROL: done, with the page left and Mobile refused.
      expect(saved.body.item).toMatchObject({
        removal: { finished: true, left: 1 },
      });
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(409);

      // The author publishes the draft, which the removal had stripped: the
      // write holds nothing under Mobile.
      const draft = await nodesOf(t, "pages", id, true);
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", draft),
          status: "published",
          _overwrite: true,
        },
        overrideAccess: true,
      });
      await jobPass();

      // No carry-on route called: the run walked the page again and closed.
      expect(await svc.runById(runId)).toMatchObject({ open: false });
      expect(await svc.holding()).toEqual([]);
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(200);
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
    });

    it("records the breakpoints the stylesheet was emitted under when a removal begins", async () => {
      const { svc, cookie } = await boot();
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;

      expect(await svc.runById(runId)).toMatchObject({
        before: { viewport: [TABLET, MOBILE], container: [] },
        beforeEmitted: { viewport: [TABLET, MOBILE], container: [] },
      });
    });

    it("keeps a page saving with what it held after an unconfirmed removal", async () => {
      const { t, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const saved = await post(cookie, ["site", "breakpoints"], {
        breakpoints: { viewport: [TABLET], container: [] },
      });
      expect(saved.status).toBe(200);

      // The author saves the page as it is, Mobile's values and all, and
      // copies the style onto another block: none of it is new to the page.
      const written = await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", [
            heading("a", styledAtMobile),
            heading("b", styledAtMobile),
          ]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      expect(written.item).toMatchObject({ id });
    });

    it("re-queues a page whose blocks sit in a group once a write clears what a removal left there", async () => {
      const { t, svc, cookie, jobPass } = await boot();
      const fid = await create(t, "features", {
        title: "Feature",
        hero: { body: doc("page", [heading("a", styledAtMobile)]) },
      });
      await save(cookie, [TABLET]);
      // CONTROL: the walk could not write the group's blocks, so the entry is
      // left and the breakpoint refused.
      expect(await svc.holding()).toHaveLength(1);
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(409);

      // The author clears the value; the write holds no blocks at its top
      // level.
      await t.nextly.update({
        collection: "features",
        id: fid,
        data: { hero: { body: doc("page", [heading("a")]) }, _overwrite: true },
        overrideAccess: true,
      });
      await jobPass();

      expect(await svc.holding()).toEqual([]);
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(200);
    });

    it("strips nothing with an old run once its breakpoint was defined again and removed unconfirmed", async () => {
      const { t, svc, cookie } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const saved = await save(cookie, [TABLET]);
      const runId = (saved.body.item as { removal: { runId: string } }).removal
        .runId;
      // Mobile defined again: the run gives up its claim on it.
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(200);
      expect(await svc.runById(runId)).toMatchObject({
        removedIds: [],
        readdedIds: ["mobile"],
      });
      // The author styles at Mobile again, then Mobile is removed without
      // confirming, which promises to leave those values alone.
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", [heading("a", styledAtMobile)]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const unconfirmed = await post(cookie, ["site", "breakpoints"], {
        breakpoints: { viewport: [TABLET], container: [] },
      });
      expect(unconfirmed.status).toBe(200);

      // A save carrying them is no reason to open the old run.
      await writeBackInATransaction(t, id);

      expect(await svc.runById(runId)).toMatchObject({ open: false });
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
    });

    it("lets a breakpoint a discarded draft resolved be added again once the removal job has run", async () => {
      const { t, svc, cookie, jobPass, owner } = await boot();
      const id = await create(t, "pages", {
        title: "Pending",
        slug: "pending",
        status: "published",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          content: doc("page", [heading("a", styledAtMobile), heading("b")]),
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const saved = await save(cookie, [TABLET]);
      expect(saved.body.item).toMatchObject({
        removal: { finished: true, left: 1 },
      });
      // CONTROL: a pass with the draft still there opens nothing.
      await jobPass();
      expect(await svc.openRun()).toBeNull();
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(409);
      // What the pass asks of the page, read as the system.
      const site = {
        nextly: async () => t.nextly as never,
        locales: () => [] as string[],
      };
      const page = { kind: "collection" as const, slug: "pages", id };
      expect(await documentHasWorkingDraft(site, page)).toBe(true);

      // The author throws the draft away, which runs no write hook.
      expect(await discardDraft(owner, id)).toBe(200);
      expect(await documentHasWorkingDraft(site, page)).toBe(false);
      await jobPass();

      expect(await svc.holding()).toEqual([]);
      expect((await save(cookie, [TABLET, MOBILE])).status).toBe(200);
      // The live row, written once its draft was gone.
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
    });

    it("leaves a run its save has not stored the set for yet to that save, in the removal job", async () => {
      const { t, svc, jobPass } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      // A save has opened its run and is still counting: Mobile is defined.
      const run = await svc.begin(["mobile"], null, "user:someone");

      await jobPass();
      // Walked by nobody before it is published, the save's route included.
      expect((await svc.walk(run.id, {})).finished).toBe(false);

      // Not closed with nothing done: still open, still being prepared.
      expect(await svc.runById(run.id)).toMatchObject({
        open: true,
        preparing: true,
      });
      // The save stores its set and walks: the page is stripped.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      await svc.publish(run.id);
      await walkToTheEnd(svc, run.id);
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAfter)
      );
    });

    it("retires a re-added id from an open run too", async () => {
      const { svc, runs } = await boot();
      const run = await svc.begin(["tablet", "mobile"], null, "user:someone");
      await svc.publish(run.id);

      await runs().retire(["mobile"]);

      expect(await svc.runById(run.id)).toMatchObject({
        open: true,
        removedIds: ["tablet"],
        readdedIds: ["mobile"],
      });
    });

    it("retires every id two saves re-add at once from one run", async () => {
      const { svc, cookie, runs, raced } = await boot();
      // Tablet and Mobile removed together, the run done.
      await save(cookie, [DESKTOP]);
      const [run] = await runs().runs();
      if (run === undefined) throw new Error("no run");
      // One save retires Tablet while another, which has read the run,
      // retires Mobile.
      await raced(() => runs().retire(["tablet"])).retire(["mobile"]);

      expect(await svc.runById(run.id)).toMatchObject({
        removedIds: [],
        readdedIds: expect.arrayContaining(["tablet", "mobile"]),
      });
    });

    it("refuses a confirmed removal the site style changed under since its dry run", async () => {
      const { t, cookie, runs } = await boot();
      const id = await create(t, "pages", {
        title: "Home",
        slug: "home",
        content: doc("page", [heading("a", styledAtMobile)]),
      });
      const breakpoints = { viewport: [TABLET], container: [] };
      const checked = await post(cookie, ["site", "breakpoints"], {
        breakpoints,
        dryRun: true,
      });
      const version = (checked.body.item as { version?: unknown }).version;
      expect(typeof version).toBe("string");
      // Another manager changes the site's style after the dry run.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: {
            viewport: [
              TABLET,
              MOBILE,
              { id: "wide", label: "Wide", maxWidth: 1400 },
            ],
            container: [],
          },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });

      const confirmed = await post(cookie, ["site", "breakpoints"], {
        breakpoints,
        confirmRemoval: true,
        version,
      });
      const unversioned = await post(cookie, ["site", "breakpoints"], {
        breakpoints,
        confirmRemoval: true,
      });

      expect(confirmed.status).toBe(409);
      expect(JSON.stringify(confirmed.body)).toContain(
        "The site's screen sizes changed after you checked what removing them drops."
      );
      expect(unversioned.status).toBe(400);
      // Nothing opened, nothing stripped.
      expect(await runs().runs()).toEqual([]);
      expect((await nodesOf(t, "pages", id))[0]).toEqual(
        heading("a", styledAtMobile)
      );
    });

    it("refuses a save of the site style from a version another save replaced", async () => {
      const { t } = await boot();
      const read = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as { _rev?: unknown };
      // The version a breakpoint save hands back, as this site gives it.
      expect(typeof read._rev).toBe("string");
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          breakpoints: { viewport: [TABLET], container: [] },
          _overwrite: true,
        },
        overrideAccess: true,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });

      await expect(
        t.nextly.updateSingle({
          slug: SITE_STYLE_SLUG,
          data: {
            breakpoints: { viewport: [TABLET, MOBILE], container: [] },
            _rev: read._rev,
          },
          overrideAccess: true,
          context: { ...SITE_SETTINGS_WRITE_CONTEXT },
        })
      ).rejects.toMatchObject({ code: "STALE_VERSION" });
    });

    /**
     * Run a job pass with the clock past the time any save of `runId` takes,
     * measured from when the run was opened, which its UUIDv7 id carries: ids
     * made while an earlier test moved the clock carry that later time.
     */
    async function passAfterItsSaveStopped(
      jobPass: () => Promise<unknown>,
      runId: string
    ): Promise<void> {
      const opened = Number.parseInt(runId.replace(/-/g, "").slice(0, 12), 16);
      const later = vi
        .spyOn(Date, "now")
        .mockReturnValue(Math.max(opened, Date.now()) + 10 * 60 * 1000);
      try {
        await jobPass();
      } finally {
        later.mockRestore();
      }
    }

    /** What Settings reads of the site, as the person managing it. */
    async function readSettings(cookie: string): Promise<SiteSettingsRead> {
      const path = [
        "plugins",
        ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
        "site",
        "settings",
      ];
      const response = await createDynamicHandlers().GET(
        new Request(`${ORIGIN}/api/${path.join("/")}`, { headers: { cookie } }),
        { params: Promise.resolve({ params: path }) }
      );
      expect(response.status).toBe(200);
      return (await response.json()) as SiteSettingsRead;
    }

    /** Undo a removal through its route, as the person managing the site. */
    const undo = (cookie: string, runId: string) =>
      post(cookie, ["site", "breakpoints", "removal", "undo"], { runId });

    /** The run a save or an undo answered with. */
    const runIdOf = (answer: { body: Record<string, unknown> }): string =>
      (
        (answer.body.item as Record<string, unknown>).removal as {
          runId: string;
        }
      ).runId;

    /** A live row's whole stored document, as a page reads it. */
    async function contentOf(
      t: TestNextly,
      collection: string,
      id: string,
      draft = false
    ): Promise<unknown> {
      const row = (await t.nextly.findByID({
        collection,
        id,
        overrideAccess: true,
        status: "all",
        depth: 0,
        ...(draft ? { draft: true } : {}),
      })) as unknown as Record<string, unknown>;
      return asDocument(row.content);
    }

    describe("undoing a removal", () => {
      it("puts back exactly what it took out, locked blocks and styles included, and audits it", async () => {
        const { t, svc, cookie } = await boot();
        const original = doc("page", [
          heading("a", styledAtMobile),
          heading("locked", { ...styledAtMobile, locked: true }),
          heading("hidden", { visibility: { devices: { mobile: false } } }),
        ]);
        const live = await create(t, "pages", {
          title: "Home",
          slug: "home",
          status: "published",
          content: original,
        });
        const draftOnly = await create(t, "pages", {
          title: "Draft",
          slug: "draft",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const component = await create(t, "components", {
          title: "Promo",
          slug: "promo",
          status: "published",
          content: doc("component", [heading("x", styledAtMobile)]),
        });
        const classesBefore = await storedClasses(t);
        const removed = runIdOf(await save(cookie, [TABLET]));
        // CONTROL: the removal stripped them.
        expect((await nodesOf(t, "pages", live))[0]).toEqual(
          heading("a", styledAfter)
        );

        const undone = await undo(cookie, removed);

        expect(undone.status).toBe(200);
        const item = undone.body.item as Record<string, unknown>;
        expect(item.breakpoints).toEqual({
          viewport: [TABLET, MOBILE],
          container: [],
        });
        expect(item.removal).toMatchObject({
          finished: true,
          left: 0,
          undo: { undoes: removed, skipped: [] },
        });
        expect(await contentOf(t, "pages", live)).toEqual(asDocument(original));
        expect((await nodesOf(t, "pages", draftOnly))[0]).toEqual(
          heading("a", styledAtMobile)
        );
        expect((await nodesOf(t, "components", component))[0]).toEqual(
          heading("x", styledAtMobile)
        );
        // The shared styles, the locked one still locked.
        expect(await storedClasses(t)).toEqual(classesBefore);
        // The undo's run is done, and the removal no longer claims Mobile.
        const run = runIdOf(undone);
        expect(await svc.runById(run)).toMatchObject({
          open: false,
          undoes: removed,
        });
        expect(await svc.runById(removed)).toMatchObject({
          removedIds: [],
          readdedIds: ["mobile"],
        });
        expect(await auditRows(t, BREAKPOINT_REMOVAL_UNDONE_AUDIT)).toEqual([
          {
            runId: run,
            undoes: removed,
            breakpointIds: "mobile",
            breakpointLabels: "Mobile",
          },
        ]);
      });

      it("keeps a value set since, and reports each page it could not put everything back into, and why", async () => {
        const { t, cookie } = await boot();
        const edited = await create(t, "pages", {
          title: "Edited",
          slug: "edited",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const trimmed = await create(t, "pages", {
          title: "Trimmed",
          slug: "trimmed",
          content: doc("page", [
            heading("a", styledAtMobile),
            heading("b", styledAtMobile),
          ]),
        });
        const deleted = await create(t, "pages", {
          title: "Deleted",
          slug: "deleted",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        // Since the removal: a value set again under Mobile, a block
        // deleted, and a page deleted.
        const reset = {
          styles: {
            base: {
              tablet: { color: "#444444" },
              mobile: { color: "#999999" },
            },
          },
        };
        await plant(t, edited, doc("page", [heading("a", reset)]));
        await t.nextly.update({
          collection: "pages",
          id: trimmed,
          data: {
            content: doc("page", [heading("a", styledAfter)]),
            _overwrite: true,
          },
          overrideAccess: true,
        });
        await t.nextly.delete({
          collection: "pages",
          id: deleted,
          overrideAccess: true,
        });

        const undone = await undo(cookie, removed);

        expect(undone.status).toBe(200);
        // The author's value stays; the one they did not touch comes back.
        expect((await nodesOf(t, "pages", edited))[0]).toEqual(
          heading("a", {
            styles: {
              ...reset.styles,
              hover: { mobile: { color: "#333333" } },
            },
          })
        );
        expect((await nodesOf(t, "pages", trimmed))[0]).toEqual(
          heading("a", styledAtMobile)
        );
        const { undo: report } = (undone.body.item as Record<string, unknown>)
          .removal as { undo: { skipped: Array<Record<string, unknown>> } };
        const byId = new Map(report.skipped.map(entry => [entry.id, entry]));
        expect(byId.get(edited)).toMatchObject({
          values: 1,
          reason: "changed",
        });
        expect(byId.get(trimmed)).toMatchObject({
          values: 2,
          reason: "block-deleted",
        });
        expect(byId.get(deleted)).toMatchObject({ values: 2, reason: "gone" });
        expect(report.skipped).toHaveLength(3);
        expect(String(undone.body.message)).toContain("except 5 values");
      });

      it("puts a pending draft's values back, and the live row it left keeps its own", async () => {
        const { t, svc, cookie } = await boot();
        const withDraft = await create(t, "pages", {
          title: "Pending",
          slug: "pending",
          status: "published",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        await t.nextly.update({
          collection: "pages",
          id: withDraft,
          data: {
            content: doc("page", [heading("a", styledAtMobile), heading("b")]),
            _overwrite: true,
          },
          overrideAccess: true,
        });
        const saved = await save(cookie, [TABLET]);
        expect(
          (saved.body.item as Record<string, unknown>).removal
        ).toMatchObject({
          left: 1,
        });
        const removed = runIdOf(saved);

        const undone = await undo(cookie, removed);

        expect(undone.status).toBe(200);
        expect((await nodesOf(t, "pages", withDraft, true))[0]).toEqual(
          heading("a", styledAtMobile)
        );
        expect((await nodesOf(t, "pages", withDraft))[0]).toEqual(
          heading("a", styledAtMobile)
        );
        // Still a pending draft over the live row, each with its own blocks.
        expect(await nodesOf(t, "pages", withDraft, true)).toHaveLength(2);
        expect(await nodesOf(t, "pages", withDraft)).toHaveLength(1);
        // The removal claims nothing now: Mobile is a breakpoint again.
        expect(await svc.runById(removed)).toMatchObject({ removedIds: [] });
      });

      it("leaves a live row a draft was made over since for its author, counting nothing skipped", async () => {
        const { t, cookie } = await boot();
        const live = await create(t, "pages", {
          title: "Home",
          slug: "home",
          status: "published",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        // A draft over the stripped live row, made after the removal.
        await t.nextly.update({
          collection: "pages",
          id: live,
          data: {
            content: doc("page", [heading("a", styledAfter), heading("b")]),
            _overwrite: true,
          },
          overrideAccess: true,
        });

        const undone = await undo(cookie, removed);

        expect(undone.status).toBe(200);
        expect(
          (undone.body.item as Record<string, unknown>).removal
        ).toMatchObject({
          finished: true,
          left: 1,
          undo: { undoes: removed, skipped: [] },
        });
        // The live row waits for its author; the draft is theirs.
        expect((await nodesOf(t, "pages", live))[0]).toEqual(
          heading("a", styledAfter)
        );
        expect(await nodesOf(t, "pages", live, true)).toEqual([
          heading("a", styledAfter),
          heading("b"),
        ]);
      });

      it("takes out the override a removal stored of a code style, so the code's values apply again", async () => {
        const code = {
          id: "c-code",
          slug: "code",
          label: "Code",
          orderIndex: 5,
          locked: true,
          styles: {
            base: { base: { color: "#000000" }, mobile: { color: "#777777" } },
          },
        };
        const { t, cookie } = await boot({ classes: [code] } as SiteStyleData);
        const removed = runIdOf(await save(cookie, [TABLET]));
        // CONTROL: the removal stored the code's style without Mobile.
        expect((await storedClasses(t)).get("c-code")).toMatchObject({
          locked: true,
          styles: { base: { base: { color: "#000000" } } },
        });

        expect((await undo(cookie, removed)).status).toBe(200);

        expect((await storedClasses(t)).has("c-code")).toBe(false);
      });

      it("stores a code fluid text style's override across the site's range, which keeps following it and an undo takes out", async () => {
        // Made with "Fluid…" across the code's own range (the default, 360 to
        // 1280px); the site stores another range, so it draws the code's
        // style across that one, and so must the override the strip stores.
        const sizes = { small: 16, large: 32 };
        const code = {
          id: "c-code",
          slug: "code",
          label: "Code",
          orderIndex: 5,
          locked: true,
          role: "text",
          styles: {
            base: {
              base: { fontSize: fluidValue(sizes, { min: 360, max: 1280 }) },
              mobile: { color: "#777777" },
            },
          },
          fluidSizes: { base: sizes },
        };
        const { t, cookie } = await boot({ classes: [code] } as SiteStyleData);
        const range = async (min: number, max: number) =>
          t.nextly.updateSingle({
            slug: SITE_STYLE_SLUG,
            data: {
              tokens: { tokens: [], fluidRange: { min, max } },
              _overwrite: true,
            },
            overrideAccess: true,
          });
        await range(400, 800);

        const saved = await save(cookie, [TABLET]);
        // The strip's write passes the lock guard: it meets the locked code
        // style across the same range the strip stripped it at.
        expect(saved.status).toBe(200);
        const removed = runIdOf(saved);
        expect((await storedClasses(t)).get("c-code")).toMatchObject({
          locked: true,
          fluidSizes: { base: sizes },
          styles: {
            base: {
              base: { fontSize: fluidValue(sizes, { min: 400, max: 800 }) },
            },
          },
        });

        // A later range change remakes the override, as any stored text
        // style made with "Fluid…" follows the range.
        await range(500, 900);
        expect((await storedClasses(t)).get("c-code")?.styles).toEqual({
          base: {
            base: { fontSize: fluidValue(sizes, { min: 500, max: 900 }) },
          },
        });

        // The undo meets the code's style across the range now stored, so the
        // override is still exactly the strip's and is taken out.
        expect((await undo(cookie, removed)).status).toBe(200);
        expect((await storedClasses(t)).has("c-code")).toBe(false);
      });

      it("carries an undo its route did not finish on through the removal route", async () => {
        const { t, svc, cookie } = await boot();
        const live = await create(t, "pages", {
          title: "Home",
          slug: "home",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        // An undo opened, its set stored, and nothing walked yet.
        const opened = await svc.undo(removed, "user:test", WITH_MOBILE);
        await svc.retire(["mobile"]);
        await t.nextly.updateSingle({
          slug: SITE_STYLE_SLUG,
          data: {
            breakpoints: { viewport: [TABLET, MOBILE], container: [] },
            _overwrite: true,
          },
          overrideAccess: true,
          context: { ...SITE_SETTINGS_WRITE_CONTEXT },
        });
        await svc.publish(opened.id);

        const carried = await carryOn(cookie, opened.id);

        expect(carried.status).toBe(200);
        expect(carried.body.item as Record<string, unknown>).toMatchObject({
          runId: opened.id,
          finished: true,
          left: 0,
          undo: { undoes: removed, skipped: [] },
        });
        expect((await nodesOf(t, "pages", live))[0]).toEqual(
          heading("a", styledAtMobile)
        );
      });

      /**
       * Mobile removed from three published pages styled for it, stopped as
       * the first was stripped: its time runs out there, as it would with the
       * server.
       */
      async function stoppedHalfway() {
        const booted = await boot();
        const { t, cookie, probe } = booted;
        const pages: string[] = [];
        for (const slug of ["one", "two", "three"]) {
          pages.push(
            await create(t, "pages", {
              title: slug,
              slug,
              status: "published",
              content: doc("page", [heading("a", styledAtMobile)]),
            })
          );
        }
        /** The pages still holding Mobile's styles. */
        const holding = async (): Promise<string[]> => {
          const held: string[] = [];
          for (const id of pages) {
            const [node] = await nodesOf(t, "pages", id);
            if (JSON.stringify(node).includes('"mobile"')) held.push(id);
          }
          return held;
        };
        const classesBefore = await storedClasses(t);
        expect(await holding()).toHaveLength(3);
        const clock = vi.spyOn(Date, "now");
        const started = Date.now();
        probe.pageSaved = () => {
          clock.mockReturnValue(started + 60 * 60 * 1000);
        };
        const saved = await save(cookie, [TABLET]);
        delete probe.pageSaved;
        clock.mockRestore();
        expect(saved.body.item).toMatchObject({ removal: { finished: false } });
        const left = await holding();
        expect(left).toHaveLength(2);
        return {
          ...booted,
          pages,
          holding,
          classesBefore,
          runId: runIdOf(saved),
          /** A page the removal hasn't reached yet. */
          unreached: left[0] as string,
        };
      }

      it("finishes a removal whose server stopped halfway through the pages, and then undoes all of it", async () => {
        const {
          t,
          svc,
          cookie,
          jobPass,
          pages,
          holding,
          classesBefore,
          runId,
        } = await stoppedHalfway();

        // The list and the shared styles are stored; pages are left to do.
        const without = { viewport: [TABLET], container: [] };
        expect(await storedList()).toEqual(without);
        expect(await holding()).toHaveLength(2);
        expect(await svc.openRun()).toMatchObject({ id: runId });

        // Saving the same draft again changes nothing, and the rest can't be
        // undone before it is done.
        const again = await post(cookie, ["site", "breakpoints"], {
          base: WITH_MOBILE,
          breakpoints: without,
        });
        expect(again.status).toBe(200);
        expect(await holding()).toHaveLength(2);
        expect((await undo(cookie, runId)).status).toBe(409);
        expect(await storedList()).toEqual(without);

        // Nobody asks: the background job finishes it.
        await jobPass();
        expect(await holding()).toEqual([]);
        expect(await svc.openRun()).toBeNull();

        const undone = await undo(cookie, runId);
        expect(undone.body.item).toMatchObject({
          removal: { finished: true, left: 0, undo: { skipped: [] } },
        });
        expect(await storedList()).toEqual(WITH_MOBILE);
        for (const id of pages) {
          expect((await nodesOf(t, "pages", id))[0]).toEqual(
            heading("a", styledAtMobile)
          );
        }
        expect(await storedClasses(t)).toEqual(classesBefore);
      });

      it("never brings the removed styles back under a size added again before it has finished", async () => {
        const { t, svc, cookie, jobPass, holding, unreached } =
          await stoppedHalfway();
        // The same id, as the editor gives the same name: it waits.
        const refused = await save(cookie, [TABLET, MOBILE]);
        expect(refused.status).toBe(409);
        expect(JSON.stringify(refused.body)).toContain(
          "A screen size in this set is still being removed. Try again when its removal has finished."
        );
        expect(await storedList()).toEqual({
          viewport: [TABLET],
          container: [],
        });

        // The same name and width under an id of its own is another size. The
        // page still holds the old one's styles, and none of them are its.
        const again = { ...MOBILE, id: "mobile-again" };
        expect((await save(cookie, [TABLET, again])).status).toBe(200);
        const held = (await nodesOf(t, "pages", unreached))[0];
        expect(JSON.stringify(held)).not.toContain("mobile-again");
        // Someone styles the page for it, before the removal gets there.
        const own = { "mobile-again": { color: "#00ff00" } };
        const styled = (
          (held as { styles?: { base?: Record<string, unknown> } }).styles ?? {}
        ).base;
        await t.nextly.update({
          collection: "pages",
          id: unreached,
          data: {
            content: doc("page", [
              heading("a", {
                ...styledAtMobile,
                styles: { base: { ...styled, ...own } },
              }),
            ]),
            status: "published",
            _overwrite: true,
          },
          overrideAccess: true,
        });

        await jobPass();

        expect(await svc.openRun()).toBeNull();
        expect(await holding()).toEqual([]);
        const after = JSON.stringify((await nodesOf(t, "pages", unreached))[0]);
        expect(after).toContain('"mobile-again":{"color":"#00ff00"}');
        expect(after).not.toContain('"mobile":');

        // Finished, the first id can be added again. It starts empty, and what
        // is made for it stays, however often the job runs.
        expect((await save(cookie, [TABLET, again, MOBILE])).status).toBe(200);
        expect(
          JSON.stringify((await nodesOf(t, "pages", unreached))[0])
        ).not.toContain('"mobile":');
        await t.nextly.update({
          collection: "pages",
          id: unreached,
          data: {
            content: doc("page", [heading("a", styledAtMobile)]),
            status: "published",
            _overwrite: true,
          },
          overrideAccess: true,
        });
        await jobPass();
        expect((await nodesOf(t, "pages", unreached))[0]).toEqual(
          heading("a", styledAtMobile)
        );
      });

      it("takes a save of a page it hasn't reached yet, and keeps the author's change without the removed styles", async () => {
        const { t, jobPass, svc, unreached } = await stoppedHalfway();
        // Open in the builder since before the removal: its copy still holds
        // Mobile's styles, and the author adds a heading.
        const opened = (await t.nextly.findByID({
          collection: "pages",
          id: unreached,
          overrideAccess: true,
          depth: 0,
        })) as unknown as { _rev?: unknown };
        const edited = {
          content: doc("page", [
            heading("a", styledAtMobile),
            heading("added"),
          ]),
          status: "published",
        };
        const saved = await t.nextly.update({
          collection: "pages",
          id: unreached,
          data: { ...edited, _rev: opened._rev },
          overrideAccess: true,
        });
        expect(saved.item).toMatchObject({ id: unreached });

        await jobPass();
        expect(await svc.openRun()).toBeNull();
        expect(await nodesOf(t, "pages", unreached)).toEqual([
          heading("a", styledAfter),
          heading("added"),
        ]);

        // Saved again from the copy opened first, now that the removal has
        // been there: an older copy, so it is refused as any other is, and
        // the removed styles don't come back.
        await expect(
          t.nextly.update({
            collection: "pages",
            id: unreached,
            data: { ...edited, _rev: opened._rev },
            overrideAccess: true,
          })
        ).rejects.toMatchObject({ code: "STALE_VERSION" });
        expect((await nodesOf(t, "pages", unreached))[0]).toEqual(
          heading("a", styledAfter)
        );
      });

      it.each([
        [
          "refuses the save",
          () =>
            NextlyError.validation({
              errors: [
                { path: "title", code: "INVALID", message: "Not this page." },
              ],
            }),
        ],
        ["breaks every time", () => new Error("a broken hook")],
      ])(
        "finishes the other pages where one page %s, and says it isn't all done",
        async (_, failure) => {
          const { cookie, jobPass, holding, pages, probe, runId, t } =
            await stoppedHalfway();
          // The one the removal comes to first, so another waits behind it.
          const [stuck] = (await holding()).sort();
          const slug = ["one", "two", "three"][pages.indexOf(stuck as string)];
          probe.pageSaving = saving => {
            if (saving === slug) throw failure();
          };
          for (let pass = 0; pass < 3; pass += 1) {
            await jobPass().catch(() => undefined);
          }
          expect(await holding()).toEqual([stuck]);
          // Settings says so, "Mobile was removed, except from 1 entry it
          // couldn't change", and the other screen sizes can be changed.
          const read = await readSettings(cookie);
          expect(read.removals).toMatchObject([
            { runId, labels: ["Mobile"], open: false, left: 1 },
          ]);
          const wider = { ...TABLET, maxWidth: 950 };
          expect((await save(cookie, [wider])).status).toBe(200);

          // Added again, the size would bring that page's old styles back, so
          // it waits for the page.
          const tooSoon = await save(cookie, [wider, MOBILE]);
          expect(tooSoon.status).toBe(409);
          expect(JSON.stringify(tooSoon.body)).toContain(
            "Some content still holds styles for that screen size that could not be removed yet."
          );
          expect(await storedList()).toEqual({
            viewport: [wider],
            container: [],
          });

          // The page mended and saved, the removal finishes there too, with
          // nobody asking.
          delete probe.pageSaving;
          await t.nextly.update({
            collection: "pages",
            id: stuck as string,
            data: { title: "Mended", status: "published", _overwrite: true },
            overrideAccess: true,
          });
          await jobPass();
          expect(await holding()).toEqual([]);
          expect((await nodesOf(t, "pages", stuck as string))[0]).toEqual(
            heading("a", styledAfter)
          );
          expect((await readSettings(cookie)).removals).toEqual([]);
          // Now it can be added again, and starts empty there.
          expect((await save(cookie, [wider, MOBILE])).status).toBe(200);
          expect((await nodesOf(t, "pages", stuck as string))[0]).toEqual(
            heading("a", styledAfter)
          );
        }
      );

      /** What each database's driver raises for a moment, by its own code. */
      const momentary = {
        sqlite: ["SQLITE_BUSY", "SQLITE_LOCKED"],
        postgresql: ["40P01", "40001", "57P01"],
        mysql: ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"],
      }[dialect];

      it.each(momentary)(
        "finishes a page whose save the database ended for a moment (%s), in the same walk",
        async code => {
          const { jobPass, holding, pages, probe, svc } =
            await stoppedHalfway();
          const [stuck] = (await holding()).sort();
          const slug = ["one", "two", "three"][pages.indexOf(stuck as string)];
          let failures = 2;
          let saves = 0;
          probe.pageSaving = saving => {
            if (saving !== slug) return;
            saves += 1;
            if (failures > 0) {
              failures -= 1;
              // Nothing in its words says what it was.
              throw Object.assign(new Error("the driver's words"), { code });
            }
          };

          await jobPass();

          // Its third save is the one that landed, before the walk went on.
          expect(saves).toBe(3);
          expect(await holding()).toEqual([]);
          expect(await svc.openRun()).toBeNull();
        }
      );

      it.each([
        ["broke", () => new Error("a hook whose service was away")],
        [
          "ended as a conflict",
          () => NextlyError.conflict({ reason: "state", message: "Busy." }),
        ],
      ])(
        "goes back by itself to a page whose save %s for a whole walk",
        async (_, failure) => {
          const { cookie, jobPass, holding, pages, probe, runId } =
            await stoppedHalfway();
          const [stuck] = (await holding()).sort();
          const slug = ["one", "two", "three"][pages.indexOf(stuck as string)];
          probe.pageSaving = saving => {
            if (saving === slug) throw failure();
          };
          await jobPass();
          expect(await holding()).toEqual([stuck]);
          delete probe.pageSaving;

          // Nobody saves the page, and nobody asks.
          await jobPass();

          expect(await holding()).toEqual([]);
          expect((await readSettings(cookie)).removals).toEqual([]);
          // What it took out the second time can still be put back.
          const undone = await undo(cookie, runId);
          expect(undone.body.item).toMatchObject({
            removal: { finished: true, left: 0, undo: { skipped: [] } },
          });
          expect(await holding()).toEqual(pages);
        }
      );

      it.each([
        [
          "once to a page whose save breaks every time",
          1,
          () => new Error("a broken hook"),
        ],
        [
          "once to a page whose save the database ends every time",
          1,
          () =>
            Object.assign(new Error("the driver's words"), {
              code: momentary[0],
            }),
        ],
        [
          "never to a page whose save is refused",
          0,
          () =>
            NextlyError.validation({
              errors: [
                { path: "title", code: "INVALID", message: "Not this page." },
              ],
            }),
        ],
      ])(
        "goes back %s, however often the job runs",
        async (_, times, failure) => {
          const { cookie, jobPass, holding, pages, probe, runId, svc } =
            await stoppedHalfway();
          const [stuck] = (await holding()).sort();
          const slug = ["one", "two", "three"][pages.indexOf(stuck as string)];
          let saves = 0;
          probe.pageSaving = saving => {
            if (saving !== slug) return;
            saves += 1;
            throw failure();
          };
          await jobPass();
          const inOneWalk = saves;
          expect(inOneWalk).toBeGreaterThan(0);

          for (let pass = 0; pass < 3; pass += 1) await jobPass();

          expect(saves).toBe(inOneWalk * (1 + times));
          // It is left again, and holds no slot another removal needs.
          expect(await holding()).toEqual([stuck]);
          expect(await svc.openRun()).toBeNull();
          // And Settings still says one entry wasn't cleaned.
          expect((await readSettings(cookie)).removals).toMatchObject([
            { runId, labels: ["Mobile"], open: false, left: 1 },
          ]);
        }
      );

      /** What a connection lost after the commit raises, by the driver's code. */
      const lostAnswer = {
        sqlite: "ECONNRESET",
        postgresql: "57P01",
        mysql: "PROTOCOL_CONNECTION_LOST",
      }[dialect];

      /**
       * The next save of the page `slug` commits, and then loses its answer:
       * its transaction's caller is thrown the driver's error. `meanwhile`
       * runs between the two, before the save is made again. Answers how many
       * times that happened.
       *
       * The save's transaction is the one that holds the page changed as it
       * ends, which no other can see yet: another one, the job's own
       * bookkeeping, can end between the save's hook and its commit.
       */
      async function loseTheAnswerOf(
        { t, pages, probe }: Awaited<ReturnType<typeof stoppedHalfway>>,
        slug: string,
        meanwhile: () => Promise<unknown> = async () => undefined
      ) {
        const id = pages[["one", "two", "three"].indexOf(slug)] as string;
        type Reads = Pick<typeof t.adapter, "select">;
        const contentOn = async (db: Reads) => {
          const [row] = await db.select<{ content: unknown }>("dc_pages", {
            columns: ["content"],
            where: { and: [{ column: "id", op: "=", value: id }] },
          });
          return JSON.stringify(row?.content);
        };
        const before = await contentOn(t.adapter);
        const seen = { lost: 0 };
        const adapter = t.adapter as unknown as {
          transaction: (
            work: (tx: Reads) => Promise<unknown>,
            ...rest: unknown[]
          ) => Promise<unknown>;
        };
        const real = adapter.transaction;
        let armed = false;
        probe.pageSaving = saving => {
          if (saving === slug) armed = seen.lost === 0;
        };
        adapter.transaction = async (work, ...rest) => {
          let saved = false;
          const answer = await real.call(
            t.adapter,
            async tx => {
              const done = await work(tx);
              saved = armed && (await contentOn(tx)) !== before;
              return done;
            },
            ...rest
          );
          if (!saved) return answer;
          armed = false;
          seen.lost += 1;
          await meanwhile();
          throw Object.assign(new Error("the driver's words"), {
            code: lostAnswer,
          });
        };
        return {
          seen,
          stop: () => {
            adapter.transaction = real;
            delete probe.pageSaving;
          },
        };
      }

      it.each([
        ["nobody else saves it", false],
        ["a colleague saves it before the save is made again", true],
      ])(
        "puts everything back on a page whose strip landed but lost its answer, where %s",
        async (_, colleague) => {
          const halfway = await stoppedHalfway();
          const { t, cookie, jobPass, holding, pages, runId } = halfway;
          const [stuck] = (await holding()).sort() as [string];
          const slug = ["one", "two", "three"][pages.indexOf(stuck)] as string;
          const inBetween: string[] = [];
          const lost = await loseTheAnswerOf(halfway, slug, async () => {
            // CONTROL: the save did land, though nobody was told.
            inBetween.push(...(await holding()));
            if (!colleague) return;
            await t.nextly.update({
              collection: "pages",
              id: stuck,
              data: { title: "Theirs", status: "published", _overwrite: true },
              overrideAccess: true,
            });
          });

          await jobPass();
          lost.stop();

          expect(lost.seen.lost).toBe(1);
          expect(inBetween).not.toContain(stuck);
          expect(await holding()).toEqual([]);

          const undone = await undo(cookie, runId);

          expect(undone.body.item).toMatchObject({
            removal: { finished: true, left: 0, undo: { skipped: [] } },
          });
          for (const id of pages) {
            expect((await nodesOf(t, "pages", id))[0]).toEqual(
              heading("a", styledAtMobile)
            );
          }
          const title = (
            (await t.nextly.findByID({
              collection: "pages",
              id: stuck,
              overrideAccess: true,
            })) as { title?: unknown }
          ).title;
          expect(title).toBe(colleague ? "Theirs" : slug);
        }
      );

      // A guard, not the proof of what keeps a removal's styles: the undo's own
      // walk keeps none to lose, so these hold without that as well.
      it.each([
        ["nobody else saves it", false],
        ["a colleague saves it before the save is made again", true],
      ])(
        "counts nothing as missing where an undo's own save landed but lost its answer, and %s",
        async (_, colleague) => {
          const halfway = await stoppedHalfway();
          const { t, cookie, jobPass, holding, pages, runId } = halfway;
          await jobPass();
          expect(await holding()).toEqual([]);
          const lost = await loseTheAnswerOf(halfway, "two", async () => {
            if (!colleague) return;
            await t.nextly.update({
              collection: "pages",
              id: pages[1] as string,
              data: { title: "Theirs", status: "published", _overwrite: true },
              overrideAccess: true,
            });
          });

          const undone = await undo(cookie, runId);
          lost.stop();

          expect(lost.seen.lost).toBe(1);
          expect(undone.body.item).toMatchObject({
            removal: { finished: true, left: 0, undo: { skipped: [] } },
          });
          for (const id of pages) {
            expect((await nodesOf(t, "pages", id))[0]).toEqual(
              heading("a", styledAtMobile)
            );
          }
        }
      );

      it("undoes a removal that left a page whose save breaks, with nothing missing and nothing to report", async () => {
        const { t, cookie, jobPass, holding, pages, probe, runId } =
          await stoppedHalfway();
        const [stuck] = (await holding()).sort();
        const slug = ["one", "two", "three"][pages.indexOf(stuck as string)];
        probe.pageSaving = saving => {
          if (saving === slug) throw new Error("a broken hook");
        };
        await jobPass();
        expect(await holding()).toEqual([stuck]);

        // Still broken: that page was never stripped, so nothing is owed it.
        const undone = await undo(cookie, runId);

        expect(undone.status).toBe(200);
        expect(undone.body.item).toMatchObject({
          removal: { finished: true, left: 0, undo: { skipped: [] } },
        });
        for (const id of pages) {
          expect((await nodesOf(t, "pages", id))[0]).toEqual(
            heading("a", styledAtMobile)
          );
        }
        expect((await readSettings(cookie)).removals).toEqual([]);
      });

      it("refuses an undo of a removal that is not the newest, or undone already, or past its window", async () => {
        const { t, svc, cookie } = await boot();
        await create(t, "pages", {
          title: "Home",
          slug: "home",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const first = runIdOf(await save(cookie, [TABLET]));
        expect(
          (
            await post(cookie, ["site", "breakpoints"], {
              breakpoints: { viewport: [TABLET, MOBILE], container: [] },
            })
          ).status
        ).toBe(200);
        const second = runIdOf(await save(cookie, [MOBILE]));
        // An older removal.
        const older = await undo(cookie, first);
        expect(older.status).toBe(409);
        expect(older.body).toMatchObject({
          error: {
            message: expect.stringContaining("only the newest removal"),
          },
        });
        // CONTROL: the newest one, once.
        expect((await undo(cookie, second)).status).toBe(200);
        // Refused as undone already, before its breakpoints are looked at.
        const twice = await undo(cookie, second);
        expect(twice.status).toBe(409);
        expect(twice.body).toMatchObject({
          error: { message: expect.stringContaining("undone already") },
        });
        // Nothing is left open by a refusal.
        expect(await svc.openRun()).toBeNull();
        // Past its 30 days, read from when it was made.
        const third = runIdOf(await save(cookie, [TABLET]));
        const now = Date.now();
        const later = vi
          .spyOn(Date, "now")
          .mockReturnValue(
            now + (FRAGMENTS_KEPT_DAYS + 1) * 24 * 60 * 60 * 1000
          );
        try {
          await expect(
            svc.undo(third, "user:test", WITH_MOBILE)
          ).rejects.toMatchObject({
            code: "CONFLICT",
            publicMessage: expect.stringMatching(
              /its 30 days to undo it ended on \d{1,2} [A-Z][a-z]+ \d{4}\./
            ),
          });
        } finally {
          later.mockRestore();
        }
        expect(await svc.openRun()).toBeNull();
      });

      it("keeps what an open undo is still putting back past the window, in the removal job", async () => {
        const { t, svc, cookie, fragments, jobPass } = await boot();
        await create(t, "pages", {
          title: "Home",
          slug: "home",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        const { store, age } = fragments();
        const kept = (await store.forRun(removed)).length;
        // An undo opened, its walk not finished, as the window closes.
        await svc.undo(removed, "user:test", WITH_MOBILE);
        await age(removed, FRAGMENTS_KEPT_DAYS + 1);
        await jobPass();
        expect(await store.forRun(removed)).toHaveLength(kept);
        // CONTROL: with no undo open, the same pass deletes them.
        const open = await svc.openRun();
        await svc.abandon(open?.id ?? "");
        await jobPass();
        expect(await store.forRun(removed)).toEqual([]);
      });

      it("drops an undo whose request stopped before its set was stored, and publishes one whose set was", async () => {
        const { t, svc, cookie, jobPass } = await boot();
        const live = await create(t, "pages", {
          title: "Home",
          slug: "home",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        const stopped = await svc.undo(removed, "user:test", WITH_MOBILE);
        // Older than any request takes, its set never stored.
        await passAfterItsSaveStopped(jobPass, stopped.id);
        expect(await svc.runById(stopped.id)).toBeNull();
        expect((await nodesOf(t, "pages", live))[0]).toEqual(
          heading("a", styledAfter)
        );
        // CONTROL: one whose set was stored is published and walked.
        const landed = await svc.undo(removed, "user:test", WITH_MOBILE);
        await svc.retire(["mobile"]);
        await t.nextly.updateSingle({
          slug: SITE_STYLE_SLUG,
          data: {
            breakpoints: { viewport: [TABLET, MOBILE], container: [] },
            _overwrite: true,
          },
          overrideAccess: true,
          context: { ...SITE_SETTINGS_WRITE_CONTEXT },
        });
        await passAfterItsSaveStopped(jobPass, landed.id);
        expect(await svc.runById(landed.id)).toMatchObject({ open: false });
        expect((await nodesOf(t, "pages", live))[0]).toEqual(
          heading("a", styledAtMobile)
        );
      });

      it("undoes a removal past a later one whose set never landed", async () => {
        const { t, svc, cookie, jobPass } = await boot();
        await create(t, "pages", {
          title: "Home",
          slug: "home",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        // A later removal of Tablet whose save stopped before storing its set,
        // closed by the job having done nothing.
        const stopped = await svc.begin(["tablet"], null, "user:test");
        await passAfterItsSaveStopped(jobPass, stopped.id);
        expect(await svc.runById(stopped.id)).toMatchObject({ open: false });

        expect((await undo(cookie, removed)).status).toBe(200);
      });

      it("drops a stopped undo when another save defined its breakpoints differently", async () => {
        const { svc, cookie, jobPass } = await boot();
        const removed = runIdOf(await save(cookie, [TABLET]));
        const stopped = await svc.undo(removed, "user:test", WITH_MOBILE);
        // Another save defines Mobile again, at another width, before the
        // undo stored its set.
        expect(
          (
            await post(cookie, ["site", "breakpoints"], {
              breakpoints: {
                viewport: [TABLET, { ...MOBILE, maxWidth: 500 }],
                container: [],
              },
            })
          ).status
        ).toBe(200);
        await passAfterItsSaveStopped(jobPass, stopped.id);
        expect(await svc.runById(stopped.id)).toBeNull();
      });

      it("undoes a removal past a later one whose set never landed, though it kept the shared styles first", async () => {
        const { t, svc, cookie, jobPass } = await boot();
        await create(t, "pages", {
          title: "Home",
          slug: "home",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        // A later removal kept its shared styles' row, then stopped before
        // its set landed.
        const stopped = await svc.begin(["tablet"], null, "user:test");
        await svc.keepFragment({
          runId: stopped.id,
          host: null,
          form: "site",
          fragment: { classes: {}, overridden: [] },
        });
        await passAfterItsSaveStopped(jobPass, stopped.id);

        expect((await undo(cookie, removed)).status).toBe(200);
      });

      it("answers what an undo could not put back after the window's purge has run", async () => {
        const { t, cookie, fragments, jobPass } = await boot();
        const deleted = await create(t, "pages", {
          title: "Old",
          slug: "old",
          content: doc("page", [heading("a", styledAtMobile)]),
        });
        const removed = runIdOf(await save(cookie, [TABLET]));
        await t.nextly.delete({
          collection: "pages",
          id: deleted,
          overrideAccess: true,
        });
        const undone = await undo(cookie, removed);
        const undoRun = runIdOf(undone);
        // Its removal's rows past the window, and the job's purge run.
        await fragments().age(removed, FRAGMENTS_KEPT_DAYS + 1);
        await jobPass();

        const again = await carryOn(cookie, undoRun);

        expect(again.body.item).toMatchObject({
          undo: {
            undoes: removed,
            skipped: [expect.objectContaining({ id: deleted, reason: "gone" })],
          },
        });
      });

      it("refuses, and drops, an undo whose breakpoints no longer fit the set", async () => {
        const { svc, cookie } = await boot();
        const removed = runIdOf(await save(cookie, [TABLET]));
        // A breakpoint ending at Mobile's width, added since.
        const phone = { id: "phone", label: "Phone", maxWidth: 600 };
        expect(
          (
            await post(cookie, ["site", "breakpoints"], {
              breakpoints: { viewport: [TABLET, phone], container: [] },
            })
          ).status
        ).toBe(200);

        const clashing = await undo(cookie, removed);

        expect(clashing.status).toBe(409);
        expect(clashing.body).toMatchObject({
          error: { message: expect.stringContaining("same width as “Phone”") },
        });
        expect(await svc.openRun()).toBeNull();
        expect(await svc.runById(removed)).toMatchObject({
          removedIds: ["mobile"],
        });
        // Mobile defined again by hand: the undo has nothing to define.
        expect(
          (
            await post(cookie, ["site", "breakpoints"], {
              breakpoints: { viewport: [TABLET, MOBILE], container: [] },
            })
          ).status
        ).toBe(200);
        const again = await undo(cookie, removed);
        expect(again.status).toBe(409);
        expect(again.body).toMatchObject({
          error: { message: expect.stringContaining("screen sizes again") },
        });
      });
    });
  }
);

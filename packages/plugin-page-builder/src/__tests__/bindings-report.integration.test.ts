/**
 * The "Bindings to fix" report, kept on real writes: a page saved holding a
 * binding that no longer fits is reported, saving it fixed reports nothing,
 * and deleting the page reports nothing either. A document judged whole keeps
 * a row with no issues, which is how the report says "nothing to fix".
 *
 * What only a server shows: each committed write marks its document in the
 * plugin's own table, and the report's job judges it as stored, which no unit
 * test reaches. The job is run here as a jobs pass runs it, after each write.
 *
 * @module __tests__/bindings-report.integration.test
 */
import {
  DOCUMENT_FORMAT_VERSION,
  defineNamedQuery,
} from "@nextlyhq/blocks-engine";
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { defineCollection, defineSingle, text } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BINDINGS_TO_FIX_KIND_KEY } from "../bindings-report/alert";
import { BINDINGS_REPORT_JOB } from "../bindings-report/job";
import { BINDINGS_TO_FIX_ATTENTION_ID } from "../bindings-report/widget";
import { asOverwrite } from "../document-version";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { documentKeyOf } from "../host-rewrite/contract";
import { blockRegistry } from "../index";
import { pageBuilder } from "../plugin";

type Node = Record<string, unknown>;

const ARTICLES = "bri_articles";
const BRAND = "bri_brand";
const STAT = "bri/stat";
const TABLE = "page_builder__binding_issues";

/** Rows of their own, declaring a price and nothing else. */
const deals = defineNamedQuery({
  name: "bri.deals",
  label: "Deals",
  reads: { collections: [ARTICLES] },
  rows: {
    key: "id",
    fields: [
      { name: "id", type: "text" },
      { name: "price", type: "number" },
    ],
  },
  async run() {
    return { rows: [] };
  },
});

/** A block whose `value` is a number and which has no `subtitle`. */
const statBlock = definePlugin({
  name: "test",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init: ctx => {
    blockRegistry(ctx).register([
      {
        name: STAT,
        version: 1,
        description: "A number with a caption.",
        example: { props: {} },
        render: () => null,
        props: {
          value: { type: "number" },
          caption: { type: "text", role: "content" },
        },
        defaultProps: { value: 0, caption: "" },
      },
    ] as never);
  },
});

/** A page of these nodes. */
const pageWith = (nodes: Node[]) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

/** A list of `props`' source, its entries drawn with one item-bound heading. */
const listOf = (props: Node, path: string): Node => ({
  id: "list",
  type: "core/collection-loop",
  version: 1,
  props: { limit: 3, ...props },
  slots: {
    children: [
      {
        id: "entry",
        type: "core/heading",
        version: 1,
        props: { text: "Own", level: 2 },
        bindings: {
          text: { $bind: path, source: "item", fallback: "Untitled" },
        },
      },
    ],
  },
});

const pageOf = (binding: Node) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "h",
      type: "core/heading",
      version: 1,
      props: { text: "Own", level: 2 },
      bindings: { text: binding },
    },
  ],
});

/** The report's job, as a jobs pass runs it. */
function reportPass(plugin: PluginDefinition): () => Promise<unknown> {
  const job = plugin.contributes?.jobs?.find(
    entry => entry.slug === BINDINGS_REPORT_JOB
  );
  if (job === undefined) throw new Error("the page builder has no report job");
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
  "the bindings report kept on writes (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let pass: () => Promise<unknown>;

    beforeAll(async () => {
      const plugin = pageBuilder({ namedQueries: [deals] });
      pass = reportPass(plugin);
      t = await createTestNextly({
        dialect,
        plugins: [plugin, statBlock],
        collections: [
          defineCollection({
            slug: ARTICLES,
            fields: [
              text({ name: "title" }),
              { name: "content", type: BLOCKS_TYPE } as never,
            ],
          }),
        ],
        singles: [
          defineSingle({ slug: BRAND, fields: [text({ name: "motto" })] }),
        ],
      });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** The report's row for an article, as stored. */
    async function rowOf(
      id: string
    ): Promise<Record<string, unknown> | undefined> {
      const rows = await t.adapter.select<Record<string, unknown>>(TABLE);
      // The key as the store spells it, through the one function that does.
      const key = documentKeyOf({ kind: "collection", slug: ARTICLES, id });
      return rows.find(row => row.documentKey === key);
    }

    /** The codes a row's stored issues carry. */
    function codesOf(row: Record<string, unknown> | undefined): string[] {
      const issues: unknown =
        typeof row?.issues === "string" ? JSON.parse(row.issues) : row?.issues;
      return Array.isArray(issues)
        ? issues.flatMap(issue => (issue as { codes: string[] }).codes)
        : [];
    }

    it("reports a broken binding a save kept, nothing once fixed, and nothing once deleted", async () => {
      const created = await t.nextly.create({
        collection: ARTICLES,
        data: { title: "Launch", content: pageOf({ $bind: "title" }) },
        overrideAccess: true,
      });
      await pass();
      const id = String(created.item.id);
      // Fits: nothing to report.
      expect(codesOf(await rowOf(id))).toEqual([]);

      // Planted past every check, as a save before a rename left it, then
      // saved again with an edit beside it: the save keeps the binding, and
      // the report lists it.
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(ARTICLES))!.tableName;
      const broken = pageOf({ $bind: "headline", fallback: "Untitled" });
      await t.adapter.update(
        table,
        { content: dialect === "sqlite" ? JSON.stringify(broken) : broken },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: asOverwrite({ title: "Launch day", content: broken }),
        overrideAccess: true,
      });
      await pass();
      const row = await rowOf(id);
      expect(row?.place).toBe("entries");
      expect(codesOf(row)).toEqual(["binding-field-missing"]);

      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: asOverwrite({ content: pageOf({ $bind: "title" }) }),
        overrideAccess: true,
      });
      await pass();
      expect(codesOf(await rowOf(id))).toEqual([]);

      // Broken again, then deleted: the row goes with it.
      await t.adapter.update(
        table,
        { content: dialect === "sqlite" ? JSON.stringify(broken) : broken },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: asOverwrite({ title: "Again", content: broken }),
        overrideAccess: true,
      });
      await pass();
      expect(codesOf(await rowOf(id))).toEqual(["binding-field-missing"]);
      await t.nextly.delete({
        collection: ARTICLES,
        id,
        overrideAccess: true,
      });
      await pass();
      expect(codesOf(await rowOf(id))).toEqual([]);
    });
    it("finishes its pass once a page it marked is deleted, and reports nothing for it", async () => {
      // A page is judged with the header and footer its Layout draws, read by
      // the page's id. Deleted, the page's mark still names it; reading it
      // answered "Not found." and failed every jobs pass after, so the report
      // never settled and the job's failure was mailed again each pass.
      const page = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Spring sale",
          slug: `spring-sale-${dialect}`,
          // Its blocks field is what makes it judged, its Layout read with it.
          content: pageWith([]),
        },
        overrideAccess: true,
      });
      await pass();
      const key = documentKeyOf({
        kind: "collection",
        slug: "pages",
        id: String(page.item.id),
      });
      const rowsOfPage = async () =>
        (await t.adapter.select<Record<string, unknown>>(TABLE)).filter(
          row => row.documentKey === key
        );
      await t.nextly.delete({
        collection: "pages",
        id: String(page.item.id),
        overrideAccess: true,
      });
      // The pass finishes rather than throwing, and settles the page's mark
      // with nothing to report, as a deleted entry's is.
      await pass();
      const rows = await rowsOfPage();
      expect(rows.map(row => row.dirty ?? null)).toEqual(rows.map(() => null));
      expect(rows.flatMap(row => codesOf(row))).toEqual([]);
    });

    /**
     * The codes reported for a page planted past every check, as a save before
     * a schema change left it, then saved again with an edit beside it: the
     * save keeps it, and the report lists the document.
     */
    async function reportedAfterChange(nodes: Node[]): Promise<string[]> {
      const created = await t.nextly.create({
        collection: ARTICLES,
        data: { title: "Launch", content: pageWith([]) },
        overrideAccess: true,
      });
      const id = String(created.item.id);
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(ARTICLES))!.tableName;
      const planted = pageWith(nodes);
      await t.adapter.update(
        table,
        { content: dialect === "sqlite" ? JSON.stringify(planted) : planted },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: asOverwrite({ title: "Launch day", content: planted }),
        overrideAccess: true,
      });
      await pass();
      return codesOf(await rowOf(id)).sort();
    }

    it.each([
      [
        "a Single's field renamed",
        [
          {
            id: "h",
            type: "core/heading",
            version: 1,
            props: { text: "Own", level: 2 },
            bindings: {
              text: {
                $bind: "slogan",
                source: "single",
                sourceKey: BRAND,
                fallback: "Made with care",
              },
            },
          },
        ],
        ["binding-field-missing"],
      ],
      [
        "a bound prop that became a number, its text fallback no longer fitting",
        [
          {
            id: "s",
            type: STAT,
            version: 1,
            props: { value: 3, caption: "Visits" },
            bindings: { value: { $bind: "title", fallback: "n/a" } },
          },
        ],
        ["binding-fallback-invalid", "binding-type-misfit"],
      ],
      [
        "a bound prop removed from the block",
        [
          {
            id: "s",
            type: STAT,
            version: 1,
            props: { value: 3, caption: "Visits" },
            bindings: { subtitle: { $bind: "title" } },
          },
        ],
        ["binding-prop-missing"],
      ],
      [
        "a field renamed in the collection a list shows",
        [listOf({ collection: ARTICLES }, "headline")],
        ["binding-field-missing"],
      ],
      [
        "a named query's rows no longer declaring a field",
        [listOf({ namedQuery: { name: "bri.deals", params: {} } }, "title")],
        ["binding-field-missing"],
      ],
    ] as const)(
      "lists the document after %s",
      async (_change, nodes, codes) => {
        expect(await reportedAfterChange([...nodes] as Node[])).toEqual([
          ...codes,
        ]);
      }
    );
  }
);

/**
 * The "Bindings to fix" alert, through core's own Inbox and dashboard routes
 * with a real session: each person who may edit pages has one open alert
 * telling them their own count, updated as bindings are fixed and fixed at
 * none; a person who may not edit pages has none; a person granted it between
 * two passes has it on the next; the dashboard's Needs attention line says
 * the same number; and a field rule reading a claim of the user is honoured,
 * so a person is never counted for a page they may not read.
 */
describe.each(getConfiguredTestDialects())(
  "the bindings-to-fix alert (%s)",
  (dialect: TestDialect) => {
    const ALERT_ARTICLES = "bri_alert_articles";
    let t: TestNextly;
    let pass: () => Promise<unknown>;

    beforeAll(async () => {
      const plugin = pageBuilder({ namedQueries: [deals] });
      pass = reportPass(plugin);
      t = await createTestNextly({
        dialect,
        plugins: [plugin, statBlock],
        collections: [
          defineCollection({
            slug: ALERT_ARTICLES,
            fields: [
              text({ name: "title" }),
              {
                name: "content",
                type: BLOCKS_TYPE,
                // A site's field rule reading a claim of the user: the
                // guests' role may read the articles, not their blocks.
                access: {
                  read: ({ req }: { req: { user?: { role?: unknown } } }) =>
                    req.user?.role !== "guest",
                },
              } as never,
            ],
          }),
        ],
      });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    async function person(name: string): Promise<string> {
      const created = await t.nextly.users.create({
        email: `${name}@example.com`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return created.item.id;
    }

    /** Gives `userId` a role named `slug` holding exactly the permissions named. */
    async function grant(userId: string, slug: string, permissions: string[]) {
      const ids = await Promise.all(
        permissions.map(async name => {
          const cut = name.indexOf("-");
          const found = await t.nextly.permissions.find({
            action: name.slice(0, cut),
            resource: name.slice(cut + 1),
            limit: 10,
          });
          const match = found.items.find(item => item.slug === name);
          if (match === undefined) throw new Error(`${name} is not seeded`);
          return match.id;
        })
      );
      const role = await t.nextly.roles.create({
        data: { name: slug, slug, permissionIds: ids },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
    }

    async function sessionOf(userId: string): Promise<string> {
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

    /** The person's open alerts of this kind, as the Inbox lists them. */
    async function alertsOf(userId: string): Promise<{ title: string }[]> {
      const path = ["notices"];
      const response = await createDynamicHandlers().GET(
        new Request("http://localhost/api/notices?tab=alerts&open=true", {
          headers: {
            origin: "http://localhost",
            cookie: await sessionOf(userId),
          },
        }),
        { params: Promise.resolve({ params: path }) }
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const body = (await response.json()) as {
        items: { kind: string; title: string }[];
      };
      return body.items.filter(row => row.kind === BINDINGS_TO_FIX_KIND_KEY);
    }

    /**
     * The plugin's Needs attention line for the person, as the dashboard asks
     * it: the attention digest, where plugins' lines are listed, its count, or
     * 0 where the line is left out for having nothing to count.
     */
    async function attentionOf(userId: string): Promise<number> {
      const path = ["dashboard", "query"];
      const response = await createDynamicHandlers().POST(
        new Request("http://localhost/api/dashboard/query", {
          method: "POST",
          headers: {
            origin: "http://localhost",
            cookie: await sessionOf(userId),
            "content-type": "application/json",
          },
          body: JSON.stringify({
            queries: [{ source: "system:attention", op: "list", limit: 50 }],
          }),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      expect(response.status, await response.clone().text()).toBe(200);
      // Each batch entry's answer is under its `result`.
      const body = (await response.json()) as {
        results: { result?: { items?: { id: string; count: number }[] } }[];
      };
      const line = body.results[0]?.result?.items?.find(
        each => each.id === BINDINGS_TO_FIX_ATTENTION_ID
      );
      return line?.count ?? 0;
    }

    /** An article whose blocks hold a broken binding a save kept. */
    async function brokenArticle(title: string): Promise<string> {
      const created = await t.nextly.create({
        collection: ALERT_ARTICLES,
        data: { title, content: pageOf({ $bind: "title" }) },
        overrideAccess: true,
      });
      const id = String(created.item.id);
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(ALERT_ARTICLES))!
        .tableName;
      const broken = pageOf({ $bind: "headline", fallback: "Untitled" });
      await t.adapter.update(
        table,
        { content: dialect === "sqlite" ? JSON.stringify(broken) : broken },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      await t.nextly.update({
        collection: ALERT_ARTICLES,
        id,
        data: asOverwrite({ title: `${title} again`, content: broken }),
        overrideAccess: true,
      });
      return id;
    }

    /** The article saved with its binding fitting again. */
    async function fix(id: string): Promise<void> {
      await t.nextly.update({
        collection: ALERT_ARTICLES,
        id,
        data: asOverwrite({ content: pageOf({ $bind: "title" }) }),
        overrideAccess: true,
      });
    }

    it("tells each page editor their own count, follows it, and is fixed at none", async () => {
      // The first account is the site owner; the others are judged by grants.
      await person("owner");
      const editing = ["update-pages", "read-pages", `read-${ALERT_ARTICLES}`];
      const ann = await person("ann");
      await grant(ann, "editors", editing);
      // May edit pages and read the articles, but the field rule hides their
      // blocks from the guests' role, so none of their bindings is hers.
      const gil = await person("gil");
      await grant(gil, "guest", editing);
      // May read the articles, but not edit pages: not the alert's audience.
      const cal = await person("cal");
      await grant(cal, "readers", [`read-${ALERT_ARTICLES}`]);

      const first = await brokenArticle("Launch");
      const second = await brokenArticle("Recap");
      await pass();

      expect((await alertsOf(ann)).map(row => row.title)).toEqual([
        "2 bindings to fix in the Page Builder",
      ]);
      expect(await attentionOf(ann)).toBe(2);
      // Counted as her session reads, with her role: nothing, so no alert.
      expect(await alertsOf(gil)).toEqual([]);
      expect(await attentionOf(gil)).toBe(0);
      expect(await alertsOf(cal)).toEqual([]);

      // Granted between two passes: told on the next.
      const dan = await person("dan");
      await grant(dan, "editors-2", editing);
      await pass();
      expect((await alertsOf(dan)).map(row => row.title)).toEqual([
        "2 bindings to fix in the Page Builder",
      ]);
      // A repeat keeps one open alert per person.
      expect(await alertsOf(ann)).toHaveLength(1);

      await fix(first);
      await pass();
      expect((await alertsOf(ann)).map(row => row.title)).toEqual([
        "1 binding to fix in the Page Builder",
      ]);
      expect(await attentionOf(ann)).toBe(1);

      await fix(second);
      await pass();
      expect(await alertsOf(ann)).toEqual([]);
      expect(await alertsOf(dan)).toEqual([]);
      expect(await attentionOf(ann)).toBe(0);

      // Broken again after the alert was fixed: it opens again.
      await brokenArticle("Encore");
      await pass();
      expect((await alertsOf(ann)).map(row => row.title)).toEqual([
        "1 binding to fix in the Page Builder",
      ]);
      expect(await attentionOf(ann)).toBe(1);
    });
  }
);

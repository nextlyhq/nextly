/**
 * Disconnect on the "Missing fields" page, against a real instance on every
 * configured dialect: the page's row asks the page actions API to unbind the
 * prop (a dry run, then the write it answered for), and once the report's
 * job has judged the write, the connection is gone from the stored page and
 * the row is gone from the report.
 *
 * What separates a correct release from a plausible broken one: the row's
 * own address (collection, id, blocks field, block, prop) reaches the stored
 * binding; the write is refused when the page changed after the dry run; and
 * the report, read through its route as the reader, no longer lists it.
 *
 * @module __tests__/missing-fields-disconnect.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  defineNamedQuery,
  findNode,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text, type CollectionConfig } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { BINDINGS_REPORT_JOB } from "../bindings-report/job";
import { EDIT_PAGES_PERMISSION } from "../bindings-report/widget";
import { TEMPLATES_SLUG } from "../collections/templates";
import type { PageActionResult } from "../composition-actions-contract";
import { asOverwrite } from "../document-version";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { pageBuilder } from "../plugin";

import { call, holding, post } from "./transfer-harness";

const ARTICLES = "mfd_articles";
/** Entries visitors may read, as a list drawing a query's rows needs. */
const NEWS = "mfd_news";
const READER = [
  `read-${ARTICLES}`,
  `update-${ARTICLES}`,
  `read-${NEWS}`,
  `read-${TEMPLATES_SLUG}`,
  `update-${TEMPLATES_SLUG}`,
  "read-pages",
  EDIT_PAGES_PERMISSION,
];

/** The news, through a query the site names. */
const latest = defineNamedQuery({
  name: "mfd.latest",
  label: "Latest news",
  reads: { collections: [NEWS] },
  rows: { collection: NEWS },
  async run() {
    return { rows: [] };
  },
});

/** Rows of their own, declaring a title and no headline. */
const deals = defineNamedQuery({
  name: "mfd.deals",
  label: "Deals",
  reads: { collections: [ARTICLES] },
  rows: {
    key: "id",
    fields: [
      { name: "id", type: "text" },
      { name: "title", type: "text" },
    ],
  },
  async run() {
    return { rows: [] };
  },
});

/** A heading whose text is connected by `binding`. */
const heading = (id: string, binding: Record<string, unknown>) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: "Its own heading", level: 2 },
  bindings: { text: binding },
});

/** A document holding `nodes`. */
const documentOf = <N extends object>(
  kind: "page" | "template",
  nodes: N[]
) => ({
  formatVersion: 1,
  kind,
  nodes,
});

/** A page whose heading's text reads `path` from the entry. */
const pageReading = (path: string) =>
  documentOf("page", [heading("h", { $bind: path, fallback: "Untitled" })]);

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
  "Disconnect on the Missing fields page (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /**
     * A site holding one article, or one template drawing articles, whose
     * stored blocks are `broken`, made as `whole` while its field was there.
     */
    async function siteHolding(
      collection: string,
      data: Record<string, unknown>,
      whole: object,
      broken: object,
      hooks: CollectionConfig["hooks"] = {}
    ): Promise<{
      t: TestNextly;
      pass: () => Promise<unknown>;
      id: string;
    }> {
      const plugin = pageBuilder({ namedQueries: [latest, deals] });
      const t = await createTestNextly({
        dialect,
        plugins: [plugin],
        collections: [
          defineCollection({
            slug: ARTICLES,
            hooks,
            fields: [
              text({ name: "title" }),
              { name: "content", type: BLOCKS_TYPE } as never,
            ],
          }),
          defineCollection({
            slug: NEWS,
            access: { read: () => true },
            fields: [text({ name: "title" })],
          }),
        ],
        // The Public role, which a list's query is judged for.
        seedPublic: true,
      });
      current = t;
      const pass = reportPass(plugin);
      const created = await t.nextly.create({
        collection,
        data: { ...data, content: whole },
        overrideAccess: true,
      });
      const id = String(created.item.id);
      // Planted past every check, as a save before the field's removal left
      // it, then saved again with an edit beside it: the save keeps it.
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(collection))!.tableName;
      await t.adapter.update(
        table,
        { content: dialect === "sqlite" ? JSON.stringify(broken) : broken },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      await t.nextly.update({
        collection,
        id,
        data: asOverwrite({ title: "Launch day", content: broken }),
        overrideAccess: true,
      });
      await pass();
      return { t, pass, id };
    }

    /** A site holding one article whose heading reads a removed field. */
    const siteWithMissingField = () =>
      siteHolding(
        ARTICLES,
        { title: "Launch" },
        pageReading("title"),
        pageReading("headline")
      );

    /** The report as the page reads it, for `cookie`. */
    async function report(cookie: string): Promise<{
      items: {
        documentId?: string;
        rows: { nodeId: string; prop: string }[];
      }[];
      meta: { bindings: number };
    }> {
      const answer = await call("GET", cookie, ["bindings-to-fix"]);
      expect(answer.status).toBe(200);
      return answer.body as never;
    }

    /** Block `nodeId` as the document stores it, inside a list or not. */
    async function storedHeading(
      t: TestNextly,
      id: string,
      { collection = ARTICLES, nodeId = "h" } = {}
    ): Promise<BlockNode | undefined> {
      const row = (await t.nextly.findByID({
        collection,
        id,
        overrideAccess: true,
        status: "all",
        draft: true,
        depth: 0,
      })) as unknown as { content: { nodes: BlockNode[] } };
      return findNode(row.content.nodes, nodeId);
    }

    it("removes the connection and the row", async () => {
      const { t, pass, id } = await siteWithMissingField();
      const { cookie } = await holding(t, READER);

      // CONTROL: the page lists the row Disconnect is pressed on.
      const before = await report(cookie);
      expect(before.meta.bindings).toBe(1);
      const [item] = before.items;
      expect(item?.documentId).toBe(id);
      const [row] = item?.rows ?? [];
      expect(row).toMatchObject({ nodeId: "h", prop: "text" });

      // The row's address, as the page sends it.
      const request = {
        page: { collection: ARTICLES, id, field: "content" },
        action: { kind: "unbind-prop", nodeId: "h", prop: "text" },
      };
      const dry = await post(cookie, ["pages", "actions"], {
        ...request,
        dryRun: true,
      });
      expect(dry.status).toBe(200);
      const planned = dry.body.item as PageActionResult;
      expect(planned.refusals).toEqual([]);
      const written = await post(cookie, ["pages", "actions"], {
        ...request,
        expect: planned.fingerprint,
      });
      expect(written.status).toBe(200);

      const heading = await storedHeading(t, id);
      expect(heading?.bindings?.text).toBeUndefined();
      // What visitors saw is kept in the prop's place.
      expect(heading?.props?.text).toBe("Untitled");

      await pass();
      const after = await report(cookie);
      expect(after.meta.bindings).toBe(0);
      expect(after.items).toEqual([]);
    });

    /** A page listing `source`'s rows, each drawn by a heading reading `path`. */
    const listOver = (source: object) => (path: string) =>
      documentOf("page", [
        {
          id: "list",
          type: "core/collection-loop",
          version: 1,
          props: { ...source, limit: 3 },
          slots: {
            children: [
              heading("entry", {
                $bind: path,
                source: "item",
                fallback: "Untitled",
              }),
            ],
          },
        },
      ]);

    /** A template whose heading reads `path` from the article it draws. */
    const templateReading = (path: string) =>
      documentOf("template", [
        heading("entry", { $bind: path, fallback: "Untitled" }),
      ]);

    it.each([
      {
        what: "a list's item",
        collection: ARTICLES,
        data: { title: "Index" },
        reading: listOver({ collection: ARTICLES }),
      },
      {
        what: "the item of a list whose named query returns a collection's entries",
        collection: ARTICLES,
        data: { title: "Index" },
        reading: listOver({ namedQuery: { name: "mfd.latest", params: {} } }),
      },
      {
        what: "the item of a list whose named query declares its own rows",
        collection: ARTICLES,
        data: { title: "Index" },
        reading: listOver({ namedQuery: { name: "mfd.deals", params: {} } }),
      },
      {
        what: "a collection template",
        collection: TEMPLATES_SLUG,
        data: { title: "Articles", collection: ARTICLES, status: "published" },
        reading: templateReading,
      },
    ])(
      "removes a removed field's connection in $what with none named, since each shows the same",
      async ({ collection, data, reading }) => {
        const { t, pass, id } = await siteHolding(
          collection,
          data,
          reading("title"),
          reading("headline")
        );
        const { cookie } = await holding(t, READER);
        const [item] = (await report(cookie)).items;
        expect(item?.documentId).toBe(id);
        // The page offers it: the row isn't marked as varying by entry.
        expect(item?.rows).toHaveLength(1);
        expect(item?.rows[0]).toMatchObject({ nodeId: "entry", prop: "text" });
        expect(item?.rows[0]).not.toHaveProperty("valueVaries");

        // The editor's Disconnect plans the same, from its own document.
        const plan = await post(cookie, ["unbind-plan"], {
          page: { collection, id },
          document: reading("headline"),
          action: { kind: "unbind-prop", nodeId: "entry", prop: "text" },
        });
        expect(plan.status, JSON.stringify(plan.body)).toBe(200);
        expect(plan.body).toMatchObject({
          kept: { set: { text: "Untitled" } },
          answer: { kept: "fallback" },
        });

        const written = await post(cookie, ["pages", "actions"], {
          page: { collection, id, field: "content" },
          action: { kind: "unbind-prop", nodeId: "entry", prop: "text" },
        });
        expect(written.status, JSON.stringify(written.body)).toBe(200);
        const block = await storedHeading(t, id, {
          collection,
          nodeId: "entry",
        });
        expect(block?.bindings?.text).toBeUndefined();
        expect(block?.props?.text).toBe("Untitled");
        await pass();
        expect((await report(cookie)).meta.bindings).toBe(0);
      }
    );

    it("answers with the connection still there where a hook stores it again, in the dry run too", async () => {
      // The site's own rule: whatever a save sends, the heading stays
      // connected. Off until the site is set up as the other cases are.
      const keeps = { on: false };
      const { t, id } = await siteHolding(
        ARTICLES,
        { title: "Launch" },
        pageReading("title"),
        pageReading("headline"),
        {
          beforeChange: [
            ({ data }) =>
              keeps.on ? { ...data, content: pageReading("headline") } : data,
          ],
        }
      );
      keeps.on = true;
      const { cookie } = await holding(t, READER);
      const request = {
        page: { collection: ARTICLES, id, field: "content" },
        action: { kind: "unbind-prop", nodeId: "h", prop: "text" },
      };
      const connection = (answer: { body: Record<string, unknown> }) => {
        const result = answer.body.item as PageActionResult;
        expect(result.unbound).toBeUndefined();
        return findNode(result.document!.nodes, "h")?.bindings?.text;
      };
      const dry = await post(cookie, ["pages", "actions"], {
        ...request,
        dryRun: true,
      });
      expect(dry.status, JSON.stringify(dry.body)).toBe(200);
      expect(connection(dry)).toMatchObject({ $bind: "headline" });
      const written = await post(cookie, ["pages", "actions"], request);
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      expect(connection(written)).toMatchObject({ $bind: "headline" });
      expect((await storedHeading(t, id))?.bindings?.text).toBeDefined();
    });

    it("refuses the write when the page's blocks changed after the dry run, and keeps the row", async () => {
      const { t, pass, id } = await siteWithMissingField();
      const { cookie } = await holding(t, READER);
      const request = {
        page: { collection: ARTICLES, id, field: "content" },
        action: { kind: "unbind-prop", nodeId: "h", prop: "text" },
      };
      const dry = await post(cookie, ["pages", "actions"], {
        ...request,
        dryRun: true,
      });
      const planned = dry.body.item as PageActionResult;
      // Someone saves the page's blocks between the dry run and the write,
      // the binding still in place: the plan was made from the older page.
      const changed = pageReading("headline");
      changed.nodes[0]!.props.text = "Edited meanwhile";
      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: asOverwrite({ content: changed }),
        overrideAccess: true,
      });
      const written = await post(cookie, ["pages", "actions"], {
        ...request,
        expect: planned.fingerprint,
      });
      expect(written.status).toBe(409);
      expect((await storedHeading(t, id))?.bindings?.text).toBeDefined();
      await pass();
      expect((await report(cookie)).meta.bindings).toBe(1);
    });
  }
);

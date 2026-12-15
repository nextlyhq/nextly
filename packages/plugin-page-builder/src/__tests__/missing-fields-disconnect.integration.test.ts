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

import type { BlockNode } from "@nextlyhq/blocks-engine";
import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { BINDINGS_REPORT_JOB } from "../bindings-report/job";
import { EDIT_PAGES_PERMISSION } from "../bindings-report/widget";
import type { PageActionResult } from "../composition-actions-contract";
import { asOverwrite } from "../document-version";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { pageBuilder } from "../plugin";

import { call, holding, post } from "./transfer-harness";

const ARTICLES = "mfd_articles";
const READER = [
  `read-${ARTICLES}`,
  `update-${ARTICLES}`,
  "read-pages",
  EDIT_PAGES_PERMISSION,
];

/** A page whose heading's text reads `path` from the entry. */
const pageReading = (path: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "h",
      type: "core/heading",
      version: 1,
      props: { text: "Its own heading", level: 2 },
      bindings: { text: { $bind: path, fallback: "Untitled" } },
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
  "Disconnect on the Missing fields page (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** A site holding one article whose heading reads a removed field. */
    async function siteWithMissingField(): Promise<{
      t: TestNextly;
      pass: () => Promise<unknown>;
      id: string;
    }> {
      const plugin = pageBuilder();
      const t = await createTestNextly({
        dialect,
        plugins: [plugin],
        collections: [
          defineCollection({
            slug: ARTICLES,
            fields: [
              text({ name: "title" }),
              { name: "content", type: BLOCKS_TYPE } as never,
            ],
          }),
        ],
      });
      current = t;
      const pass = reportPass(plugin);
      const created = await t.nextly.create({
        collection: ARTICLES,
        data: { title: "Launch", content: pageReading("title") },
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
      const table = (await registry.getCollectionBySlug(ARTICLES))!.tableName;
      const broken = pageReading("headline");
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
      return { t, pass, id };
    }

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

    /** The heading as the article stores it. */
    async function storedHeading(
      t: TestNextly,
      id: string
    ): Promise<BlockNode | undefined> {
      const row = (await t.nextly.findByID({
        collection: ARTICLES,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as { content: { nodes: BlockNode[] } };
      return row.content.nodes.find(node => node.id === "h");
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

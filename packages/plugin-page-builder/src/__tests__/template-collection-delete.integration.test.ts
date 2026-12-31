/**
 * Deleting a collection takes its template, and its entries' own designs,
 * with it: listed first by the delete dialog's endpoint, then removed in the
 * delete's own transaction, through Nextly's own request handler as the
 * admin's Schema Builder makes both calls.
 *
 * The collection is created at runtime, as the Schema Builder creates one,
 * since a collection declared in code cannot be deleted from the admin. It
 * is created as in development, where the Builder builds its table, so its
 * entries can be written and given designs of their own.
 *
 * The own designs it removes are deleted before its template, so none is
 * first updated by the template's delete emptying its link; a design of
 * another collection copied from that template still has its link emptied.
 *
 * @module __tests__/template-collection-delete.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TEMPLATES_SLUG } from "../collections/templates";
import { TEMPLATE_PICKS_SLUG } from "../templates/template-picks-contract";
import { pageBuilder } from "../plugin";

import { person, post, sessionOf } from "./transfer-harness";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

/** The collection created at runtime, and one kept beside it. */
const HOST = "tcd_articles";
const KEPT = "posts";

/** A call to Nextly's own API, as the admin makes it. */
async function api(
  cookie: string,
  method: "GET" | "POST" | "DELETE",
  path: readonly string[],
  body?: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
  const handlers = createDynamicHandlers();
  const request = new Request(`${ORIGIN}/api/${path.join("/")}`, {
    method,
    headers: {
      cookie: `${cookie}; nextly_csrf=${CSRF}`,
      "x-csrf-token": CSRF,
      origin: ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const context = { params: Promise.resolve({ params: [...path] }) };
  const response = await handlers[method](request, context);
  const text = await response.text();
  return {
    status: response.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

/** The templates updated while `on`, by id, as their hooks see them. */
const watching: { on: boolean; updated: string[] } = {
  on: false,
  updated: [],
};

/** A plugin recording every update of a template, as any hook would see it. */
const watcher = definePlugin({
  name: "@test/template-update-watcher",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.hooks.on("beforeChange", TEMPLATES_SLUG, async context => {
      const { operation, originalData } = context as {
        operation?: string;
        originalData?: { id?: unknown };
      };
      if (watching.on && operation === "update") {
        watching.updated.push(String(originalData?.id));
      }
      return undefined;
    });
  },
});

describe.each(getConfiguredTestDialects())(
  "deleting a collection with a template (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      watching.on = false;
      watching.updated = [];
      await current?.destroy();
      current = undefined;
    });

    /** Boot, sign in the site's owner, and create HOST as the Builder does. */
    async function boot(): Promise<{ t: TestNextly; cookie: string }> {
      const t = await createTestNextly({
        dialect,
        plugins: [pageBuilder(), watcher],
        collections: [
          // A collection may have a template when its entries have an
          // address: a `slug` text field.
          defineCollection({
            slug: KEPT,
            fields: [text({ name: "title" }), text({ name: "slug" })],
          }),
        ],
        seedPublic: true,
      });
      current = t;
      // The instance's first user is its super admin.
      const cookie = await sessionOf(t, await person(t, "owner"));
      // As in development, where the Builder builds the table at once; the
      // rest of the case runs as the suite does.
      vi.stubEnv("NODE_ENV", "development");
      try {
        const made = await api(cookie, "POST", ["collections"], {
          name: HOST,
          label: "Articles",
          fields: [
            { name: "title", type: "text" },
            { name: "slug", type: "text" },
          ],
        });
        expect(made.status).toBe(201);
      } finally {
        vi.unstubAllEnvs();
      }
      return { t, cookie };
    }

    /** The templates rows as stored, every state, by title. */
    async function templateTitles(t: TestNextly): Promise<string[]> {
      const found = await t.nextly.find({
        collection: TEMPLATES_SLUG,
        overrideAccess: true,
        status: "all",
        limit: 100,
      });
      return found.items.map(row => String(row.title)).sort();
    }

    it("lists the collection's template, then deletes it with the collection", async () => {
      const { t, cookie } = await boot();
      await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: { title: "Article page", collection: HOST },
        overrideAccess: true,
      });
      await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: { title: "Post page", collection: KEPT },
        overrideAccess: true,
      });

      const impact = await api(cookie, "GET", [
        "collections",
        "schema",
        HOST,
        "delete-impact",
      ]);
      expect(impact.status).toBe(200);
      const groups = impact.body.impact as {
        plugin: string;
        items: { label: string; kind: string }[];
      }[];
      expect(groups.flatMap(group => group.items)).toEqual([
        { label: "Article page", kind: "template" },
      ]);
      // Listing deleted nothing.
      expect(await templateTitles(t)).toEqual(["Article page", "Post page"]);

      const deleted = await api(cookie, "DELETE", ["collections", HOST]);
      expect(deleted.status).toBe(200);
      expect(await templateTitles(t)).toEqual(["Post page"]);
    });

    it("lists and deletes the entries' own designs with the collection", async () => {
      const { t, cookie } = await boot();
      const entry = await t.nextly.create({
        collection: HOST,
        data: { title: "Hello world", slug: "hello-world" },
        overrideAccess: true,
      });
      const act = (action: Record<string, unknown>) =>
        post(cookie, ["templates", "actions"], { action });
      const created = await act({ kind: "create-template", collection: HOST });
      expect(created.status).toBe(200);
      // A create makes a draft: published on its own.
      expect(
        (
          await act({
            kind: "publish-template",
            id: String(
              (created.body.item as { template?: { id?: string } }).template?.id
            ),
          })
        ).status
      ).toBe(200);
      // The entry's own design as a site made before alternates keeps it,
      // and an alternate of the collection's template with a pick of it.
      const entryId = String(entry.item.id);
      await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: {
          title: "Hello world",
          entry: `${HOST}/${entryId}`,
          entryCollection: HOST,
          entryId,
        },
        overrideAccess: true,
      });
      const alternate = await act({
        kind: "create-template",
        collection: HOST,
        title: "Article page · Featured",
      });
      expect(alternate.status).toBe(200);
      expect(
        (
          await act({
            kind: "pick-entry-template",
            collection: HOST,
            entry: entryId,
            template: String(
              (alternate.body.item as { template?: { id?: string } }).template
                ?.id
            ),
          })
        ).status
      ).toBe(200);

      const impact = await api(cookie, "GET", [
        "collections",
        "schema",
        HOST,
        "delete-impact",
      ]);
      const groups = impact.body.impact as {
        items: { label: string; kind: string }[];
      }[];
      const items = groups.flatMap(group => group.items);
      expect(items.map(item => item.kind).sort()).toEqual([
        "design",
        "template",
        "template",
      ]);
      expect(items).toContainEqual({ label: "Hello world", kind: "design" });
      expect(items).toContainEqual({
        label: "Article page · Featured",
        kind: "template",
      });
      expect((await templateTitles(t)).length).toBe(3);

      // The alternate before the default, so the default's delete is not
      // refused for it, and the pick with the alternate.
      const deleted = await api(cookie, "DELETE", ["collections", HOST]);
      expect(deleted.status).toBe(200);
      expect(await templateTitles(t)).toEqual([]);
      const picksLeft = await t.nextly.find({
        collection: TEMPLATE_PICKS_SLUG,
        overrideAccess: true,
        depth: 0,
        limit: 5,
      });
      expect(picksLeft.items).toEqual([]);
    });

    it("updates none of the own designs it deletes, and empties the link of a copy it keeps", async () => {
      const { t, cookie } = await boot();
      const act = (action: Record<string, unknown>) =>
        post(cookie, ["templates", "actions"], { action });
      const made = await act({
        kind: "create-template",
        collection: HOST,
      });
      expect(made.status).toBe(200);
      const template = (made.body.item as { template?: { id?: string } })
        .template?.id;
      expect(typeof template).toBe("string");
      // A create makes a draft: published on its own.
      expect(
        (await act({ kind: "publish-template", id: template })).status
      ).toBe(200);
      const article = await t.nextly.create({
        collection: HOST,
        data: { title: "Hello world", slug: "hello-world" },
        overrideAccess: true,
      });
      const articleId = String(article.item.id);
      await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: {
          title: "Hello world",
          entry: `${HOST}/${articleId}`,
          entryCollection: HOST,
          entryId: articleId,
          forkedFrom: template,
        },
        overrideAccess: true,
      });
      // The control: an entry of the kept collection given a copy of the same
      // template, which the delete keeps and so must update.
      const kept = await t.nextly.create({
        collection: KEPT,
        data: { title: "Kept", slug: "kept" },
        overrideAccess: true,
      });
      const keptId = String(kept.item.id);
      const copy = await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: {
          title: "Kept copy",
          entry: `${KEPT}/${keptId}`,
          entryCollection: KEPT,
          entryId: keptId,
          forkedFrom: template,
        },
        overrideAccess: true,
      });
      const copyId = String(copy.item.id);
      watching.on = true;

      const deleted = await api(cookie, "DELETE", ["collections", HOST]);
      expect(deleted.status).toBe(200);

      // Only the copy the delete keeps was updated: the design it deleted
      // was gone before its template was.
      expect(watching.updated).toEqual([copyId]);
      expect(await templateTitles(t)).toEqual(["Kept copy"]);
      const stored = await t.nextly.findByID({
        collection: TEMPLATES_SLUG,
        id: copyId,
        overrideAccess: true,
        status: "all",
        depth: 0,
      });
      expect(
        (stored as Record<string, unknown> | null)?.forkedFrom ?? null
      ).toBeNull();
    });
  }
);

/**
 * A collection's first template made with its start and its address, the
 * way the admin's "Design how each post looks" dialog makes it, against a
 * real instance:
 *
 * - it is stored as a draft, never published, and serves nothing yet;
 * - an address in the request is stored where the person may manage
 *   template routing, and refused, with nothing made, from anyone else;
 * - an address another collection holds, in code or on its template, and
 *   one not in its one spelling, are refused in the guard's own words;
 * - a dry run answers the start the template would be made from and
 *   whether the address would be accepted, and makes nothing, address or
 *   not;
 * - the collection choices name one entry exactly as the Pages panel does,
 *   so the dialog's words read the same from either way in.
 *
 * The collections given an address here are declared in code without one,
 * which is how the page builder sees a collection made in the Schema
 * Builder: its address can only be the one its template stores.
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { ADDRESS_CLAIMS_SLUG } from "../collections/address-claims";
import { TEMPLATES_SLUG } from "../collections/templates";
import { pageBuilder } from "../plugin";
import type { TemplateActionResult } from "../templates/template-actions-contract";

import { call, holding, person, post } from "./transfer-harness";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/** May make templates, but not change where a collection is served. */
const TEMPLATE_AUTHOR = [
  "read-templates",
  "create-templates",
  ...PAGE_EDITOR_PERMISSIONS,
];

/** The same, and may change where a collection's entries are served. */
const ROUTING_AUTHOR = [...TEMPLATE_AUTHOR, "manage-template-routing"];

describe.each(getConfiguredTestDialects())(
  "a first template with its start and address (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      const entries = (slug: string, singular: string) =>
        defineCollection({
          slug,
          labels: { singular, plural: `${singular}s` },
          status: true,
          fields: [
            text({ name: "title" }),
            text({ name: "slug", unique: true }),
          ],
        });
      current = await createTestNextly({
        dialect,
        plugins: [
          pageBuilder({ templates: { addresses: { posts: "/blog" } } }),
        ],
        collections: [
          entries("posts", "Post"),
          entries("events", "Event"),
          entries("news", "Story"),
        ],
        seedPublic: true,
      });
      // The instance's first user is its super admin, so it is made here and
      // never acts: every author below holds only what it is granted.
      await person(current, "owner");
      return current;
    }

    /** Every template row, as stored: its collection, state and address. */
    async function templates(t: TestNextly): Promise<string[]> {
      const found = await t.nextly.find({
        collection: TEMPLATES_SLUG,
        overrideAccess: true,
        status: "all",
        depth: 0,
        limit: 20,
      });
      return (found.items as Record<string, unknown>[])
        .map(
          row =>
            `${String(row.collection)} ${String(row.status)} ${String(row.address)}`
        )
        .sort();
    }

    /** The address claims held under `address`, by any document. */
    async function claimsUnder(
      t: TestNextly,
      address: string
    ): Promise<string[]> {
      const found = await t.nextly.find({
        collection: ADDRESS_CLAIMS_SLUG,
        overrideAccess: true,
        depth: 0,
        limit: 200,
      });
      return (found.items as Record<string, unknown>[])
        .map(row => String(row.path))
        .filter(path => path === address || path.startsWith(`${address}/`));
    }

    const act = (cookie: string, action: unknown, dryRun?: boolean) =>
      post(cookie, ["templates", "actions"], {
        action,
        ...(dryRun === undefined ? {} : { dryRun }),
      });

    it("stores the address a person with the routing permission sets, on a draft that serves nothing yet", async () => {
      const t = await boot();
      await t.nextly.create({
        collection: "events",
        data: { title: "Launch", slug: "launch", status: "published" },
        overrideAccess: true,
      });
      const author = await holding(t, ROUTING_AUTHOR);

      const made = await act(author.cookie, {
        kind: "create-template",
        collection: "events",
        start: "blank",
        address: "/events",
      });

      expect(made.status).toBe(200);
      const item = made.body.item as TemplateActionResult;
      expect(item.start).toBe("blank");
      expect(item.template).toMatchObject({
        title: "Event template",
        status: "draft",
        address: "/events",
      });
      expect(await templates(t)).toEqual(["events draft /events"]);
      // A draft template draws no entry, so no entry holds an address yet.
      expect(await claimsUnder(t, "/events")).toEqual([]);
    });

    it("refuses an address from someone without the routing permission, making nothing", async () => {
      const t = await boot();
      const author = await holding(t, TEMPLATE_AUTHOR);

      for (const dryRun of [true, false]) {
        const refused = await act(
          author.cookie,
          { kind: "create-template", collection: "events", address: "/events" },
          dryRun
        );
        expect(refused.status).toBe(403);
      }
      expect(await templates(t)).toEqual([]);

      // Without an address the same person makes the draft.
      const made = await act(author.cookie, {
        kind: "create-template",
        collection: "events",
      });
      expect(made.status).toBe(200);
      expect(await templates(t)).toEqual(["events draft null"]);
    });

    it("refuses a clashing address and one not in its one spelling, in the guard's words", async () => {
      const t = await boot();
      await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: {
          title: "Stories",
          collection: "news",
          content: { formatVersion: 1, kind: "template", nodes: [] },
          address: "/news",
        },
        overrideAccess: true,
      });
      const author = await holding(t, ROUTING_AUTHOR);
      const refusalsOf = async (address: string): Promise<string[]> => {
        const answered = await act(
          author.cookie,
          { kind: "create-template", collection: "events", address },
          true
        );
        expect(answered.status).toBe(200);
        return [...(answered.body.item as TemplateActionResult).refusals];
      };

      expect(await refusalsOf("/blog")).toEqual([
        '"/blog" is the address the collection "posts" is given in code. Each collection needs an address of its own.',
      ]);
      expect(await refusalsOf("/news")).toEqual([
        '"/news" is already the address of the collection "news". Each collection needs an address of its own.',
      ]);
      expect(await refusalsOf("/Events/")).toEqual([
        '"/Events/" ends with "/": write it without one.',
      ]);
      expect(await refusalsOf("/admin/events")).toEqual([
        expect.stringMatching(/kept by the runtime/),
      ]);

      // Applied, the clash is refused and nothing is made.
      const applied = await act(author.cookie, {
        kind: "create-template",
        collection: "events",
        address: "/news",
      });
      expect(applied.status).toBe(400);
      expect(await templates(t)).toEqual(["news draft /news"]);
    });

    it("names one entry in the collection choices as the Pages panel names it", async () => {
      const t = await boot();
      const author = await holding(t, [
        ...TEMPLATE_AUTHOR,
        "read-posts",
        "read-events",
      ]);
      const panel = await call("GET", author.cookie, ["templates", "panel"]);
      const choices = await call("GET", author.cookie, [
        "templates",
        "collection-choices",
      ]);
      expect(panel.status).toBe(200);
      expect(choices.status).toBe(200);
      const panelPosts = (
        panel.body as unknown as {
          meta: { withPages: { collection: string; label: string }[] };
        }
      ).meta.withPages.find(entry => entry.collection === "posts");
      const choicePosts = (
        choices.body as unknown as {
          items: { slug: string; label: string; singular: string }[];
        }
      ).items.find(choice => choice.slug === "posts");
      expect(panelPosts?.label).toBe("Post");
      expect(choicePosts).toMatchObject({ label: "Posts", singular: "Post" });
    });

    it("answers a dry run's start and accepted address, and makes nothing", async () => {
      const t = await boot();
      const author = await holding(t, ROUTING_AUTHOR);

      const events = await act(
        author.cookie,
        { kind: "create-template", collection: "events", address: "/events" },
        true
      );
      expect(events.status).toBe(200);
      expect(events.body.item).toMatchObject({
        dryRun: true,
        start: "article",
        refusals: [],
        template: { status: "draft", address: "/events" },
      });

      expect(await templates(t)).toEqual([]);
      expect(await claimsUnder(t, "/events")).toEqual([]);
    });
  }
);

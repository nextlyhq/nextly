/**
 * What publishing a collection's template says it reaches, against a real
 * instance with its address claims: the number its dry run answers is the
 * number of entries the publish then serves, and a later publish's number
 * is every entry the template draws, drafts included.
 *
 * The dry run makes the publish's write and the address claims it brings,
 * inside a transaction it rolls back, and reads the entries holding an
 * address there; the publish then makes the same write for real. So the two
 * counts are compared here, not assumed.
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
import { entryDesignKey, TEMPLATES_SLUG } from "../collections/templates";
import { pageBuilder } from "../plugin";
import type { TemplateActionResult } from "../templates/template-actions-contract";

import { created, holding, person, post } from "./transfer-harness";

/** May read and publish templates, and read the posts they draw. */
const PUBLISHER = ["read-templates", "publish-templates", "read-posts"];

describe.each(getConfiguredTestDialects())(
  "what a template's publish reaches (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [
          pageBuilder({ templates: { addresses: { posts: "/blog" } } }),
        ],
        collections: [
          defineCollection({
            slug: "posts",
            labels: { singular: "Post", plural: "Posts" },
            status: true,
            fields: [
              text({ name: "title" }),
              text({ name: "slug", unique: true }),
            ],
          }),
        ],
        seedPublic: true,
      });
      // The instance's first user is its super admin, made here and never
      // acting: the publisher holds only what it is granted.
      await person(current, "owner");
      return current;
    }

    /** The posts holding an address under /blog, by id, as committed. */
    async function servedPosts(t: TestNextly): Promise<string[]> {
      const found = await t.nextly.find({
        collection: ADDRESS_CLAIMS_SLUG,
        overrideAccess: true,
        depth: 0,
        limit: 200,
      });
      const ids = (found.items as Record<string, unknown>[])
        .filter(
          row =>
            row.kind === "address" &&
            row.holderCollection === "posts" &&
            String(row.path).startsWith("/blog/")
        )
        .map(row => String(row.holderId));
      return [...new Set(ids)].sort();
    }

    const act = (cookie: string, action: unknown, dryRun: boolean) =>
      post(cookie, ["templates", "actions"], { action, dryRun });

    it("asks about the number of posts the publish then serves, and later every post it draws", async () => {
      const t = await boot();
      const made: Record<string, string> = {};
      for (const [slug, status] of [
        ["one", "published"],
        ["two", "published"],
        ["three", "published"],
        ["draft", "draft"],
      ] as const) {
        const row = await t.nextly.create({
          collection: "posts",
          data: { title: slug, slug, status },
          overrideAccess: true,
        });
        made[slug] = String(row.item.id);
      }
      const id = await created(t, TEMPLATES_SLUG, {
        title: "Post template",
        collection: "posts",
        content: { formatVersion: 1, kind: "template", nodes: [] },
      });
      const publisher = await holding(t, PUBLISHER);

      const asked = await act(
        publisher.cookie,
        { kind: "publish-template", id },
        true
      );
      expect(asked.status).toBe(200);
      const first = (asked.body.item as TemplateActionResult).publishing;
      expect(first).toMatchObject({ first: true, address: "/blog" });
      // The dry run served nothing.
      expect(await servedPosts(t)).toEqual([]);

      const published = await act(
        publisher.cookie,
        { kind: "publish-template", id },
        false
      );
      expect(published.status).toBe(200);
      const served = await servedPosts(t);
      // The three published posts, and not the draft.
      expect(served).toEqual(
        [made.one, made.two, made.three].map(String).sort()
      );
      // The number asked is the number that happened.
      expect(first?.entries).toBe(served.length);

      const later = await act(
        publisher.cookie,
        { kind: "publish-template", id },
        true
      );
      expect(
        (later.body.item as TemplateActionResult).publishing
      ).toMatchObject({ first: false, entries: 4 });
    });

    it("leaves out a post its own published design already serves", async () => {
      const t = await boot();
      const ids: string[] = [];
      for (const slug of ["mine", "theirs"]) {
        const row = await t.nextly.create({
          collection: "posts",
          data: { title: slug, slug, status: "published" },
          overrideAccess: true,
        });
        ids.push(String(row.item.id));
      }
      const [designed] = ids;
      // "mine" has its own published design, so it holds its address already.
      await created(t, TEMPLATES_SLUG, {
        title: "Mine",
        entry: entryDesignKey("posts", String(designed)),
        entryCollection: "posts",
        entryId: designed,
        content: { formatVersion: 1, kind: "template", nodes: [] },
        status: "published",
      });
      expect(await servedPosts(t)).toEqual([String(designed)]);
      const id = await created(t, TEMPLATES_SLUG, {
        title: "Post template",
        collection: "posts",
        content: { formatVersion: 1, kind: "template", nodes: [] },
      });
      const publisher = await holding(t, PUBLISHER);

      const asked = await act(
        publisher.cookie,
        { kind: "publish-template", id },
        true
      );
      const reach = (asked.body.item as TemplateActionResult).publishing;
      // Only "theirs" gets a page from the template's publish.
      expect(reach).toMatchObject({ first: true, entries: 1 });

      await act(publisher.cookie, { kind: "publish-template", id }, false);
      // Both now hold their address: "mine" through its own design, as
      // before, and "theirs" through the template, the one counted.
      expect(await servedPosts(t)).toEqual([...ids].sort());
      expect((await servedPosts(t)).length - 1).toBe(reach?.entries);
    });

    it("counts no post the publisher may not read", async () => {
      const t = await boot();
      await t.nextly.create({
        collection: "posts",
        data: { title: "one", slug: "one", status: "published" },
        overrideAccess: true,
      });
      const id = await created(t, TEMPLATES_SLUG, {
        title: "Post template",
        collection: "posts",
        content: { formatVersion: 1, kind: "template", nodes: [] },
      });
      // May publish the template, but not read the posts it draws.
      const publisher = await holding(t, [
        "read-templates",
        "publish-templates",
      ]);

      const asked = await act(
        publisher.cookie,
        { kind: "publish-template", id },
        true
      );
      const reach = (asked.body.item as TemplateActionResult).publishing;
      expect(reach).toMatchObject({ first: true, entries: 0 });
      expect(reach?.example).toBeUndefined();
    });
  }
);

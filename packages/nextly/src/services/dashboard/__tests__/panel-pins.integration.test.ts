/**
 * The Content panel's pins against a real database: a whole collection's pin
 * (`collection-list`) kept in the same store as the dashboard's entry and
 * Single pins.
 *
 * What only a database can settle: that a collection and a Single pinned by
 * one person show in the panel's read and the Single in the dashboard's too,
 * never the collection; that one limit counts every kind, so a 21st pin of
 * any kind is refused; that another person sees none of them; that pinning
 * the same collection twice keeps one pin (what a device's one-time move,
 * run twice, relies on); that a collection its reader may no longer read is
 * hidden and kept, and shown again when access returns; that deleting the
 * collection takes its pins, the whole collection's and its entries', and no
 * others.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import { container } from "../../../di/container";
import { MAX_PINS_PER_READER } from "../../../domains/dashboard/dashboard-pins";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { DASHBOARD_PINS_TABLE } from "../../../schemas/dashboard-pins/table-name";
import { dashboardPinsService } from "../dashboard-pins-service";
import type { ReadCaller } from "../readable-resources";

// Prefixed for this file: on PostgreSQL and MySQL the tables outlive a run.
const POSTS = "ppn_posts";
const OTHER = "ppn_other";
const HOME = "ppn_home";

/** Readers the posts' own read rule refuses, changed by a test. */
const refused = new Set<string>();

let current: TestNextly | undefined;

afterEach(async () => {
  refused.clear();
  await current?.destroy();
  current = undefined;
});

const as = (id: string): ReadCaller => ({ user: { id } }) as ReadCaller;

describe.each(getConfiguredTestDialects())(
  "the Content panel's pins (%s)",
  (dialect: TestDialect) => {
    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: POSTS,
            labels: { singular: "Post", plural: "Posts" },
            fields: [text({ name: "title" })],
            admin: { useAsTitle: "title" },
            access: {
              read: ({ user }: { user?: { id?: string } | null }) =>
                !refused.has(user?.id ?? ""),
            },
          }),
          defineCollection({ slug: OTHER, fields: [text({ name: "title" })] }),
        ],
        singles: [
          defineSingle({
            slug: HOME,
            label: { singular: "Homepage" },
            fields: [],
          }),
        ],
      });
      return current;
    }

    const posts = { targetType: "collection-list" as const, targetSlug: POSTS };
    const other = { targetType: "collection-list" as const, targetSlug: OTHER };
    const home = { targetType: "single" as const, targetSlug: HOME };

    /** Every stored pin, as `userId:type:slug/entry`, whoever holds it. */
    async function stored(t: TestNextly): Promise<string[]> {
      const rows = await t.adapter.select<{
        userId: string;
        targetType: string;
        targetSlug: string;
        entryId: string;
      }>(DASHBOARD_PINS_TABLE);
      return rows
        .map(
          row =>
            `${row.userId}:${row.targetType}:${row.targetSlug}/${row.entryId}`
        )
        .sort();
    }

    it("shows a pinned collection in the panel and the Single in both places, to its person alone", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ppn-ana"));
      const ben = as(await superAdminUser(t, "ppn-ben"));
      const pins = dashboardPinsService();

      await pins.pin(ana, posts);
      await pins.pin(ana, home);
      // Pinned again, as a second tab moving the same device pin would: one pin.
      await pins.pin(ana, posts);

      const panel = (await pins.read(ana)).shown;
      expect(
        panel.map(pin => [pin.targetType, pin.targetSlug, pin.title]).sort()
      ).toEqual([
        ["collection-list", POSTS, "Posts"],
        ["single", HOME, "Homepage"],
      ]);
      // The dashboard lists documents: the Single, never the whole collection.
      expect(
        (await pins.list(ana)).map(pin => [pin.targetType, pin.targetSlug])
      ).toEqual([["single", HOME]]);
      // Another person sees none of them.
      expect((await pins.read(ben)).shown).toEqual([]);
      expect(await stored(t)).toEqual([
        `ppn-ana:collection-list:${POSTS}/`,
        `ppn-ana:single:${HOME}/`,
      ]);

      await expect(pins.unpin(ana, posts)).resolves.toBe(true);
      expect((await pins.read(ana)).shown.map(pin => pin.targetSlug)).toEqual([
        HOME,
      ]);
    });

    it(`counts every kind toward the one limit of ${MAX_PINS_PER_READER}`, async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ppn-ana"));
      const pins = dashboardPinsService();
      await pins.pin(ana, posts);
      await pins.pin(ana, home);
      for (let i = 0; i < MAX_PINS_PER_READER - 2; i++) {
        const created = await t.nextly.create({
          collection: OTHER,
          data: { title: `Entry ${i}` },
        });
        await pins.pin(ana, {
          targetType: "collection",
          targetSlug: OTHER,
          entryId: String(created.item.id),
        });
      }
      // A 21st, of a kind not yet pinned at all, is refused.
      await expect(pins.pin(ana, other)).rejects.toThrow(
        `You can keep up to ${MAX_PINS_PER_READER} pins. Unpin one first.`
      );
      // A pin already kept is not a new one: answered, and no second row.
      await expect(pins.pin(ana, posts)).resolves.toBeUndefined();
      expect(await stored(t)).toHaveLength(MAX_PINS_PER_READER);
    });

    it("hides a collection its reader may no longer read, keeps the pin, and shows it again when access returns", async () => {
      const t = await boot();
      const ben = as(await userWhoMay(t, "ppn-ben", "read", [POSTS]));
      const pins = dashboardPinsService();
      await pins.pin(ben, posts);
      expect((await pins.read(ben)).shown.map(pin => pin.title)).toEqual([
        "Posts",
      ]);

      refused.add("ppn-ben");
      expect(await pins.read(ben)).toEqual({ shown: [], unreadableCount: 1 });
      expect(await stored(t)).toEqual([`ppn-ben:collection-list:${POSTS}/`]);
      // And pinning a collection they may not read is refused as not found.
      await expect(pins.pin(ben, other)).rejects.toThrow();

      refused.delete("ppn-ben");
      expect((await pins.read(ben)).shown.map(pin => pin.title)).toEqual([
        "Posts",
      ]);
    });

    it("deletes a collection's pins with it, its own and its entries', and no others", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ppn-ana"));
      const pins = dashboardPinsService();
      const entry = await t.nextly.create({
        collection: OTHER,
        data: { title: "Kept" },
      });
      const otherEntry = {
        targetType: "collection" as const,
        targetSlug: OTHER,
        entryId: String(entry.item.id),
      };
      await pins.pin(ana, other);
      await pins.pin(ana, otherEntry);
      await pins.pin(ana, posts);
      await pins.pin(ana, home);

      await container
        .get<{
          deleteCollection(
            slug: string,
            options?: { force?: boolean }
          ): Promise<void>;
        }>("collectionRegistryService")
        .deleteCollection(OTHER, { force: true });

      expect(await stored(t)).toEqual([
        `ppn-ana:collection-list:${POSTS}/`,
        `ppn-ana:single:${HOME}/`,
      ]);
    });
  }
);

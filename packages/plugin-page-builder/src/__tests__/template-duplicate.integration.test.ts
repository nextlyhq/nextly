/**
 * Duplicating a collection template, as the template form's Duplicate does
 * (the entry duplicate, asked for a draft), against a real instance:
 *
 * - a copy of a collection's default template is a draft alternate of the
 *   same collection, named as a copy, with no address or default role of
 *   its own, while the original keeps both;
 * - an entry can pick the copy at once;
 * - a second copy of the same template is given a name no other template of
 *   the collection has;
 * - a copy of an alternate is another alternate of its collection.
 *
 * The collection is declared in code without an address, as the page builder
 * sees one made in the Schema Builder: its address is the one its template
 * stores, which the person duplicating may manage.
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

import { TEMPLATES_SLUG } from "../collections/templates";
import { asOverwrite } from "../document-version";
import { pageBuilder } from "../plugin";
import type { TemplateActionResult } from "../templates/template-actions-contract";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";
import { holding, person, post } from "./transfer-harness";

/** Looks after templates, may change where entries are served, edits events. */
const DESIGNER = [
  "read-templates",
  "create-templates",
  "update-templates",
  "publish-templates",
  "manage-template-routing",
  ...PAGE_EDITOR_PERMISSIONS,
  "read-events",
  "update-events",
];

type Row = Record<string, unknown>;

/** The two places a template's translatable name can be stored. */
const LAYOUTS = [
  { name: "translatable values on the main table", perLanguage: false },
  { name: "translatable values kept per language", perLanguage: true },
] as const;

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    LAYOUTS.map(layout => ({ dialect, layout }))
  )
)(
  "duplicating a collection template ($dialect, $layout.name)",
  ({
    dialect,
    layout,
  }: {
    dialect: TestDialect;
    layout: (typeof LAYOUTS)[number];
  }) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        perLanguageStorage: layout.perLanguage,
        // Three languages: the default, and two a name may be held in alone.
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        plugins: [pageBuilder()],
        collections: [
          defineCollection({
            slug: "events",
            labels: { singular: "Event", plural: "Events" },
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
      // acting: the designer holds only what it is granted.
      await person(current, "owner");
      return current;
    }

    const act = (cookie: string, action: unknown) =>
      post(cookie, ["templates", "actions"], { action });

    /** The events' default template, stored at `/events` and published. */
    async function publishedDefault(
      t: TestNextly,
      cookie: string
    ): Promise<string> {
      const made = await act(cookie, {
        kind: "create-template",
        collection: "events",
        title: "Event page",
        start: "blank",
        address: "/events",
      });
      expect(made.status).toBe(200);
      const id = (made.body.item as TemplateActionResult).template?.id ?? "";
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id,
        data: asOverwrite({ status: "published" }),
        overrideAccess: true,
      });
      return id;
    }

    /** Duplicate a template as `who`, kept a draft as the admin asks. */
    async function duplicate(
      t: TestNextly,
      id: string,
      who: string
    ): Promise<Row> {
      const copy = (await t.nextly.duplicate({
        collection: TEMPLATES_SLUG,
        id,
        overrides: { status: "draft" },
        user: { id: who },
        overrideAccess: false,
      } as never)) as unknown as { item: Row };
      return copy.item;
    }

    async function stored(t: TestNextly, id: string): Promise<Row> {
      return (await t.nextly.findByID({
        collection: TEMPLATES_SLUG,
        id,
        overrideAccess: true,
        status: "all",
        depth: 0,
      })) as Row;
    }

    it("makes a copy of a collection's default template a draft alternate, keeping the original's address and role", async () => {
      const t = await boot();
      const designer = await holding(t, DESIGNER);
      const original = await publishedDefault(t, designer.cookie);

      const copy = await duplicate(t, original, designer.id);

      expect(copy).toMatchObject({
        title: "Event page (Copy)",
        alternateOf: "events",
        status: "draft",
      });
      expect(copy.collection ?? null).toBeNull();
      expect(copy.address ?? null).toBeNull();
      expect(await stored(t, original)).toMatchObject({
        collection: "events",
        address: "/events",
        status: "published",
      });

      // An entry can pick the copy at once.
      const event = await t.nextly.create({
        collection: "events",
        data: { title: "Launch", slug: "launch", status: "published" },
        overrideAccess: true,
      });
      const picked = await act(designer.cookie, {
        kind: "pick-entry-template",
        collection: "events",
        entry: String((event as { item: Row }).item.id),
        template: String(copy.id),
      });
      expect(picked.status).toBe(200);
    });

    it("names a second copy of the same template apart from the first", async () => {
      const t = await boot();
      const designer = await holding(t, DESIGNER);
      const original = await publishedDefault(t, designer.cookie);

      const first = await duplicate(t, original, designer.id);
      const second = await duplicate(t, original, designer.id);

      expect(first.title).toBe("Event page (Copy)");
      expect(second).toMatchObject({
        title: "Event page (Copy 2)",
        alternateOf: "events",
      });
    });

    it("makes a copy of an alternate another alternate of its collection", async () => {
      const t = await boot();
      const designer = await holding(t, DESIGNER);
      const original = await publishedDefault(t, designer.cookie);
      const alternate = await duplicate(t, original, designer.id);

      const copy = await duplicate(t, String(alternate.id), designer.id);

      expect(copy).toMatchObject({
        title: "Event page (Copy) (Copy)",
        alternateOf: "events",
      });
      expect(copy.collection ?? null).toBeNull();
    });

    it("makes a copy a draft for a caller who asks for nothing, the source published", async () => {
      const t = await boot();
      const designer = await holding(t, DESIGNER);
      const original = await publishedDefault(t, designer.cookie);

      const copy = (await t.nextly.duplicate({
        collection: TEMPLATES_SLUG,
        id: original,
        user: { id: designer.id },
        overrideAccess: false,
      } as never)) as unknown as { item: Row };

      expect(copy.item).toMatchObject({
        status: "draft",
        alternateOf: "events",
      });
      expect((await stored(t, String(copy.item.id))).status).toBe("draft");
    });

    it("names the copies of a template whose stored name has spaces around it", async () => {
      const t = await boot();
      const designer = await holding(t, DESIGNER);
      const original = await publishedDefault(t, designer.cookie);
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: original,
        data: asOverwrite({ title: "  Event page  " }),
        overrideAccess: true,
      });

      const first = await duplicate(t, original, designer.id);
      const second = await duplicate(t, original, designer.id);

      expect(first.title).toBe("Event page (Copy)");
      expect(second.title).toBe("Event page (Copy 2)");
    });
  }
);

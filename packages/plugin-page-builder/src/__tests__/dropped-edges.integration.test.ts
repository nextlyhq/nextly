/**
 * Drops at the edges of what a write keeps: a dropped row inside a kept row
 * that moved, redacted at its stored place; a shared row whose Page Builder
 * field is filled in another language only; an instance stored beneath a
 * removed one by a field its definition no longer places; and a field sent
 * as `undefined` in a kept row, which storage leaves out. Each takes a
 * field's blocks away and is judged so.
 *
 * Run on every dialect the machine reaches.
 *
 * @module __tests__/dropped-edges.integration.test
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineFieldGroup, fieldGroup, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import { ROLE_RIGHTS, roleRightSlug } from "../fields/role-rights";
import { pageBuilder } from "../plugin";

import { grant, person } from "./transfer-harness";

const SLUG = "edge-drop-stories";

type Values = Record<string, unknown>;

const page = (id: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id, type: "core/text", version: 1, props: { text: id } }],
});

const locked = (name: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "k",
      type: "core/text",
      version: 1,
      props: { text: "k" },
      name,
      locked: true,
    },
  ],
});

describe.each(getConfiguredTestDialects())(
  "a Page Builder field dropped at the edges of what a write keeps (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            fields: [
              text({ name: "caption" }),
              { name: "body", type: BLOCKS_TYPE } as never,
            ],
          }),
          defineFieldGroup({
            slug: "deck",
            fields: [
              {
                name: "slides",
                type: "repeater",
                fields: [
                  { name: "body", type: BLOCKS_TYPE },
                  { name: "caption", type: "text", localized: true },
                ],
              } as never,
            ],
          }),
          defineFieldGroup({
            slug: "sealed",
            fields: [
              text({ name: "caption" }),
              {
                name: "body",
                type: BLOCKS_TYPE,
                localized: true,
                // Readable in every language but German.
                access: {
                  read: ({ locale }: { locale?: string }) => locale !== "de",
                },
              } as never,
            ],
          }),
          defineFieldGroup({
            slug: "frame",
            fields: [
              text({ name: "caption" }),
              fieldGroup({ name: "held", component: "card" }),
            ],
          }),
        ],
        collections: [
          {
            slug: SLUG,
            fields: [
              { name: "title", type: "text" },
              {
                name: "lines",
                type: "repeater",
                fields: [
                  { name: "label", type: "text" },
                  {
                    name: "parts",
                    type: "repeater",
                    fields: [
                      { name: "public", type: "checkbox" },
                      {
                        name: "body",
                        type: BLOCKS_TYPE,
                        // Readable only in a public part.
                        access: {
                          read: ({ data }: { data?: Values }) =>
                            data?.public === true,
                        },
                      },
                    ],
                  },
                ],
              },
              {
                name: "shared",
                type: "repeater",
                fields: [
                  { name: "label", type: "text" },
                  { name: "body", type: BLOCKS_TYPE, localized: true },
                ],
              },
              {
                name: "plain",
                type: "repeater",
                fields: [{ name: "body", type: BLOCKS_TYPE }],
              },
              fieldGroup({ name: "frame", component: "frame" }),
              fieldGroup({ name: "deck", component: "deck" }),
              fieldGroup({ name: "sealed", component: "sealed" }),
              {
                name: "authored",
                type: "repeater",
                fields: [
                  { name: "id", type: "text" },
                  { name: "body", type: BLOCKS_TYPE },
                ],
              },
            ],
          } as never,
        ],
      });
      await current.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      return current;
    }

    async function writer(
      t: TestNextly,
      ...rights: (keyof typeof ROLE_RIGHTS)[]
    ): Promise<string> {
      const id = await person(t, "writer");
      await grant(t, id, [
        `read-${SLUG}`,
        `update-${SLUG}`,
        ...rights.map(roleRightSlug),
      ]);
      return id;
    }

    const save = (
      t: TestNextly,
      who: string,
      id: string,
      data: Values,
      locale?: string
    ) =>
      t.nextly
        .update({
          collection: SLUG,
          id,
          data: { ...data, _overwrite: true },
          user: { id: who },
          overrideAccess: false,
          ...(locale === undefined ? {} : { locale }),
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );

    async function made(t: TestNextly, data: Values): Promise<string> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: { title: "A story", ...data },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    async function read(t: TestNextly, id: string, locale?: string) {
      return JSON.parse(
        JSON.stringify(
          await t.nextly.findByID({
            collection: SLUG,
            id,
            overrideAccess: true,
            depth: 0,
            ...(locale === undefined ? {} : { locale }),
          } as never)
        )
      ) as Values;
    }

    it("judges a dropped part inside a kept line that moved by the stored part's read rules", async () => {
      const t = await boot();
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        lines: [
          {
            label: "private",
            parts: [{ public: false, body: locked("Private plan") }],
          },
          { label: "public", parts: [{ public: true, body: page("p") }] },
        ],
      });
      const [first, second] = (await read(t, id)).lines as Values[];
      // The lines swap places, and the private line's part is dropped.
      const said = await save(t, every, id, {
        lines: [second, { ...first, parts: [] }],
      });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Private plan");
    });

    it("refuses dropping a shared row whose Page Builder field is filled in another language only", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, { shared: [{ label: "row" }] });
      const [row] = (await read(t, id)).shared as Values[];
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          shared: [{ id: row!.id, label: "row", body: page("de1") }],
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      expect(await save(t, words, id, { shared: [] }, "en")).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(JSON.stringify((await read(t, id, "de")).shared)).toContain(
        '"de1"'
      );
    });

    it("refuses clearing a component with an instance stored beneath it by a field it no longer places", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, {
        frame: { caption: "f", held: { caption: "c", body: page("n1") } },
      });
      // The instance beneath now hangs from a field the definition does not
      // place, as one left by an earlier definition does.
      const registry = t.getService<{
        getComponent(slug: string): Promise<{ tableName: string }>;
      }>("fieldGroupRegistryService");
      const { tableName } = await registry.getComponent("card");
      await t.adapter.update(
        tableName,
        { _parent_field: "retired" },
        { and: [{ column: "_parent_field", op: "=", value: "held" }] }
      );
      expect(await save(t, words, id, { frame: null })).toContain(
        ROLE_RIGHTS.structure.label
      );
    });

    it("refuses a kept row whose Page Builder field is sent as undefined, which storage leaves out", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, { plain: [{ body: page("u1") }] });
      const [row] = (await read(t, id)).plain as Values[];
      expect(
        await save(t, words, id, { plain: [{ id: row!.id, body: undefined }] })
      ).toContain(ROLE_RIGHTS.structure.label);
      expect(JSON.stringify((await read(t, id)).plain)).toContain('"u1"');
    });

    it("refuses dropping the rows of a component's repeater whose texts are translated", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, {
        deck: { slides: [{ body: page("d1"), caption: "c" }] },
      });
      const deck = (await read(t, id)).deck as Values;
      expect(
        await save(t, words, id, { deck: { ...deck, slides: [] } })
      ).toContain(ROLE_RIGHTS.structure.label);
      expect(JSON.stringify((await read(t, id)).deck)).toContain('"d1"');
    });

    it("keeps another language's blocks when a kept row leaves out the written language's", async () => {
      const t = await boot();
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, { shared: [{ label: "row" }] });
      const [row] = (await read(t, id)).shared as Values[];
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          shared: [{ id: row!.id, label: "row", body: locked("German lock") }],
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      // The row is kept; only its English text, which holds nothing, is left out.
      expect(
        await save(
          t,
          every,
          id,
          { shared: [{ id: row!.id, label: "row" }] },
          "en"
        )
      ).toBe("saved");
      expect(JSON.stringify((await read(t, id, "de")).shared)).toContain(
        "German lock"
      );
    });

    it("tells a removal refused in another language by that language's read rules", async () => {
      const t = await boot();
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, { sealed: { caption: "s" } });
      const held = (await read(t, id)).sealed as Values;
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          sealed: { id: held.id, caption: "s", body: locked("German plan") },
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      const said = await save(t, every, id, { sealed: null }, "en");
      expect(said).not.toBe("saved");
      expect(said).not.toContain("German plan");
    });

    it("leaves a container sent as undefined, which the write doesn't store, unjudged", async () => {
      const t = await boot();
      // Every switch, so only a drop of the stored locked block could refuse.
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, { plain: [{ body: locked("Kept plan") }] });
      expect(
        await save(t, every, id, { title: "Renamed", plain: undefined })
      ).toBe("saved");
      const after = await read(t, id);
      expect(after.title).toBe("Renamed");
      expect(JSON.stringify(after.plain)).toContain("Kept plan");
    });

    it("refuses dropping one of two rows an authored id names alike", async () => {
      const t = await boot();
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        authored: [
          { id: "same", body: page("a1") },
          { id: "same", body: locked("Second row") },
        ],
      });
      const [first] = (await read(t, id)).authored as Values[];
      expect(await save(t, every, id, { authored: [first] })).toContain(
        "layers-lock-changed"
      );
    });
  }
);

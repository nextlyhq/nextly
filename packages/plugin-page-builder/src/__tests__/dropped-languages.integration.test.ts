/**
 * Drops judged in every language a shared container's text is kept in. A
 * row the write keeps is kept in every language, whatever another language's
 * text in it, since the write gives its rows their ids against its own
 * language; and the translations of the instances a removal takes are read
 * together, a fixed number of reads however many instances it takes.
 *
 * Run on every dialect the machine reaches.
 *
 * @module __tests__/dropped-languages.integration.test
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
import { defineFieldGroup, fieldGroup } from "nextly/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import { ROLE_RIGHTS, roleRightSlug } from "../fields/role-rights";
import { pageBuilder } from "../plugin";

import { grant, person } from "./transfer-harness";

const SLUG = "lang-drop-stories";

type Values = Record<string, unknown>;

const page = (id: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id, type: "core/text", version: 1, props: { text: id } }],
});

/** A page holding one block locked in Layers, named `name`. */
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

/** A repeater shared by every language, its blocks kept per language. */
const sharedRows = (name: string) => ({
  name,
  type: "repeater",
  fields: [
    { name: "label", type: "text" },
    { name: "body", type: BLOCKS_TYPE, localized: true },
  ],
});

describe.each(getConfiguredTestDialects())(
  "a drop judged in every language a shared container keeps (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      vi.restoreAllMocks();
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
            slug: "deckl",
            fields: [
              {
                // A shared repeater holding a translated field: the
                // structure on the component's own row, each language's text
                // keyed by row id on its companion.
                name: "slides",
                type: "repeater",
                fields: [
                  { name: "body", type: BLOCKS_TYPE, localized: true } as never,
                ],
              },
            ],
          }),
          defineFieldGroup({
            slug: "tile",
            fields: [
              { name: "caption", type: "text", localized: true },
              { name: "body", type: BLOCKS_TYPE, localized: true } as never,
            ],
          }),
        ],
        collections: [
          {
            slug: SLUG,
            fields: [
              { name: "title", type: "text" },
              sharedRows("shared"),
              {
                // A shared repeater whose rows hold a component: its text is
                // keyed by the row's id, and its shape is the component's.
                name: "rows",
                type: "repeater",
                fields: [fieldGroup({ name: "tile", component: "tile" })],
              },
              fieldGroup({
                name: "tiles",
                component: "tile",
                repeatable: true,
              }),
              fieldGroup({ name: "deck", component: "deckl" }),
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

    /** `field`'s one row given German blocks, by trusted code. */
    async function inGerman(
      t: TestNextly,
      id: string,
      field: string,
      body: Values
    ) {
      const [row] = (await read(t, id))[field] as Values[];
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          [field]: [{ id: row!.id, label: "row", body }],
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      return row!;
    }

    /** A person whose role holds every Page Builder switch. */
    const builderOf = (t: TestNextly) =>
      writer(t, ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[]));

    it("keeps an unchanged row sent back without its id, whose German blocks differ", async () => {
      const t = await boot();
      // Every switch, so only a drop of the German row's locked block could
      // refuse the save: the row is kept, so nothing of it is dropped.
      const builder = await builderOf(t);
      const id = await made(t, {
        shared: [{ label: "row", body: page("en1") }],
      });
      const row = await inGerman(t, id, "shared", locked("German plan"));
      const { id: _left, ...sentBack } = row;
      expect(await save(t, builder, id, { shared: [sentBack] }, "en")).toBe(
        "saved"
      );
      // The write kept the row, as the judgement did: its id and its German.
      const [kept] = (await read(t, id)).shared as Values[];
      expect(kept!.id).toBe(row.id);
      expect(JSON.stringify((await read(t, id, "de")).shared)).toContain(
        "German plan"
      );
    });

    it("judges a translated judging field a shared row holds in a component", async () => {
      const t = await boot();
      const builder = await builderOf(t);
      const id = await made(t, {
        rows: [{ tile: { caption: "tile", body: page("en") } }],
      });
      const [row] = (await read(t, id)).rows as Values[];
      // German's text sits inside the component the shared row holds, keyed
      // by the row's id.
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          rows: [
            {
              id: row!.id,
              tile: { caption: "Kachel", body: locked("German tile lock") },
            },
          ],
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      // Every switch, so only the drop of the German lock could refuse it.
      expect(await save(t, builder, id, { rows: [] }, "en")).toContain(
        "is locked in Layers"
      );
    });

    it("keeps a resent slide's German when it is sent back without its id", async () => {
      const t = await boot();
      const builder = await builderOf(t);
      const id = await made(t, {
        deck: { slides: [{ body: page("en") }] },
      });
      const deck = (await read(t, id)).deck as Values;
      const [slide] = deck.slides as Values[];
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          deck: {
            slides: [{ id: slide!.id, body: locked("German deck lock") }],
          },
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      // The slide is sent back unchanged, without its id: the write pairs it
      // with the stored slide and keeps it, its German text with it.
      const { id: _kept, ...sentBack } = slide!;
      expect(
        await save(t, builder, id, { deck: { slides: [sentBack] } }, "en")
      ).toBe("saved");
      expect(JSON.stringify(await read(t, id, "de"))).toContain(
        "German deck lock"
      );
    });

    it("reads a removal's translations a fixed number of times, however many instances it takes", async () => {
      const t = await boot();
      const builder = await builderOf(t);
      const translationReads = async (count: number) => {
        const id = await made(t, {
          tiles: Array.from({ length: count }, (_, at) => ({
            caption: `tile ${at}`,
            body: page(`t${at}`),
          })),
        });
        const select = vi.spyOn(t.adapter, "select");
        try {
          expect(await save(t, builder, id, { tiles: [] })).toBe("saved");
          return select.mock.calls.filter(([table]) =>
            /tile.*_locales$/.test(String(table))
          ).length;
        } finally {
          select.mockRestore();
        }
      };
      const few = await translationReads(2);
      const many = await translationReads(6);
      expect(few).toBeGreaterThan(0);
      expect(many).toBe(few);
    });
  }
);

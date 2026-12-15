/**
 * A Page Builder field dropped with a field-group instance or a Single's row:
 * a component inside a repeater row, dropped with the row or written there
 * without the field; a component placed on the entry, cleared or left out of
 * its list; and a repeater row on a Single. Each takes the field's blocks
 * away, so a role without "Build with approved sections and components" is
 * refused it, with nothing stored, and a role that may build drops it.
 *
 * Run on every dialect the machine reaches.
 *
 * @module __tests__/dropped-instances.integration.test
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

const SLUG = "stories";
const SINGLE = "landing";

const page = (id: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id, type: "core/text", version: 1, props: { text: id } }],
});

type Values = Record<string, unknown>;

describe.each(getConfiguredTestDialects())(
  "a Page Builder field dropped with a field-group instance or a Single's row (%s)",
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
        fieldGroups: [
          defineFieldGroup({
            slug: "deck",
            fields: [
              {
                name: "slides",
                type: "repeater",
                fields: [{ name: "body", type: BLOCKS_TYPE }],
              } as never,
            ],
          }),
          defineFieldGroup({
            slug: "card",
            fields: [
              text({ name: "caption" }),
              { name: "body", type: BLOCKS_TYPE } as never,
            ],
          }),
        ],
        collections: [
          {
            slug: SLUG,
            fields: [
              { name: "title", type: "text" },
              {
                name: "sections",
                type: "repeater",
                fields: [fieldGroup({ name: "card", component: "card" })],
              },
              fieldGroup({ name: "hero", component: "card" }),
              fieldGroup({
                name: "cards",
                component: "card",
                repeatable: true,
              }),
              fieldGroup({ name: "deck", component: "deck" }),
            ],
          } as never,
        ],
        singles: [
          {
            slug: SINGLE,
            fields: [
              {
                name: "sections",
                type: "repeater",
                fields: [{ name: "body", type: BLOCKS_TYPE }],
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

    async function made(t: TestNextly): Promise<string> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: {
          title: "A story",
          sections: [
            { card: { caption: "one", body: page("a") } },
            { card: { caption: "two", body: page("b") } },
          ],
          hero: { caption: "hero", body: page("h") },
          cards: [
            { caption: "first", body: page("c1") },
            { caption: "second", body: page("c2") },
          ],
          deck: { slides: [{ body: page("d1") }, { body: page("d2") }] },
        },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    async function stored(t: TestNextly, id: string): Promise<Values> {
      const row = (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as Values;
      return JSON.parse(
        JSON.stringify({
          sections: row.sections,
          hero: row.hero,
          cards: row.cards,
          deck: row.deck,
        })
      ) as Values;
    }

    const save = (t: TestNextly, who: string, id: string, data: Values) =>
      t.nextly
        .update({
          collection: SLUG,
          id,
          data: { ...data, _overwrite: true },
          user: { id: who },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );

    async function holding(
      t: TestNextly,
      own: readonly string[],
      ...rights: (keyof typeof ROLE_RIGHTS)[]
    ): Promise<string> {
      const id = await person(t, "writer");
      await grant(t, id, [...own, ...rights.map(roleRightSlug)]);
      return id;
    }

    const ON_STORIES = [`read-${SLUG}`, `update-${SLUG}`];

    async function refusedForWords(
      write: (story: Values) => Values
    ): Promise<void> {
      const t = await boot();
      const writer = await holding(t, ON_STORIES, "content");
      const id = await made(t);
      const before = await stored(t, id);
      expect(await save(t, writer, id, write(before))).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(await stored(t, id)).toEqual(before);
    }

    const sectionsOf = (story: Values) => story.sections as Values[];

    it("refuses dropping a row holding a component with a Page Builder field", async () => {
      await refusedForWords(story => ({ sections: [sectionsOf(story)[1]] }));
    });

    it("refuses a component in a kept row written without its Page Builder field", async () => {
      await refusedForWords(story => {
        const [first, second] = sectionsOf(story);
        const card = { ...(first!.card as Values) };
        delete card.body;
        return { sections: [{ ...first, card }, second] };
      });
    });

    it("refuses clearing a component placed on the entry", async () => {
      await refusedForWords(() => ({ hero: null }));
    });

    /** An instance as kept, its Page Builder field left untouched. */
    const keptWithoutBlocks = (instance: Values | undefined): Values => {
      const kept = { ...instance };
      delete kept.body;
      return kept;
    };

    it("refuses leaving an instance out of a component list", async () => {
      await refusedForWords(story => ({
        cards: [keptWithoutBlocks((story.cards as Values[])[1])],
      }));
    });

    it("refuses dropping a row of a repeater inside a component placed on the entry", async () => {
      // Every slide dropped, so no kept slide's blocks are sent again: an
      // instance's field is not compared with what it stored, and would ask
      // on its own.
      await refusedForWords(story => ({
        deck: { ...(story.deck as Values), slides: [] },
      }));
    });

    it("drops them all for a role that may build", async () => {
      const t = await boot();
      const builder = await holding(t, ON_STORIES, "content", "structure");
      const id = await made(t);
      const before = await stored(t, id);
      expect(
        await save(t, builder, id, {
          sections: [sectionsOf(before)[1]],
          hero: null,
          cards: [keptWithoutBlocks((before.cards as Values[])[1])],
        })
      ).toBe("saved");
      const after = await stored(t, id);
      expect(after.sections).toHaveLength(1);
      expect(after.cards).toHaveLength(1);
    });

    describe("on a Single", () => {
      async function seeded(t: TestNextly): Promise<Values[]> {
        await t.nextly.updateSingle({
          slug: SINGLE,
          data: {
            sections: [{ body: page("s1") }, { body: page("s2") }],
            _overwrite: true,
          },
          overrideAccess: true,
        } as never);
        return sectionsNow(t);
      }

      async function sectionsNow(t: TestNextly): Promise<Values[]> {
        const single = (await t.nextly.findSingle({
          slug: SINGLE,
          overrideAccess: true,
        } as never)) as unknown as { sections: Values[] };
        return JSON.parse(JSON.stringify(single.sections)) as Values[];
      }

      const saveSingle = (t: TestNextly, who: string, data: Values) =>
        t.nextly
          .updateSingle({
            slug: SINGLE,
            data: { ...data, _overwrite: true },
            user: { id: who },
            overrideAccess: false,
          } as never)
          .then(
            () => "saved",
            (error: unknown) => JSON.stringify(error)
          );

      const ON_SINGLE = [`read-${SINGLE}`, `update-${SINGLE}`];

      it("refuses dropping a row of its repeater without the building permission, and drops it for a role that may", async () => {
        const t = await boot();
        const before = await seeded(t);
        const writer = await holding(t, ON_SINGLE, "content");
        expect(
          await saveSingle(t, writer, { sections: [before[1]] })
        ).toContain(ROLE_RIGHTS.structure.label);
        expect(await sectionsNow(t)).toEqual(before);
        const builder = await holding(t, ON_SINGLE, "content", "structure");
        expect(await saveSingle(t, builder, { sections: [before[1]] })).toBe(
          "saved"
        );
        expect(await sectionsNow(t)).toHaveLength(1);
      });
    });
  }
);

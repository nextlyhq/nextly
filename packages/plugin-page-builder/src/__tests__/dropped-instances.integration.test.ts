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
import { defineFieldGroup, fieldGroup, password, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import { ROLE_RIGHTS, roleRightSlug } from "../fields/role-rights";
import { pageBuilder } from "../plugin";

import { grant, person } from "./transfer-harness";

const SLUG = "instance-drop-stories";
const SINGLE = "landing";

const page = (id: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id, type: "core/text", version: 1, props: { text: id } }],
});

/** A page whose one block is locked and named, so a refusal that names it is told apart. */
const lockedPage = (name: string) => ({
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
              {
                // The entry's own field hides it from a reader its read rule
                // refuses, while its update stays open to one.
                ...fieldGroup({ name: "veiled", component: "card" }),
                access: { read: () => false },
              } as never,
              fieldGroup({ name: "unveiled", component: "card" }),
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

    async function made(t: TestNextly, extra: Values = {}): Promise<string> {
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
          ...extra,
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

    /**
     * The `veiled` placement's stored instance rows, read from their table as
     * stored: the trusted read, past every read rule, of what a refused write
     * must leave as it was.
     */
    async function veiledRows(t: TestNextly): Promise<unknown> {
      const rows = await t.adapter.select("fg_card", {
        where: { and: [{ column: "_parent_field", op: "=", value: "veiled" }] },
      });
      return JSON.parse(JSON.stringify(rows)) as unknown;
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

    it("names nothing of a placement the entry's read rules hide", async () => {
      const t = await boot();
      // Every switch, so only a drop of the stored locked block could refuse.
      const every = await holding(
        t,
        ON_STORIES,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        veiled: { caption: "v", body: lockedPage("Hidden plan") },
      });
      const before = await stored(t, id);
      const veiledBefore = await veiledRows(t);
      expect(JSON.stringify(veiledBefore)).toContain("Hidden plan");
      const said = await save(t, every, id, { veiled: null });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Hidden plan");
      expect(await stored(t, id)).toEqual(before);
      // The placement the write tried to clear, kept whole.
      expect(await veiledRows(t)).toEqual(veiledBefore);
    });

    it("still names the locked block of a placement the reader may read", async () => {
      const t = await boot();
      const every = await holding(
        t,
        ON_STORIES,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        unveiled: { caption: "u", body: lockedPage("Shown plan") },
      });
      const said = await save(t, every, id, { unveiled: null });
      expect(said).not.toBe("saved");
      expect(said).toContain("Shown plan");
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
      const keptSection = sectionsOf(before)[1]!;
      const keptCard = (before.cards as Values[])[1]!;
      expect((before.hero as Values | null)?.id).toBeDefined();
      expect(
        await save(t, builder, id, {
          sections: [keptSection],
          hero: null,
          cards: [keptWithoutBlocks(keptCard)],
        })
      ).toBe("saved");
      const after = await stored(t, id);
      // The very rows and instances sent are kept, and no others.
      expect(sectionsOf(after).map(row => row.id)).toEqual([keptSection.id]);
      expect((after.cards as Values[]).map(card => card.id)).toEqual([
        keptCard.id,
      ]);
      // The cleared component is gone, its instance with it.
      expect(after.hero ?? null).toBeNull();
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

describe.each(getConfiguredTestDialects())(
  "a Page Builder field removed with a zone's instance, a translation, or out of the writer's sight (%s)",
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
            slug: "plain",
            fields: [text({ name: "caption" })],
          }),
          defineFieldGroup({
            slug: "worded",
            fields: [
              text({ name: "caption" }),
              { name: "body", type: BLOCKS_TYPE, localized: true } as never,
            ],
          }),
          defineFieldGroup({
            slug: "sealed",
            fields: [
              text({ name: "caption" }),
              {
                name: "body",
                type: BLOCKS_TYPE,
                access: { read: () => false },
              } as never,
            ],
          }),
        ],
        collections: [
          {
            slug: SLUG,
            fields: [
              { name: "title", type: "text" },
              fieldGroup({
                name: "zone",
                components: ["card", "plain"],
                repeatable: true,
              }),
              fieldGroup({ name: "worded", component: "worded" }),
              fieldGroup({ name: "sealed", component: "sealed" }),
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

    async function made(t: TestNextly, data: Values): Promise<string> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: { title: "A story", ...data },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    async function storedOf(t: TestNextly, id: string, field: string) {
      const row = (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as Values;
      return JSON.stringify(row[field]);
    }

    it("refuses replacing a zone's instance with one of another type, which removes it", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, {
        zone: [{ _componentType: "card", caption: "c", body: page("z1") }],
      });
      const before = await storedOf(t, id, "zone");
      const [held] = JSON.parse(before) as Values[];
      expect(
        await save(t, words, id, {
          zone: [{ id: held!.id, _componentType: "plain", caption: "p" }],
        })
      ).toContain(ROLE_RIGHTS.structure.label);
      expect(await storedOf(t, id, "zone")).toBe(before);
    });

    it("refuses clearing a component whose Page Builder field is translated", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, {
        worded: { caption: "w", body: page("w1") },
      });
      const before = await storedOf(t, id, "worded");
      expect(await save(t, words, id, { worded: null })).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(await storedOf(t, id, "worded")).toBe(before);
    });

    it("names no hidden block when it refuses a removal the writer may not read", async () => {
      const t = await boot();
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        sealed: {
          caption: "s",
          body: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "x",
                type: "core/text",
                version: 1,
                props: { text: "x" },
                name: "Hidden plan",
                locked: true,
              },
            ],
          },
        },
      });
      const said = await save(t, every, id, { sealed: null });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Hidden plan");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a Page Builder field removed beneath an instance, in another language, or out of the writer's sight in a row (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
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
            slug: "frame",
            fields: [
              text({ name: "caption" }),
              fieldGroup({ name: "held", component: "card" }),
            ],
          }),
          defineFieldGroup({
            slug: "worded",
            fields: [
              text({ name: "caption" }),
              { name: "body", type: BLOCKS_TYPE, localized: true } as never,
            ],
          }),
        ],
        collections: [
          {
            slug: SLUG,
            fields: [
              { name: "title", type: "text" },
              fieldGroup({ name: "frame", component: "frame" }),
              fieldGroup({ name: "worded", component: "worded" }),
              {
                name: "lines",
                type: "repeater",
                fields: [
                  { name: "public", type: "checkbox" },
                  {
                    name: "body",
                    type: BLOCKS_TYPE,
                    // Readable only in a public row.
                    access: {
                      read: ({ data }: { data?: Values }) =>
                        data?.public === true,
                    },
                  },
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
      return (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
        ...(locale === undefined ? {} : { locale }),
      } as never)) as unknown as Values;
    }

    it("refuses clearing a component whose own placed component holds a Page Builder field", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, {
        frame: { caption: "o", held: { caption: "i", body: page("n1") } },
      });
      expect(await save(t, words, id, { frame: null })).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(JSON.stringify((await read(t, id)).frame)).toContain('"n1"');
    });

    it("refuses clearing a component whose blocks are stored in another language only", async () => {
      const t = await boot();
      const words = await writer(t, "content");
      const id = await made(t, { worded: { caption: "w" } });
      const held = (await read(t, id)).worded as Values;
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          worded: { id: held.id, caption: "w", body: page("de1") },
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      expect(await save(t, words, id, { worded: null }, "en")).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(JSON.stringify((await read(t, id, "de")).worded)).toContain(
        '"de1"'
      );
    });

    it("judges a dropped row's issue by the stored row's read rules, not the row now in its place", async () => {
      const t = await boot();
      const every = await writer(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        lines: [{ public: false, body: locked("Private plan") }],
      });
      const said = await save(t, every, id, {
        lines: [{ public: true, body: page("p") }],
      });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Private plan");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a row sent back without its id and its password (%s)",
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
        collections: [
          {
            slug: SLUG,
            fields: [
              { name: "title", type: "text" },
              {
                name: "lines",
                type: "repeater",
                fields: [
                  password({ name: "secret" }),
                  { name: "body", type: BLOCKS_TYPE } as never,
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

    async function made(t: TestNextly, extra: Values): Promise<string> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: { title: "A story", ...extra },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    /** A person whose role holds every Page Builder switch. */
    const everyOf = async (t: TestNextly) => {
      const id = await person(t, "writer");
      await grant(t, id, [
        `read-${SLUG}`,
        `update-${SLUG}`,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[]).map(
          roleRightSlug
        ),
      ]);
      return id;
    };

    it("keeps a resent row sent without its id and its password", async () => {
      const t = await boot();
      const every = await everyOf(t);
      const id = await made(t, {
        lines: [
          { secret: "first", body: lockedPage("Kept plan") },
          { secret: "second", body: page("b") },
        ],
      });
      const row = JSON.parse(
        JSON.stringify(
          (
            (await t.nextly.findByID({
              collection: SLUG,
              id,
              overrideAccess: true,
              depth: 0,
            } as never)) as unknown as { lines: Values[] }
          ).lines[0]
        )
      ) as Values;
      // The row is sent back unchanged, without its id and without its
      // password (a write-only field a read never serves): the write carries
      // the stored hash for it, pairs the row, and keeps it, so nothing of it
      // is dropped and the locked block it holds is never refused.
      delete row.id;
      delete row.secret;
      expect(await save(t, every, id, { lines: [row] })).toBe("saved");
    });
  }
);
describe.each(getConfiguredTestDialects())(
  "a removal judged against every placement above it (%s)",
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
            slug: "framed",
            fields: [
              {
                // The child's placement inside the parent hides it from a
                // reader the rule refuses.
                ...fieldGroup({ name: "inset", component: "kid" }),
                access: { read: () => false },
              } as never,
            ],
          }),
          defineFieldGroup({
            slug: "unveiled-parent",
            fields: [fieldGroup({ name: "inset", component: "kid" })],
          }),
          defineFieldGroup({
            slug: "kid",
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
              fieldGroup({ name: "framed", component: "framed" }),
              fieldGroup({ name: "openparent", component: "unveiled-parent" }),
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

    async function made(t: TestNextly, extra: Values): Promise<string> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: { title: "A story", ...extra },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    async function holding(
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

    /** A person whose role holds every Page Builder switch. */
    const everyOf = (t: TestNextly) =>
      holding(t, ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[]));

    it("clears a parent whose hidden child holds nothing to refuse", async () => {
      const t = await boot();
      const every = await everyOf(t);
      const id = await made(t, {
        framed: { inset: { caption: "c", body: page("c") } },
      });
      // The child's placement hides it, but nothing it held is withheld: no
      // rule refused the drop, so nothing is told, and the clear saves.
      expect(await save(t, every, id, { framed: null })).toBe("saved");
    });

    it("names nothing of a child component the parent's placement hides", async () => {
      const t = await boot();
      const every = await everyOf(t);
      const id = await made(t, {
        framed: { inset: { caption: "c", body: lockedPage("Hidden inside") } },
      });
      const said = await save(t, every, id, { framed: null });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Hidden inside");
    });

    it("still names the lock of a child placement the reader may read", async () => {
      const t = await boot();
      const every = await everyOf(t);
      const id = await made(t, {
        openparent: {
          inset: { caption: "c", body: lockedPage("Shown inside") },
        },
      });
      const said = await save(t, every, id, { openparent: null });
      expect(said).not.toBe("saved");
      expect(said).toContain("Shown inside");
    });
  }
);

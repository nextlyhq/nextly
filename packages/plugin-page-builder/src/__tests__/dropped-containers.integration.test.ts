/**
 * A write that drops a Page Builder field with what holds it: a repeater row it
 * leaves out, a group it clears, a row or group written without the field, or
 * a row of a repeater inside a row it keeps. Each takes the field's blocks
 * away, so each is judged as emptying the field: a role without "Build with
 * approved sections and components" is refused it, with nothing stored, and a
 * locked block can't be dropped that way by anyone. A role that may build drops
 * the row, and a row whose field held nothing asks nothing.
 *
 * Run on every dialect the machine reaches.
 *
 * @module __tests__/dropped-containers.integration.test
 */

// Set before the harness boots: the REST route verifies the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import { LAYERS_LOCK_CHANGED } from "../fields/layers-lock-wording";
import { ROLE_RIGHTS, roleRightSlug } from "../fields/role-rights";
import { pageBuilder } from "../plugin";
import { checkbox } from "nextly/config";

import { grant, person, sessionOf } from "./transfer-harness";

type Values = Record<string, unknown>;

const SLUG = "row-drop-stories";
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

const text = (
  id: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: id },
  ...extra,
});
const page = (...nodes: Record<string, unknown>[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes,
});

type Row = Record<string, unknown> & { id: string };
interface Story {
  sections: (Row & { inner?: Row[] })[];
  hero: Record<string, unknown> | null;
}

describe.each(getConfiguredTestDialects())(
  "a Page Builder field dropped with the row or group holding it (%s)",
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
                name: "sections",
                type: "repeater",
                fields: [
                  { name: "body", type: BLOCKS_TYPE },
                  {
                    name: "inner",
                    type: "repeater",
                    fields: [{ name: "body", type: BLOCKS_TYPE }],
                  },
                ],
              },
              {
                name: "hero",
                type: "group",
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

    /** A story made by trusted code: two rows, the second with a row of its own, and a group. */
    async function made(
      t: TestNextly,
      first: Record<string, unknown> = page(text("a"))
    ): Promise<string> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: {
          title: "A story",
          sections: [
            { body: first },
            { body: page(text("b")), inner: [{ body: page(text("c")) }] },
          ],
          hero: { body: page(text("h")) },
        },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    /** The story as stored, every value as the write would send it back. */
    async function stored(t: TestNextly, id: string): Promise<Story> {
      const row = (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as Story;
      return JSON.parse(
        JSON.stringify({ sections: row.sections, hero: row.hero })
      ) as Story;
    }

    const save = (
      t: TestNextly,
      who: string,
      id: string,
      data: Record<string, unknown>
    ) =>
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

    /** A person whose role may edit stories and holds `rights`. */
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

    const wordsOnly = (t: TestNextly) => holding(t, "content");

    /** `write` refused for a words-only role, naming building, with the story unchanged. */
    async function refusedForWords(
      write: (story: Story) => Record<string, unknown>
    ): Promise<void> {
      const t = await boot();
      const writer = await wordsOnly(t);
      const id = await made(t);
      const before = await stored(t, id);
      expect(await save(t, writer, id, write(before))).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(await stored(t, id)).toEqual(before);
    }

    it("refuses dropping every row without the building permission", async () => {
      await refusedForWords(() => ({ sections: [] }));
    });

    it("refuses dropping one row of two", async () => {
      await refusedForWords(story => ({ sections: [story.sections[1]] }));
    });

    it("refuses clearing a group", async () => {
      await refusedForWords(() => ({ hero: null }));
    });

    it("refuses a kept row written without its Page Builder field", async () => {
      await refusedForWords(story => ({
        sections: [{ id: story.sections[0]?.id }, story.sections[1]],
      }));
    });

    it("refuses dropping a row of a repeater inside a kept row", async () => {
      await refusedForWords(story => ({
        sections: [story.sections[0], { ...story.sections[1], inner: [] }],
      }));
    });

    it("refuses dropping a row through the REST route", async () => {
      const t = await boot();
      const writer = await wordsOnly(t);
      const id = await made(t);
      const before = await stored(t, id);
      const params = ["collections", SLUG, "entries", id];
      const response = await createDynamicHandlers().PATCH(
        new Request(`${ORIGIN}/api/${params.join("/")}`, {
          method: "PATCH",
          headers: {
            cookie: `${await sessionOf(t, writer)}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ sections: [], _overwrite: true }),
        }),
        { params: Promise.resolve({ params }) }
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t, id)).toEqual(before);
    });

    it("drops the rows and clears the group for a role that may build", async () => {
      const t = await boot();
      const builder = await holding(t, "content", "structure");
      const id = await made(t);
      expect(await save(t, builder, id, { sections: [], hero: null })).toBe(
        "saved"
      );
      const after = await stored(t, id);
      expect(after.sections ?? []).toEqual([]);
      // The group is cleared too: nothing of its blocks is left.
      expect(after.hero?.body ?? null).toBeNull();
    });

    it("drops a row whose Page Builder field held nothing, asking nothing", async () => {
      const t = await boot();
      const writer = await wordsOnly(t);
      const id = await made(t, page());
      const before = await stored(t, id);
      expect(
        await save(t, writer, id, { sections: [before.sections[1]] })
      ).toBe("saved");
      const after = await stored(t, id);
      expect(after.sections).toHaveLength(1);
      // The row kept is the one the write sent, not its neighbour: the first
      // row held nothing and was dropped.
      expect(after.sections[0].id).toBe(before.sections[1].id);
    });

    it("refuses dropping a row holding a locked block, even to a role holding every permission", async () => {
      const t = await boot();
      const everything = await holding(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, page(text("a", { name: "Kept", locked: true })));
      const before = await stored(t, id);
      expect(
        await save(t, everything, id, { sections: [before.sections[1]] })
      ).toContain(LAYERS_LOCK_CHANGED);
      expect(await stored(t, id)).toEqual(before);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a drop's refusal judged by the sibling as stored (%s)",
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
              checkbox({ name: "public" }),
              {
                name: "sections",
                type: "repeater",
                fields: [{ name: "body", type: BLOCKS_TYPE } as never],
                // Readable only while the entry's own checkbox says so: a
                // rule on a top-level sibling.
                access: {
                  read: ({ data }: { data?: Record<string, unknown> }) =>
                    data?.public === true,
                },
              } as never,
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

    /** A page holding one block locked in Layers, named `name`. */
    const sealedPage = (name: string) => ({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "s",
          type: "core/text",
          version: 1,
          props: { text: "s" },
          name,
          locked: true,
        },
      ],
    });

    it("refuses a sibling-flipped drop, naming nothing of it", async () => {
      const t = await boot();
      const every = await holding(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        public: false,
        sections: [
          { body: sealedPage("Private plan") },
          { body: page(text("kept")) },
        ],
      });
      // The writer flips the checkbox and drops the row they were never
      // shown: the placement's rule reads a sibling, so the judgment cannot
      // run on the values they sent — the drop is refused, naming nothing of
      // what the row held, and the row stays.
      const said = await save(t, every, id, {
        public: true,
        sections: [{ body: page(text("kept")) }],
      });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Private plan");
      const after = await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      } as never);
      expect(JSON.stringify(after.sections)).toContain("Private plan");
    });

    it("refuses a hidden row's clear, naming nothing of it", async () => {
      const t = await boot();
      const every = await holding(
        t,
        ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[])
      );
      const id = await made(t, {
        public: false,
        sections: [{ body: sealedPage("Private plan") }],
      });
      // Emptying the list of a placement the writer cannot read removes what
      // they were never shown: refused, naming nothing of it.
      const said = await save(t, every, id, { public: true, sections: [] });
      expect(said).not.toBe("saved");
      expect(said).not.toContain("Private plan");
      const after = await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      } as never);
      expect(JSON.stringify(after.sections)).toContain("Private plan");
      expect(said).not.toContain("Private plan");
    });
  }
);

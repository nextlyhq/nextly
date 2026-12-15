/**
 * The Page Builder switches on a blocks field in a repeater's row: the row's
 * blocks are compared with the row as stored, found by its id, so a save that
 * leaves them as they were asks nothing of a role with only "Change words,
 * images and links", a words change in the row is saved for it, and adding a
 * block there is refused without "Build with approved sections and
 * components", with nothing stored.
 *
 * Run on every dialect the machine reaches.
 *
 * @module __tests__/role-rights-rows.integration.test
 */

// Set before the harness boots.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import { ROLE_RIGHTS, roleRightSlug } from "../fields/role-rights";
import { pageBuilder } from "../plugin";

import { grant, person } from "./transfer-harness";

const SLUG = "stories";

const text = (id: string, words = id): Record<string, unknown> => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: words },
});
const page = (...nodes: Record<string, unknown>[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes,
});

describe.each(getConfiguredTestDialects())(
  "the Page Builder switches on a blocks field in a repeater's row (%s)",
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

    /** A story made by trusted code, its row holding one block. */
    async function made(t: TestNextly): Promise<{ id: string; rowId: string }> {
      const created = (await t.nextly.create({
        collection: SLUG,
        data: { title: "A story", sections: [{ body: page(text("a")) }] },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      const id = String(created.item.id);
      const row = (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as { sections: { id: string }[] };
      return { id, rowId: String(row.sections[0]?.id) };
    }

    async function storedBody(t: TestNextly, id: string): Promise<string> {
      const row = (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as { sections: { body: unknown }[] };
      const body = row.sections[0]?.body;
      return typeof body === "string" ? body : JSON.stringify(body);
    }

    const save = (
      t: TestNextly,
      who: string,
      id: string,
      rowId: string,
      body: Record<string, unknown>
    ) =>
      t.nextly
        .update({
          collection: SLUG,
          id,
          data: { sections: [{ id: rowId, body }], _overwrite: true },
          user: { id: who },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );

    async function wordsOnly(t: TestNextly): Promise<string> {
      const id = await person(t, "writer");
      await grant(t, id, [
        `read-${SLUG}`,
        `update-${SLUG}`,
        roleRightSlug("content"),
      ]);
      return id;
    }

    it("saves the row's blocks unchanged, and a words change in them, for a role with only the words switch", async () => {
      const t = await boot();
      const writer = await wordsOnly(t);
      const { id, rowId } = await made(t);
      expect(await save(t, writer, id, rowId, page(text("a")))).toBe("saved");
      expect(
        await save(t, writer, id, rowId, page(text("a", "New words")))
      ).toBe("saved");
      expect(await storedBody(t, id)).toContain("New words");
    });

    it("refuses adding a block in the row without the structure switch, storing nothing", async () => {
      const t = await boot();
      const writer = await wordsOnly(t);
      const { id, rowId } = await made(t);
      const kept = await storedBody(t, id);
      expect(
        await save(t, writer, id, rowId, page(text("a"), text("b", "")))
      ).toContain(ROLE_RIGHTS.structure.label);
      expect(await storedBody(t, id)).toBe(kept);
    });
  }
);

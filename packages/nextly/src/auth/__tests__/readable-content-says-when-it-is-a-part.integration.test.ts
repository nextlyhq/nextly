/**
 * What a caller may read or do, where the site can't tell: `readableContent`
 * says its list is a part, and never that the caller may read nothing; and a
 * plugin route that asks `ctx.caller.can` with `orThrow` is told so, where one
 * that doesn't goes on hearing no.
 *
 * What would separate a correct answer from a plausible broken one: roles that
 * can't be read count as none in every reader that refuses, so the list would
 * be empty and called whole, which is what it says of a person who holds
 * nothing. That person is the control: for them an empty list is whole.
 */
import { afterEach, describe, expect, it } from "vitest";

import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { buildPluginRouteCaller } from "../../plugins/routes/route-caller";
import { readableContent } from "../readable-content";

const NOTES = "readablecontentnotes";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "the content a caller may read (%s)",
  dialect => {
    it("is said to be a part of it while their roles or permissions can't be read, and whole for someone who holds none", async () => {
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: NOTES,
            fields: [text({ name: "title" })],
          }),
        ],
      });
      const { adapter } = current;
      const holds = async (id: string) =>
        userWhoMay(current as TestNextly, id, "read", [NOTES]);
      const of = async (id: string) => {
        const { entities, complete } = await readableContent({ user: { id } });
        return { slugs: entities.map(({ slug }) => slug), complete };
      };
      const away = ["user_roles", "role_permissions"];
      await holds("content-reader");
      // Never asked about before a table is gone, so nothing kept answers.
      for (const table of away) await holds(`late-${table}`);

      expect(await of("content-reader")).toEqual({
        slugs: expect.arrayContaining([NOTES]),
        complete: true,
      });
      expect(await of("content-nobody")).toEqual({
        slugs: [],
        complete: true,
      });
      const mayRead = (userId: string, orThrow: boolean) =>
        buildPluginRouteCaller(
          {
            userId,
            authMethod: "session",
            permissions: [],
            roles: [],
          } as never,
          "@acme/plugin"
        ).can("read", NOTES, { orThrow });
      expect(await mayRead("content-reader", true)).toBe(true);
      expect(await mayRead("content-nobody", true)).toBe(false);

      for (const table of away) {
        const person = `late-${table}`;
        await adapter.executeQuery(
          `ALTER TABLE ${table} RENAME TO ${table}_away`
        );
        try {
          expect(await of(person), table).toEqual({
            slugs: [],
            complete: false,
          });
          await expect(mayRead(person, true), table).rejects.toThrow();
          // Roles that can't be read fail the question however it is asked.
          if (table === "role_permissions") {
            expect(await mayRead(person, false)).toBe(false);
          }
        } finally {
          await adapter.executeQuery(
            `ALTER TABLE ${table}_away RENAME TO ${table}`
          );
        }
      }
    });
  }
);

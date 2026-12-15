/**
 * What the entry editor's Design section costs the database, on every dialect
 * the run has a database for: its one read (`GET /templates/entry-designs`
 * for one entry) finds the collection's default template and its alternates
 * in one query, and reads the entry to ask
 * whether its template may be picked only where the collection has a default
 * to fall back to, the one case where the answer is shown.
 *
 * Counted from the third read, so every cache a first read fills is warm, as
 * it is on a site that has been running.
 *
 * @module __tests__/entry-designs-statements.integration.test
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
import { defineCollection, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import type { EntryDesignsResponse } from "../templates/entry-designs-contract";

import { statementsOf } from "./count-statements";
import { call, holding, person, post } from "./transfer-harness";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/**
 * Suite-local slug: the suite runs on the worker's shared database, so its
 * own collection's table is named for it alone.
 */
const HOST = "designreads_posts";

/** Someone who looks after templates and may edit posts. */
const DESIGNER = [
  "read-templates",
  "create-templates",
  "update-templates",
  ...PAGE_EDITOR_PERMISSIONS,
  "publish-templates",
  `read-${HOST}`,
  `update-${HOST}`,
];

/**
 * A statement finding templates by the collection they draw, the default's
 * field or an alternate's, its counts included. Matched by the columns its
 * filter names rather than by its table alone, so a template read by id
 * that work still settling from a create sends meanwhile is not counted.
 */
const BY_COLLECTION =
  /\bfrom [`"]dc_templates[`"] where .*[`"]dc_templates[`"]\.[`"](?:collection|alternate_of)[`"]/i;

/** A statement reading the host collection's own table: the entry. */
const POSTS_TABLE = new RegExp(`\\bfrom [\`"]dc_${HOST}[\`"]`, "i");

describe.each(getConfiguredTestDialects())(
  "the entry editor's Design read, by its statements (%s)",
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
        collections: [
          defineCollection({
            slug: HOST,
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
      await person(current, "owner");
      return current;
    }

    async function entry(t: TestNextly): Promise<string> {
      const made = await t.nextly.create({
        collection: HOST,
        data: { title: "Hello", slug: "hello" },
        overrideAccess: true,
      });
      return String((made as { item: { id: unknown } }).item.id);
    }

    async function template(cookie: string, title: string): Promise<void> {
      const made = await post(cookie, ["templates", "actions"], {
        action: {
          kind: "create-template",
          collection: HOST,
          start: "blank",
          title,
        },
      });
      expect(made.status).toBe(200);
    }

    /** The third read's answer and statements, the first two warming up. */
    async function counted(
      cookie: string,
      id: string
    ): Promise<{ answer: EntryDesignsResponse; statements: string[] }> {
      const read = async () => {
        const answered = await call(
          "GET",
          cookie,
          ["templates", "entry-designs"],
          { query: `?collection=${HOST}&entry=${id}` }
        );
        expect(answered.status).toBe(200);
        return answered.body as unknown as EntryDesignsResponse;
      };
      await read();
      await read();
      let answer: EntryDesignsResponse | undefined;
      const statements = await statementsOf(dialect, async () => {
        answer = await read();
      });
      if (answer === undefined) throw new Error("the read never answered");
      return { answer, statements };
    }

    it("finds the default and the alternates in one query, and reads no entry where there is no default", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const id = await entry(t);

      const { answer, statements } = await counted(cookie, id);

      expect(answer.meta.template).toBeNull();
      expect(answer.meta.mayPick).toBe(false);
      // One query and its count for the default and the alternates
      // together: a query each would be four.
      expect(statements.filter(sql => BY_COLLECTION.test(sql))).toHaveLength(2);
      // Without a default nobody picks, so the entry is not read to ask.
      expect(statements.filter(sql => POSTS_TABLE.test(sql))).toEqual([]);
    });

    it("with a default and an alternate, still finds both in one query and asks of the entry once", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const id = await entry(t);
      await template(cookie, "Post page");
      await template(cookie, "Featured post");

      const { answer, statements } = await counted(cookie, id);

      expect(answer.meta.template?.title).toBe("Post page");
      expect(answer.meta.alternates.map(each => each.title)).toEqual([
        "Featured post",
      ]);
      expect(answer.meta.mayPick).toBe(true);
      expect(statements.filter(sql => BY_COLLECTION.test(sql))).toHaveLength(2);
      // The default is there to fall back to, so the entry is read once to
      // ask whether the caller may pick its template.
      expect(statements.filter(sql => POSTS_TABLE.test(sql))).toHaveLength(1);
    });
  }
);

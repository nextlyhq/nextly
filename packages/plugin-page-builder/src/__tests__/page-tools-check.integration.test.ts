/**
 * A page checked for a coding tool before anything is saved, through the site's own command door, on
 * every configured database: a whole page and a change of one, each problem with its block, as the
 * person who would save it.
 *
 * What separates it from a plausible broken one: the engine's validation alone lets through a style
 * the site doesn't have and what a role may not do; the save's check alone lets through a block no
 * site has and says "Page Builder" of a problem forty blocks down; one that holds the page's old
 * problems against a change makes such a page impossible to change; and one that judges trusted code
 * finds nothing wrong with what the person may not do.
 *
 * @module __tests__/page-tools-check.integration.test
 */

// Set before the site boots: sessions are signed with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { COMPONENT_INSTANCE_TYPE } from "@nextlyhq/blocks-engine";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CheckPageOutput } from "../page-tools/change-shapes";
import { pageBuilder } from "../plugin";

import {
  done,
  EDITS_PAGES,
  heading,
  openSite,
  pageWith,
  refusal,
  run,
  someone,
  storedNodes,
  type Someone,
} from "./page-tools-harness";

describe.each(getConfiguredTestDialects())(
  "a page checked for a coding tool (%s)",
  dialect => {
    let t: TestNextly;
    let author: Someone;

    beforeAll(async () => {
      t = await openSite({ dialect, plugins: [pageBuilder()] });
      author = await someone(t, EDITS_PAGES);
    }, 120_000);

    afterAll(async () => {
      await t.destroy();
    });

    const check = (input: object, who = author) =>
      done<CheckPageOutput>(run(who, "page-builder.check-page", input));

    const told = ({ problems }: CheckPageOutput) =>
      problems
        .filter(({ severity }) => severity === "error")
        .map(({ block, code }) => [block, code]);

    it("tells every problem of a whole page with its block: an unknown one, a missing setting, a broken slot rule", async () => {
      const id = await pageWith(t, [heading("a", "One")]);
      const checked = await check({
        id,
        page: {
          nodes: [
            heading("a", "One"),
            { id: "made-up", type: "acme/nothing", props: {} },
            // A placed component has to say which.
            { id: "which", type: COMPONENT_INSTANCE_TYPE, props: {} },
            // A column stands in columns alone.
            { id: "alone", type: "core/column", props: {} },
          ],
        },
      });
      expect(checked.valid).toBe(false);
      expect(checked.blocks).toBe(4);
      const found = told(checked);
      expect(found).toContainEqual(["made-up", "unknown-node-type"]);
      expect(found).toContainEqual(["which", "invalid-component-instance"]);
      expect(found).toContainEqual(["alone", "restricted-at-root"]);
      // Said once each, though two readers find some of them.
      expect(new Set(found.map(String)).size).toBe(found.length);
      expect(await storedNodes(t, id, "draft")).toMatchObject([{ id: "a" }]);
    });

    it("finds a style and a token the site doesn't have, and names the block that uses them", async () => {
      const id = await pageWith(t, [heading("a", "One"), heading("b", "Two")]);
      const checked = await check({
        id,
        changes: [
          { kind: "update", id: "b", set: { classes: ["c-nowhere"] } },
          {
            kind: "update",
            id: "a",
            set: {
              styles: {
                base: { base: { color: { $token: "color.nowhere" } } },
              },
            },
          },
        ],
      });
      expect(told(checked)).toContainEqual(["b", "unknown-class"]);
      expect(told(checked)).toContainEqual(["a", "unknown-token"]);
    });

    it("warns of a setting the block doesn't have, and that alone is no error", async () => {
      const id = await pageWith(t, [heading("a", "One")]);
      const checked = await check({
        id,
        changes: [{ kind: "update", id: "a", props: { colour: "red" } }],
      });
      expect(checked).toMatchObject({
        valid: true,
        problems: [
          {
            block: "a",
            path: "blocks[a].props.colour",
            code: "UNKNOWN_SETTING",
            severity: "warning",
          },
        ],
      });
    });

    it("doesn't hold what the page has already against a change of another block", async () => {
      const id = await pageWith(t, [
        heading("a", "One"),
        { id: "old", type: "acme/uninstalled", version: 1, props: { x: 1 } },
      ]);
      const changes = [{ kind: "update", id: "a", props: { text: "Two" } }];
      expect(await check({ id, changes })).toMatchObject({
        valid: true,
        problems: [],
      });
      // The control: the same block new to a page is an error.
      const other = await pageWith(t, [heading("a", "One")]);
      expect(
        told(
          await check({
            id: other,
            changes: [
              {
                kind: "insert",
                block: { id: "new", type: "acme/uninstalled" },
              },
            ],
          })
        )
      ).toEqual([["new", "unknown-node-type"]]);
    });

    it("lets a page with custom CSS be changed beside it, and refuses any CSS given", async () => {
      const css = "selector { color: red }";
      const id = await pageWith(t, [
        heading("a", "One", { customCss: css }),
        heading("b", "Two"),
      ]);
      const changes = [{ kind: "update", id: "b", props: { text: "New" } }];
      expect(await check({ id, changes })).toMatchObject({
        valid: true,
        problems: [],
      });
      const given = await check({
        id,
        page: {
          nodes: [
            heading("a", "One", { customCss: "selector { color: blue }" }),
            heading("b", "Two"),
          ],
        },
      });
      expect(told(given)).toEqual([["a", "CUSTOM_CSS_IS_A_PERSONS"]]);
    });

    it("says what this person may not change, and refuses somebody who may only read", async () => {
      const id = await pageWith(t, [heading("a", "One")]);
      // Edits pages, with none of the switches of what in them.
      const words = await someone(t, ["read-pages", "update-pages"]);
      const changes = [
        {
          kind: "insert",
          block: { type: "core/heading", props: { text: "x" } },
        },
      ];
      const mine = await check({ id, changes }, words);
      expect(mine.valid).toBe(false);
      expect(mine.problems[0]).toMatchObject({ severity: "error" });
      expect((await check({ id, changes })).valid).toBe(true);

      const reader = await someone(t, ["read-pages"]);
      expect(
        await refusal(run(reader, "page-builder.check-page", { id, changes }))
      ).toMatchObject({ status: 403, code: "ACTING_PERSON_NOT_PERMITTED" });
    });

    it("checks a whole page by itself without an ID, and needs one for changes", async () => {
      const page = {
        nodes: [{ type: "core/heading", props: { text: "Our menu" } }],
      };
      expect(await check({ page })).toMatchObject({
        valid: true,
        problems: [],
        blocks: 1,
      });
      for (const input of [
        { changes: [{ kind: "remove", id: "a" }] },
        { page, changes: [{ kind: "remove", id: "a" }] },
        {},
      ]) {
        expect(
          (await refusal(run(author, "page-builder.check-page", input))).status
        ).toBe(400);
      }
    });
  }
);

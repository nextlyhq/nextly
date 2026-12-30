/**
 * A page's draft changed for a coding tool, through the site's own command door, on every configured
 * database: a whole page and single changes, a page that is live, one under review, one with
 * another language's change waiting, and each way a change is refused with nothing saved.
 *
 * What separates it from a plausible broken one: a save of its own road changes what visitors read,
 * takes no notice of the editor somebody has open, or writes over what was saved in between; one
 * that saves every language's words writes over a change that waits in another; and one that saves
 * what is right of a change with something wrong in it leaves half of it.
 *
 * @module __tests__/page-tools-update.integration.test
 */

// Set before the site boots: sessions are signed with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { BlockNode } from "@nextlyhq/blocks-engine";
import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { reviewWorkflow } from "nextly/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PAGES_SLUG } from "../collections/pages";
import { PATTERNS_SLUG } from "../collections/patterns";
import type { UpdatePageOutput } from "../page-tools/change-shapes";
import { pageBuilder } from "../plugin";

import {
  asked,
  done,
  EDITS_PAGES,
  heading,
  openSite,
  pageWith,
  readPage,
  refusal,
  run,
  someone,
  storedNodes,
  type Someone,
} from "./page-tools-harness";
import { created, grant, person, sessionOf, unique } from "./transfer-harness";

const UPDATE = "page-builder.update-page";

const words = (nodes: readonly BlockNode[]) =>
  nodes.map(({ id, props }) => [id, props.text]);

/** The site's own plugin, which changes how the pages are kept as a site's code may. */
const pagesKept = (more: Record<string, unknown>, translated = false) =>
  definePlugin({
    name: "@test/pages-kept",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { "@nextlyhq/plugin-page-builder": ">=0.0.0-0" },
    contributes: {
      transforms: [
        {
          target: PAGES_SLUG,
          kind: "collection",
          transform: pages => ({
            ...pages,
            ...more,
            ...(translated
              ? {
                  localized: true,
                  fields: (pages.fields as { name?: string }[]).map(field =>
                    field.name === "content"
                      ? { ...field, localized: true }
                      : field
                  ),
                }
              : {}),
          }),
        },
      ],
    },
  });

describe.each(getConfiguredTestDialects())(
  "a page's draft changed for a coding tool (%s)",
  dialect => {
    describe("on a site as it comes", () => {
      let t: TestNextly;
      let author: Someone;

      beforeAll(async () => {
        t = await openSite({
          dialect,
          plugins: [pageBuilder({ pagePreviewPath: "/seen-early/{slug}" })],
        });
        author = await someone(t, EDITS_PAGES);
      }, 120_000);

      afterAll(async () => {
        await t.destroy();
      });

      const update = (input: object, who = author) =>
        done<UpdatePageOutput>(run(who, UPDATE, input));

      it("changes single blocks beside the live page, and answers what the next change needs", async () => {
        const id = await pageWith(t, [
          heading("a", "One"),
          heading("b", "Two"),
        ]);
        const { _rev: rev } = await readPage(author, id);
        const changes = [
          { kind: "update", id: "b", props: { text: "Changed" } },
          {
            kind: "insert",
            block: { type: "core/heading", props: { text: "New" } },
            at: { index: 0 },
          },
        ];
        // A dry run first: nothing is saved by it.
        const planned = await run(author, UPDATE, { id, rev, changes }, true);
        expect(planned.status, JSON.stringify(planned.body)).toBe(200);
        expect(await storedNodes(t, id, "draft")).toHaveLength(2);

        const saved = await update({ id, rev, changes });
        expect(saved).toMatchObject({
          id,
          saved: "draft",
          added: [{ type: "core/heading" }],
          warnings: [],
          adminPath: `/admin/collections/pages/${id}`,
        });
        expect(words(await storedNodes(t, id, "live"))).toEqual([
          ["a", "One"],
          ["b", "Two"],
        ]);
        const draft = await storedNodes(t, id, "draft");
        expect(words(draft)).toEqual([
          [saved.added[0]?.id, "New"],
          ["a", "One"],
          ["b", "Changed"],
        ]);

        // The next change goes on from there.
        const next = await update({
          id,
          rev: saved._rev,
          changes: [{ kind: "remove", id: "a" }],
        });
        expect(next.saved).toBe("draft");
        expect(await storedNodes(t, id, "draft")).toHaveLength(2);
      });

      it("takes a whole page, and saves nothing where it says what the page says", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        const read = await readPage(author, id);
        const same = await update({
          id,
          rev: read._rev,
          page: { nodes: read.nodes },
        });
        expect(same.saved).toBe("nothing");
        const saved = await update({
          id,
          rev: read._rev,
          page: { nodes: [heading("b", "Another")] },
          removeBlocks: ["a"],
        });
        expect(saved).toMatchObject({
          saved: "draft",
          added: [{ id: "b", type: "core/heading" }],
        });
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["b", "Another"],
        ]);
        expect(words(await storedNodes(t, id, "live"))).toEqual([["a", "One"]]);
      });

      it("copies a published pattern in, and refuses one that is a draft", async () => {
        const pattern = (status: string) =>
          created(t, PATTERNS_SLUG, {
            title: "Hero",
            slug: unique("hero"),
            granularity: "section",
            status,
            content: {
              formatVersion: 1,
              kind: "pattern",
              nodes: [heading("p", "From the pattern")],
            },
          });
        const id = await pageWith(t, [heading("a", "One")]);
        const { _rev: rev } = await readPage(author, id);
        const insert = (of: string) => ({
          id,
          rev,
          changes: [{ kind: "insertPattern", pattern: of }],
        });
        expect(
          await refusal(run(author, UPDATE, insert(await pattern("draft"))))
        ).toMatchObject({
          data: { errors: [{ path: "changes[0]", code: "UNKNOWN_PATTERN" }] },
        });
        await update(insert(await pattern("published")));
        const draft = await storedNodes(t, id, "draft");
        expect(draft.map(({ props }) => props.text)).toEqual([
          "One",
          "From the pattern",
        ]);
        expect(draft[1]?.id).not.toBe("p");
      });

      it("saves nothing of a change with something wrong in it, and names each by its block", async () => {
        const id = await pageWith(t, [
          heading("a", "One"),
          heading("b", "Two"),
        ]);
        const { _rev: rev } = await readPage(author, id);
        const refused = await refusal(
          run(author, UPDATE, {
            id,
            rev,
            changes: [
              { kind: "update", id: "a", props: { text: "Right" } },
              { kind: "update", id: "b", set: { classes: ["c-nowhere"] } },
              { kind: "insert", block: { id: "n", type: "acme/nothing" } },
              { kind: "remove", id: "gone" },
            ],
          })
        );
        expect(refused).toMatchObject({
          status: 400,
          code: "VALIDATION_ERROR",
        });
        const errors = refused.data?.errors ?? [];
        for (const [block, code] of [
          ["b", "unknown-class"],
          ["n", "unknown-node-type"],
          ["gone", "UNKNOWN_BLOCK"],
        ]) {
          const found = errors.find(each => each.code === code);
          expect(found?.message, code).toContain(`Block "${block}"`);
        }
        expect((await readPage(author, id))._rev).toBe(rev);
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "One"],
          ["b", "Two"],
        ]);
      });

      it("names the block where only the save finds what is wrong", async () => {
        const id = await pageWith(t, [
          heading("a", "One"),
          heading("b", "Two"),
        ]);
        const { _rev: rev } = await readPage(author, id);
        const { data } = await refusal(
          run(author, UPDATE, {
            id,
            rev,
            changes: [
              { kind: "update", id: "b", set: { classes: ["c-nowhere"] } },
            ],
          })
        );
        expect(data?.errors).toEqual([
          {
            path: "blocks[b]",
            code: "unknown-class",
            message: expect.stringMatching(/^Block "b": .*c-nowhere/),
          },
        ]);
      });

      it("is refused for an old revision, and never overwrites what was saved since", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        const { _rev: rev } = await readPage(author, id);
        const say = (text: string) => ({
          id,
          rev,
          changes: [{ kind: "update", id: "a", props: { text } }],
        });
        await update(say("First"));
        const late = await refusal(run(author, UPDATE, say("Late")));
        expect(late.code).toBe("STALE_VERSION");
        expect(late.message).toContain("This change was made from revision");
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "First"],
        ]);
        // Nor does a page that has none of the blocks named hide that it is out of date.
        const gone = await refusal(
          run(author, UPDATE, {
            id,
            rev,
            changes: [{ kind: "remove", id: "nowhere" }],
          })
        );
        expect(gone.code).toBe("STALE_VERSION");
      });

      it("is refused while somebody has the page open, naming them only to who may change it", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        const ada = await person(t, "Ada");
        await grant(t, ada, EDITS_PAGES);
        const taken = await asked(
          "POST",
          ["document-lock"],
          { cookie: await sessionOf(t, ada) },
          { scopeKind: "collection", slug: PAGES_SLUG, entryId: id }
        );
        expect(taken.status, JSON.stringify(taken.body)).toBeLessThan(300);

        const { _rev: rev } = await readPage(author, id);
        const change = {
          id,
          rev,
          changes: [{ kind: "remove", id: "a" }],
        };
        const held = await refusal(run(author, UPDATE, change));
        expect(held).toMatchObject({
          code: "CONFLICT",
          data: { draftRefusal: "open-in-admin" },
        });
        expect(held.message).toContain("Ada has it open");
        expect(await storedNodes(t, id, "draft")).toHaveLength(1);

        const reader = await someone(t, ["read-pages"]);
        const kept = await run(reader, UPDATE, change);
        expect(kept.status).toBe(403);
        expect(JSON.stringify(kept.body)).not.toContain("Ada");
      });

      it("makes no link that shows a draft without a sign-in, and gives none away", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        const links = async () =>
          (await t.adapter.executeQuery("SELECT id FROM nextly_preview_links"))
            .length;
        const link = crypto.randomUUID().replaceAll("-", "");
        const now = new Date();
        await t.adapter.insert("nextly_preview_links", {
          id: link,
          documentKind: "entry",
          documentSlug: PAGES_SLUG,
          entryId: id,
          createdBy: author.id,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000),
          generation: 0,
        });
        const before = await links();
        const { _rev: rev } = await readPage(author, id);
        const answer = JSON.stringify(
          await run(author, UPDATE, {
            id,
            rev,
            changes: [{ kind: "update", id: "a", props: { text: "Two" } }],
          })
        );
        expect(answer).toContain('"saved":"draft"');
        expect(answer).not.toContain(link);
        expect(answer).not.toMatch(/seen-early|\/preview|previewUrl/i);
        expect(await links()).toBe(before);
      });

      it("keeps custom CSS through a change of its block", async () => {
        const customCss = "selector { color: red }";
        const id = await pageWith(t, [heading("a", "One", { customCss })]);
        const read = await readPage(author, id);
        await update({
          id,
          rev: read._rev,
          page: {
            nodes: read.nodes.map(node => ({
              ...node,
              props: { text: "Two", level: "h2" },
            })),
          },
        });
        expect(await storedNodes(t, id, "draft")).toMatchObject([
          { id: "a", props: { text: "Two" }, customCss },
        ]);
      });
    });

    it("saves a page under review as an editor's save does, and takes an approval back", async () => {
      const t = await openSite({
        dialect,
        plugins: [pageBuilder(), pagesKept({ workflow: reviewWorkflow() })],
      });
      try {
        const author = await someone(t, EDITS_PAGES);
        const id = await pageWith(t, [heading("a", "One")], {
          status: "draft",
        });
        const document = { collection: PAGES_SLUG, id };
        const stage = async () =>
          JSON.stringify(
            (await t.nextly.workflows.reviewState({ document })).parts.map(
              part => part.stage
            )
          );
        const step = async (name: string) => {
          const { parts } = await t.nextly.workflows.reviewState({ document });
          await t.nextly.workflows.takeStep({
            document,
            step: name,
            parts: "all",
            seen: parts.map(({ part, revision, version }) => ({
              part,
              revision,
              version: version ?? "",
            })),
          });
        };
        const say = async (text: string) =>
          done<UpdatePageOutput>(
            run(author, UPDATE, {
              id,
              rev: (await readPage(author, id))._rev,
              changes: [{ kind: "update", id: "a", props: { text } }],
            })
          );

        await step("submit");
        const inReview = await stage();
        expect((await say("While in review")).saved).toBe("draft");
        expect(await stage()).toBe(inReview);

        await step("approve");
        expect(await stage()).not.toBe(inReview);
        expect((await say("After the approval")).saved).toBe("draft");
        // What was approved is no longer what the page says.
        expect(await stage()).toBe(inReview);
        // The page's own words, whatever else the save filled in.
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "After the approval"],
        ]);
      } finally {
        await t.destroy();
      }
    }, 120_000);

    it("changes one language, and leaves another's waiting change as it is", async () => {
      const t = await openSite({
        dialect,
        localization: {
          locales: [
            { code: "en", label: "English" },
            { code: "de", label: "Deutsch" },
          ],
          defaultLocale: "en",
        },
        plugins: [pageBuilder(), pagesKept({}, true)],
      });
      try {
        const author = await someone(t, EDITS_PAGES);
        const id = await pageWith(t, [heading("a", "Soup")]);
        const inGerman = (text: string, more: object = {}) =>
          t.nextly.update({
            collection: PAGES_SLUG,
            id,
            locale: "de",
            overrideAccess: true,
            data: {
              content: {
                formatVersion: 1,
                kind: "page",
                nodes: [heading("a", text)],
              },
              ...more,
              _overwrite: true,
            },
          });
        await inGerman("Suppe", { status: "published" });
        await inGerman("Suppe, die wartet");

        const read = await readPage(author, id, { locale: "en" });
        expect(words(read.nodes as unknown as BlockNode[])).toEqual([
          ["a", "Soup"],
        ]);
        const saved = await done<UpdatePageOutput>(
          run(author, UPDATE, {
            id,
            rev: read._rev,
            locale: "en",
            changes: [{ kind: "update", id: "a", props: { text: "Stew" } }],
          })
        );
        expect(saved).toMatchObject({ saved: "draft", locale: "en" });

        const said = async (locale: string, form: "live" | "draft") =>
          words(await storedNodes(t, id, form, { locale }));
        expect(await said("en", "draft")).toEqual([["a", "Stew"]]);
        expect(await said("en", "live")).toEqual([["a", "Soup"]]);
        expect(await said("de", "draft")).toEqual([["a", "Suppe, die wartet"]]);
        expect(await said("de", "live")).toEqual([["a", "Suppe"]]);

        // A language the site doesn't have is told as that, and not taken for its own.
        const none = await refusal(
          run(author, "page-builder.get-page", { id, locale: "fr" })
        );
        expect(none.data?.errors).toMatchObject([
          { path: "locale", code: "UNKNOWN_LANGUAGE" },
        ]);
      } finally {
        await t.destroy();
      }
    }, 120_000);
  }
);

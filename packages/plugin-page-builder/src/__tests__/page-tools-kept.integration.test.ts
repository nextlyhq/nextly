/**
 * What a coding tool's change of a page leaves as it was, and what it is refused, where no other
 * suite of the page tools looks: every language and the shared part of a page beside the one changed,
 * a change that waits beside a live page, an approved one, a planned release, a hook that would
 * publish, a lock, custom CSS and a page's code, a field kept from the person, and trees no page may
 * be.
 *
 * What separates a correct tool from a plausible broken one: one that compares a block with the
 * stored one of the same type alone takes a lock and custom CSS away with a change of type; one that
 * takes a language for content every language shares writes one language over all of them; one that
 * makes its change from the live words loses the change that waits; one that makes it from the page as
 * it is shown saves what a read hook of the site's put there; and one that reads a kept field
 * as an empty page puts one block in the place of all there were.
 *
 * Runs on per-language storage, as every installation does: nothing in this package's integration
 * setup chooses the earlier layout.
 *
 * @module __tests__/page-tools-kept.integration.test
 */

// Set before the site boots: sessions are signed with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { BlockNode } from "@nextlyhq/blocks-engine";
import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  getConfiguredTestDialects,
  type CreateTestNextlyOptions,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { reviewWorkflow } from "nextly/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PAGES_SLUG } from "../collections/pages";
import type {
  CheckPageOutput,
  UpdatePageOutput,
} from "../page-tools/change-shapes";
import type { SiteContextOutput } from "../page-tools/reading-shapes";
import { pageBuilder } from "../plugin";

import {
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

const UPDATE = "page-builder.update-page";
const CHECK = "page-builder.check-page";
const CSS = "selector { color: red }";

type Row = Record<string, unknown> & { content?: { nodes?: BlockNode[] } };
type Fields = { name?: string }[];

const words = (nodes: readonly BlockNode[]) =>
  nodes.map(({ id, props }) => [id, props.text]);

const page = (nodes: readonly unknown[], settings?: object) => ({
  formatVersion: 1,
  kind: "page",
  nodes,
  ...(settings === undefined ? {} : { settings }),
});

/** The site's own plugin, which changes how the pages are kept as a site's code may. */
const pagesKept = (
  more: Record<string, unknown>,
  content: Record<string, unknown> = {}
) =>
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
            fields: (pages.fields as Fields).map(field =>
              field.name === "content" ? { ...field, ...content } : field
            ),
          }),
        },
      ],
    },
  });

const LANGUAGES = {
  locales: [
    { code: "en", label: "English" },
    { code: "de", label: "Deutsch" },
  ],
  defaultLocale: "en",
};

/** All of a page as stored, with no other language in the place of one that has nothing. */
const stored = async (
  t: TestNextly,
  id: string,
  form: "live" | "draft",
  locale?: string
): Promise<Row> =>
  (await t.nextly.findByID({
    collection: PAGES_SLUG,
    id,
    overrideAccess: true,
    status: "all",
    draft: form === "draft",
    depth: 0,
    fallbackLocale: false,
    ...(locale === undefined ? {} : { locale }),
  })) as unknown as Row;

/** A save by trusted code: of a live page, it waits as its draft. */
const saved = (
  t: TestNextly,
  id: string,
  data: Record<string, unknown>,
  locale?: string
) =>
  t.nextly.update({
    collection: PAGES_SLUG,
    id,
    overrideAccess: true,
    ...(locale === undefined ? {} : { locale }),
    data: { ...data, _overwrite: true },
  });

const say = (id: string, text: string) => [
  { kind: "update", id, props: { text } },
];

describe.each(getConfiguredTestDialects())(
  "what a coding tool's change of a page keeps (%s)",
  dialect => {
    const site = (options: Omit<CreateTestNextlyOptions, "dialect">) =>
      openSite({ dialect, ...options });

    /** Makes `changes` from the page as `who` reads it now. */
    const update = async (
      who: Someone,
      id: string,
      input: Record<string, unknown>
    ) => {
      const { locale } = input as { locale?: string };
      const { _rev: rev } = await readPage(
        who,
        id,
        locale === undefined ? {} : { locale }
      );
      return run(who, UPDATE, { id, rev, ...input });
    };

    describe("on a site as it comes", () => {
      let t: TestNextly;
      let author: Someone;

      beforeAll(async () => {
        t = await site({ plugins: [pageBuilder()] });
        author = await someone(t, EDITS_PAGES);
      }, 120_000);

      afterAll(async () => {
        await t.destroy();
      });

      const check = (input: object) =>
        done<CheckPageOutput>(run(author, CHECK, input));

      it("builds on a change that waits, somebody else's, and leaves the live page and its status", async () => {
        const id = await pageWith(t, [
          heading("a", "One"),
          heading("b", "Two"),
        ]);
        await saved(t, id, {
          content: page([heading("a", "Somebody's"), heading("b", "Two")]),
          title: "A title that waits",
        });
        await done(update(author, id, { changes: say("b", "Mine") }));
        expect(await stored(t, id, "draft")).toMatchObject({
          title: "A title that waits",
        });
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "Somebody's"],
          ["b", "Mine"],
        ]);
        expect(await stored(t, id, "live")).toMatchObject({
          title: "Menu",
          status: "published",
        });
        expect(words(await storedNodes(t, id, "live"))).toEqual([
          ["a", "One"],
          ["b", "Two"],
        ]);
      });

      it("takes no lock and no custom CSS away with another type for the block", async () => {
        for (const kept of [{ locked: true }, { customCss: CSS }]) {
          const id = await pageWith(t, [
            heading("a", "Kept", kept),
            heading("b", "Two"),
          ]);
          const nodes = [
            { id: "a", type: "core/text", props: { text: "Taken over" } },
            heading("b", "Two"),
          ];
          const checked = await check({ id, page: { nodes } });
          expect(checked.valid, JSON.stringify(kept)).toBe(false);
          expect(checked.problems[0]).toMatchObject({
            block: "a",
            code: "TYPE_OF_A_KEPT_BLOCK",
          });
          await refusal(update(author, id, { page: { nodes } }));
          expect(await storedNodes(t, id, "draft")).toMatchObject([
            { id: "a", type: "core/heading", ...kept },
            { id: "b" },
          ]);
        }
      });

      it("removes no locked block, by its ID or left out of a whole page", async () => {
        const id = await pageWith(t, [
          heading("a", "Kept", { locked: true }),
          heading("b", "Two"),
        ]);
        for (const input of [
          { changes: [{ kind: "remove", id: "a" }] },
          { page: { nodes: [heading("b", "Two")] }, removeBlocks: ["a"] },
        ]) {
          const refused = await refusal(update(author, id, input));
          expect(refused.status, JSON.stringify(input)).toBe(400);
        }
        expect(await storedNodes(t, id, "draft")).toHaveLength(2);
      });

      it("shows no custom CSS of a block inside others, and no code of the page, and keeps both", async () => {
        const code = {
          head: "<script>window.hiddenCode = 1</script>",
          body: "",
        };
        const box = (inside: BlockNode[]) => ({
          id: "box",
          type: "core/box",
          version: 1,
          props: {},
          slots: { children: inside },
        });
        const id = await pageWith(t, [], {
          content: page([box([heading("in", "Inside", { customCss: CSS })])], {
            code,
          }),
        });
        const read = await readPage(author, id);
        expect(read).toMatchObject({ customCss: ["in"], pageCode: true });
        expect(JSON.stringify(read)).not.toMatch(/color: red|hiddenCode/);

        // An answer about a refused change quotes neither of them.
        const refused = await run(author, CHECK, {
          id,
          page: {
            nodes: [box([heading("in", "Inside", { customCss: "x {}" })])],
            settings: { code: { head: "" } },
          },
        });
        expect(JSON.stringify(refused.body)).toContain(
          "PAGE_CODE_IS_A_PERSONS"
        );
        expect(JSON.stringify(refused.body)).not.toMatch(
          /color: red|hiddenCode/
        );

        await done(update(author, id, { page: { nodes: read.nodes } }));
        await done(update(author, id, { changes: say("in", "Changed") }));
        const { content } = await stored(t, id, "draft");
        expect(content).toMatchObject({
          settings: { code: { head: code.head } },
          nodes: [
            {
              slots: {
                children: [{ props: { text: "Changed" }, customCss: CSS }],
              },
            },
          ],
        });
      });

      it("names every part of a block that is too large to show, so none is lost unsaid", async () => {
        const id = await pageWith(t, [
          {
            ...heading("a", "Large"),
            name: "Lead",
            cssId: "lead",
            props: {
              text: "Large",
              notes: Array.from({ length: 900 }, (_, at) =>
                `${at} `.repeat(20)
              ),
            },
          },
        ]);
        const { nodes, cut } = await readPage(author, id);
        for (const part of ["name", "cssId"]) {
          const isShown = Object.hasOwn(nodes[0] ?? {}, part);
          const isNamed = cut.some(({ at }) => at === part);
          expect(isShown || isNamed, part).toBe(true);
        }
      });

      it("refuses a cut text that comes back in another place of its list", async () => {
        const long = (of: string) => `${of} `.repeat(6_000);
        const id = await pageWith(t, [
          {
            ...heading("a", "Large"),
            props: { text: "Large", notes: [long("first"), long("second")] },
          },
        ]);
        const { nodes } = await readPage(author, id);
        const [, second] = (nodes[0]?.props as { notes: string[] }).notes;
        expect(second?.length).toBeLessThan(2_000);
        const checked = await check({
          id,
          changes: [{ kind: "update", id: "a", props: { notes: [second] } }],
        });
        expect(checked.problems).toContainEqual(
          expect.objectContaining({ block: "a", code: "CUT_TEXT" })
        );
      });

      it("tells of a value its block doesn't take, by the block and the setting", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        for (const props of [{ level: "h99" }, { text: 5 }]) {
          const { valid, problems } = await check({
            id,
            changes: [{ kind: "update", id: "a", props }],
          });
          const [name] = Object.keys(props);
          // As the editor lets it be saved.
          expect(valid, name).toBe(true);
          expect(problems, name).toContainEqual(
            expect.objectContaining({
              block: "a",
              path: `blocks[a].props.${name}`,
              code: "WRONG_SETTING",
              severity: "warning",
            })
          );
        }
      });

      it("refuses more blocks, and deeper ones, than a page may have, with nothing saved", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        const many = Array.from({ length: 5_001 }, () => ({
          type: "core/box",
        }));
        let deep: Record<string, unknown> = { type: "core/box" };
        for (let level = 0; level < 20; level += 1) {
          deep = { type: "core/box", slots: { children: [deep] } };
        }
        for (const [nodes, code] of [
          [many, "node-count-exceeded"],
          [[deep], "depth-exceeded"],
        ] as const) {
          const input = { page: { nodes }, removeBlocks: ["a"] };
          const checked = await check({ id, ...input });
          expect(checked.valid, code).toBe(false);
          expect(checked.problems.map(each => each.code)).toContain(code);
          const refused = await refusal(update(author, id, input));
          expect(refused.status, code).toBe(400);
        }
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "One"],
        ]);
      });

      it("refuses what is no block inside one, with its reason and not as a failure", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        for (const slots of [
          "words",
          { children: "words" },
          { children: [null, 7] },
        ]) {
          const input = {
            changes: [{ kind: "insert", block: { type: "core/box", slots } }],
          };
          const refused = await refusal(update(author, id, input));
          expect(refused, JSON.stringify(slots)).toMatchObject({
            status: 400,
            code: "VALIDATION_ERROR",
          });
        }
        expect(await storedNodes(t, id, "draft")).toHaveLength(1);
      });

      it("says when a planned release publishes the draft, and plans no other", async () => {
        const id = await pageWith(t, [heading("a", "One")]);
        const at = new Date(Date.now() + 86_400_000);
        at.setUTCMilliseconds(0);
        const { releases } = t.nextly;
        const release = await releases.create({
          title: "Not for the tool to know",
          userId: author.id,
          overrideAccess: true,
        });
        await releases.addMember({
          releaseId: release.id,
          scopeKind: "collection",
          scopeSlug: PAGES_SLUG,
          entryId: id,
          locale: null,
          action: "publish",
          userId: author.id,
          overrideAccess: true,
        });
        await releases.schedule({
          id: release.id,
          at,
          timezone: "UTC",
          userId: author.id,
          overrideAccess: true,
        });
        const { _rev: rev } = await readPage(author, id);
        const change = { id, rev, changes: say("a", "Later") };
        const planned = await run(author, UPDATE, change, true);
        expect(JSON.stringify(planned.body)).toContain(at.toISOString());
        const made = await run(author, UPDATE, change);
        expect(made.body.result).toMatchObject({
          saved: "draft",
          goesLiveAt: at.toISOString(),
        });
        expect(JSON.stringify([planned, made])).not.toContain(
          "Not for the tool"
        );
        expect(words(await storedNodes(t, id, "live"))).toEqual([["a", "One"]]);
      });
    });

    it("changes nothing where a hook of the site's would publish the save", async () => {
      const t = await site({
        plugins: [
          pageBuilder(),
          pagesKept({
            hooks: {
              beforeChange: [
                ({ data }: { data?: object }) => ({
                  ...data,
                  status: "published",
                }),
              ],
            },
          }),
        ],
      });
      try {
        const author = await someone(t, EDITS_PAGES);
        const id = await pageWith(t, [heading("a", "One")]);
        const refused = await refusal(
          update(author, id, { changes: say("a", "Live at once") })
        );
        expect(refused).toMatchObject({
          code: "CONFLICT",
          data: { draftRefusal: "would-go-live" },
        });
        for (const form of ["live", "draft"] as const) {
          expect(words(await storedNodes(t, id, form)), form).toEqual([
            ["a", "One"],
          ]);
        }
      } finally {
        await t.destroy();
      }
    }, 120_000);

    it("saves no word a read hook of the site's puts on a page, and reads one sent back as no change", async () => {
      const mark = (node: BlockNode): BlockNode =>
        typeof node.props.text === "string"
          ? { ...node, props: { ...node.props, text: `${node.props.text} *` } }
          : node;
      let isOn = true;
      const t = await site({
        plugins: [
          pageBuilder(),
          pagesKept({
            hooks: {
              afterRead: [
                ({ data }: { data?: Row }) =>
                  isOn && data?.content?.nodes !== undefined
                    ? {
                        ...data,
                        content: {
                          ...data.content,
                          nodes: data.content.nodes.map(mark),
                        },
                      }
                    : data,
              ],
            },
          }),
        ],
      });
      try {
        const author = await someone(t, EDITS_PAGES);
        const id = await pageWith(t, [
          heading("a", "One"),
          heading("b", "Two"),
        ]);
        const read = await readPage(author, id);
        // As the person reads it, on the site's pages as here.
        expect(words(read.nodes as unknown as BlockNode[])).toEqual([
          ["a", "One *"],
          ["b", "Two *"],
        ]);
        const same = await done<UpdatePageOutput>(
          run(author, UPDATE, {
            id,
            rev: read._rev,
            page: { nodes: read.nodes },
          })
        );
        expect(same.saved).toBe("nothing");
        await done(update(author, id, { changes: say("b", "Changed") }));
        const [first] = (await readPage(author, id)).nodes;
        await done(
          update(author, id, {
            page: { nodes: [first, heading("b", "Changed again")] },
          })
        );
        isOn = false;
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "One"],
          ["b", "Changed again"],
        ]);
      } finally {
        await t.destroy();
      }
    }, 120_000);

    it("takes the approval of a change that waits beside a live page back, and publishes nothing", async () => {
      const t = await site({
        plugins: [pageBuilder(), pagesKept({ workflow: reviewWorkflow() })],
      });
      try {
        const author = await someone(t, EDITS_PAGES);
        const id = await pageWith(t, [heading("a", "One")]);
        await saved(t, id, { content: page([heading("a", "Waits")]) });
        const document = { collection: PAGES_SLUG, id };
        const parts = async () =>
          (await t.nextly.workflows.reviewState({ document })).parts;
        const stage = async () =>
          JSON.stringify((await parts()).map(part => part.stage));
        const step = async (name: string) =>
          t.nextly.workflows.takeStep({
            document,
            step: name,
            parts: "all",
            seen: (await parts()).map(({ part, revision, version }) => ({
              part,
              revision,
              version: version ?? "",
            })),
          });
        await step("submit");
        const inReview = await stage();
        await step("approve");
        expect(await stage()).not.toBe(inReview);
        await done(update(author, id, { changes: say("a", "Changed since") }));
        expect(await stage()).toBe(inReview);
        expect(await stored(t, id, "live")).toMatchObject({
          status: "published",
        });
        expect(words(await storedNodes(t, id, "live"))).toEqual([["a", "One"]]);
      } finally {
        await t.destroy();
      }
    }, 120_000);

    it("reads a page whose blocks are kept from the person as that, and puts nothing in their place", async () => {
      const t = await site({
        plugins: [
          pageBuilder(),
          pagesKept({}, { access: { read: () => false } }),
        ],
      });
      try {
        const author = await someone(t, EDITS_PAGES);
        const id = await pageWith(t, [heading("a", "Kept from them")]);
        const read = await run(author, "page-builder.get-page", { id });
        expect(JSON.stringify(read.body)).not.toContain("Kept from them");
        const { _rev: rev } = (read.body.result ?? {}) as { _rev?: string };
        const refused = await run(author, UPDATE, {
          id,
          rev: rev ?? "1",
          changes: [
            {
              kind: "insert",
              block: { type: "core/heading", props: { text: "Alone" } },
            },
          ],
        });
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(refused.body)).not.toContain("Kept from them");
        expect(words(await storedNodes(t, id, "draft"))).toEqual([
          ["a", "Kept from them"],
        ]);
      } finally {
        await t.destroy();
      }
    }, 120_000);

    describe("on a site in two languages", () => {
      it("writes no language over blocks that every language shares", async () => {
        // The pages as the Page Builder declares them: their blocks are not translated.
        const t = await site({
          localization: LANGUAGES,
          plugins: [pageBuilder()],
        });
        try {
          const author = await someone(t, EDITS_PAGES);
          const id = await pageWith(t, [heading("a", "Soup")]);
          const read = await readPage(author, id);
          expect(read.perLanguage).not.toContain("content");
          const change = { id, locale: "de", changes: say("a", "Suppe") };
          for (const [operation, input] of [
            ["page-builder.get-page", { id, locale: "de" }],
            [CHECK, change],
            [UPDATE, { ...change, rev: read._rev }],
          ] as const) {
            const refused = await refusal(run(author, operation, input));
            expect(refused.data?.errors, operation).toMatchObject([
              { path: "locale", code: "SAME_IN_EVERY_LANGUAGE" },
            ]);
          }
          const { content } = await stored(t, id, "draft", "en");
          expect(words(content?.nodes ?? [])).toEqual([["a", "Soup"]]);
        } finally {
          await t.destroy();
        }
      }, 120_000);

      it("leaves the other language, the shared part and every status as they are", async () => {
        const t = await site({
          localization: LANGUAGES,
          plugins: [
            pageBuilder(),
            pagesKept({ localized: true }, { localized: true }),
          ],
        });
        try {
          const author = await someone(t, EDITS_PAGES);
          const id = await pageWith(t, [heading("a", "Soup")]);
          // German was never published; English and the shared part each have a change waiting.
          await saved(
            t,
            id,
            { content: page([heading("a", "Suppe")]), status: "draft" },
            "de"
          );
          await saved(
            t,
            id,
            {
              content: page([heading("a", "Soup that waits")]),
              noHeaderFooter: true,
            },
            "en"
          );
          const formsOf = async (locale: string) =>
            Promise.all(
              (["live", "draft"] as const).map(async form => {
                const row = await stored(t, id, form, locale);
                return [
                  form,
                  row.status,
                  row.noHeaderFooter,
                  words(row.content?.nodes ?? []),
                ];
              })
            );
          const english = await formsOf("en");
          const [germanLive] = await formsOf("de");
          expect(english[1]).toEqual([
            "draft",
            expect.any(String),
            true,
            [["a", "Soup that waits"]],
          ]);

          const german = await readPage(author, id, { locale: "de" });
          expect(german.perLanguage).toContain("content");
          expect(german.perLanguage).not.toContain("noHeaderFooter");
          const { languages } = await done<SiteContextOutput>(
            run(author, "page-builder.context", { part: "languages" })
          );
          expect(languages?.perLanguage).toEqual(german.perLanguage);
          const { _rev: old } = german;
          const made = await done<UpdatePageOutput>(
            update(author, id, { locale: "de", changes: say("a", "Eintopf") })
          );
          expect(made).toMatchObject({ saved: "draft", locale: "de" });
          expect(await formsOf("en")).toEqual(english);
          const [live, draft] = await formsOf("de");
          expect(draft?.slice(2)).toEqual([true, [["a", "Eintopf"]]]);
          expect(live?.[1]).toBe(germanLive?.[1]);

          // A revision of one language is none of the other's, and an old one is refused in each.
          for (const locale of ["en", "de"]) {
            const late = await refusal(
              run(author, UPDATE, {
                id,
                rev: old,
                locale,
                changes: say("a", "Late"),
              })
            );
            expect(late.code, locale).toBe("STALE_VERSION");
          }
          expect(await formsOf("en")).toEqual(english);
        } finally {
          await t.destroy();
        }
      }, 120_000);
    });
  }
);

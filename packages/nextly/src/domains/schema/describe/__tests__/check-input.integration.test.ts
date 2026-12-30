/**
 * `nextly.fields.check`: what a change is refused for, and the data it completes, which is then
 * saved and read back, so that what it promises is what the save does.
 *
 * - every wrong name, shape, choice and link is told at once, by its path, with what is needed;
 * - a field kept from the writer is answered as one that isn't there, whatever they give it;
 * - a field they may read and not change is told, by a rule on the entry, a group, a row and an
 *   item of a field group, one that asks about a field they can't see among them; one in a group,
 *   a row or an item that is given as they read it changes nothing, and isn't told;
 * - a name is a field's own letter for letter, at every level, or is told as unknown;
 * - a group given in part, and a row given by its ID, are completed; saved, nothing else of the
 *   entry has changed at any depth: neither a hidden value, nor one a rule withholds, a password,
 *   a link or a date, for rows that moved too;
 * - a row left out is a problem until its removal is asked for by its ID;
 * - a change in one language takes no words from another;
 * - it is made from the waiting draft, and writes nothing;
 * - many rows ask the database no more than one does;
 * - it says no where the save does: to somebody who may read and not save, to a required field that
 *   is empty where no draft waits for it, and to an item the save makes by the rules of a new one.
 *
 * What separates a correct check from a plausible broken one: a group completed only from what is
 * shown clears its hidden field; one completed with another language's words writes them; and a
 * refusal that names a withheld field tells of it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { recordStatements } from "../../../../__tests__/helpers/record-statements";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  apiKeyScopeFrom,
  type AuthenticatedScope,
} from "../../../../auth/authenticated-scope";
import { requireApiKeyAuth } from "../../../../auth/middleware";
import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  checkbox,
  chips,
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  number,
  password,
  relationship,
  repeater,
  richText,
  select,
  text,
} from "../../../../config";
import { Nextly } from "../../../../direct-api/nextly";
import type { CheckFieldsArgs } from "../../../../direct-api/namespaces/fields";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  giveRole,
  role,
} from "../../../workflows/__tests__/helpers/step-harness";
import { inReadLanguage } from "../../../../runtime/routing/visitor-fields";
import { checkInput } from "../check-input";
import { openedSource } from "../describe-source";
import { judgeInput } from "../judge-input";

// Changes kept by part, as every installation keeps them.
perLanguageStorageSuite();

const POSTS = "chk-posts";
/** Not translated, and without drafts: a save replaces what a container holds. */
const PLAIN = "chk-plain";
const TAGS = "chk-tags";
/** Read by the super-admin alone. */
const VAULT = "chk-vault";
/** Each person reads their own entries alone. */
const OWN = "chk-own";
const HOME = "chk-home";
const CARD = "chk-card";
const QUOTE = "chk-quote";
const TAGGED = "chk-tagged";
/** No draft state: its required fields are asked of every save. */
const STRICT = "chk-strict";
/** Whoever may update entries of it may update their own alone. */
const NOTES = "chk-notes";
const SEAL = "chk-seal";

type Asker = { user: { id?: unknown } | null };
const adas = ({ user }: Asker) => user?.id === "ada";

/** Fields kept from the editor in every way there is, beside two that are not. */
const kept = () => [
  text({ name: "shown" }),
  text({ name: "other" }),
  text({ name: "locked", access: { update: adas, create: adas } }),
  text({ name: "secret", access: { read: adas } }),
  text({
    name: "byEntry",
    access: { read: ({ data }) => data?.shown === "open" },
  }),
  text({ name: "staff", admin: { hidden: true } }),
];
/** What a field group holds; a list of words among it is a case of its own. */
const deep = () => [
  ...kept(),
  relationship({ name: "tag", relationTo: TAGS }),
  relationship({ name: "tags", relationTo: TAGS, hasMany: true }),
  richText({ name: "body" }),
  date({ name: "day" }),
  number({ name: "stars" }),
  select({
    name: "kinds",
    hasMany: true,
    options: [
      { label: "One", value: "one" },
      { label: "Two", value: "two" },
    ],
  }),
  checkbox({ name: "active" }),
  json({ name: "raw" }),
  group({ name: "nested", fields: kept() }),
  repeater({ name: "lines", fields: kept() }),
];
const containers = () => [
  group({ name: "seo", fields: deep() }),
  repeater({ name: "parts", fields: deep() }),
  // Without a field she may not change, so its rows can be removed.
  repeater({
    name: "free",
    fields: [
      ...kept().filter(({ name }) => name !== "locked"),
      group({
        name: "nested",
        fields: [
          text({ name: "shown" }),
          text({ name: "secret", access: { read: adas } }),
        ],
      }),
    ],
  }),
  fieldGroup({ name: "card", component: CARD }),
  fieldGroup({ name: "zone", components: [CARD, QUOTE], repeatable: true }),
];

const paragraph = (words: string) => ({
  root: {
    type: "root",
    version: 1,
    direction: "ltr",
    format: "",
    indent: 0,
    children: [
      {
        type: "paragraph",
        version: 1,
        direction: "ltr",
        format: "center",
        indent: 0,
        children: [
          {
            type: "text",
            version: 1,
            text: words,
            format: 0,
            detail: 0,
            mode: "normal",
            style: "color: red",
          },
        ],
      },
    ],
  },
});

type Item = Record<string, unknown>;

/** Everything of `value` that differs in `now`, by its path; IDs and times of saves left out. */
function changes(value: unknown, now: unknown, path = ""): string[] {
  if (
    /(^|\.)(_rev|updatedAt|updated_at|created_at|_isWorkingDraft|_sharedChangesPending)$/.test(
      path
    )
  )
    return [];
  if (typeof value !== "object" || value === null) {
    return Object.is(value, now) ? [] : [path];
  }
  const names = new Set([...Object.keys(value), ...Object.keys(now ?? {})]);
  return [...names].flatMap(name =>
    changes(
      (value as Item)[name],
      (now as Item | null | undefined)?.[name],
      path === "" ? name : `${path}.${name}`
    )
  );
}

describe.each(getConfiguredTestDialects())(
  "checking what is to be saved (%s)",
  dialect => {
    let t: TestNextly;
    let tag = "";
    let other = "";
    let hiddenEntry = "";

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: CARD, fields: deep() }),
          defineFieldGroup({
            slug: TAGGED,
            fields: [text({ name: "shown" }), chips({ name: "words" })],
          }),
          defineFieldGroup({
            slug: SEAL,
            fields: [
              text({ name: "line", required: true }),
              // One set as an item is made and never after, and one the other way round.
              text({ name: "once", access: { update: adas } }),
              text({ name: "later", access: { create: adas } }),
            ],
          }),
          defineFieldGroup({
            slug: QUOTE,
            fields: [text({ name: "line" }), text({ name: "speaker" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: POSTS,
            dbName: "chk_posts",
            status: true,
            localized: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title", localized: true, required: true }),
              text({ name: "short", maxLength: 5 }),
              select({
                name: "kind",
                options: [
                  { label: "News", value: "news" },
                  { label: "Guide", value: "guide" },
                ],
              }),
              relationship({ name: "either", relationTo: [TAGS, VAULT] }),
              relationship({ name: "mine", relationTo: OWN }),
              text({
                name: "ruled",
                access: {
                  update: ({ permissions }) =>
                    permissions.includes(`delete-${POSTS}`),
                },
              }),
              text({ name: "gate", access: { read: adas } }),
              text({
                name: "gated",
                access: { update: ({ data }) => data?.gate === "open" },
              }),
              repeater({
                name: "said",
                fields: [
                  text({ name: "word", localized: true }),
                  text({ name: "code", localized: false }),
                ],
              }),
              ...kept(),
              ...containers(),
              group({
                name: "ledger",
                fields: [
                  text({ name: "note" }),
                  // Shown by a permission, which a key can lack though its owner has it.
                  text({
                    name: "amount",
                    access: {
                      read: ({ permissions }) =>
                        permissions.includes(`delete-${POSTS}`),
                    },
                  }),
                  text({ name: "margin", admin: { hidden: true } }),
                ],
              }),
            ],
          }),
          defineCollection({
            slug: PLAIN,
            dbName: "chk_plain",
            fields: [
              text({ name: "title" }),
              ...containers(),
              fieldGroup({ name: "tagged", component: TAGGED }),
              repeater({
                name: "wordy",
                fields: [text({ name: "shown" }), chips({ name: "words" })],
              }),
              repeater({
                name: "doors",
                fields: [text({ name: "shown" }), password({ name: "pin" })],
              }),
            ],
          }),
          defineCollection({
            slug: STRICT,
            dbName: "chk_strict",
            fields: [
              text({ name: "title", required: true }),
              text({ name: "code", required: true, defaultValue: "none" }),
              text({ name: "kept", required: true, access: { read: adas } }),
              repeater({
                name: "points",
                fields: [
                  text({ name: "word", required: true }),
                  text({ name: "more" }),
                ],
              }),
              fieldGroup({ name: "seals", component: SEAL, repeatable: true }),
            ],
          }),
          defineCollection({
            slug: NOTES,
            dbName: "chk_notes",
            access: {
              update: ({ user }) => ({ author: { equals: user?.id ?? "" } }),
            },
            fields: [text({ name: "title" }), text({ name: "author" })],
          }),
          defineCollection({
            slug: TAGS,
            dbName: "chk_tags",
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: OWN,
            dbName: "chk_own",
            access: {
              read: ({ user }) => ({ author: { equals: user?.id ?? "" } }),
            },
            fields: [text({ name: "title" }), text({ name: "author" })],
          }),
          defineCollection({
            slug: VAULT,
            dbName: "chk_vault",
            fields: [text({ name: "title" })],
          }),
        ],
        singles: [
          defineSingle({
            slug: HOME,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "headline" }),
              text({ name: "motto", required: true }),
              ...containers(),
            ],
          }),
        ],
      });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      await giveRole(
        t,
        "ed",
        await role(t, "chk-editor", [
          ...[POSTS, PLAIN, STRICT].flatMap((slug): [string, string][] => [
            ["read", slug],
            ["create", slug],
            ["update", slug],
          ]),
          ["read", TAGS],
          ["read", NOTES],
          ["update", NOTES],
          ["read", OWN],
          ["read", HOME],
          ["update", HOME],
        ])
      );
      const madeIn = async (collection: string) =>
        String(
          (
            (await t.nextly.create({ collection, data: { title: "T" } }))
              .item as { id: unknown }
          ).id
        );
      tag = await madeIn(TAGS);
      other = await madeIn(TAGS);
      hiddenEntry = await madeIn(VAULT);
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const ed = () => new Nextly({ user: { id: "ed" } });

    async function checked(args: CheckFieldsArgs) {
      const answer = await ed().fields.check(args);
      if (answer.kind !== "checked") throw new Error(answer.kind);
      return answer;
    }
    /** Each problem's path and code. */
    const told = async (args: CheckFieldsArgs) =>
      (await checked(args)).problems.map(({ path, code }) => [path, code]);

    const values = (name: string): Item => ({
      shown: `shown ${name}`,
      other: `other ${name}`,
      locked: `locked ${name}`,
      secret: `secret ${name}`,
      byEntry: `byEntry ${name}`,
      staff: `staff ${name}`,
    });
    const deepValues = (name: string): Item => ({
      ...values(name),
      tag,
      tags: [tag, other],
      body: paragraph(`body ${name}`),
      day: "2026-12-31T00:00:00.000Z",
      stars: 4,
      kinds: ["one", "two"],
      active: true,
      raw: { any: [1, null, "x"] },
      nested: values(`${name} nested`),
      lines: [values(`${name} line 1`), values(`${name} line 2`)],
    });
    const everything = (): Item => ({
      seo: deepValues("seo"),
      parts: [deepValues("1"), deepValues("2"), deepValues("3")],
      free: ["1", "2", "3"].map(name => {
        const { locked: _locked, ...row } = values(name);
        return { ...row, nested: { shown: name, secret: `nested ${name}` } };
      }),
      card: deepValues("card"),
      zone: [
        { _componentType: CARD, ...deepValues("z1") },
        { _componentType: QUOTE, line: "l", speaker: "s" },
        { _componentType: CARD, ...deepValues("z3") },
      ],
    });
    const made = async (collection: string, data: Item): Promise<string> =>
      String(
        ((await t.nextly.create({ collection, data })).item as { id: unknown })
          .id
      );

    type Target = { collection: string; id: string } | { single: string };
    const read = async (
      nextly: Nextly | TestNextly["nextly"],
      target: Target,
      options: Item = {}
    ): Promise<Item> => {
      const asked = {
        draft: true,
        status: "all" as const,
        depth: 0,
        fallbackLocale: false as const,
        showHiddenFields: true,
        ...options,
      };
      const found =
        "single" in target
          ? await nextly.findSingle({ slug: target.single, ...asked })
          : await nextly.findByID({ ...target, ...asked });
      return JSON.parse(JSON.stringify(found)) as Item;
    };
    /** All there is, whoever may read it. */
    const stored = (target: Target, options: Item = {}) =>
      read(t.nextly, target, { overrideAccess: true, ...options });
    async function saved(target: Target, data: Item, locale?: string) {
      const { _rev } = await read(ed(), target, locale ? { locale } : {});
      const change = {
        data: { ...data, _rev: String(_rev) },
        ...(locale === undefined ? {} : { locale }),
      };
      await ("single" in target
        ? ed().updateSingle({ slug: target.single, ...change })
        : ed().update({ ...target, ...change }));
    }
    const rowsIn = (item: Item, name: string) => item[name] as Item[];

    describe("completing a change", () => {
      const TARGETS = {
        "a translated entry with drafts": async (): Promise<Target> => ({
          collection: POSTS,
          id: await made(POSTS, {
            title: "T",
            ...everything(),
            status: "published",
          }),
        }),
        "an entry without drafts": async (): Promise<Target> => ({
          collection: PLAIN,
          id: await made(PLAIN, { title: "T", ...everything() }),
        }),
        "a Single": async (): Promise<Target> => {
          await t.nextly.updateSingle({
            slug: HOME,
            data: {
              headline: "H",
              motto: "M",
              ...everything(),
              status: "published",
              _overwrite: true,
            },
          });
          return { single: HOME };
        },
      };

      it.each(Object.entries(TARGETS))(
        "changes nothing of %s but what was given",
        async (_name, make) => {
          const target = await make();
          const change = async (
            give: (seen: Item) => Item,
            changed: string[],
            removeRows: string[] = []
          ) => {
            const before = await stored(target);
            const seen = await read(ed(), target);
            // The control: she isn't shown what a rule withholds.
            expect(JSON.stringify(seen)).not.toMatch(/secret|byEntry/);
            const { data, problems } = await checked({
              ...target,
              data: give(seen),
              removeRows,
            });
            expect(problems).toEqual([]);
            // Nor does what is to be saved hold any of it, whatever it was completed with.
            expect(JSON.stringify(data)).not.toMatch(/secret|byEntry/);
            await saved(target, data);
            expect(changes(before, await stored(target)).sort()).toEqual(
              changed
            );
            return data;
          };
          const id = (item: Item, name: string, at: number) => ({
            id: rowsIn(item, name)[at].id,
          });
          await change(() => ({ seo: { shown: "new" } }), ["seo.shown"]);
          await change(
            () => ({ seo: { nested: { shown: "new" } } }),
            ["seo.nested.shown"]
          );
          await change(
            seen => ({
              seo: {
                lines: [
                  id(seen.seo as Item, "lines", 0),
                  { ...id(seen.seo as Item, "lines", 1), other: "new" },
                ],
              },
            }),
            ["seo.lines.1.other"]
          );
          await change(() => ({ card: { shown: "new" } }), ["card.shown"]);
          await change(
            seen => ({
              parts: [
                id(seen, "parts", 0),
                { ...id(seen, "parts", 1), shown: "new", stars: 5 },
                id(seen, "parts", 2),
              ],
            }),
            ["parts.1.shown", "parts.1.stars"]
          );
          await change(
            seen => ({
              zone: [
                id(seen, "zone", 0),
                { ...id(seen, "zone", 1), line: "new" },
                { ...id(seen, "zone", 2), nested: { other: "new" } },
              ],
            }),
            ["zone.1.line", "zone.2.nested.other"]
          );
          // Moved, with one new and one removed: each row keeps all that is its own.
          const before = await stored(target);
          const [first, second, third] = rowsIn(before, "free");
          const { data, problems } = await checked({
            ...target,
            data: {
              free: [{ id: third.id }, { shown: "added" }, { id: first.id }],
            },
            removeRows: [String(second.id)],
          });
          expect(problems).toEqual([]);
          await saved(target, data);
          const rows = rowsIn(await stored(target), "free");
          expect(rows).toHaveLength(3);
          expect(changes(third, rows[0])).toEqual([]);
          expect(rows[1]).toMatchObject({ shown: "added" });
          expect(changes(first, rows[2])).toEqual([]);

          // One with a field she may not change is kept by the save, so it is refused before.
          for (const [name, at] of [
            ["parts", 1],
            ["zone", 0],
          ] as const) {
            const all = rowsIn(await read(ed(), target), name);
            const gone = String(all[at].id);
            const { problems: refused, data: rest } = await checked({
              ...target,
              data: {
                [name]: all
                  .filter(row => row.id !== gone)
                  .map(({ id: rowsId }) => ({ id: rowsId })),
              },
              removeRows: [gone],
            });
            expect(refused).toMatchObject([
              { path: name, code: "ROW_NOT_YOURS_TO_REMOVE" },
            ]);
            await saved(target, rest);
            expect(
              rowsIn(await stored(target), name).map(row => row.id)
            ).toContain(gone);
          }
          // So is clearing a group that holds one, and one that holds none may be.
          for (const name of ["seo", "card"]) {
            const clear = { data: { [name]: null } };
            expect(
              (await checked({ ...target, ...clear })).problems
            ).toMatchObject([
              { path: name, code: "FIELD_NOT_YOURS_TO_CHANGE" },
            ]);
          }
          const [row] = rowsIn(await read(ed(), target), "free");
          expect(
            await told({
              ...target,
              data: {
                free: rowsIn(await read(ed(), target), "free").map(
                  ({ id: rowsId }) => ({
                    id: rowsId,
                    ...(rowsId === row.id ? { nested: null } : {}),
                  })
                ),
              },
            })
          ).toEqual([]);
          const [card, quote, last] = rowsIn(await read(ed(), target), "zone");
          const without = await checked({
            ...target,
            data: { zone: [{ id: card.id }, { id: last.id }] },
            removeRows: [String(quote.id)],
          });
          expect(without.problems).toEqual([]);
          await saved(target, without.data);
          expect(
            rowsIn(await stored(target), "zone").map(({ id: left }) => left)
          ).toEqual([card.id, last.id]);
        }
      );

      it("keeps a password that is in a row", async () => {
        const target = {
          collection: PLAIN,
          id: await made(PLAIN, {
            title: "T",
            doors: [{ shown: "front", pin: "Hunter22222!" }],
          }),
        };
        const pins = async () =>
          JSON.stringify(
            await t.adapter.select("dc_chk_plain", {
              where: { and: [{ column: "id", op: "=", value: target.id }] },
            })
          ).match(/\$2[aby]\$[^"\\]+/g);
        const before = await pins();
        expect(before).toHaveLength(1);
        const [door] = rowsIn(await read(ed(), target), "doors");
        const { data, problems } = await checked({
          ...target,
          data: { doors: [{ id: door.id, shown: "back" }] },
        });
        expect(problems).toEqual([]);
        await saved(target, data);
        expect(rowsIn(await read(ed(), target), "doors")[0].shown).toBe("back");
        expect(await pins()).toEqual(before);
        // It is no field one is told of, and none one can give.
        expect(
          await told({
            ...target,
            data: { doors: [{ id: door.id, pin: "Other22222!" }] },
          })
        ).toEqual([["doors[0].pin", "UNKNOWN_FIELD"]]);
      });

      it("refuses an item of a field group whose list of words it can't give back", async () => {
        const target = {
          collection: PLAIN,
          id: await made(PLAIN, {
            title: "T",
            tagged: { shown: "s", words: ["a", "b"] },
            wordy: [{ words: ["a", "b"] }],
          }),
        };
        const seen = await read(ed(), target);
        const { problems, data } = await checked({
          ...target,
          data: {
            tagged: { shown: "new" },
            wordy: [{ id: rowsIn(seen, "wordy")[0].id, shown: "new" }],
          },
        });
        expect(problems.map(({ path, code }) => [path, code])).toEqual([
          ["tagged", "FIELD_NOT_SET_HERE"],
        ]);
        // The control: a list in a row of a repeater is given back as it is.
        expect(data).toMatchObject({
          wordy: [{ shown: "new", words: ["a", "b"] }],
        });
      });

      it("takes no words of another language", async () => {
        const target = {
          collection: POSTS,
          id: await made(POSTS, {
            title: "T",
            said: [
              { word: "one", code: "1" },
              { word: "two", code: "2" },
            ],
            status: "published",
          }),
        };
        const english = await stored(target);
        const [one, two] = rowsIn(english, "said");
        const { data, problems } = await checked({
          ...target,
          locale: "de",
          data: { said: [{ id: one.id, word: "eins" }, { id: two.id }] },
        });
        expect(problems).toEqual([]);
        expect(JSON.stringify(data)).not.toMatch(/one|two/);
        await saved(target, data, "de");
        const german = await stored(target, { locale: "de" });
        expect(rowsIn(german, "said")).toMatchObject([
          { word: "eins", code: "1" },
          { word: null, code: "2" },
        ]);
        expect(rowsIn(await stored(target), "said")).toEqual(
          rowsIn(english, "said")
        );
      });

      it("is made from the waiting draft, and writes nothing", async () => {
        const target = {
          collection: POSTS,
          id: await made(POSTS, {
            title: "T",
            seo: { shown: "live", other: "live" },
            status: "published",
          }),
        };
        await saved(target, { seo: { shown: "live", other: "drafted" } });
        const before = await stored(target);
        const { data } = await checked({
          ...target,
          data: { seo: { shown: "new" } },
        });
        expect(data).toMatchObject({ seo: { shown: "new", other: "drafted" } });
        expect(await stored(target)).toEqual(before);
      });
    });

    describe("what is wrong", () => {
      let target: { collection: string; id: string };
      beforeAll(async () => {
        target = {
          collection: POSTS,
          id: await made(POSTS, { title: "T", ...everything() }),
        };
      });

      it("is told all at once, each by its path and with what is needed", async () => {
        const [first, ...rest] = rowsIn(await read(ed(), target), "parts");
        const { problems } = await checked({
          ...target,
          data: {
            title: "Fine",
            titel: "x",
            status: "published",
            _rev: "1",
            short: "too long for it",
            kind: "blog",
            seo: {
              stars: "four",
              body: 7,
              tags: tag,
              tag: [tag],
              nosuch: 1,
              raw: { fine: true },
            },
            parts: [
              { ...{ id: first.id }, stars: "x", nested: "words" },
              ...rest.map(({ id }) => ({ id })),
              "words",
            ],
            card: [],
            zone: [{ line: "l" }],
          },
        });
        expect(
          Object.fromEntries(problems.map(({ path, code }) => [path, code]))
        ).toEqual({
          titel: "UNKNOWN_FIELD",
          status: "FIELD_NOT_SET_HERE",
          _rev: "FIELD_NOT_SET_HERE",
          short: "TOO_LONG",
          kind: "INVALID_OPTION",
          "seo.stars": "INVALID_TYPE",
          "seo.body": "INVALID_TYPE",
          "seo.tags": "INVALID_TYPE",
          "seo.tag": "INVALID_TYPE",
          "seo.nosuch": "UNKNOWN_FIELD",
          "parts[0].stars": "INVALID_TYPE",
          "parts[0].nested": "INVALID_TYPE",
          "parts[3]": "INVALID_TYPE",
          card: "INVALID_TYPE",
          "zone[0]._componentType": "INVALID_OPTION",
          zone: "ROWS_LEFT_OUT",
        });
        const needs = Object.fromEntries(
          problems.map(({ path, needs: need }) => [path, need])
        );
        expect(needs).toMatchObject({
          titel: expect.stringMatching(/^One of: .*title, short, kind/),
          kind: "one of: news, guide",
          "seo.stars": "a number",
          "seo.tags": `a list, each the ID of an entry of ${TAGS}, as text`,
          "seo.tag": `the ID of an entry of ${TAGS}, as text`,
          "zone[0]._componentType": expect.stringContaining(
            `${CARD}, ${QUOTE}`
          ),
        });
      });

      it("is never a word about a field kept from the writer", async () => {
        const answers = [];
        for (const name of ["nosuch", "secret", "byEntry", "staff"]) {
          for (const data of [
            { [name]: "x" },
            { seo: { [name]: "x" } },
            { card: { [name]: 7 } },
          ]) {
            const { problems } = await checked({ ...target, data });
            expect(problems).toHaveLength(1);
            answers.push(JSON.stringify(problems).replaceAll(name, "<name>"));
          }
        }
        expect(new Set(answers).size).toBe(3);
        expect(answers.join()).not.toMatch(/secret|byEntry|staff/);
      });

      it("is a field one may not change, wherever its rule is, and by the entry as it is stored", async () => {
        const seen = await read(ed(), target);
        const [first, ...rest] = rowsIn(seen, "parts");
        const [z1, z2, z3] = rowsIn(seen, "zone");
        const data = {
          other: "fine",
          locked: "x",
          gated: "x",
          seo: { shown: "fine", locked: "x", nested: { locked: "x" } },
          parts: [
            { id: first.id, locked: "x" },
            ...rest.map(({ id }) => ({ id })),
          ],
          card: { locked: "x" },
          zone: [{ id: z1.id, locked: "x" }, { id: z2.id }, { id: z3.id }],
        };
        const paths = [
          "locked",
          "gated",
          "seo.locked",
          "seo.nested.locked",
          "parts[0].locked",
          "card.locked",
          "zone[0].locked",
        ];
        const refused = await told({ ...target, data });
        expect(refused.map(([path]) => path).sort()).toEqual([...paths].sort());
        expect(new Set(refused.map(([, code]) => code))).toEqual(
          new Set(["FIELD_NOT_YOURS_TO_CHANGE"])
        );
        // The rule of `gated` asks about a field she isn't shown, as it is stored.
        await t.nextly.update({
          ...target,
          data: { gate: "open", _overwrite: true },
        });
        const now = await told({ ...target, data: { gated: "x" } });
        expect(now).toEqual([]);
        // The owner may, all of it.
        const adas = await new Nextly({ user: { id: "ada" } }).fields.check({
          ...target,
          data,
        });
        expect(adas).toMatchObject({ kind: "checked", problems: [] });
      });

      it("is no field in a group or a row that is given as she reads it, though she may not change it", async () => {
        const seen = await read(ed(), target);
        const [first, ...rest] = rowsIn(seen, "parts");
        const [z1, ...others] = rowsIn(seen, "zone");
        const { seo, card } = seen as Record<string, Item>;
        const locked = ({ locked: value }: Item) => ({ locked: value });
        for (const each of [seo, first, card, z1]) {
          expect(each.locked).toEqual(expect.any(String));
        }
        const keep = (rows: Item[]) => rows.map(({ id }) => ({ id }));
        const data = (change: Item) => ({
          seo: { ...locked(seo), ...change },
          parts: [...keep(rest), { id: first.id, ...locked(first), ...change }],
          card: { ...locked(card), ...change },
          zone: [{ id: z1.id, ...locked(z1), ...change }, ...keep(others)],
        });
        expect(await told({ ...target, data: data({}) })).toEqual([]);
        const refused = await told({ ...target, data: data({ locked: "x" }) });
        expect(refused.map(([path]) => path).sort()).toEqual([
          "card.locked",
          `parts[${rest.length}].locked`,
          "seo.locked",
          "zone[0].locked",
        ]);
        // One of the entry's own is given to be written, whatever its value.
        expect(await told({ ...target, data: locked(seen) })).toEqual([
          ["locked", "FIELD_NOT_YOURS_TO_CHANGE"],
        ]);
      });

      it("is every name but a field's own, letter for letter", async () => {
        const [first, ...rest] = rowsIn(await read(ed(), target), "parts");
        const keep = rest.map(({ id }) => ({ id }));
        for (const name of [
          "Shown",
          "SHOWN",
          "shown ",
          "constructor",
          "seo.shown",
        ]) {
          const { problems } = await checked({
            ...target,
            data: {
              [name]: "x",
              seo: { [name]: "x" },
              parts: [{ id: first.id, [name]: "x" }, ...keep],
              card: { [name]: "x" },
            },
          });
          expect(problems.map(({ code }) => code)).toEqual(
            Array(4).fill("UNKNOWN_FIELD")
          );
        }
        // Only an item of a field group says which one it is.
        expect(
          await told({
            ...target,
            data: {
              seo: { _componentType: CARD },
              parts: [{ id: first.id, _componentType: CARD }, ...keep],
            },
          })
        ).toEqual([
          ["seo._componentType", "FIELD_NOT_SET_HERE"],
          ["parts[0]._componentType", "FIELD_NOT_SET_HERE"],
        ]);
      });

      it("is a link that leads to nothing she may read", async () => {
        const lost = (id: string) => `There is no entry with the ID ${id}`;
        const { problems } = await checked({
          ...target,
          data: {
            seo: { tag: "missing", tags: [tag, "missing-too"] },
            either: { relationTo: TAGS, value: "missing" },
          },
        });
        expect(problems.map(({ path, code }) => [path, code])).toEqual([
          ["seo.tag", "LINK_NOT_FOUND"],
          ["seo.tags[1]", "LINK_NOT_FOUND"],
          ["either", "LINK_NOT_FOUND"],
        ]);
        expect(problems[0].message).toContain(lost("missing"));
        // Of a collection she may read, another's entry: answered as one that isn't there.
        const linked = async (author: string) => {
          const id = await made(OWN, { title: "T", author });
          const { problems: told } = await checked({
            ...target,
            data: { mine: id },
          });
          return JSON.stringify(told).replaceAll(id, "missing");
        };
        expect(await linked("ed")).toBe("[]");
        expect(JSON.parse(await linked("ada"))).toMatchObject([
          { path: "mine", code: "LINK_NOT_FOUND" },
        ]);
        // One she may not read, and a collection she may not: no word of either.
        const vault = await checked({
          ...target,
          data: { either: { relationTo: VAULT, value: hiddenEntry } },
        });
        const nowhere = await checked({
          ...target,
          data: { either: { relationTo: "nowhere", value: hiddenEntry } },
        });
        expect(vault.problems).toEqual(nowhere.problems);
        expect(JSON.stringify(vault.problems)).not.toContain(VAULT);
        expect(
          await told({
            ...target,
            data: { either: { relationTo: TAGS, value: other } },
          })
        ).toEqual([]);
      });

      it("is a link of a field made in the Schema Builder too, whose target its options name", async () => {
        const source = { kind: "collection" as const, slug: POSTS };
        const built = {
          name: "built",
          type: "relationship",
          options: { target: TAGS, relationType: "manyToOne" },
        };
        const { links, problems } = await inReadLanguage(
          undefined,
          async () => {
            const opened = await openedSource(source, { user: { id: "ed" } });
            if (opened === undefined) throw new Error("no source");
            const { top, asked } = opened;
            return judgeInput({
              ...source,
              top: { ...top, fields: [...top.fields, built] },
              asked,
              given: { built: "missing" },
              locale: undefined,
              removeRows: [],
              keepsDraft: true,
              inOwnLanguage: true,
            });
          }
        );
        expect(problems).toEqual([]);
        expect(links).toMatchObject([
          { path: "built", collection: TAGS, id: "missing" },
        ]);
      });

      it("is a row left out, given twice, unknown, or both given and removed", async () => {
        const [a, b, c] = rowsIn(await read(ed(), target), "free").map(
          ({ id }) => String(id)
        );
        const rows = (...ids: string[]) => ({
          ...target,
          data: { free: ids.map(id => ({ id })) },
        });
        const { problems } = await checked(rows(a, b));
        expect(problems).toMatchObject([
          {
            path: "free",
            code: "ROWS_LEFT_OUT",
            message: expect.stringContaining(c),
          },
        ]);
        expect(await told({ ...target, data: { free: null } })).toEqual([
          ["free", "ROWS_LEFT_OUT"],
        ]);
        expect(await told({ ...rows(a, b), removeRows: [c] })).toEqual([]);
        expect(await told(rows(a, b, c, a))).toEqual([
          ["free[3].id", "UNKNOWN_ROW"],
        ]);
        expect(await told(rows(a, b, c, "zz"))).toEqual([
          ["free[3].id", "UNKNOWN_ROW"],
        ]);
        expect(await told({ ...rows(a, b, c), removeRows: [c] })).toEqual([
          ["free", "ROW_KEPT_AND_REMOVED"],
        ]);
        // A removal names a row of a list that is given.
        expect(
          await told({ ...target, data: { other: "x" }, removeRows: [c] })
        ).toEqual([["removeRows[0]", "UNKNOWN_ROW"]]);
      });
    });

    describe("the save's own answer", () => {
      /** What the save itself says of `data`: each problem's path and code, or the refusal's code. */
      const saving = async (target: {
        collection?: string;
        single?: string;
        id?: string;
        data: Item;
      }) => {
        const { data: given, ...where } = target;
        const data =
          "id" in where || "single" in where
            ? { ...given, _overwrite: true }
            : given;
        try {
          if (where.single !== undefined) {
            await ed().updateSingle({ slug: where.single, data });
          } else if (where.id !== undefined) {
            await ed().update({ ...where, data } as never);
          } else await ed().create({ ...where, data } as never);
          return [];
        } catch (error) {
          if (!NextlyError.is(error)) throw error;
          const { errors } = (error.publicData ?? {}) as {
            errors?: { path: string; code: string }[];
          };
          return errors?.map(({ path, code }) => [path, code]) ?? error.code;
        }
      };

      it("asks for required fields where the save does, and where a draft waits for them doesn't", async () => {
        const draft = {
          collection: POSTS,
          id: await made(POSTS, { title: "T" }),
        };
        const live = {
          collection: POSTS,
          id: await made(POSTS, { title: "T", status: "published" }),
        };
        const strict = {
          collection: STRICT,
          id: await made(STRICT, {
            title: "T",
            kept: "k",
            points: [{ word: "w" }],
          }),
        };
        const [row] = rowsIn(await read(ed(), strict), "points");
        for (const target of [draft, live, strict, { single: HOME }]) {
          const name = "single" in target ? "motto" : "title";
          const asked = { ...target, data: { [name]: null } };
          const expected = target === draft ? [] : [[name, "REQUIRED"]];
          expect(await told(asked)).toEqual(expected);
          expect(await saving(asked)).toEqual(expected);
        }
        // What is left out of a new row, beside one that is there and says nothing of it.
        const points = { points: [{ id: row.id, more: "m" }, { more: "m" }] };
        expect(await told({ ...strict, data: points })).toEqual([
          ["points[1].word", "REQUIRED"],
        ]);
      });

      it("asks a new entry for what is missing, and not for what the site fills in", async () => {
        const { problems } = await checked({
          collection: STRICT,
          data: { points: [{ word: "w" }] },
        });
        expect(problems).toEqual([
          {
            path: "title",
            code: "REQUIRED",
            message: expect.any(String),
            needs: "text",
          },
          {
            path: "",
            code: "REQUIRED",
            message:
              "This needs a value in a field that you can't see, so it can't be saved from here.",
          },
        ]);
        expect(await told({ collection: POSTS, data: {} })).toEqual([]);
      });

      it("judges an item the save makes by the rules of a new one, and one it changes by the others", async () => {
        const target = {
          collection: STRICT,
          id: await made(STRICT, {
            title: "T",
            kept: "k",
            seals: [{ line: "l", once: "o", later: "l" }],
          }),
        };
        const [seal] = rowsIn(await read(ed(), target), "seals");
        const known = { id: seal.id };
        const cases: [Item[], string[]][] = [
          [[known, { line: "n", once: "x" }], []],
          [[known, { line: "n", later: "x" }], ["seals[1].later"]],
          [[{ ...known, later: "x" }], []],
          [[{ ...known, once: "x" }], ["seals[0].once"]],
        ];
        for (const [seals, refused] of cases) {
          expect(await told({ ...target, data: { seals } })).toEqual(
            refused.map(path => [path, "FIELD_NOT_YOURS_TO_CHANGE"])
          );
        }
        // An item is saved by itself, so what it needs is asked of a draft's too.
        expect(await told({ ...target, data: { seals: [known, {}] } })).toEqual(
          [["seals[1].line", "REQUIRED"]]
        );
      });

      it("is that they may not, where they may read an entry and not save it", async () => {
        const hers = {
          collection: NOTES,
          id: await made(NOTES, { title: "T", author: "ed" }),
        };
        const adas = {
          collection: NOTES,
          id: await made(NOTES, { title: "T", author: "ada" }),
        };
        const data = { title: "x" };
        expect(await told({ ...hers, data })).toEqual([]);
        expect(await saving({ ...hers, data })).toEqual([]);
        for (const target of [
          adas,
          { collection: TAGS, id: tag },
          // Nor may she make one.
          { collection: TAGS },
        ]) {
          expect(await ed().fields.check({ ...target, data })).toEqual({
            kind: "not-allowed",
          });
          expect(await saving({ ...target, data })).toBe("FORBIDDEN");
        }
        // One she can't read is answered as one that isn't there, whatever she may do to it.
        expect(
          await ed().fields.check({
            collection: OWN,
            id: await made(OWN, { title: "T", author: "ada" }),
            data,
          })
        ).toEqual({ kind: "no-such-entry" });
      });

      it("refuses a language the site doesn't have", async () => {
        await expect(
          ed().fields.check({ collection: POSTS, data: {}, locale: "fr" })
        ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      });
    });

    it("asks the database as much for many rows as for one", async () => {
      const rows = (count: number) =>
        Array.from({ length: count }, (_, at) => deepValues(String(at)));
      const targetWith = async (count: number) => ({
        collection: PLAIN,
        id: await made(PLAIN, {
          title: "T",
          parts: rows(count),
          zone: rows(count).map(row => ({ _componentType: CARD, ...row })),
        }),
      });
      const asked = async (count: number) => {
        const target = await targetWith(count);
        const seen = await read(ed(), target);
        // A field she may not change in every row, a link and a group beside it.
        const change = ({ id }: Item) => ({
          id,
          shown: "x",
          locked: "x",
          tag,
          tags: [tag, other],
          nested: { locked: "x" },
        });
        const data = {
          parts: rowsIn(seen, "parts").map(change),
          zone: rowsIn(seen, "zone").map(change),
        };
        // The first run fills what is kept between runs.
        await checked({ ...target, data });
        const recorder = await recordStatements(adapterOf(t), dialect);
        try {
          const { problems } = await checked({ ...target, data });
          expect(problems).toHaveLength(count * 4);
          // The entry's own read asks for the texts of each item of a zone by itself, and whether
          // rights and definitions that are kept still hold is asked again after a time.
          return recorder.statements.filter(
            each => !/chk_card_locales|nextly_rbac_epoch|nextly_meta/.test(each)
          ).length;
        } finally {
          recorder.uninstall();
        }
      };
      const one = await asked(1);
      expect(await asked(30)).toBe(one);
    });

    it("asks the database for less than the save of the same change does", async () => {
      const target = {
        collection: PLAIN,
        id: await made(PLAIN, { title: "T", ...everything() }),
      };
      const change = (seen: Item, title: string): Item => ({
        title,
        seo: { shown: title, nested: { shown: title } },
        parts: rowsIn(seen, "parts").map(({ id }) => ({ id, shown: title })),
        card: { shown: title, tag },
        zone: rowsIn(seen, "zone").map(({ id, _componentType: kind }) =>
          kind === CARD ? { id, shown: title } : { id, line: title }
        ),
      });
      const asked = async (act: () => Promise<unknown>) => {
        const recorder = await recordStatements(adapterOf(t), dialect);
        try {
          await act();
          return recorder.statements.length;
        } finally {
          recorder.uninstall();
        }
      };
      let counts = { check: 0, save: 0 };
      // The first round fills what is kept between runs.
      for (const title of ["one", "two"]) {
        const data = change(await read(ed(), target), title);
        const { data: whole, problems } = await checked({ ...target, data });
        expect(problems).toEqual([]);
        counts = {
          check: await asked(() => checked({ ...target, data })),
          save: await asked(() =>
            ed().update({ ...target, data: { ...whole, _overwrite: true } })
          ),
        };
      }
      expect(counts.check).toBeGreaterThan(0);
      expect(counts.check).toBeLessThan(counts.save);
    });

    it("checks a new entry too, which waits for its required fields until it is published", async () => {
      const fresh = { collection: POSTS };
      expect(await checked({ ...fresh, data: { other: "x" } })).toEqual({
        kind: "checked",
        data: { other: "x" },
        problems: [],
        texts: [],
        isChanged: true,
      });
      expect(
        await told({
          ...fresh,
          data: {
            locked: "x",
            nosuch: 1,
            parts: [{ id: "a" }, { stars: "x" }],
          },
        })
      ).toEqual([
        ["nosuch", "UNKNOWN_FIELD"],
        ["parts[0].id", "UNKNOWN_ROW"],
        ["locked", "FIELD_NOT_YOURS_TO_CHANGE"],
        ["parts[1].stars", "INVALID_TYPE"],
      ]);
    });

    it("holds a key to what the key may read and change, whatever its owner may", async () => {
      const keys = t.getService("apiKeyService") as unknown as {
        createApiKey(
          userId: string,
          input: Record<string, unknown>
        ): Promise<{ key: string }>;
      };
      const { key } = await keys.createApiKey("ada", {
        name: "narrow",
        tokenType: "role-based",
        roleId: await role(t, "chk-narrow", [
          ["read", POSTS],
          ["update", POSTS],
        ]),
        expiresIn: "unlimited",
      });
      const signed = await requireApiKeyAuth(
        new Request("http://localhost/admin/api", {
          headers: { authorization: `Bearer ${key}` },
        })
      );
      if (signed === null || "statusCode" in signed) throw new Error("no key");
      const id = await made(POSTS, { title: "T" });
      const check = (authenticatedScope?: AuthenticatedScope) =>
        checkInput({
          source: { kind: "collection", slug: POSTS },
          caller: {
            user: { id: "ada" },
            ...(authenticatedScope ? { authenticatedScope } : {}),
          },
          id,
          data: { seo: { tag }, ruled: "x" },
        });
      expect(await check()).toMatchObject({ problems: [] });
      expect(await check(apiKeyScopeFrom(signed))).toMatchObject({
        problems: [
          { path: "ruled", code: "FIELD_NOT_YOURS_TO_CHANGE" },
          { path: "seo.tag", code: "LINK_NOT_FOUND" },
        ],
      });

      // A group is completed with what the key may read, and with what is only marked hidden.
      const ledger = await made(POSTS, {
        title: "T",
        ledger: { note: "n", amount: "42", margin: "7" },
      });
      const completed = async (authenticatedScope?: AuthenticatedScope) => {
        const answer = await checkInput({
          source: { kind: "collection", slug: POSTS },
          caller: {
            user: { id: "ada" },
            ...(authenticatedScope ? { authenticatedScope } : {}),
          },
          id: ledger,
          data: { ledger: { note: "x" } },
        });
        return answer.kind === "checked" ? answer.data : answer;
      };
      expect(await completed()).toEqual({
        ledger: { note: "x", amount: "42", margin: "7" },
      });
      expect(await completed(apiKeyScopeFrom(signed))).toEqual({
        ledger: { note: "x", margin: "7" },
      });
    });

    it("answers for nothing the caller may not read", async () => {
      const check = (args: CheckFieldsArgs) => ed().fields.check(args);
      expect(
        await check({ collection: VAULT, id: hiddenEntry, data: {} })
      ).toEqual({ kind: "no-such-source" });
      expect(
        await check({ collection: POSTS, id: "missing", data: {} })
      ).toEqual({ kind: "no-such-entry" });
      // Trust changes nothing: whom a call names is who it is answered for.
      expect(
        await check({
          collection: VAULT,
          id: hiddenEntry,
          data: {},
          overrideAccess: true,
          user: { id: "ed" },
        })
      ).toEqual({ kind: "no-such-source" });
    });
  }
);

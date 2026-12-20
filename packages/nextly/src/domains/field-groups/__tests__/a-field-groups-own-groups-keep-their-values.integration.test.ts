/**
 * A save that changes the title keeps what a field group's own groups and
 * repeaters hold: a password, which no read gives back, and a value its writer
 * may not change. The whole document is sent, as the admin's form sends it.
 *
 * Such a container keeps its text apart, per language, from the values every
 * language shares. The plausible broken save compares with the text alone: it
 * finds no password and no protected value stored, and empties them.
 *
 * Content with a password keeps no change waiting, so a change that waits, and
 * its publish, are asked of protected values alone.
 *
 * @module domains/field-groups/__tests__/a-field-groups-own-groups-keep-their-values.integration.test
 */
import { isDeepStrictEqual } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  password,
  repeater,
  text,
} from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

type Doc = Record<string, unknown>;

const OWNER = "ada";
const HELPER = "bea";
const CONTAINERS = ["box", "lines", "plain", "own", "list"];

const opened = (value: unknown): unknown =>
  typeof value === "string" && /^\s*[[{]/.test(value)
    ? JSON.parse(value)
    : value;

/** The fields of one container, with a text of each language or without. */
const level = (passwords: boolean, translated = true) => {
  const access = {
    update: ({ user }: { user?: unknown }) =>
      (user as { id?: string } | null | undefined)?.id === OWNER,
  };
  return [
    ...(translated ? [text({ name: "words" })] : []),
    ...(passwords
      ? [password({ name: "pin" }), password({ name: "guardedPin", access })]
      : []),
    number({ name: "guardedNumber", localized: false, access }),
    text({ name: "guardedText", localized: false, access }),
    text({ name: "shared", localized: false }),
  ];
};
const PASSWORDS = {
  pin: "a password of its own",
  guardedPin: "a guarded password",
};
const held = (passwords: boolean, words?: string): Doc => ({
  ...(words ? { words } : {}),
  ...(passwords ? PASSWORDS : {}),
  guardedNumber: 7,
  guardedText: "guarded",
  shared: "shared",
});
const containers = (passwords: boolean) => [
  group({ name: "box", fields: level(passwords) }),
  repeater({ name: "lines", fields: level(passwords) }),
  group({ name: "plain", fields: level(passwords, false) }),
];
const heldInContainers = (passwords: boolean, words: string): Doc => ({
  line: words,
  box: held(passwords, words),
  lines: [held(passwords, words), held(passwords, `${words} too`)],
  plain: held(passwords),
});

const CASES = STORAGE_MODES.flatMap(({ perLanguageStorage }) =>
  [false, true].flatMap(translated =>
    (["entry", "Single"] as const).flatMap(kind =>
      [true, false].map(passwords => ({
        // Short, since a longer name is cut.
        name: [
          kind,
          translated ? "two languages" : "one",
          passwords ? "passwords" : "waiting",
          perLanguageStorage ? "today" : "earlier",
        ].join(", "),
        perLanguageStorage,
        translated,
        kind,
        passwords,
      }))
    )
  )
);

describe.each(getConfiguredTestDialects())(
  "the groups and repeaters of a field group (%s)",
  dialect => {
    describe.each(CASES)(
      "$name",
      ({ perLanguageStorage, translated, kind, passwords }) => {
        let t: TestNextly;
        let id: string | undefined;
        const keys = new Map<string, string>();

        beforeAll(async () => {
          const options = {
            localized: translated,
            status: true,
            ...(passwords ? {} : { versions: { drafts: true } }),
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "card", component: "card" }),
              fieldGroup({
                name: "zone",
                components: ["card", "note"],
                repeatable: true,
              }),
              group({ name: "own", fields: level(passwords) }),
              repeater({ name: "list", fields: level(passwords) }),
            ],
          };
          t = await createTestNextly({
            dialect,
            perLanguageStorage,
            ...(translated
              ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
              : {}),
            fieldGroups: [
              defineFieldGroup({
                slug: "badge",
                localized: translated,
                fields: [text({ name: "line" }), ...containers(passwords)],
              }),
              defineFieldGroup({
                slug: "card",
                localized: translated,
                fields: [
                  text({ name: "line" }),
                  ...containers(passwords),
                  fieldGroup({ name: "badge", component: "badge" }),
                ],
              }),
              defineFieldGroup({
                slug: "note",
                fields: [text({ name: "line" })],
              }),
            ],
            collections: [defineCollection({ slug: "things", ...options })],
            singles: [defineSingle({ slug: "home", ...options })],
          });
          await superAdminUser(t, OWNER);
          await userWhoMay(t, HELPER, "read", ["things", "home"]);
          await grantTo(t, HELPER, "update", ["things", "home"]);
          await grantTo(t, HELPER, "publish", ["things", "home"]);
          for (const user of [OWNER, HELPER]) {
            const { key } = await t
              .getService("apiKeyService")
              .createApiKey(user, {
                name: user,
                tokenType: "full-access",
                expiresIn: "unlimited",
              });
            keys.set(user, key);
          }
        }, 120_000);

        afterAll(() => t?.destroy());

        const inLanguage = (language: string) =>
          translated ? { locale: language } : {};

        const sent = ({ title, card, zone, own, list }: Doc): Doc => ({
          title,
          card,
          zone,
          own,
          list,
        });
        const published = { status: "published" };

        /** A new document, published in each language, with every value set. */
        async function written(): Promise<void> {
          const { nextly } = t;
          const card = (words: string) => ({
            ...heldInContainers(passwords, words),
            badge: heldInContainers(passwords, words),
          });
          const content = (words: string) => ({
            title: words,
            card: card(words),
            zone: [{ _componentType: "card", ...card(words) }],
            own: held(passwords, words),
            list: [held(passwords, words)],
            status: "published",
          });
          const target = () =>
            kind === "Single" ? { slug: "home" } : { collection: "things", id };
          const save = (data: Doc, language: string) => {
            const asked = {
              ...target(),
              ...inLanguage(language),
              data: { ...data, _overwrite: true },
            } as never;
            return kind === "Single"
              ? nextly.updateSingle(asked)
              : nextly.update(asked);
          };
          if (kind === "Single") await save(content("english"), "en");
          else {
            const { item } = (await nextly.create({
              collection: "things",
              ...inLanguage("en"),
              data: content("english"),
            } as never)) as unknown as { item: { id: string } };
            id = item.id;
          }
          if (!translated) return;
          const asked = { ...target(), locale: "en" } as never;
          const read = (await (kind === "Single"
            ? nextly.findSingle(asked)
            : nextly.findByID(asked))) as unknown as Doc;
          await save(
            {
              ...(inGerman(
                withPasswords(sent(read), passwords ? PASSWORDS : {})
              ) as Doc),
              ...published,
            },
            "de"
          );
        }

        /** Every stored container of the document, by its table and place. */
        async function stored(): Promise<Doc> {
          const main = kind === "Single" ? "single_home" : "dc_things";
          const found: Doc = {};
          let parents: unknown[] = [];
          for (const table of [main, "fg_card", "fg_badge"]) {
            const rows = (await t.adapter.select<Doc>(table, {})).filter(row =>
              table === main
                ? kind === "Single" || row.id === id
                : parents.includes(row._parent_id)
            );
            parents = rows.map(row => row.id);
            const texts =
              translated || perLanguageStorage
                ? await t.adapter.select<Doc>(`${table}_locales`, {})
                : [];
            const own = texts.filter(row => parents.includes(row._parent));
            for (const row of [...rows, ...own]) {
              for (const name of CONTAINERS) {
                if (row[name] === undefined) continue;
                const language = row._locale ? ` ${String(row._locale)}` : "";
                const at = `${table} ${String(row._parent ?? row.id)}${language}`;
                found[`${at} ${name}`] = opened(row[name]);
              }
            }
          }
          return found;
        }

        let asLastWritten: Doc | undefined;
        /** The document with every value set, written anew where a test changed one. */
        async function asWritten(): Promise<Doc> {
          if (
            asLastWritten &&
            isDeepStrictEqual(await stored(), asLastWritten)
          ) {
            return asLastWritten;
          }
          await written();
          asLastWritten = await stored();
          return asLastWritten;
        }

        async function ask(
          user: string,
          method: "GET" | "PATCH",
          language: string,
          body?: Doc,
          waiting = false
        ): Promise<{ status: number; item: Doc; text: string }> {
          const path =
            kind === "Single"
              ? "singles/home"
              : `collections/things/entries/${id}`;
          const query = [
            "?depth=0",
            ...(translated
              ? [`locale=${language}`, "fallback-locale=none"]
              : []),
            ...(waiting ? ["draft=true", "status=all"] : []),
          ].join("&");
          const response = await createDynamicHandlers()[method](
            new Request(`http://localhost/api/${path}${query}`, {
              method,
              headers: {
                origin: "http://localhost",
                "content-type": "application/json",
                authorization: `Bearer ${keys.get(user)}`,
              },
              ...(body
                ? { body: JSON.stringify({ ...body, _overwrite: true }) }
                : {}),
            }),
            { params: Promise.resolve({ params: path.split("/") }) }
          );
          const answer = (await response.json()) as Doc;
          return {
            status: response.status,
            item: (answer.item ?? answer) as Doc,
            text: JSON.stringify(answer),
          };
        }

        /** What each save sends, from what its writer read. */
        const SAVES: Record<string, (user: string) => Promise<Answer[]>> = {
          "a read sent back": async user => {
            const { item } = await ask(user, "GET", "en");
            return [
              await ask(user, "PATCH", "en", { ...sent(item), ...published }),
            ];
          },
          "the form, its title changed": async user => [
            await ask(user, "PATCH", "en", {
              ...asForm(sent((await ask(user, "GET", "en")).item), passwords),
              title: "another",
              ...published,
            }),
          ],
          "the form in the other language": async user => [
            await ask(user, "PATCH", "de", {
              ...asForm(sent((await ask(user, "GET", "de")).item), passwords),
              title: "ein anderer",
              ...published,
            }),
          ],
          "the title alone": async user => [
            await ask(user, "PATCH", "en", { title: "alone", ...published }),
          ],
        };

        it.each(
          Object.keys(SAVES).flatMap(save =>
            [OWNER, HELPER].map(user => ({
              save,
              user,
              who: user === OWNER ? "may change all" : "may not change all",
            }))
          )
        )("are as they were after $save, by one who $who", async each => {
          const before = await asWritten();
          // The document's own two, and of each card and its badge: a group, two
          // rows and the group without a text.
          const guarded = passwords
            ? ["guardedText", "guardedPin"]
            : ["guardedText"];
          for (const name of guarded) {
            expect(JSON.stringify(before).split(`"${name}"`)).toHaveLength(19);
          }

          for (const { status, text } of await SAVES[each.save](each.user)) {
            expect(status, text).toBe(200);
          }

          expect(await stored()).toEqual(before);
        });

        // Held by one who may not change all. The form's publish sends the whole
        // document again; a plain publish names the status alone.
        it.runIf(!passwords).each([
          { how: "from the form by the same person", by: HELPER, form: true },
          { how: "from the form by the owner", by: OWNER, form: true },
          { how: "by its status alone", by: HELPER, form: false },
        ])("are as they were in a change published $how", async each => {
          const before = await asWritten();
          const { item: live } = await ask(HELPER, "GET", "en");
          const title = `held, published ${each.how}`;
          const waits = await ask(HELPER, "PATCH", "en", {
            ...sent(live),
            title,
          });
          expect(waits.status, waits.text).toBe(200);
          expect((await ask(HELPER, "GET", "en")).item.title).toBe(live.title);
          expect(await stored()).toEqual(before);

          const change = (await ask(each.by, "GET", "en", undefined, true))
            .item;
          expect(change.title).toBe(title);
          const answer = await ask(each.by, "PATCH", "en", {
            ...(each.form ? sent(change) : {}),
            ...published,
          });
          expect(answer.status, answer.text).toBe(200);
          expect((await ask(HELPER, "GET", "en")).item.title).toBe(title);
          expect(await stored()).toEqual(before);
        });

        // A row sent unchanged without its id is the stored one at its place, so
        // the text it has in the other language stays with it.
        it.runIf(!passwords).each([
          { who: "may change all", user: OWNER },
          { who: "may not change all", user: HELPER },
        ])(
          "keep every language's text where rows come back without ids, by one who $who",
          async ({ user }) => {
            const before = await asWritten();
            const { item } = await ask(user, "GET", "en");
            const answer = await ask(user, "PATCH", "en", {
              ...(withoutRowIds(sent(item)) as Doc),
              title: "without ids",
              ...published,
            });
            expect(answer.status, answer.text).toBe(200);
            expect(await stored()).toEqual(before);
          }
        );

        it.runIf(passwords)(
          "ask for a row's id where a row that holds a password changes without it",
          async () => {
            const before = await asWritten();
            const { item } = await ask(OWNER, "GET", "en");
            const card = item.card as Doc & { lines: Doc[] };
            const withoutIds = (change: Doc) => ({
              card: {
                ...card,
                lines: card.lines.map(({ id: _id, ...row }, index) =>
                  index === 0 ? { ...row, ...change } : row
                ),
              },
              ...published,
            });

            const changed = await ask(
              OWNER,
              "PATCH",
              "en",
              withoutIds({ words: "changed" })
            );
            expect(changed.status).toBe(400);
            expect(changed.text).toContain("ROW_ID_REQUIRED");
            expect(await stored()).toEqual(before);

            const same = await ask(OWNER, "PATCH", "en", withoutIds({}));
            expect(same.status, same.text).toBe(200);
            expect(await stored()).toEqual(before);
          }
        );
      }
    );
  }
);

interface Answer {
  status: number;
  text: string;
}

/** The document as the form sends it: a blank for each password. */
const asForm = (value: unknown, passwords: boolean): Doc =>
  withPasswords(value, passwords ? { pin: "", guardedPin: "" } : {});

/** The document with these passwords in each of its containers. */
function withPasswords(value: unknown, passwords: Doc): Doc {
  const fill = (each: unknown): unknown => {
    if (Array.isArray(each)) return each.map(fill);
    if (each === null || typeof each !== "object") return each;
    const inner = Object.fromEntries(
      Object.entries(each).map(([key, held]) => [key, fill(held)])
    );
    return "guardedText" in inner ? { ...inner, ...passwords } : inner;
  };
  return fill(value) as Doc;
}

/** The document without the ids of its repeaters' rows, at any depth. */
function withoutRowIds(value: unknown, isRow = false): unknown {
  if (Array.isArray(value))
    return value.map(each => withoutRowIds(each, isRow));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(isRow && key === "id"))
      .map(([key, held]) => [
        key,
        withoutRowIds(held, key === "lines" || key === "list"),
      ])
  );
}

/** A read of the English document with its texts in German. */
function inGerman(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inGerman);
  if (value === null || typeof value !== "object") {
    return typeof value === "string"
      ? value.replace("english", "deutsch")
      : value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [key, inGerman(held)])
  );
}

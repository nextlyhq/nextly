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
import { verifyPassword } from "../../../auth/password";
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
import { toSnakeCase } from "../../../shared/lib/case-conversion";

type Doc = Record<string, unknown>;

const OWNER = "ada";
const HELPER = "bea";
// A group and a repeater of a field group with a name of one word and of two,
// which a column spells differently; the document's own have two.
const GROUPS = ["box", "footerBox"];
const REPEATERS = ["lines", "footerLinks"];
const CONTAINERS = [...GROUPS, ...REPEATERS, "plain", "sideBox", "sideLinks"];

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
    ...(translated
      ? [text({ name: "words" }), text({ name: "guardedWords", access })]
      : []),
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
  ...(words ? { words, guardedWords: `guarded ${words}` } : {}),
  ...(passwords ? PASSWORDS : {}),
  guardedNumber: 7,
  guardedText: "guarded",
  shared: "shared",
});
const containers = (passwords: boolean) => [
  ...GROUPS.map(name => group({ name, fields: level(passwords) })),
  ...REPEATERS.map(name => repeater({ name, fields: level(passwords) })),
  group({ name: "plain", fields: level(passwords, false) }),
];
const heldInContainers = (passwords: boolean, words: string): Doc => ({
  line: words,
  ...Object.fromEntries(
    GROUPS.map(name => [name, held(passwords, words)] as const)
  ),
  ...Object.fromEntries(
    REPEATERS.map(
      name =>
        [
          name,
          [held(passwords, words), held(passwords, `${words} too`)],
        ] as const
    )
  ),
  plain: held(passwords),
});

/**
 * A test that changes what is stored writes the document anew first, and that
 * stores every password at every depth, in each language: about half a minute
 * on MySQL, the same before this fix. The saves themselves take well under a
 * second.
 */
const WRITES_ANEW = 120_000;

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
              group({ name: "sideBox", fields: level(passwords) }),
              repeater({ name: "sideLinks", fields: level(passwords) }),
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

        const sent = ({ title, card, zone, sideBox, sideLinks }: Doc): Doc => ({
          title,
          card,
          zone,
          sideBox,
          sideLinks,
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
            sideBox: held(passwords, words),
            sideLinks: [held(passwords, words)],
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

        /** The table the document's own row is in. */
        const main = kind === "Single" ? "single_home" : "dc_things";

        /**
         * A table's rows of this document: its own row in the main table,
         * and in a field group's table the rows under `parents`.
         */
        async function rowsOf(
          table: string,
          parents: readonly unknown[]
        ): Promise<Doc[]> {
          const rows = await t.adapter.select<Doc>(table, {});
          return table === main
            ? rows.filter(row => kind === "Single" || row.id === id)
            : rows.filter(row => parents.includes(row._parent_id));
        }

        /**
         * The language rows of `rows`, where the storage keeps texts in a
         * table of their own; none where it does not.
         */
        async function textsOf(
          table: string,
          rows: readonly Doc[]
        ): Promise<Doc[]> {
          if (!translated && !perLanguageStorage) return [];
          const ids = rows.map(row => row.id);
          const texts = await t.adapter.select<Doc>(`${table}_locales`, {});
          return texts.filter(row => ids.includes(row._parent));
        }

        /**
         * The containers one stored row holds, by table, place and language.
         * A language's row is keyed by its columns, every other by the
         * fields' names.
         */
        function valuesOf(table: string, row: Doc): Doc {
          const language = row._locale ? ` ${String(row._locale)}` : "";
          const at = `${table} ${String(row._parent ?? row.id)}${language}`;
          const values: Doc = {};
          for (const name of CONTAINERS) {
            const value = row[row._locale ? toSnakeCase(name) : name];
            if (value !== undefined) values[`${at} ${name}`] = opened(value);
          }
          return values;
        }

        /** Every stored container of the document, by its table and place. */
        async function stored(): Promise<Doc> {
          const found: Doc = {};
          let parents: unknown[] = [];
          for (const table of [main, "fg_card", "fg_badge"]) {
            const rows = await rowsOf(table, parents);
            parents = rows.map(row => row.id);
            for (const row of [...rows, ...(await textsOf(table, rows))]) {
              Object.assign(found, valuesOf(table, row));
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

        /** The document's title as it is stored, in the language asked. */
        async function storedTitle(language: string): Promise<unknown> {
          // The document's own row, read as `stored` reads it.
          const [row] = await rowsOf(main, []);
          if (!translated && !perLanguageStorage) return row?.title;
          const texts = await t.adapter.select<Doc>(`${main}_locales`, {});
          const own = translated ? language : "en";
          return texts.find(
            each => each._parent === row?.id && each._locale === own
          )?.title;
        }

        /** What each save sends, from what its writer read in its language. */
        const SAVES: Record<
          string,
          { language: string; title?: string; body: (read: Doc) => Doc }
        > = {
          "a read sent back": { language: "en", body: sent },
          "the form, its title changed": {
            language: "en",
            title: "another",
            body: read => asForm(sent(read), passwords),
          },
          "the form in the other language": {
            language: "de",
            title: "ein anderer",
            body: read => asForm(sent(read), passwords),
          },
          "the title alone": {
            language: "en",
            title: "alone",
            body: () => ({}),
          },
        };

        it.each(
          Object.keys(SAVES).flatMap(save =>
            [OWNER, HELPER].map(user => ({
              save,
              user,
              who: user === OWNER ? "may change all" : "may not change all",
            }))
          )
        )(
          "are as they were after $save, by one who $who",
          async each => {
            const before = await asWritten();
            // The document's own two, and of each card and its badge: two groups,
            // two repeaters of two rows and the group without a text.
            const guarded = passwords
              ? ["guardedText", "guardedPin"]
              : ["guardedText"];
            for (const name of guarded) {
              expect(JSON.stringify(before).split(`"${name}"`)).toHaveLength(
                1 + 2 + 2 * 2 * 7
              );
            }

            const { language, title, body } = SAVES[each.save]!;
            const { item: read } = await ask(each.user, "GET", language);
            // Each writer's own, so that each save stores a new one.
            const wanted = title ? `${title}, by ${each.user}` : read.title;
            const { status, text } = await ask(each.user, "PATCH", language, {
              ...body(read),
              title: wanted,
              ...published,
            });
            expect(status, text).toBe(200);

            expect(await storedTitle(language)).toBe(wanted);
            expect(await stored()).toEqual(before);
          },
          WRITES_ANEW
        );

        // Held by one who may not change all. The form's publish sends the whole
        // document again; a plain publish names the status alone.
        it.runIf(!passwords).each([
          { how: "from the form by the same person", by: HELPER, form: true },
          { how: "from the form by the owner", by: OWNER, form: true },
          { how: "by its status alone", by: HELPER, form: false },
        ])(
          "are as they were in a change published $how",
          async each => {
            const before = await asWritten();
            const { item: live } = await ask(HELPER, "GET", "en");
            const title = `held, published ${each.how}`;
            const waits = await ask(HELPER, "PATCH", "en", {
              ...sent(live),
              title,
            });
            expect(waits.status, waits.text).toBe(200);
            expect((await ask(HELPER, "GET", "en")).item.title).toBe(
              live.title
            );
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
          },
          WRITES_ANEW
        );

        // A row sent unchanged without its id is the stored one at its place, so
        // the text it has in the other language stays with it.
        it.runIf(!passwords)(
          "keep every language's text where rows come back without ids, by one who may change all",
          async () => {
            const before = await asWritten();
            const { item } = await ask(OWNER, "GET", "en");
            const answer = await ask(OWNER, "PATCH", "en", {
              ...(withoutRowIds(sent(item)) as Doc),
              title: `without ids, by ${OWNER}`,
              ...published,
            });
            expect(answer.status, answer.text).toBe(200);
            expect(await storedTitle("en")).toBe(`without ids, by ${OWNER}`);
            expect(await stored()).toEqual(before);
          },
          WRITES_ANEW
        );

        // Rows pair by id alone: a writer who may not change all sends rows without ids, each a
        // new row, beside the stored rows the field rules keep from them. The list would double,
        // so the save is refused and asks for the rows' ids, and nothing of it is stored.
        it.runIf(!passwords)(
          "refuses rows sent back without ids beside rows its writer may not remove, asking for their ids",
          async () => {
            const before = await asWritten();
            const title = await storedTitle("en");
            const { item } = await ask(HELPER, "GET", "en");
            const answer = await ask(HELPER, "PATCH", "en", {
              ...(withoutRowIds(sent(item)) as Doc),
              title: `without ids, by ${HELPER}`,
              ...published,
            });
            expect(answer.status, answer.text).toBe(400);
            expect(answer.text).toContain("ROW_ID_REQUIRED");
            expect(await storedTitle("en")).toBe(title);
            expect(await stored()).toEqual(before);
          },
          WRITES_ANEW
        );

        // In each group of the field group and in the first row of each repeater. What a
        // writer may not change is sent changed all the same.
        it.each([
          {
            who: "may change all",
            user: OWNER,
            sends: { guardedNumber: 8, words: "changed" },
            stores: { guardedNumber: 8, words: "changed" },
            pin: "a password set anew",
          },
          {
            who: "may not change all",
            user: HELPER,
            sends: { shared: "changed", guardedNumber: 9 },
            stores: { shared: "changed" },
            pin: undefined,
          },
        ])(
          "hold exactly what is changed in them, by one who $who",
          async ({ user, sends, stores, pin }) => {
            const before = await asWritten();
            const { item } = await ask(user, "GET", "en");
            const form = asForm(sent(item), passwords);
            const card = form.card as Doc;
            const change = { ...sends, ...(passwords && pin ? { pin } : {}) };
            const title = `changed, by ${user}`;
            const answer = await ask(user, "PATCH", "en", {
              ...form,
              card: {
                ...card,
                ...Object.fromEntries(
                  GROUPS.map(name => [
                    name,
                    { ...(card[name] as Doc), ...change },
                  ])
                ),
                ...Object.fromEntries(
                  REPEATERS.map(name => [
                    name,
                    (card[name] as Doc[]).map((row, index) =>
                      index === 0 ? { ...row, ...change } : row
                    ),
                  ])
                ),
              },
              title,
              ...published,
            });
            expect(answer.status, answer.text).toBe(200);
            expect(await storedTitle("en")).toBe(title);

            const changedIn = (document: Doc) =>
              storedParts(document, {
                card: String(card.id),
                rows: REPEATERS.map(name => (card[name] as Doc[])[0]!.id),
                language: "en",
              });
            const after = await stored();
            const expected = structuredClone(before);
            const parts = changedIn(expected);
            for (const name of Object.keys(stores)) {
              const holding = parts.filter(part => name in part);
              expect(holding, name).toHaveLength(4);
              for (const part of holding) {
                part[name] = stores[name as keyof typeof stores];
              }
            }
            // A new password is stored in a form of its own each time, so it is
            // told by what it matches.
            const set = changedIn(after).map(part => part.pin);
            for (const [index, part] of parts.entries()) {
              if (!(passwords && pin && "pin" in part)) continue;
              const now = String(set[index]);
              expect(await verifyPassword(pin, now)).toBe(true);
              expect(await verifyPassword(PASSWORDS.pin, now)).toBe(false);
              part.pin = now;
            }
            expect(after).toEqual(expected);
          },
          WRITES_ANEW
        );

        it.runIf(passwords)(
          "ask for a row's id where a row that holds a password changes without it",
          async () => {
            const before = await asWritten();
            const { item } = await ask(OWNER, "GET", "en");
            const card = item.card as Doc & { footerLinks: Doc[] };
            const withoutIds = (change: Doc) => ({
              card: {
                ...card,
                footerLinks: card.footerLinks.map(
                  ({ id: _id, ...row }, index) =>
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
          },
          WRITES_ANEW
        );
      }
    );
  }
);

/**
 * The stored parts of a card's own groups and of one row of each repeater: what
 * every language shares of each, and the text of one language where that is
 * apart.
 */
function storedParts(
  document: Doc,
  at: { card: string; rows: unknown[]; language: string }
): Doc[] {
  const { card, rows, language } = at;
  return [`fg_card ${card}`, `fg_card ${card} ${language}`].flatMap(prefix =>
    [
      ...GROUPS.map(name => document[`${prefix} ${name}`]),
      ...REPEATERS.map((name, index) => {
        const held = document[`${prefix} ${name}`];
        return Array.isArray(held)
          ? (held as Doc[]).find(each => each.id === rows[index])
          : (held as Doc | undefined)?.[String(rows[index])];
      }),
    ].filter(Boolean)
  ) as Doc[];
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
        withoutRowIds(held, [...REPEATERS, "sideLinks"].includes(key)),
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

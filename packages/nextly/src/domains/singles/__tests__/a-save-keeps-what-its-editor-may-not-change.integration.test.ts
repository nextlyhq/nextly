/**
 * A save keeps every value its editor may see but not change, inside groups and lists too.
 *
 * A group or a list is written whole, so a value a rule takes out of the save has to be put back
 * from what is stored. Where a site keeps its texts per language, a container's own row holds its
 * structure and the language's row its text: put back from the first alone, the text was lost. An
 * entry stands beside the Single, since both are saved by the same rule.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;

const SINGLE = "imprint";
const ENTRIES = "imprints";
const EDITOR = { id: "bea" };
/** The one person who may change what the editor may not. */
const OWNER = { id: "ada" };

/** What its editor may see and not change: a translated text, a shared one and a number. */
const kept = () => {
  const access = {
    update: ({ user }: { user?: unknown }) =>
      (user as { id?: string } | null | undefined)?.id === OWNER.id,
  };
  return [
    text({ name: "fixed", access }),
    text({ name: "code", localized: false, access }),
    number({ name: "weight", access }),
  ];
};

const fields = () => [
  text({ name: "title" }),
  group({ name: "terms", fields: [text({ name: "label" }), ...kept()] }),
  repeater({ name: "items", fields: [text({ name: "label" }), ...kept()] }),
  group({
    name: "box",
    fields: [
      text({ name: "label" }),
      group({ name: "inside", fields: [text({ name: "label" }), ...kept()] }),
      repeater({ name: "lines", fields: [text({ name: "label" }), ...kept()] }),
      fieldGroup({ name: "card", component: "notice" }),
    ],
  }),
];

const keptIn = (tag: string) => ({
  fixed: `fixed ${tag}`,
  code: "K",
  weight: 3,
});
const stored = (tag: string): Doc => {
  const level = { label: `label ${tag}`, ...keptIn(tag) };
  return {
    title: `title ${tag}`,
    terms: level,
    items: [{ id: "r1", ...level }],
    box: {
      label: `label ${tag}`,
      inside: level,
      lines: [{ id: "l1", ...level }],
      card: { _componentType: "notice", ...level },
    },
  };
};

/** `value` with the label of every container changed, and what the editor may not change left out. */
function edited(value: unknown, withKept: boolean): unknown {
  if (Array.isArray(value)) return value.map(one => edited(one, withKept));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => withKept || !["fixed", "code", "weight"].includes(key))
      .map(([key, one]) => [
        key,
        key === "label" ? `${String(one)} edited` : edited(one, withKept),
      ])
  );
}

/** Every value kept from the editor in `doc`, by its path. */
function keptValues(doc: unknown, path = ""): Record<string, unknown> {
  if (typeof doc !== "object" || doc === null) return {};
  return Object.entries(doc).reduce<Record<string, unknown>>(
    (found, [key, value]) =>
      ["fixed", "code", "weight"].includes(key)
        ? { ...found, [`${path}${key}`]: value }
        : { ...found, ...keptValues(value, `${path}${key}.`) },
    {}
  );
}

describeEachDialect("what an editor may not change", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each(["a Single", "an entry"] as const)("%s", kind => {
      async function boot(site: { translated: boolean; drafts?: boolean }) {
        const { translated, drafts = false } = site;
        const options = {
          localized: translated,
          fields: fields(),
          ...(drafts ? { status: true, versions: { drafts: true } } : {}),
        };
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          fieldGroups: [
            defineFieldGroup({
              slug: "notice",
              fields: [text({ name: "label" }), ...kept()],
            }),
          ],
          singles: [defineSingle({ slug: SINGLE, ...options })],
          collections: [defineCollection({ slug: ENTRIES, ...options })],
          ...(translated
            ? { localization: { locales: ["en", "es"], defaultLocale: "en" } }
            : {}),
        });
        const { nextly } = t;
        for (const { id: who } of [EDITOR, OWNER]) {
          await userWhoMay(t, who, "update", [SINGLE, ENTRIES]);
          await grantTo(t, who, "read", [SINGLE, ENTRIES]);
          if (drafts) await grantTo(t, who, "publish", [SINGLE, ENTRIES]);
        }
        const live = drafts ? { status: "published" } : {};
        const languages = translated ? ["en", "es"] : [undefined];
        let id = "";
        for (const locale of languages) {
          const data = { ...stored(locale ?? "en"), ...live };
          if (kind === "a Single") {
            await nextly.updateSingle({
              slug: SINGLE,
              locale,
              data: { ...data, _overwrite: true },
            });
          } else if (id === "") {
            const created = await nextly.create({
              collection: ENTRIES,
              locale,
              data,
            });
            id = (created.item as { id: string }).id;
          } else {
            await nextly.update({
              collection: ENTRIES,
              id,
              locale,
              data: { ...data, _overwrite: true },
            });
          }
        }
        const as = (user: typeof EDITOR) => ({ user, overrideAccess: false });
        const asEditor = as(EDITOR);
        const read = async (locale: string | undefined, more: Doc = {}) =>
          (kind === "a Single"
            ? await nextly.findSingle({ slug: SINGLE, locale, ...more })
            : await nextly.findByID({
                collection: ENTRIES,
                id,
                locale,
                ...more,
              })) as Doc;
        const save = (
          locale: string | undefined,
          data: Doc,
          user: typeof EDITOR = EDITOR
        ) =>
          kind === "a Single"
            ? nextly.updateSingle({
                slug: SINGLE,
                locale,
                data: { ...data, _overwrite: true },
                ...as(user),
              })
            : nextly.update({
                collection: ENTRIES,
                id,
                locale,
                data: { ...data, _overwrite: true },
                ...as(user),
              });
        /** The containers as the editor's own read gives them, as the form sends them back. */
        const sent = async (locale: string | undefined, withKept: boolean) => {
          const shown = await read(locale, asEditor);
          const { terms, items, box } = shown;
          return {
            title: "title edited",
            ...(edited({ terms, items, box }, withKept) as Doc),
          };
        };
        return { read, save, sent, languages };
      }

      it.each([
        ["of a site without languages", false, undefined],
        ["in the default language", true, "en"],
        ["in another language", true, "es"],
      ] as const)(
        "stays as stored in every container when a save %s sends it back",
        async (_what, translated, locale) => {
          const { read, save, sent, languages } = await boot({ translated });

          await save(locale, await sent(locale, true));

          const after = await read(locale);
          expect(keptValues(after)).toEqual(keptValues(stored(locale ?? "en")));
          expect(after).toMatchObject({
            title: "title edited",
            terms: { label: `label ${locale ?? "en"} edited` },
            items: [{ label: `label ${locale ?? "en"} edited` }],
          });
          // The language the save is not in keeps all of its own.
          for (const other of languages.filter(one => one !== locale)) {
            expect(keptValues(await read(other))).toEqual(
              keptValues(stored(other ?? "en"))
            );
          }
        }
      );

      it("stays as stored when the save leaves it out", async () => {
        const { read, save, sent } = await boot({ translated: true });

        await save("es", await sent("es", false));

        expect(keptValues(await read("es"))).toEqual(keptValues(stored("es")));
        expect(keptValues(await read("en"))).toEqual(keptValues(stored("en")));
      });

      it("stays as stored in a held change, and once that is published", async () => {
        const { read, save, sent } = await boot({
          translated: true,
          drafts: true,
        });

        await save("es", await sent("es", true));
        expect(
          keptValues(await read("es", { draft: true, status: "all" }))
        ).toEqual(keptValues(stored("es")));

        await save("es", { status: "published" });
        const after = await read("es");
        expect(keptValues(after)).toEqual(keptValues(stored("es")));
        expect(after).toMatchObject({ title: "title edited" });
        expect(keptValues(await read("en"))).toEqual(keptValues(stored("en")));
      });

      // Somebody who may change the values has an edit of them waiting: the editor's save goes
      // into the same change, and neither undoes that edit nor puts what is live over it.
      it.runIf(kind === "a Single").each([
        ["changed", "by its owner"],
        ["emptied", ""],
      ])(
        "stays as its owner %s it in a waiting change",
        async (_what, fixed) => {
          const { read, save, sent } = await boot({
            translated: true,
            drafts: true,
          });
          const waiting = () => read("es", { draft: true, status: "all" });
          const byOwner = (value: unknown): unknown =>
            JSON.parse(JSON.stringify(value), (key, one: unknown) =>
              key === "fixed" ? fixed : key === "weight" ? 9 : one
            );
          const { terms, items, box } = await waiting();
          await save("es", byOwner({ terms, items, box }) as Doc, OWNER);
          const held = keptValues(await waiting());
          expect(held).not.toEqual(keptValues(stored("es")));

          await save("es", await sent("es", true));

          expect(keptValues(await waiting())).toEqual(held);
          expect(await waiting()).toMatchObject({ title: "title edited" });
        }
      );
    });
  });
});

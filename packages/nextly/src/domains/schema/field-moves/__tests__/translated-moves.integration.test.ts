/**
 * A field whose text is kept for each language, moved into, out of and between groups, keeps every
 * language's text: through the Schema Builder's dialog and through `nextly migrate:create`, on a
 * translated collection, a translated Single, a field group placed directly in a collection, and a
 * collection that is not translated, whose text is kept for each language all the same.
 *
 * Each move is read back through the API, language by language and with the default language's text
 * behind it and without. A second database that held the same entries first is then brought up to
 * the move by `nextly migrate`, taken back by `nextly migrate:down` and up again, and read the same
 * way each time, so what is proved is the file and not the save that wrote it.
 *
 * The entries are the ways a language can have no text beside one that has: no row for it at all, a
 * row holding null, and a row holding an empty text. Copied as JSON null or an empty text of its
 * own, or given a row it did not have, such a language would read as translated.
 *
 * A shared number goes the same way first, on every kind: it shows that the entries, the second
 * database and the way back all work here, so a failure below is the translated move's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../../plugins/test-nextly";

import {
  closeProject,
  COLLECTION,
  FIELD_GROUP,
  group,
  KINDS,
  LOCALES,
  number,
  openProject,
  Project,
  query,
  quoted,
  ROADS,
  text,
  UNTRANSLATED,
  valueAt,
  type Field,
  type Locale,
  type Subject,
} from "./translated-moves-support";

perLanguageStorageSuite();

vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () =>
    (await import("./translated-moves-support")).loadConfigFromTheSuite(),
}));

beforeEach(openProject);
afterEach(closeProject);

/** Two databases, each migrated more than once, take longer on a server than one test's default. */
const TIMEOUT = 180_000;

const SUBTITLE = text("subtitle");
const VIEWS = number("views");

type Place = "row" | "meta" | "seo";

/** The entity with `moved` on its row or in one of its groups, each group keeping other text. */
const fieldsWith = (moved: Field, place: Place): Field[] => [
  ...(place === "row" ? [moved] : []),
  text("note"),
  group("meta", [
    text("tag"),
    number("rank"),
    ...(place === "meta" ? [moved] : []),
  ]),
  group("seo", [
    text("label"),
    number("weight"),
    ...(place === "seo" ? [moved] : []),
  ]),
];

const pathTo = (name: string, place: Place): string[] =>
  place === "row" ? [name] : [place, name];

const WAYS: { way: string; from: Place; to: Place }[] = [
  { way: "into a group", from: "row", to: "meta" },
  { way: "out of a group", from: "meta", to: "row" },
  { way: "from one group to another", from: "meta", to: "seo" },
];

/** What each entry's languages hold; a language left out has no row. */
const ENTRIES: Record<string, Partial<Record<Locale, string | null>>> = {
  both: { en: "Hello", es: "Hola" },
  "no-row": { en: "Only English" },
  "null-text": { en: "Word", es: null },
  "empty-text": { en: "Text", es: "" },
};
/** A Single has one entry. */
const entriesOf = (subject: Subject) =>
  subject.kind === "single" ? ["both"] : Object.keys(ENTRIES);

/** Writes the entries, each language's text at `path` beside text the move leaves alone. */
async function seed(project: Project, path: string[]): Promise<void> {
  for (const entry of entriesOf(project.subject)) {
    for (const locale of LOCALES) {
      const value = ENTRIES[entry][locale];
      if (value === undefined) continue;
      const beside = {
        note: `note ${locale}`,
        meta: { tag: `tag ${locale}`, rank: 1 },
        seo: { label: `label ${locale}`, weight: 2 },
      };
      const [outer, inner] = path;
      const values =
        inner === undefined
          ? { ...beside, [outer]: value }
          : {
              ...beside,
              [outer]: {
                ...beside[outer as "meta" | "seo"],
                [inner]: value,
              },
            };
      await project.write(entry, locale, values);
    }
  }
}

/** Every entry reads its text at `path`, and the text beside it, in each language. */
async function expectEachLanguage(
  project: Project,
  path: string[],
  when: string
): Promise<void> {
  for (const entry of entriesOf(project.subject)) {
    const held = ENTRIES[entry];
    const read = async (locale: Locale, alone: boolean) => {
      const values = await project.read(entry, locale, alone);
      return {
        moved: valueAt(values, path),
        tag: valueAt(values, ["meta", "tag"]),
        rank: valueAt(values, ["meta", "rank"]),
        label: valueAt(values, ["seo", "label"]),
      };
    };
    const beside = (locale: Locale) => ({
      tag: `tag ${locale}`,
      rank: 1,
      label: `label ${locale}`,
    });
    const named = `${entry}, ${when}`;
    // A language with no row of its own reads the default one's text beside the field too.
    const rows = held.es === undefined;
    expect(await read("en", false), `en ${named}`).toEqual({
      moved: held.en,
      ...beside("en"),
    });
    expect(await read("es", false), `es ${named}`).toEqual({
      moved: held.es || held.en,
      ...beside(rows ? "en" : "es"),
    });
    expect(await read("es", true), `es alone ${named}`).toEqual({
      moved: held.es || null,
      ...(rows ? { tag: null, rank: 1, label: null } : beside("es")),
    });
  }
}

/** Which languages have a row in the translations table, for each entry's own row, sorted. */
async function languageRows(project: Project): Promise<string[]> {
  const q = quoted(project.dialect);
  const rows = await query<{ parent: string; locale: string }>(
    project.t,
    `SELECT ${q("_parent")} AS parent, ${q("_locale")} AS locale FROM ${q(project.translations)}`
  );
  return rows.map(({ parent, locale }) => `${parent} ${locale}`).sort();
}

/** Whether the translations table keeps the field in a column of its own, on its row or not. */
async function expectColumns(
  project: Project,
  place: Place,
  when: string
): Promise<void> {
  const { main, translations } = await project.columns();
  expect(translations.includes("subtitle"), when).toBe(place === "row");
  // Both groups keep text of their own, so their columns stand throughout.
  expect(translations, when).toEqual(expect.arrayContaining(["meta", "seo"]));
  expect(main, when).not.toContain("subtitle");
}

/** The move, the second database brought up to it, back and up again, each read back whole. */
async function movesAndReplays(
  dialect: TestDialect,
  road: (typeof ROADS)[number],
  subject: Subject,
  { from, to }: { from: Place; to: Place }
): Promise<void> {
  const before = fieldsWith(SUBTITLE, from);
  const after = fieldsWith(SUBTITLE, to);
  const old = pathTo("subtitle", from);
  const now = pathTo("subtitle", to);

  const first = await Project.create(road, dialect, subject, before);
  await seed(first, old);
  await expectEachLanguage(first, old, "before the move");
  const rows = await languageRows(first);

  await first.moved(after, [{ from: old, to: now }]);

  await expectEachLanguage(first, now, "after the move");
  await expectColumns(first, to, "after the move");
  expect(await languageRows(first)).toEqual(rows);

  const second = await first.deployed(before);
  await seed(second, old);
  await expectEachLanguage(second, old, "before nextly migrate");
  const deployed = await languageRows(second);

  const up = await second.migrateTo(after);
  expect(up.ok, up.said).toBe(true);
  await expectColumns(second, to, "after nextly migrate");
  await expectEachLanguage(second, now, "after nextly migrate");

  const down = await second.rollBackTo(before, first.changes());
  expect(down.ok, down.said).toBe(true);
  await expectColumns(second, from, "after nextly migrate:down");
  await expectEachLanguage(second, old, "after nextly migrate:down");

  const again = await second.migrateTo(after);
  expect(again.ok, again.said).toBe(true);
  await expectEachLanguage(second, now, "after the second nextly migrate");
  expect(await languageRows(second)).toEqual(deployed);
}

const EVERY_KIND = [
  ...KINDS,
  { named: "a collection that is not translated", subject: UNTRANSLATED },
];

describe.each(getConfiguredTestDialects())(
  "a field kept for each language, moved with every language's text (%s)",
  dialect => {
    describe.each(ROADS)("through %s", road => {
      describe.each(EVERY_KIND)("on $named", ({ subject }) => {
        it.each(WAYS)(
          "$way: each language's text, replayed up, down and up again on a second database",
          { timeout: TIMEOUT },
          way => movesAndReplays(dialect, road, subject, way)
        );
      });

      it.each([
        { named: "a collection that is not translated", subject: UNTRANSLATED },
        { named: "a field group placed directly", subject: FIELD_GROUP },
      ])(
        "a shared number of $named goes into a group and back, replayed the same way",
        { timeout: TIMEOUT },
        async ({ subject }) => {
          const before = fieldsWith(VIEWS, "row");
          const after = fieldsWith(VIEWS, "meta");
          const first = await Project.create(road, dialect, subject, before);
          await first.write("both", "en", { views: 7, note: "n" });

          await first.moved(after, [
            { from: ["views"], to: ["meta", "views"] },
          ]);
          expect(
            valueAt(await first.read("both", "es"), ["meta", "views"])
          ).toBe(7);

          const second = await first.deployed(before);
          await second.write("both", "en", { views: 8, note: "n" });
          const up = await second.migrateTo(after);
          expect(up.ok, up.said).toBe(true);
          expect(
            valueAt(await second.read("both", "es"), ["meta", "views"])
          ).toBe(8);

          const down = await second.rollBackTo(before, first.changes());
          expect(down.ok, down.said).toBe(true);
          expect((await second.read("both", "es")).views).toBe(8);

          const again = await second.migrateTo(after);
          expect(again.ok, again.said).toBe(true);
          expect(
            valueAt(await second.read("both", "es"), ["meta", "views"])
          ).toBe(8);
        }
      );

      it("a shared number of a translated collection goes into a group", async () => {
        const project = await Project.create(
          road,
          dialect,
          COLLECTION,
          fieldsWith(VIEWS, "row")
        );
        await project.write("both", "en", { views: 7, note: "en" });
        await project.write("both", "es", { note: "es" });

        await project.moved(fieldsWith(VIEWS, "meta"), [
          { from: ["views"], to: ["meta", "views"] },
        ]);

        for (const locale of LOCALES) {
          const values = await project.read("both", locale);
          expect(valueAt(values, ["meta", "views"]), locale).toBe(7);
          expect(values.note, locale).toBe(locale);
        }
      });
    });
  }
);

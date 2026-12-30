/**
 * What the groups on either side of a translated field's move hold, and what of it the move keeps,
 * shows or hides, through the Schema Builder's dialog and through `nextly migrate:create`:
 *
 * - a group that keeps no text before the move, whose column in the translations table is made for
 *   it, and one that keeps none after it, whose column goes with nothing of it lost;
 * - a group no entry has filled in, and one inside it: the group's own value is NULL there, and a
 *   group that is NULL reads as nothing at all, however much text the translations table holds;
 * - a language whose text was null or empty, which must go on reading as untranslated;
 * - text still in the group's own value, where it was before a group kept its text apart. It reads
 *   in every language that has none of its own, so it must arrive with the default language's. Where the
 *   config names no default language, nothing says whose it is, and the file stops only on a
 *   database that holds such text;
 * - text left under the moved field's name by a field once there, which must not come back;
 * - values a copy would change: long and quoted text, a date, a rich text, and text too long for
 *   the column it moves out to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import {
  closeProject,
  COLLECTION,
  declareNoLanguages,
  files,
  group,
  idOf,
  LOCALES,
  migrateResolve,
  number,
  openProject,
  overviewOf,
  parsed,
  Project,
  query,
  quoted,
  ROADS,
  text,
  UNTRANSLATED,
  untouched,
  valueAt,
  wentWell,
  type Field,
  type Locale,
  type Move,
  type Values,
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
const INTO_META: Move = { from: ["subtitle"], to: ["meta", "subtitle"] };
const OUT_OF_META: Move = { from: ["meta", "subtitle"], to: ["subtitle"] };

/** One value of each entry, in one language: null where the entry reads none there. */
async function reads(
  project: Project,
  path: string[],
  entries: readonly string[],
  locale: Locale,
  alone = false
): Promise<Values> {
  const out: Values = {};
  for (const entry of entries) {
    out[entry] = valueAt(await project.read(entry, locale, alone), path);
  }
  return out;
}

/** The entry's stored group: its own value, and each language's text of it, as the tables hold it. */
async function storedGroup(
  project: Project,
  entry: string,
  column: string
): Promise<{ own: unknown; texts: Values }> {
  const q = quoted(project.dialect);
  const id = await idOf(project.t, project.subject, entry);
  const [own] = await query<{ value: unknown }>(
    project.t,
    `SELECT ${q(column)} AS value FROM ${q(project.subject.table)} WHERE ${q("id")} = '${id}'`
  );
  const rows = await query<{ locale: string; value: unknown }>(
    project.t,
    `SELECT ${q("_locale")} AS locale, ${q(column)} AS value FROM ${q(project.translations)} WHERE ${q("_parent")} = '${id}'`
  );
  return {
    own: parsed(own?.value ?? null),
    texts: Object.fromEntries(
      rows.map(({ locale, value }) => [locale, parsed(value)])
    ),
  };
}

/**
 * Writes `json` straight into the entry's group: in its own value, or in one language's text, as a
 * release from before the group kept its text apart, or a field since taken out of it, left it.
 */
async function plant(
  project: Project,
  entry: string,
  column: string,
  json: Values,
  locale?: Locale
): Promise<void> {
  const q = quoted(project.dialect);
  const id = await idOf(project.t, project.subject, entry);
  const value = `'${JSON.stringify(json)}'${project.dialect === "postgresql" ? "::jsonb" : ""}`;
  await query(
    project.t,
    locale === undefined
      ? `UPDATE ${q(project.subject.table)} SET ${q(column)} = ${value} WHERE ${q("id")} = '${id}'`
      : `UPDATE ${q(project.translations)} SET ${q(column)} = ${value} WHERE ${q("_parent")} = '${id}' AND ${q("_locale")} = '${locale}'`
  );
}

describe.each(getConfiguredTestDialects())(
  "the groups a field kept for each language moves between (%s)",
  dialect => {
    describe("where the config declares no default language", () => {
      const before = [text("note"), group("meta", [text("tag"), SUBTITLE])];
      const after = [text("note"), SUBTITLE, group("meta", [text("tag")])];

      /** The move's file, and a database of two entries it is deployed to. */
      async function deployedWithout(): Promise<Project> {
        declareNoLanguages();
        const project = await Project.create(
          "migrate:create",
          dialect,
          UNTRANSLATED,
          before
        );
        await project.moved(after, [OUT_OF_META]);
        const second = await project.deployed(before);
        await second.write("held", "en", { meta: { subtitle: "Hello" } });
        await second.write("empty", "en", { note: "n" });
        return second;
      }

      it("out of a group, text still in the group's own value stops the file before it changes anything, naming the field", async () => {
        const second = await deployedWithout();
        // Text of no language's own, which nothing here says whose it is.
        await plant(second, "empty", "meta", { subtitle: "Left" });
        const start = await untouched(second);

        const up = await second.migrateTo(after);

        expect(up.ok).toBe(false);
        expect(up.said).toContain("subtitle");
        expect(await untouched(second)).toEqual(start);

        // It was the text alone that stopped it: with that gone, the same file runs.
        await plant(second, "empty", "meta", {});
        if (dialect === "mysql") {
          wentWell(
            await migrateResolve(second.db, second.declared, {
              failedCleanup: files().at(-1) ?? "",
            })
          );
        }
        const again = await second.migrateTo(after);
        expect(again.ok, again.said).toBe(true);
        expect((await second.read("held", "en")).subtitle).toBe("Hello");
      });

      it("out of a group, the file runs where there is none", async () => {
        const second = await deployedWithout();
        const up = await second.migrateTo(after);
        expect(up.ok, up.said).toBe(true);
        expect((await second.read("held", "en")).subtitle).toBe("Hello");
        expect((await second.read("empty", "en")).subtitle).toBeNull();
      });
    });

    describe.each(ROADS)("through %s", road => {
      it(
        "into a group with no text before: its language column is made once for every field moved there, and gone again on the way back",
        { timeout: TIMEOUT },
        async () => {
          const before = [
            SUBTITLE,
            text("tagline"),
            number("views"),
            group("meta", [number("rank")]),
          ];
          const after = [
            group("meta", [
              number("rank"),
              SUBTITLE,
              text("tagline"),
              number("views"),
            ]),
          ];
          const moves = ["subtitle", "tagline", "views"].map(name => ({
            from: [name],
            to: ["meta", name],
          }));
          const seed = async (project: Project) => {
            await project.write("filled", "en", {
              subtitle: "Hello",
              tagline: "Line",
              views: 3,
              meta: { rank: 1 },
            });
            await project.write("filled", "es", {
              subtitle: "Hola",
              tagline: "Texto",
            });
            // An entry that never filled the group in.
            await project.write("unfilled", "en", { subtitle: "Hi" });
          };
          const project = await Project.create(
            road,
            dialect,
            COLLECTION,
            before
          );
          await seed(project);
          expect((await project.columns()).translations).not.toContain("meta");

          await project.moved(after, moves);

          const { main, translations } = await project.columns();
          expect(translations).toContain("meta");
          expect(translations).not.toEqual(
            expect.arrayContaining(["subtitle"])
          );
          expect(translations).not.toContain("tagline");
          expect(main).not.toContain("views");
          expect((await project.read("filled", "en")).meta).toEqual({
            rank: 1,
            views: 3,
            subtitle: "Hello",
            tagline: "Line",
          });
          expect((await project.read("filled", "es")).meta).toEqual({
            rank: 1,
            views: 3,
            subtitle: "Hola",
            tagline: "Texto",
          });
          expect(
            valueAt(await project.read("unfilled", "en"), ["meta", "subtitle"])
          ).toBe("Hi");

          const second = await project.deployed(before);
          await seed(second);
          const up = await second.migrateTo(after);
          expect(up.ok, up.said).toBe(true);
          expect((await second.read("filled", "es")).meta).toMatchObject({
            subtitle: "Hola",
            tagline: "Texto",
          });
          const down = await second.rollBackTo(before, project.changes());
          expect(down.ok, down.said).toBe(true);
          expect((await second.columns()).translations).not.toContain("meta");
          expect(await second.read("filled", "es")).toMatchObject({
            subtitle: "Hola",
            tagline: "Texto",
            views: 3,
            meta: { rank: 1 },
          });
          expect(await second.read("unfilled", "en")).toMatchObject({
            subtitle: "Hi",
            meta: null,
          });
        }
      );

      it(
        "out of a group with no text after: its language column goes, its shared values stay, and both are back on the way back",
        { timeout: TIMEOUT },
        async () => {
          const before = [
            text("note"),
            group("meta", [number("rank"), SUBTITLE]),
          ];
          const after = [
            text("note"),
            SUBTITLE,
            group("meta", [number("rank")]),
          ];
          const seed = async (project: Project) => {
            await project.write("filled", "en", {
              meta: { rank: 1, subtitle: "Hello" },
            });
            await project.write("filled", "es", {
              meta: { rank: 1, subtitle: "Hola" },
            });
            await project.write("text-only", "en", {
              meta: { subtitle: "Hi" },
            });
          };
          const project = await Project.create(
            road,
            dialect,
            COLLECTION,
            before
          );
          await seed(project);
          expect((await project.columns()).translations).toContain("meta");

          await project.moved(after, [OUT_OF_META]);

          const { translations } = await project.columns();
          expect(translations).toContain("subtitle");
          expect(translations).not.toContain("meta");
          expect(await project.read("filled", "en")).toMatchObject({
            subtitle: "Hello",
            meta: { rank: 1 },
          });
          expect(await project.read("filled", "es")).toMatchObject({
            subtitle: "Hola",
            meta: { rank: 1 },
          });
          expect((await project.read("text-only", "en")).subtitle).toBe("Hi");

          const second = await project.deployed(before);
          await seed(second);
          const up = await second.migrateTo(after);
          expect(up.ok, up.said).toBe(true);
          expect((await second.columns()).translations).not.toContain("meta");
          const down = await second.rollBackTo(before, project.changes());
          expect(down.ok, down.said).toBe(true);
          expect((await second.columns()).translations).toContain("meta");
          expect((await second.read("filled", "es")).meta).toEqual({
            rank: 1,
            subtitle: "Hola",
          });
          expect((await second.read("text-only", "en")).meta).toMatchObject({
            subtitle: "Hi",
          });
        }
      );

      it("into a group inside a group, where an entry has filled in neither, or only the outer one: every text is read", async () => {
        const inner = (...more: Field[]) =>
          group("inner", [number("depth"), ...more]);
        const project = await Project.create(road, dialect, COLLECTION, [
          SUBTITLE,
          group("meta", [text("tag"), number("rank"), inner()]),
        ]);
        const entries = ["neither", "outer", "both"];
        await project.write("neither", "en", { subtitle: "N" });
        await project.write("neither", "es", { subtitle: "N-es" });
        await project.write("outer", "en", {
          subtitle: "O",
          meta: { rank: 1, tag: "t" },
        });
        await project.write("outer", "es", { subtitle: "O-es" });
        await project.write("both", "en", {
          subtitle: "B",
          meta: { rank: 2, tag: "t", inner: { depth: 3 } },
        });
        await project.write("both", "es", { subtitle: "B-es" });
        // The case this is about: a group holding NULL, which reads as nothing.
        expect((await storedGroup(project, "neither", "meta")).own).toBeNull();

        await project.moved(
          [group("meta", [text("tag"), number("rank"), inner(SUBTITLE)])],
          [{ from: ["subtitle"], to: ["meta", "inner", "subtitle"] }]
        );

        const path = ["meta", "inner", "subtitle"];
        expect(await reads(project, path, entries, "en")).toEqual({
          neither: "N",
          outer: "O",
          both: "B",
        });
        expect(await reads(project, path, entries, "es")).toEqual({
          neither: "N-es",
          outer: "O-es",
          both: "B-es",
        });
        expect((await project.read("both", "en")).meta).toMatchObject({
          rank: 2,
          tag: "t",
          inner: { depth: 3 },
        });
      });

      it("a language whose only text was null or empty still reads as untranslated, into the group and back out", async () => {
        const before = [SUBTITLE, group("meta", [text("tag"), number("rank")])];
        const after = [group("meta", [text("tag"), number("rank"), SUBTITLE])];
        const project = await Project.create(road, dialect, COLLECTION, before);
        const entries = ["null-only", "empty-only", "translated"];
        for (const entry of entries) {
          await project.write(entry, "en", { subtitle: "English" });
        }
        await project.write("null-only", "es", { subtitle: null });
        await project.write("empty-only", "es", { subtitle: "" });
        await project.write("translated", "es", { subtitle: "Español" });
        const translated = async () => {
          const out: Values = {};
          for (const entry of entries) {
            out[entry] = (await overviewOf(project, entry)).es?.translated;
          }
          return out;
        };
        const start = {
          "null-only": false,
          "empty-only": false,
          translated: true,
        };
        expect(await translated()).toEqual(start);

        await project.moved(after, [INTO_META]);
        expect(await translated()).toEqual(start);
        // No text is stored as none, never as an empty group or a null in one.
        expect(
          (await storedGroup(project, "null-only", "meta")).texts.es
        ).toBeNull();
        expect(
          (await storedGroup(project, "empty-only", "meta")).texts.es
        ).toBeNull();

        await project.moved(before, [OUT_OF_META]);
        expect(await translated()).toEqual(start);
        expect(
          (await storedGroup(project, "translated", "meta")).texts.es
        ).toBeNull();
      });

      it("out of a group inside a group, its only text: the outer group holds no text of that language after", async () => {
        const project = await Project.create(road, dialect, COLLECTION, [
          text("note"),
          group("meta", [
            text("tag"),
            group("inner", [number("depth"), SUBTITLE]),
          ]),
        ]);
        await project.write("one", "en", {
          meta: { inner: { depth: 1, subtitle: "Hello" } },
        });
        await project.write("one", "es", {
          meta: { inner: { depth: 1, subtitle: "Hola" } },
        });

        await project.moved(
          [
            text("note"),
            SUBTITLE,
            group("meta", [text("tag"), group("inner", [number("depth")])]),
          ],
          [{ from: ["meta", "inner", "subtitle"], to: ["subtitle"] }]
        );

        expect((await project.read("one", "es")).subtitle).toBe("Hola");
        const { own, texts } = await storedGroup(project, "one", "meta");
        expect(own).toEqual({ inner: { depth: 1 } });
        // An empty group left behind would count as this language's text of the outer one.
        expect(texts).toEqual({ en: null, es: null });
      });

      describe("text still in the group's own value", () => {
        const META = group("meta", [text("tag"), number("rank"), SUBTITLE]);
        const SEO = group("seo", [text("label")]);
        const LEFT = ["blank", "no-row", "own"];

        /** Three entries with text left there: the default language's own blank, not there, or held. */
        async function seedLeftover(project: Project): Promise<void> {
          const q = quoted(project.dialect);
          for (const entry of LEFT) {
            await project.write(entry, "en", {
              meta: { rank: 1, subtitle: entry === "own" ? "Own" : null },
            });
            await plant(project, entry, "meta", {
              rank: 1,
              subtitle: `Left ${entry}`,
            });
          }
          await project.write("own", "es", {
            meta: { rank: 1, subtitle: "Propio" },
          });
          // The save wrote the group's own value again.
          await plant(project, "own", "meta", {
            rank: 1,
            subtitle: "Left own",
          });
          const id = await idOf(project.t, project.subject, "no-row");
          await query(
            project.t,
            `DELETE FROM ${q(project.translations)} WHERE ${q("_parent")} = '${id}'`
          );
        }
        const READ = {
          en: { blank: "Left blank", "no-row": "Left no-row", own: "Own" },
          es: { blank: "Left blank", "no-row": "Left no-row", own: "Propio" },
        };

        it.each([
          {
            way: "out of it",
            fields: [
              SUBTITLE,
              group("meta", [text("tag"), number("rank")]),
              SEO,
            ],
            to: ["subtitle"],
          },
          {
            way: "into another group",
            fields: [
              group("meta", [text("tag"), number("rank")]),
              group("seo", [text("label"), SUBTITLE]),
            ],
            to: ["seo", "subtitle"],
          },
        ])(
          "$way: it reads as it did in each language, and is left in neither place",
          async ({ fields, to }) => {
            const project = await Project.create(road, dialect, COLLECTION, [
              META,
              SEO,
            ]);
            await seedLeftover(project);
            for (const locale of LOCALES) {
              expect(
                await reads(project, ["meta", "subtitle"], LEFT, locale),
                `${locale} before`
              ).toEqual(READ[locale]);
            }

            await project.moved(fields, [{ from: ["meta", "subtitle"], to }]);

            for (const locale of LOCALES) {
              expect(await reads(project, to, LEFT, locale), locale).toEqual(
                READ[locale]
              );
            }
            for (const entry of LEFT) {
              expect(
                (await storedGroup(project, entry, "meta")).own,
                entry
              ).toEqual({ rank: 1 });
            }
          }
        );
      });

      it("into a group: text a field once there left under the same name does not come back", async () => {
        const project = await Project.create(road, dialect, COLLECTION, [
          SUBTITLE,
          group("meta", [text("tag"), number("rank")]),
        ]);
        for (const entry of ["none", "some"]) {
          await project.write(entry, "en", {
            subtitle: entry === "some" ? "New" : null,
            meta: { rank: 1, tag: "t" },
          });
          await project.write(entry, "es", { meta: { rank: 1, tag: "t-es" } });
          await plant(project, entry, "meta", { rank: 1, subtitle: "Old own" });
          for (const locale of LOCALES) {
            await plant(
              project,
              entry,
              "meta",
              { tag: `t-${locale}`, subtitle: `Old ${locale}` },
              locale
            );
          }
        }

        await project.moved(
          [group("meta", [text("tag"), number("rank"), SUBTITLE])],
          [INTO_META]
        );

        const entries = ["none", "some"];
        const path = ["meta", "subtitle"];
        expect(await reads(project, path, entries, "en")).toEqual({
          none: null,
          some: "New",
        });
        expect(await reads(project, path, entries, "es")).toEqual({
          none: null,
          some: "New",
        });
        expect(await reads(project, path, entries, "es", true)).toEqual({
          none: null,
          some: null,
        });
        expect(
          await reads(project, ["meta", "tag"], entries, "es", true)
        ).toEqual({ none: "t-es", some: "t-es" });
      });

      it("out of a group, onto the column a deleted field left in the translations table: the column is taken, its old text is not shown", async () => {
        const before = [text("note"), group("meta", [text("tag"), SUBTITLE])];
        const after = [text("note"), SUBTITLE, group("meta", [text("tag")])];
        const project = await Project.create(road, dialect, COLLECTION, before);
        await project.moved(after, [OUT_OF_META]);

        const second = await project.deployed(before);
        const q = quoted(dialect);
        await second.write("text", "en", { meta: { subtitle: "Hello" } });
        await second.write("text", "es", { note: "n" });
        await second.write("none", "en", { note: "n" });
        await query(
          second.t,
          `ALTER TABLE ${q(second.translations)} ADD COLUMN ${q("subtitle")} ${dialect === "mysql" ? "VARCHAR(255)" : "TEXT"}`
        );
        await query(
          second.t,
          `UPDATE ${q(second.translations)} SET ${q("subtitle")} = 'Deleted long ago'`
        );

        const up = await second.migrateTo(after);
        expect(up.ok, up.said).toBe(true);

        const entries = ["text", "none"];
        expect(await reads(second, ["subtitle"], entries, "en")).toEqual({
          text: "Hello",
          none: null,
        });
        expect(await reads(second, ["subtitle"], entries, "es", true)).toEqual({
          text: null,
          none: null,
        });
      });

      it("keeps each value as it was: long and quoted text, text that reads as JSON, a rich text, a date, and names in camel case", async () => {
        // A config names fields in camel case, whose column is not their name; the Schema Builder
        // takes names in snake case alone.
        const named = (camel: string) =>
          road === "migrate:create"
            ? camel
            : camel.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
        const [title, day, meta] = ["pageTitle", "eventDay", "pageMeta"].map(
          named
        );
        const moving: Field[] = [
          text(title),
          { name: "body", type: "textarea" },
          { name: "story", type: "richText" },
          { name: day, type: "date", localized: true },
        ];
        const story = (words: string) => ({
          root: {
            type: "root",
            children: [
              { type: "paragraph", children: [{ type: "text", text: words }] },
            ],
          },
        });
        const written: Record<Locale, Values> = {
          en: {
            [title]: `It's "quoted" \\ and 100% 🎉`,
            body: "line one\nline two\t".repeat(400),
            story: story("In English"),
            [day]: "2026-07-17T10:00:00.000Z",
          },
          es: {
            [title]: '{"a":"null"}',
            body: "null",
            story: story("En español"),
            [day]: "2026-07-18T22:30:00.000Z",
          },
        };
        const held = (values: Values) =>
          Object.fromEntries(
            moving.map(({ name }) => {
              const value = values[name as string];
              return [
                name,
                name === day ? new Date(value as string).toISOString() : value,
              ];
            })
          );
        const row = [...moving, group(meta, [text("tag")])];
        const grouped = [group(meta, [text("tag"), ...moving])];
        const names = moving.map(({ name }) => name as string);
        const project = await Project.create(road, dialect, COLLECTION, row);
        for (const locale of LOCALES) {
          await project.write("one", locale, written[locale]);
        }
        const start = {
          en: held(await project.read("one", "en")),
          es: held(await project.read("one", "es")),
        };
        expect(start.es).toMatchObject({
          [title]: '{"a":"null"}',
          body: "null",
          [day]: "2026-07-18T22:30:00.000Z",
        });

        await project.moved(
          grouped,
          names.map(name => ({ from: [name], to: [meta, name] }))
        );
        for (const locale of LOCALES) {
          const values = await project.read("one", locale);
          expect(held(values[meta] as Values), locale).toEqual(start[locale]);
        }

        await project.moved(
          row,
          names.map(name => ({ from: [meta, name], to: [name] }))
        );
        for (const locale of LOCALES) {
          expect(held(await project.read("one", locale)), locale).toEqual(
            start[locale]
          );
        }
      });

      it("a required field moves out, and in, where only the default language has a value", async () => {
        const required = text("subtitle", { required: true });
        const row = [required, group("meta", [text("tag")])];
        const grouped = [group("meta", [text("tag"), required])];
        const project = await Project.create(
          road,
          dialect,
          COLLECTION,
          grouped
        );
        await project.write("one", "en", { meta: { subtitle: "Hello" } });

        await project.moved(row, [OUT_OF_META]);
        expect((await project.read("one", "es")).subtitle).toBe("Hello");
        expect((await project.read("one", "es", true)).subtitle).toBeNull();

        await project.moved(grouped, [INTO_META]);
        expect(
          valueAt(await project.read("one", "es"), ["meta", "subtitle"])
        ).toBe("Hello");
      });

      it("out of a group, text longer than its new column is never cut: moved whole, or refused with nothing changed", async () => {
        const long = "x".repeat(300);
        const before = [group("meta", [text("tag"), SUBTITLE])];
        const after = [SUBTITLE, group("meta", [text("tag")])];
        const project = await Project.create(road, dialect, COLLECTION, before);
        await project.write("one", "en", { meta: { subtitle: "Short" } });
        await project.write("one", "es", { meta: { subtitle: "Corto" } });
        await plant(project, "one", "meta", { subtitle: long }, "es");
        if (dialect !== "mysql" || road === "the Schema Builder") {
          // Its column holds text of any length: on MySQL only a code-first text column is bounded
          // (255 characters), where the Schema Builder's is unbounded.
          await project.moved(after, [OUT_OF_META]);
          expect((await project.read("one", "es")).subtitle).toBe(long);
          return;
        }
        const columns = await project.columns();
        // The file's own stop, or the save's check before it, names the field; never the message
        // that says such a move waits.
        const refused = await project.move(after, [OUT_OF_META]).catch(String);
        expect(refused).toMatch(/cannot_keep_subtitle|would not keep/);
        await project.restart(before);
        expect(await project.columns()).toEqual(columns);
        expect(
          valueAt(await project.read("one", "es"), ["meta", "subtitle"])
        ).toBe(long);
      });

      it("two fields change groups in one save, each into the other's", async () => {
        const project = await Project.create(road, dialect, COLLECTION, [
          group("meta", [number("rank"), text("one")]),
          group("seo", [number("weight"), text("two")]),
        ]);
        for (const locale of LOCALES) {
          await project.write("entry", locale, {
            meta: { rank: 1, one: `one ${locale}` },
            seo: { weight: 2, two: `two ${locale}` },
          });
        }

        await project.moved(
          [
            group("meta", [number("rank"), text("two")]),
            group("seo", [number("weight"), text("one")]),
          ],
          [
            { from: ["meta", "one"], to: ["seo", "one"] },
            { from: ["seo", "two"], to: ["meta", "two"] },
          ]
        );

        for (const locale of LOCALES) {
          expect(await project.read("entry", locale), locale).toMatchObject({
            meta: { rank: 1, two: `two ${locale}` },
            seo: { weight: 2, one: `one ${locale}` },
          });
        }
      });
    });
  }
);

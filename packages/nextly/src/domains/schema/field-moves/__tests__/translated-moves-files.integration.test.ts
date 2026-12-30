/**
 * What is written, asked, said and recorded around a move of text kept for each language, through
 * the Schema Builder's dialog and through `nextly migrate:create`:
 *
 * - one file carries the move, its language column's change among its statements, and no file for
 *   the translations table repeats it, not even where a group whose column goes and one whose
 *   column comes look like a rename and every rename is accepted;
 * - the column a move drops needs the consent every dropped column needs, and `migrate:check`
 *   names it;
 * - the entity's own table is the same before the file and after it, so the file must be told from
 *   one already applied by running it, and recorded only once it has;
 * - the next change finds the translations table as its files left it;
 * - a pending suggestion, and a translation marked out of date, are kept by the field's old place:
 *   how many a move leaves behind, and for which field, is said before it is made;
 * - a move deletes nothing, so no count of the field's texts can refuse it.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import { TRANSLATION_SOURCES_TABLE } from "../../../../schemas/translation-sources/table-name";
import { TRANSLATION_SUGGESTIONS_TABLE } from "../../../../schemas/translation-suggestions";
import { unitKey, type UnitAddress } from "../../../i18n/pipeline/unit-address";

import {
  closeProject,
  COLLECTION,
  FIELD_GROUP,
  files,
  group,
  HOST,
  idOf,
  LOCALES,
  migrate,
  migrateCheck,
  migrateCreate,
  migrationsDir,
  number,
  openProject,
  overviewOf,
  Project,
  query,
  quoted,
  reviewInBuilder,
  ROADS,
  saveInBuilder,
  text,
  valueAt,
  type Field,
  type Move,
  type Subject,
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

const TIMEOUT = 180_000;

const SUBTITLE = text("subtitle");
const INTO_META: Move = { from: ["subtitle"], to: ["meta", "subtitle"] };
const OUT_OF_META: Move = { from: ["meta", "subtitle"], to: ["subtitle"] };
const meta = (...more: Field[]) =>
  group("meta", [text("tag"), number("rank"), ...more]);
const ROW = [SUBTITLE, text("note"), meta()];
const GROUPED = [text("note"), meta(SUBTITLE)];

/** The UP and DOWN statements of a file. */
function sectionsOf(file: string): { up: string; down: string } {
  const content = readFileSync(join(migrationsDir(), file), "utf-8");
  const [, rest = ""] = content.split("-- UP\n");
  const [up = "", down = ""] = rest.split("-- DOWN\n");
  return { up, down };
}

/** What the ledger holds of `file`: how each attempt ended, and how many statements it ran. */
async function attemptsAt(
  project: Project,
  file: string
): Promise<{ status: string; statements: number }[]> {
  const q = quoted(project.dialect);
  const rows = await query<{ status: string; statements: unknown }>(
    project.t,
    `SELECT ${q("status")}, ${q("statements_executed")} AS statements FROM ${q("nextly_schema_events")} WHERE ${q("event_type")} = 'file_apply' AND ${q("filename")} = '${file}'`
  );
  return rows.map(({ status, statements }) => ({
    status,
    statements: Number(statements ?? 0),
  }));
}

describe.each(getConfiguredTestDialects())(
  "the file of a move of text kept for each language (%s)",
  dialect => {
    describe.each(ROADS)("through %s", road => {
      it.each([
        {
          way: "into a group with no text before",
          before: [text("note"), SUBTITLE, group("meta", [number("rank")])],
          after: [text("note"), group("meta", [number("rank"), SUBTITLE])],
          move: INTO_META,
          added: ["meta"],
          dropped: ["subtitle"],
        },
        {
          way: "out of a group with no text after",
          before: [text("note"), group("meta", [number("rank"), SUBTITLE])],
          after: [text("note"), SUBTITLE, group("meta", [number("rank")])],
          move: OUT_OF_META,
          added: ["subtitle"],
          dropped: ["meta"],
        },
        {
          way: "from a group with no text after to one with none before",
          before: [
            group("meta", [number("rank"), SUBTITLE]),
            group("seo", [number("weight")]),
          ],
          after: [
            group("meta", [number("rank")]),
            group("seo", [number("weight"), SUBTITLE]),
          ],
          move: { from: ["meta", "subtitle"], to: ["seo", "subtitle"] },
          added: ["seo"],
          dropped: ["meta"],
        },
        {
          way: "into a group that keeps other text",
          before: ROW,
          after: GROUPED,
          move: INTO_META,
          added: [],
          dropped: ["subtitle"],
        },
      ])(
        "$way: one file, each language column added and dropped in it once, with every rename accepted",
        async ({ before, after, move, added, dropped }) => {
          const project = await Project.create(
            road,
            dialect,
            COLLECTION,
            before
          );
          const written = new Set(files());

          await project.moved(after, [move], { acceptRenames: true });

          const news = files().filter(file => !written.has(file));
          expect(news).toHaveLength(1);
          const { up, down } = sectionsOf(news[0]);
          const changes = (sql: string, verb: "ADD" | "DROP") =>
            [
              ...sql.matchAll(
                new RegExp(
                  `ALTER TABLE ["\`]${project.translations}["\`] ${verb} COLUMN ["\`](\\w+)["\`]`,
                  "g"
                )
              ),
            ].map(([, column]) => column);
          expect(changes(up, "ADD")).toEqual(added);
          expect(changes(up, "DROP")).toEqual(dropped);
          expect(changes(down, "ADD")).toEqual(dropped);
          expect(changes(down, "DROP")).toEqual(added);
          expect(`${up}${down}`).not.toMatch(/RENAME/i);
        }
      );

      it("migrate:check passes over it, and names the language column it drops", async () => {
        const project = await Project.create(road, dialect, COLLECTION, ROW);
        await project.moved(GROUPED, [INTO_META]);

        const checked = await migrateCheck(project.db, project.declared);

        expect(checked.ok, checked.said).toBe(true);
        expect(checked.said).toMatch(
          new RegExp(
            `DESTRUCTIVE: ${files().at(-1)} \\(UP\\)[^\\n]*column ${project.translations}\\.subtitle`
          )
        );
      });

      it(
        "nextly migrate asks consent for the language column it drops, and runs the file rather than recording it as applied already",
        { timeout: TIMEOUT },
        async () => {
          const project = await Project.create(road, dialect, COLLECTION, ROW);
          await project.moved(GROUPED, [INTO_META]);
          const file = files().at(-1) ?? "";
          const second = await project.deployed(ROW);
          await second.write("one", "en", { subtitle: "Hello" });
          await second.write("one", "es", { subtitle: "Hola" });

          const asked = await migrate(second.db, project.declared, {
            consents: false,
          });
          expect(asked.ok).toBe(false);
          expect(asked.said).toContain(`${project.translations}.subtitle`);
          await second.restart();
          expect((await second.read("one", "es")).subtitle).toBe("Hola");

          const up = await second.migrateTo(GROUPED);
          expect(up.ok, up.said).toBe(true);
          const [attempt, ...others] = await attemptsAt(second, file);
          expect(others).toEqual([]);
          expect(attempt.status).toBe("applied");
          // The stops, the copies and the drop: a file recorded without running holds none.
          expect(attempt.statements).toBeGreaterThan(3);
          expect(
            valueAt(await second.read("one", "es"), ["meta", "subtitle"])
          ).toBe("Hola");
        }
      );

      it("a database that lost the language column by other means is not recorded as past it", async () => {
        const project = await Project.create(road, dialect, COLLECTION, ROW);
        await project.moved(GROUPED, [INTO_META]);
        const file = files().at(-1) ?? "";
        const second = await project.deployed(ROW);
        await second.write("one", "en", { note: "n", meta: { rank: 1 } });
        const q = quoted(dialect);
        await query(
          second.t,
          `ALTER TABLE ${q(second.translations)} DROP COLUMN ${q("subtitle")}`
        );

        const up = await second.migrateTo(GROUPED);

        expect(up.ok).toBe(false);
        expect(
          (await attemptsAt(second, file)).filter(a => a.status === "applied")
        ).toEqual([]);
      });

      it(
        "the next change finds the translations table as it left it, and every file replays",
        { timeout: TIMEOUT },
        async () => {
          const project = await Project.create(road, dialect, COLLECTION, ROW);
          await project.write("one", "es", { subtitle: "Hola" });
          await project.moved(GROUPED, [INTO_META]);
          const later = [...GROUPED, text("summary")];

          await project.moved(later, []);

          expect((await project.columns()).translations).toEqual(
            expect.arrayContaining(["meta", "note", "summary"])
          );
          await project.write("one", "es", { summary: "Resumen" });
          expect(await project.read("one", "es")).toMatchObject({
            summary: "Resumen",
            meta: { subtitle: "Hola" },
          });
          // Read before `migrate:check` and the second database start, which close this connection.
          const { translations } = await project.columns();
          const checked = await migrateCheck(project.db, project.declared);
          expect(checked.ok, checked.said).toBe(true);

          const second = await project.deployed(ROW);
          await second.write("one", "es", { subtitle: "Hola" });
          const up = await second.migrateTo(later);
          expect(up.ok, up.said).toBe(true);
          expect((await second.columns()).translations).toEqual(translations);
          expect(
            valueAt(await second.read("one", "es"), ["meta", "subtitle"])
          ).toBe("Hola");
        }
      );

      // The source text a translation was made from is kept by its field's path, as the media
      // library's record of uses is, and goes with the field each way: still named by its field,
      // where the sweep of text no field translates would delete it at the old path. Broken, it
      // stays at the old path and is gone after the run, or another field's text moves with it.
      it(
        "moves the source text a translation was made from with the field, both ways",
        { timeout: TIMEOUT },
        async () => {
          const project = await Project.create(road, dialect, COLLECTION, ROW);
          await project.write("one", "en", { subtitle: "Hello", note: "n" });
          const entryId = await idOf(project.t, project.subject, "one");
          for (const [fieldPath, content] of [
            ["subtitle", "Hello"],
            ["note", "n"],
          ]) {
            await project.t.adapter.insert(TRANSLATION_SOURCES_TABLE, {
              id: randomUUID(),
              scopeKind: "collection",
              scopeSlug: project.subject.slug,
              entryId,
              sourceLocale: "en",
              fieldPath,
              fingerprint: `f-${fieldPath}`,
              content,
              recordedAt: new Date(),
            });
          }
          const kept = async (): Promise<string[]> => {
            const q = quoted(project.dialect);
            // Each row by its path and the fingerprint it was kept under, text on every dialect.
            const rows = await query<{ path: string; fingerprint: string }>(
              project.t,
              `SELECT ${q("field_path")} AS path, ${q("fingerprint")} AS fingerprint FROM ${q(TRANSLATION_SOURCES_TABLE)} WHERE ${q("scope_slug")} = '${project.subject.slug}'`
            );
            return rows.map(row => `${row.path}=${row.fingerprint}`).sort();
          };

          await project.moved(GROUPED, [INTO_META]);
          // A text inside a group is kept under the group, the way down after its separator.
          expect(await kept()).toEqual([
            "meta#.subtitle=f-subtitle",
            "note=f-note",
          ]);

          await project.moved(ROW, [OUT_OF_META]);
          expect(await kept()).toEqual(["note=f-note", "subtitle=f-subtitle"]);
        }
      );

      describe("what a move leaves at the field's old place", () => {
        /** Keeps an open suggestion of a Spanish text for the field at `path` of `entry`. */
        async function suggest(
          project: Project,
          entry: string,
          path: string[]
        ): Promise<void> {
          const [first = "", ...rest] = path;
          const address: UnitAddress = [
            { field: first },
            ...rest.map(field => ({ field })),
          ];
          await project.t.adapter.insert(TRANSLATION_SUGGESTIONS_TABLE, {
            id: randomUUID(),
            scopeKind: "collection",
            scopeSlug:
              project.subject.kind === "fieldGroup"
                ? HOST
                : project.subject.slug,
            entryId: await idOf(project.t, project.subject, entry),
            targetLocale: "es",
            sourceLocale: "en",
            fieldPath: first,
            unitKey: unitKey(address),
            unitAddress: address,
            value: { value: "Sugerido" },
            origin: "machine",
            sourceFingerprint: "f",
            createdAt: new Date(),
          });
        }

        /** What the move of `fields` is said to do before it is made, one line at a time. */
        async function saidOf(
          project: Project,
          fields: Field[],
          move: Move
        ): Promise<string[]> {
          if (road === "the Schema Builder") {
            const { notices, refused } = await reviewInBuilder(
              project.subject,
              fields,
              [move]
            );
            expect(refused, refused).toBeUndefined();
            return notices;
          }
          const { ok, said } = await migrateCreate(project.db, "move", {
            subject: project.subject,
            fields,
          });
          expect(ok, said).toBe(true);
          return said.split("\n");
        }

        /** The numbers a line about the field's `what` gives, or none where no line speaks of it. */
        const countsOf = (lines: string[], what: RegExp): number[] =>
          lines
            .filter(line => what.test(line) && /\bsubtitle\b/.test(line))
            .flatMap(line => (line.match(/\b\d+\b/g) ?? []).map(Number));

        const SUGGESTIONS = /suggest/i;
        const OUT_OF_DATE = /out[- ]of[- ]date/i;

        it.each<{
          way: string;
          subject: Subject;
          before: Field[];
          after: Field[];
          move: Move;
          prefix: string[];
        }>([
          {
            way: "into a group",
            subject: COLLECTION,
            before: ROW,
            after: GROUPED,
            move: INTO_META,
            prefix: [],
          },
          {
            way: "out of a group",
            subject: COLLECTION,
            before: GROUPED,
            after: ROW,
            move: OUT_OF_META,
            prefix: [],
          },
          {
            way: "into a group of a field group, whose suggestions its entries keep",
            subject: FIELD_GROUP,
            before: ROW,
            after: GROUPED,
            move: INTO_META,
            prefix: ["card"],
          },
        ])(
          "$way: says how many pending suggestions it leaves, for which field, and not another field's",
          async ({ subject, before, after, move, prefix }) => {
            const project = await Project.create(
              road,
              dialect,
              subject,
              before
            );
            for (const entry of ["one", "two", "three"]) {
              await project.write(entry, "en", {
                note: "n",
                meta: { tag: "t" },
              });
            }
            for (const entry of ["one", "two", "three"]) {
              await suggest(project, entry, [...prefix, ...move.from]);
            }
            await suggest(project, "one", [...prefix, "note"]);
            await suggest(project, "one", [...prefix, "meta", "tag"]);

            const lines = await saidOf(project, after, move);

            expect(countsOf(lines, SUGGESTIONS), lines.join("\n")).toEqual([3]);
          }
        );

        it("says how many translations marked out of date lose the mark, for which field", async () => {
          const project = await Project.create(road, dialect, COLLECTION, ROW);
          for (const entry of ["one", "two", "three"]) {
            await project.write(entry, "en", { subtitle: "Hello", note: "n" });
            await project.write(entry, "es", {
              subtitle: "Hola",
              note: "n-es",
            });
          }
          for (const entry of ["one", "two"]) {
            await project.write(entry, "en", { subtitle: "Hello again" });
          }
          // Another field's mark, which the move leaves where its field still is.
          await project.write("one", "en", { note: "another" });
          expect((await overviewOf(project, "one")).es.fields).toMatchObject({
            subtitle: { outOfDate: true },
            note: { outOfDate: true },
          });
          expect((await overviewOf(project, "three")).es.fields).toMatchObject({
            subtitle: { outOfDate: false },
          });

          const lines = await saidOf(project, GROUPED, INTO_META);

          expect(countsOf(lines, OUT_OF_DATE), lines.join("\n")).toEqual([2]);
        });

        it("says nothing of either where there are none", async () => {
          const project = await Project.create(road, dialect, COLLECTION, ROW);
          await project.write("one", "en", { subtitle: "Hello", note: "n" });
          await suggest(project, "one", ["note"]);

          const lines = await saidOf(project, GROUPED, INTO_META);

          expect(countsOf(lines, SUGGESTIONS), lines.join("\n")).toEqual([]);
          expect(countsOf(lines, OUT_OF_DATE), lines.join("\n")).toEqual([]);
        });
      });
    });

    it("through the Schema Builder, is saved with the counts its review confirmed though a text was added since", async () => {
      const project = await Project.create(
        "the Schema Builder",
        dialect,
        COLLECTION,
        ROW
      );
      for (const locale of LOCALES) {
        await project.write("one", locale, { subtitle: `one ${locale}` });
      }
      const { removed, refused } = await reviewInBuilder(COLLECTION, GROUPED, [
        INTO_META,
      ]);
      expect(refused, refused).toBeUndefined();
      await project.write("two", "en", { subtitle: "two en" });

      const answers: Values = {
        // As the collection editor sends it: every count of the review.
        confirmedDeletions: removed.map(field => ({
          field: field.name,
          count: field.rowCount,
        })),
      };
      const said = await saveInBuilder(
        project.t,
        COLLECTION,
        GROUPED,
        [INTO_META],
        answers
      );

      expect(said, said).toBeUndefined();
      await project.restart(GROUPED);
      const path = ["meta", "subtitle"];
      expect(valueAt(await project.read("one", "es"), path)).toBe("one es");
      expect(valueAt(await project.read("two", "en"), path)).toBe("two en");
    });
  }
);

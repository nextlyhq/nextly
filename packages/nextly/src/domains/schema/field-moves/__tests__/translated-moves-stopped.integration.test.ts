/**
 * A move of text kept for each language that stops part way on MySQL, which commits each statement
 * that changes a table, and with it every one before it. Wherever the file stops, each text is
 * still in the translations table, at the field's old place or at its new one: the place it leaves
 * is cleared, or its column dropped, only once it has arrived.
 *
 * The statements of the file are run one at a time over a database holding the entries, and every
 * text looked for after each. Then a file is stopped after its last statement and before it is
 * recorded, the case an operator has to finish by hand: `nextly migrate` refuses to run it again,
 * and `nextly migrate:resolve --applied` records it, after which every text is read.
 *
 * PostgreSQL and SQLite run a file in one transaction and roll it back whole.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createConnection, type RowDataPacket } from "mysql2/promise";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import { splitSqlStatements } from "../../migrate/split-sql";
import { parseSqlSections } from "../../migrate/sql-sections";

import {
  closeProject,
  COLLECTION,
  files,
  group,
  LOCALES,
  migrate,
  migrateResolve,
  migrationsDir,
  number,
  openProject,
  parsed,
  Project,
  text,
  UNTRANSLATED,
  valueAt,
  wentWell,
  type Field,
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

const TIMEOUT = 180_000;

const SUBTITLE = text("subtitle");
const VIEWS = number("views");
const at = (place: "row" | "meta" | "seo", moved: Field): Field[] => [
  text("note"),
  ...(place === "row" ? [moved] : []),
  group("meta", [number("rank"), ...(place === "meta" ? [moved] : [])]),
  group("seo", [number("weight"), ...(place === "seo" ? [moved] : [])]),
];
const TEXTS = LOCALES.flatMap(locale =>
  ["one", "two"].map(entry => ({ entry, locale, text: `${entry} ${locale}` }))
);

/** Writes both entries' texts at `path`, each language its own. */
async function seed(project: Project, path: string[]): Promise<void> {
  for (const { entry, locale, text: value } of TEXTS) {
    await project.write(
      entry,
      locale,
      path.length === 1
        ? { [path[0]]: value, meta: { rank: 1 } }
        : { [path[0]]: { [path[1]]: value } }
    );
  }
}

describe.runIf(getConfiguredTestDialects().includes("mysql"))(
  "a move of text kept for each language that stops part way (mysql)",
  () => {
    it.each<{ way: string; before: Field[]; after: Field[]; move: Move }>([
      {
        way: "into a group with no text before",
        before: at("row", SUBTITLE),
        after: at("meta", SUBTITLE),
        move: { from: ["subtitle"], to: ["meta", "subtitle"] },
      },
      {
        way: "out of a group with no text after",
        before: at("meta", SUBTITLE),
        after: at("row", SUBTITLE),
        move: { from: ["meta", "subtitle"], to: ["subtitle"] },
      },
      {
        way: "from one group to another",
        before: at("meta", SUBTITLE),
        after: at("seo", SUBTITLE),
        move: { from: ["meta", "subtitle"], to: ["seo", "subtitle"] },
      },
    ])(
      "$way: after each statement, up and down, every text is in one of its two places",
      { timeout: TIMEOUT },
      async ({ before, after, move }) => {
        const project = await Project.create(
          "migrate:create",
          "mysql",
          COLLECTION,
          before
        );
        await project.moved(after, [move]);
        const second = await project.deployed(before);
        await seed(second, move.from);
        const { upSql, downSql } = parseSqlSections(
          readFileSync(join(migrationsDir(), files().at(-1) ?? ""), "utf-8")
        );
        // One session, as a run has: its stops are temporary tables.
        const run = await createConnection({ uri: second.db.url });
        /** Every text the translations table holds at either place, of the columns it has now. */
        const held = async (): Promise<string[]> => {
          const [rows] = await run.query<RowDataPacket[]>(
            `SELECT * FROM \`${second.translations}\``
          );
          const places = rows.flatMap(row =>
            [move.from, move.to].map(([column, key]) => {
              const value: unknown = (row as Values)[column] ?? null;
              return key === undefined ? value : valueAt(parsed(value), [key]);
            })
          );
          return [
            ...new Set(
              places.filter((value): value is string => value !== null)
            ),
          ].sort();
        };
        const every = TEXTS.map(({ text: value }) => value).sort();
        try {
          expect(await held()).toEqual(every);
          for (const [way, sql] of [
            ["up", upSql],
            ["down", downSql],
          ] as const) {
            const statements = splitSqlStatements(sql);
            expect(statements.length).toBeGreaterThan(3);
            for (const [n, statement] of statements.entries()) {
              await run.query(statement);
              expect(
                await held(),
                `${way}, stopped after statement ${n + 1}: ${statement}`
              ).toEqual(every);
            }
          }
        } finally {
          await run.end();
        }
      }
    );

    it.each([
      {
        what: "a text kept for each language",
        moved: SUBTITLE,
        subject: COLLECTION,
        values: { en: "Hello", es: "Hola" },
      },
      {
        // What the recovery is today, for a value every language shares.
        what: "a shared number",
        moved: VIEWS,
        subject: UNTRANSLATED,
        values: { en: 7, es: 7 },
      },
    ])(
      "$what, stopped after its last statement: refused a second run, then recorded with migrate:resolve --applied and read",
      { timeout: TIMEOUT },
      async ({ moved, subject, values }) => {
        const name = String(moved.name);
        const before = at("row", moved);
        const after = at("meta", moved);
        const project = await Project.create(
          "migrate:create",
          "mysql",
          subject,
          before
        );
        await project.moved(after, [{ from: [name], to: ["meta", name] }]);
        const second = await project.deployed(before);
        for (const locale of LOCALES) {
          await second.write("one", locale, { [name]: values[locale] });
        }
        const file = files().at(-1) ?? "";
        const path = join(migrationsDir(), file);
        const whole = readFileSync(path, "utf-8");
        // The run ends on a statement that fails, once every one of the file's own has committed.
        writeFileSync(
          path,
          whole.replace("-- DOWN", "SELECT * FROM `no_such_table`;\n\n-- DOWN")
        );
        const stopped = await migrate(second.db, project.declared);
        expect(stopped.ok).toBe(false);
        expect(stopped.said).toContain("no_such_table");
        writeFileSync(path, whole);

        const again = await migrate(second.db, project.declared);
        expect(again.ok).toBe(false);
        expect(again.said).toContain("migrate:resolve");

        wentWell(
          await migrateResolve(second.db, project.declared, { applied: file })
        );
        wentWell(await migrate(second.db, project.declared));
        await second.restart(after);
        for (const locale of LOCALES) {
          expect(
            valueAt(await second.read("one", locale), ["meta", name]),
            locale
          ).toBe(values[locale]);
        }
      }
    );
  }
);

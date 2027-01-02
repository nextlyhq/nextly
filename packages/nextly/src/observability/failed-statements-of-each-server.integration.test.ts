/**
 * What a log line and a stored text keep of each kind of refusal, as the server itself words it:
 * the statement, the code, the names and the reason, and not the content.
 *
 * Each statement is sent through the adapter and through Drizzle directly.
 */
import { inspect } from "node:util";

import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { failureText } from "../errors/failure-text";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../plugins/test-nextly";

import { safeToLog } from "./mask-emails";

/** What each dialect's Drizzle sends a statement by. */
interface Sender {
  run?(query: SQL): unknown;
  execute?(query: SQL): unknown;
}

const CONTENT = "words of the page";
const LONG = "z".repeat(400);

/** A refusal a server gives: what is sent, and what the line must still say of it. */
interface Refusal {
  statement: SQL;
  keeps: (string | RegExp)[];
  /** The value refused, where it is the reason and short: kept in the line and the stored text. */
  reason?: string;
}

const PG: Record<string, Refusal> = {
  "a unique value taken": {
    statement: sql`INSERT INTO logs_t (id, title) VALUES (2, ${CONTENT})`,
    keeps: ["23505", "logs_t_title_key", "Key (title)=("],
  },
  "a row that names no other": {
    statement: sql`INSERT INTO logs_t (id, title, parent) VALUES (3, 'other', ${`${CONTENT}, not one of its titles`})`,
    keeps: ["23503", "logs_t_parent_fkey", "Key (parent)=("],
  },
  "an empty value where one is needed": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (NULL, 'other', ${CONTENT})`,
    keeps: ["23502", 'null value in column "id"', "Failing row contains ("],
  },
  "a value a check refuses": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (-1, 'other', ${CONTENT})`,
    keeps: ["23514", "logs_t_id_check", "Failing row contains ("],
  },
  "a value of the wrong type": {
    statement: sql`INSERT INTO logs_t (id, title) VALUES (CAST(${`${LONG}${CONTENT}`} AS integer), 'other')`,
    keeps: ["22P02", "invalid input syntax for type integer"],
  },
  "a short value of the wrong type": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (CAST(${"twelve"} AS integer), 'other', ${CONTENT})`,
    keeps: ["22P02"],
    reason: 'invalid input syntax for type integer: "twelve"',
  },
  "a number out of its type's range": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (CAST(${"9".repeat(400)} AS integer), 'other', ${CONTENT})`,
    keeps: ["22003", "is out of range for type integer"],
  },
  "a day that is none": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (CAST(${"2026-13-45"} AS date) - current_date, 'other', ${CONTENT})`,
    keeps: ["22008", "date/time field value out of range"],
  },
  "text that is no JSON": {
    statement: sql`INSERT INTO logs_t (id, title, doc) VALUES (4, 'other', CAST(${`{"a": ${CONTENT}`} AS json))`,
    keeps: ["22P02", "invalid input syntax for type json", "JSON data, line 1"],
  },
  "a statement inside a function": {
    statement: sql`SELECT logs_f(${CONTENT})`,
    keeps: ["23505", "SQL statement", "Key (title)=("],
  },
};
const MYSQL: Record<string, Refusal> = {
  "a unique value taken": {
    statement: sql`INSERT INTO logs_t (id, title) VALUES (2, ${CONTENT})`,
    keeps: ["ER_DUP_ENTRY", "1062", /for key 'logs_t\.title'/],
  },
  "a row that names no other": {
    statement: sql`INSERT INTO logs_t (id, title, parent) VALUES (3, 'other', ${`${CONTENT}, not one of its titles`})`,
    keeps: ["1452", "foreign key constraint fails"],
  },
  "an empty value where one is needed": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (4, NULL, ${CONTENT})`,
    keeps: ["1048", "Column 'title' cannot be null"],
  },
  "a value of the wrong type": {
    statement: sql`INSERT INTO logs_t (id, title) VALUES (${`${LONG}${CONTENT}`}, 'other')`,
    keeps: ["1366", "Incorrect integer value: '", "for column 'id'"],
  },
  "a short value of the wrong type": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (${"twelve"}, 'other', ${CONTENT})`,
    keeps: ["1366"],
    reason: "Incorrect integer value: 'twelve' for column 'id'",
  },
  "text that is no JSON": {
    statement: sql`INSERT INTO logs_t (id, title, doc) VALUES (5, 'other', ${`{"a": ${CONTENT}`})`,
    keeps: ["3140", "Invalid JSON text"],
  },
  "a value too long for its column": {
    statement: sql`INSERT INTO logs_t (id, title) VALUES (6, ${`${LONG}${CONTENT}`})`,
    keeps: ["1406", "Data too long for column 'title'"],
  },
  "a value cut to compare it": {
    statement: sql`UPDATE logs_t SET note = 'x' WHERE CAST(${`${LONG}${CONTENT}`} AS double) = 1`,
    keeps: ["1292", "Truncated incorrect DOUBLE value: '"],
  },
};
const SQLITE: Record<string, Refusal> = {
  "a unique value taken": {
    statement: sql`INSERT INTO logs_t (id, title) VALUES (2, ${CONTENT})`,
    keeps: ["SQLITE_CONSTRAINT_UNIQUE", "logs_t.title"],
  },
  "an empty value where one is needed": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (3, NULL, ${CONTENT})`,
    keeps: ["SQLITE_CONSTRAINT_NOTNULL", "logs_t.title"],
  },
  "a value a check refuses": {
    statement: sql`INSERT INTO logs_t (id, title, note) VALUES (-1, 'other', ${CONTENT})`,
    keeps: ["SQLITE_CONSTRAINT_CHECK"],
  },
};
const REFUSALS = { postgresql: PG, mysql: MYSQL, sqlite: SQLITE };

const SETUP: Record<TestDialect, string[]> = {
  postgresql: [
    `CREATE TABLE logs_t (id integer NOT NULL CHECK (id > 0), title varchar(100) UNIQUE, note text, doc json, parent varchar(100) REFERENCES logs_t (title))`,
    `CREATE FUNCTION logs_f(words text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'INSERT INTO logs_t (id, title) VALUES (9, ' || quote_literal(words) || ')'; END $$`,
  ],
  mysql: [
    `CREATE TABLE logs_t (id int NOT NULL, title varchar(100) NOT NULL UNIQUE, note text, doc json, parent varchar(100), FOREIGN KEY (parent) REFERENCES logs_t (title))`,
  ],
  sqlite: [
    `CREATE TABLE logs_t (id integer NOT NULL CHECK (id > 0), title text NOT NULL UNIQUE, note text)`,
  ],
};

let t: TestNextly | undefined;
afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

const thrownBy = async (what: string, run: () => unknown): Promise<Error> => {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error(`the server refused nothing: ${what}`);
};

describe.each(getConfiguredTestDialects())(
  "a refused statement in the log and in a stored text (integration, %s)",
  dialect => {
    it("keeps the statement, the names and the reason, and no content", async () => {
      const site = (t = await createTestNextly({ dialect }));
      const drizzle = site.adapter.getDrizzle<Sender>();
      const send = (query: SQL) =>
        dialect === "sqlite" ? drizzle.run?.(query) : drizzle.execute?.(query);
      for (const statement of SETUP[dialect]) {
        await site.adapter.executeQuery(statement);
      }
      await send(sql`INSERT INTO logs_t (id, title) VALUES (1, ${CONTENT})`);

      for (const [kind, refusal] of Object.entries(REFUSALS[dialect])) {
        const roads: [string, () => unknown][] = [
          ["Drizzle", () => send(refusal.statement)],
          [
            "the adapter",
            () =>
              site.adapter.transaction(async tx =>
                dialect === "sqlite"
                  ? send(refusal.statement)
                  : tx.getDrizzle<Sender>().execute?.(refusal.statement)
              ),
          ],
        ];
        for (const [road, run] of roads) {
          const where = `${kind}, through ${road}`;
          const error = await thrownBy(where, run);
          const line = inspect(safeToLog({ error }), {
            depth: Infinity,
            showHidden: true,
            maxStringLength: Infinity,
          });
          const stored = failureText(error);

          expect(line, where).not.toContain(CONTENT);
          expect(stored, where).not.toContain(CONTENT);
          // A value that is the reason itself is kept short.
          expect(line, where).not.toMatch(/z{120}|9{120}/);
          expect(stored, where).not.toMatch(/z{120}|9{120}/);
          if (refusal.reason !== undefined) {
            expect(line, where).toContain(refusal.reason);
            expect(stored, where).toContain(refusal.reason);
          }
          for (const kept of refusal.keeps) {
            if (kept instanceof RegExp) expect(line, where).toMatch(kept);
            else expect(line, where).toContain(kept);
          }
        }
      }
    }, 60_000);

    it.runIf(dialect === "mysql")(
      "names the code where the server answers in another language",
      async () => {
        const site = (t = await createTestNextly({ dialect }));
        for (const statement of SETUP[dialect]) {
          await site.adapter.executeQuery(statement);
        }
        const refused = await thrownBy("a second row with the same id", () =>
          site.adapter.transaction(async tx => {
            const session = tx.getDrizzle<Required<Sender>>();
            await session.execute(sql`SET SESSION lc_messages = 'de_DE'`);
            try {
              await session.execute(
                sql`INSERT INTO logs_t (id, title) VALUES (1, ${CONTENT})`
              );
              await session.execute(
                sql`INSERT INTO logs_t (id, title) VALUES (2, ${CONTENT})`
              );
            } finally {
              await session.execute(sql`SET SESSION lc_messages = 'en_US'`);
            }
          })
        );

        // The control: the server did answer in German.
        expect(refused.message).toContain(CONTENT);
        expect(refused.message).not.toContain("Duplicate entry");
        const line = inspect(safeToLog({ error: refused }), {
          depth: Infinity,
          showHidden: true,
          maxStringLength: Infinity,
        });
        for (const text of [line, failureText(refused)]) {
          expect(text).not.toContain(CONTENT);
          expect(text).toContain("ER_DUP_ENTRY (1062)");
        }
      },
      60_000
    );
  }
);

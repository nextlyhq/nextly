/**
 * A migration file's answers for a field kept per language, judged against the database's default
 * language where the two name one language in two spellings.
 *
 * Earlier releases accepted a code such as `pt_BR`; the language-code upgrade stores every row
 * under its standard form, `pt-BR`. A file written while the default was spelt `pt_BR` holds
 * `_locale = 'pt_BR'` in its statements and records `pt_BR` in its header. On a database whose
 * rows are under `pt-BR`, those statements settle other rows than the ones answered for: a delete
 * finds no entry with a value in `pt_BR` and removes every entry. So the file is refused, as one
 * answered in another language is, wherever there is an entry to settle.
 *
 * The statements are the ones a save writes (`resolutionStatements`), over tables of this file's
 * own, on every dialect this run reaches.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../../schema/pipeline/__tests__/helpers/schema-lock-world";
import { resolutionStatements } from "../../../schema/pipeline/sql-templates/resolution-statements";
import {
  answerLanguageError,
  answerLanguageRefusals,
} from "../answer-language";

const MAIN = "als_posts";
const COMPANION = "als_posts_locales";

describe.each(LOCK_DIALECTS)(
  "a file's answers in another spelling of the default language (%s)",
  dialect => {
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const id = dialect === "mysql" ? "varchar(36)" : "text";
    const code = dialect === "mysql" ? "varchar(16)" : "text";

    beforeEach(async () => {
      world = await lockWorld(dialect);
      adapter = await world.connect();
      await world.reset(adapter, [COMPANION, MAIN]);
      await adapter.executeQuery(
        `CREATE TABLE ${q(MAIN)} (${q("id")} ${id} PRIMARY KEY)`
      );
      await adapter.executeQuery(
        `CREATE TABLE ${q(COMPANION)} (${q("_parent")} ${id} NOT NULL, ${q("_locale")} ${code} NOT NULL, ${q("_updated_at")} ${code}, ${q("summary")} text)`
      );
      // Two entries complete in the default language as the database stores it, `pt-BR`.
      for (const entry of ["one", "two"]) {
        await adapter.executeQuery(
          `INSERT INTO ${q(MAIN)} (${q("id")}) VALUES ('${entry}')`
        );
        await adapter.executeQuery(
          `INSERT INTO ${q(COMPANION)} (${q("_parent")}, ${q("_locale")}, ${q("summary")}) VALUES ('${entry}', 'pt-BR', 'Resumo')`
        );
      }
    });

    afterEach(async () => {
      await world.reset(adapter, [COMPANION, MAIN]);
      await adapter.disconnect();
      await world.dispose();
    });

    /** The delete a save answered in `locale` writes, as the file its header records `locale` in. */
    const deleteAnsweredIn = (locale: string) => {
      const statements = resolutionStatements(
        {
          tableName: MAIN,
          columnName: "summary",
          kind: "delete_nonconforming",
          perLanguage: { companionTable: COMPANION, locale },
        },
        dialect
      );
      return {
        file: {
          name: "20261214_000000_require_summary",
          upSql: statements.join("\n--> statement-breakpoint\n"),
          transaction: true,
          answersIn: locale,
        },
        statements,
      };
    };

    const refusalsOf = async (locale: string, runsIn: string) => {
      const { file, statements } = deleteAnsweredIn(locale);
      return answerLanguageRefusals(
        [file],
        {
          units: [{ statements }],
          adapter,
          db: adapter.getDrizzle(),
          dialect,
        },
        () => Promise.resolve(runsIn)
      );
    };

    it("refuses a file answered in `pt_BR` where the default is stored as `pt-BR`", async () => {
      const { refusals } = await refusalsOf("pt_BR", "pt-BR");

      expect(refusals).toEqual([
        {
          file: "20261214_000000_require_summary.sql",
          message: `its answers are decided in "pt_BR", an older spelling of this project's default language, "pt-BR".`,
          olderSpelling: "pt_BR",
        },
      ]);
      // Settled by hand, the entries may still be under the older code: a refused `nextly migrate`
      // stops before it converts them.
      expect(answerLanguageError(refusals, "pt-BR").publicMessage).toContain(
        'settle the entries in "pt-BR" by hand (their rows are under "pt_BR" until `nextly migrate` has converted them), and record it'
      );
    });

    it("refuses it where the default is configured in the older spelling, which is read as `pt-BR`", async () => {
      const { refusals, runsIn } = await refusalsOf("pt_BR", "pt_BR");

      expect(runsIn).toBe("pt-BR");
      expect(refusals.map(refusal => refusal.file)).toEqual([
        "20261214_000000_require_summary.sql",
      ]);
    });

    it("runs a file answered in `pt-BR` where the default is `pt-BR`", async () => {
      expect((await refusalsOf("pt-BR", "pt-BR")).refusals).toEqual([]);
      // Configured in the older spelling, the default is read as `pt-BR` too.
      expect((await refusalsOf("pt-BR", "pt_BR")).refusals).toEqual([]);
    });
  }
);

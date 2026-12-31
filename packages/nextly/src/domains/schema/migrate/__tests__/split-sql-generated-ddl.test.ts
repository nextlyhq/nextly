/**
 * The boot-time table syncs (a Builder single's table at start, the user
 * extension table in `dev:build`) run generated DDL through the migration
 * runner's splitter, `splitSqlStatements`. This pins that, for the DDL those
 * generators write on every dialect, the splitter yields the same statements
 * the syncs used to cut by hand (split at each breakpoint marker, comment
 * lines dropped), less the trailing `;` the splitter cuts at and no driver
 * needs.
 */
import { describe, expect, it } from "vitest";

import type { SupportedDialect } from "../../../../database/schema-registry";
import { DynamicCollectionSchemaService } from "../../../dynamic-collections/services/dynamic-collection-schema-service";
import { UserExtSchemaService } from "../../../users/services/user-ext-schema-service";
import { splitSqlStatements } from "../split-sql";

const DIALECTS: SupportedDialect[] = ["postgresql", "mysql", "sqlite"];

/** The split the boot-time syncs made by hand before they used the runner's splitter. */
function handSplit(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map(s => s.trim())
    .filter(s => s.length > 0)
    .map(statement =>
      statement
        .split("\n")
        .filter(line => !line.trim().startsWith("--"))
        .join("\n")
        .trim()
    )
    .filter(statement => statement.length > 0);
}

const withoutFinalSemicolon = (statement: string) =>
  statement.replace(/;\s*$/, "");

/** The text reaches both things the hand split did: a breakpoint marker and a comment line. */
function expectMarkersAndComments(sql: string): void {
  expect(sql).toContain("--> statement-breakpoint");
  expect(
    sql
      .split("\n")
      .some(
        line =>
          line.trim().startsWith("--") && !line.includes("statement-breakpoint")
      )
  ).toBe(true);
}

// A field of every column shape the generators map: text, numbers, a flag,
// a date, a choice, JSON, a relation and a unique text.
const singleFields = [
  { name: "title", type: "text", required: true },
  { name: "slug", type: "text", unique: true },
  { name: "body", type: "richText" },
  { name: "views", type: "number" },
  { name: "featured", type: "checkbox" },
  { name: "publishedOn", type: "date" },
  { name: "tone", type: "select", options: [{ label: "Warm", value: "warm" }] },
  { name: "meta", type: "json" },
  { name: "author", type: "relationship", relationTo: "users" },
] as unknown as never[];

const userFields = [
  { name: "phone", type: "text" },
  { name: "age", type: "number" },
  { name: "newsletter", type: "checkbox" },
  { name: "birthday", type: "date" },
] as unknown as never[];

describe("generated DDL through the migration runner's splitter", () => {
  for (const dialect of DIALECTS) {
    it(`gives a single's table statements the hand split gave, on ${dialect}`, () => {
      const service = new DynamicCollectionSchemaService(undefined, dialect);
      for (const options of [
        { isSingle: true, hasStatus: false, localized: false },
        { isSingle: true, hasStatus: true, localized: true },
      ]) {
        const sql = service.generateMigrationSQL(
          "single_demo",
          singleFields,
          options
        );
        expectMarkersAndComments(sql);
        const statements = splitSqlStatements(sql, dialect);
        expect(statements.length).toBeGreaterThan(0);
        expect(statements).toEqual(handSplit(sql).map(withoutFinalSemicolon));
      }
    });

    it(`gives the user extension table statements the hand split gave, on ${dialect}`, () => {
      const sql = new UserExtSchemaService(dialect).generateMigrationSQL(
        userFields
      );
      expectMarkersAndComments(sql);
      const statements = splitSqlStatements(sql, dialect);
      expect(statements.length).toBeGreaterThan(0);
      expect(statements).toEqual(handSplit(sql).map(withoutFinalSemicolon));
    });
  }
});

/**
 * The limits are what each database DOES with a value Nextly writes, not only what it documents.
 *
 * The per-database unit tables state the rules; this holds them to the databases. A collection
 * table is built by the Schema Builder's own creator, each field's live column is read back by
 * the schema pipeline's introspection, and every boundary value is written through the runtime
 * table's Drizzle columns, the way an entry write binds it, then read back. For each value the
 * check's own verdict is the prediction:
 *
 * - none: the value reads back exactly as given;
 * - a warning: it reads back as the value the warning says is stored;
 * - an error: the database refuses it, or keeps something other than what was given. MySQL does
 *   either, depending on whether the server runs in strict mode, and both mean the value cannot
 *   be stored as given.
 *
 * Every value is tried on every database, so a boundary written for one is a control on the
 * others. Each run also asserts which rules fired, so a fixture that never reached a rule cannot
 * pass as agreement.
 *
 * Self-skips PostgreSQL and MySQL when their URLs are unset; SQLite runs in memory.
 */

import { randomBytes } from "node:crypto";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { createMySqlAdapter } from "@nextlyhq/adapter-mysql";
import { createPostgresAdapter } from "@nextlyhq/adapter-postgres";
import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import { DynamicCollectionSchemaService } from "../../../dynamic-collections/services/dynamic-collection-schema-service";
import { introspectLiveColumns } from "../../../schema/pipeline/diff/introspect-live";
import type { ColumnSpec } from "../../../schema/pipeline/diff/types";
import { splitStatements } from "../../../schema/pipeline/sql-statement-utils";
import { getColumnDescriptor } from "../../../schema/services/field-column-descriptor";
import { generateRuntimeSchema } from "../../../schema/services/runtime-schema-generator";
import { checkValue, type ValueVerdict } from "../check-value";
import type { TargetColumn } from "../column-limits";

import { nested } from "./verdict-shape";

/** The adapter surface this suite drives. */
interface TestAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  executeQuery<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
  getDrizzle(): unknown;
}

/** The minimum of Drizzle's query builder this suite uses. */
interface QueryDb {
  insert(table: unknown): {
    values(row: Record<string, unknown>): Promise<unknown>;
  };
  select(): {
    from(table: unknown): {
      where(condition: unknown): Promise<Record<string, unknown>[]>;
    };
  };
}

const DIALECTS: Array<{
  dialect: SupportedDialect;
  url: string | null;
  make: (url: string) => TestAdapter;
}> = [
  {
    dialect: "sqlite",
    url: "memory",
    make: () => createSqliteAdapter({ memory: true }) as unknown as TestAdapter,
  },
  {
    dialect: "postgresql",
    url: process.env.TEST_POSTGRES_URL ?? null,
    make: url => createPostgresAdapter({ url }) as unknown as TestAdapter,
  },
  {
    dialect: "mysql",
    url: process.env.TEST_MYSQL_URL ?? null,
    make: url => createMySqlAdapter({ url }) as unknown as TestAdapter,
  },
];

/** How a field's value is compared once read back. */
type Shape = "date" | "number" | "text" | "json";

/** Each field, the shape of its values, and the boundaries tried against it on every database. */
const PROBES: Array<{
  field: FieldDefinition;
  shape: Shape;
  values: unknown[];
}> = [
  {
    field: { name: "happenedAt", type: "date" } as FieldDefinition,
    shape: "date",
    values: [
      "0000-12-31T23:59:59.999Z",
      "0001-01-01T00:00:00.000Z",
      "0049-06-01T00:00:00.000Z",
      "0099-12-31T23:59:59.999Z",
      "0100-01-01T00:00:00.000Z",
      "0999-12-31T23:59:59.000Z",
      "1965-03-01T00:00:00.000Z",
      "1965-03-01T00:00:00.500Z",
      "1970-01-01T00:00:00.400Z",
      "1970-01-01T00:00:00.999Z",
      "1970-01-01T00:00:01.000Z",
      "2024-05-01T10:00:00.000Z",
      "2024-05-01T10:00:00.123Z",
      "2024-05-01T10:00:00.500Z",
      "2038-01-19T03:14:07.000Z",
      "2038-01-19T03:14:07.499Z",
      "2038-01-19T03:14:07.500Z",
      "2038-01-19T03:14:08.000Z",
      "9999-12-31T23:59:59.999Z",
      "+010000-01-01T00:00:00.000Z",
    ],
  },
  {
    field: { name: "count", type: "number" } as FieldDefinition,
    shape: "number",
    values: [
      0, 2_147_483_647, 2_147_483_648, -2_147_483_648, -2_147_483_649,
      3_000_000_000, 1.5, -1.5, 2.4, 2_147_483_647.4, 2_147_483_647.5,
    ],
  },
  {
    field: {
      name: "price",
      type: "number",
      dbType: "decimal",
      precision: 10,
      scale: 2,
    } as unknown as FieldDefinition,
    shape: "number",
    values: [
      0.1,
      12_345_678.99,
      123_456_789,
      1.005,
      1.004,
      -1.005,
      2.675,
      99_999_999.995,
      1e-7,
      "1234567890123456.78",
      "123456789012345678.12",
    ],
  },
  {
    // Wider than a double carries, so what is read back through a JS number can differ.
    field: {
      name: "amount",
      type: "number",
      dbType: "decimal",
      precision: 22,
      scale: 2,
    } as unknown as FieldDefinition,
    shape: "number",
    values: ["12345678901234567890.12", "1234567890123.45", 0.5],
  },
  {
    // A float field: the column descriptor says `double`, but the Schema Builder's creator still
    // renders it `decimal(10,2)` on PostgreSQL and MySQL, as older tables hold it.
    field: {
      name: "ratio",
      type: "number",
      options: { format: "float" },
    } as unknown as FieldDefinition,
    shape: "number",
    values: [3.14159, 123_456_789.5, 0.5],
  },
  {
    field: {
      name: "code",
      type: "text",
      options: { variant: "short" },
      validation: { maxLength: 10 },
    } as unknown as FieldDefinition,
    shape: "text",
    values: [
      "abcdefghij",
      "abcdefghijk",
      "😀".repeat(10),
      "😀".repeat(11),
      "a\u0000b",
      "x\uD800y",
    ],
  },
  {
    field: { name: "email", type: "email" } as FieldDefinition,
    shape: "text",
    values: ["a".repeat(255), "a".repeat(256), "a\u0000b", "x\uDC00y"],
  },
  {
    field: { name: "body", type: "textarea" } as FieldDefinition,
    shape: "text",
    values: [
      "a".repeat(65_535),
      "a".repeat(65_536),
      "é".repeat(32_767),
      "é".repeat(32_768),
      "a\u0000b",
      "x\uD800y",
    ],
  },
  {
    field: { name: "data", type: "json" } as FieldDefinition,
    shape: "json",
    values: [
      { a: "x" },
      { a: "x\u0000" },
      { "k\u0000": 1 },
      { a: "x\uD800" },
      // A string value whose text spells an escape: it holds no NUL.
      JSON.stringify({ a: "x\u0000" }),
      // MySQL's depth limit, at it and one past it.
      nested(100),
      nested(101),
    ],
  },
];

/** The rules each database's run must reach, so agreement cannot come from an unreached rule. */
const RULES_REACHED: Record<SupportedDialect, string[]> = {
  sqlite: ["date-precision", "number-precision", "text-unpaired-surrogate"],
  postgresql: [
    "date-out-of-range",
    "json-refused",
    "number-not-whole",
    "number-out-of-range",
    "number-precision",
    "text-nul",
    "text-too-long",
    "text-unpaired-surrogate",
  ],
  mysql: [
    "date-out-of-range",
    "date-precision",
    "json-too-deep",
    "number-out-of-range",
    "number-precision",
    "text-too-long",
    "text-unpaired-surrogate",
  ],
};

/** What the import engine reads from a MySQL session and columns beside the column types. */
interface SessionFacts {
  truncatesFractionalSeconds?: boolean;
  characterSets: Map<string, string>;
}

/** The target column a field reached: the descriptor's kind, and the live type and sizes. */
function targetColumnOf(
  dialect: SupportedDialect,
  field: FieldDefinition,
  live: ColumnSpec,
  session: SessionFacts
): TargetColumn {
  const descriptor = getColumnDescriptor(field, dialect, "collection");
  if (descriptor === null) throw new Error(`${field.name} has no column`);
  const characterSet = session.characterSets.get(live.name);
  return {
    dialect,
    kind: descriptor.kind,
    dialectType: live.type,
    ...sizesBeside(live),
    ...(characterSet !== undefined ? { characterSet } : {}),
    ...(session.truncatesFractionalSeconds !== undefined
      ? { truncatesFractionalSeconds: session.truncatesFractionalSeconds }
      : {}),
  };
}

/**
 * The sizes PostgreSQL reports beside a type rather than in it: a varchar's width, or a numeric's
 * digits. The live type decides which, whatever the field's kind says it is.
 */
function sizesBeside(live: ColumnSpec): Partial<TargetColumn> {
  const sizes = /^(\d+)(?:,(\d+))?$/.exec(live.typeModifier ?? "");
  if (!sizes) return {};
  if (!/^(?:numeric|decimal)/.test(live.type))
    return { length: Number(sizes[1]) };
  return {
    precision: Number(sizes[1]),
    ...(sizes[2] !== undefined ? { scale: Number(sizes[2]) } : {}),
  };
}

/** What a value is bound as: a date as a `Date`, as an entry write coerces it; JSON as text on SQLite. */
function bound(
  dialect: SupportedDialect,
  shape: Shape,
  value: unknown
): unknown {
  if (shape === "date") return new Date(value as string);
  if (shape === "json" && dialect === "sqlite") return JSON.stringify(value);
  return value;
}

/**
 * What was read back, as the field's value: the serialized text `bound` wrote for a JSON field on
 * SQLite is read into its value again. Only there, since PostgreSQL and MySQL hand the value back
 * already, and a JSON string value that happens to spell JSON must stay a string.
 */
function unbound(
  dialect: SupportedDialect,
  shape: Shape,
  read: unknown
): unknown {
  return shape === "json" && dialect === "sqlite" && typeof read === "string"
    ? (JSON.parse(read) as unknown)
    : read;
}

/** Whether what was read back is `expected`, compared as the field's shape reads. */
function readsAs(shape: Shape, read: unknown, expected: unknown): boolean {
  switch (shape) {
    case "date":
      return (
        read instanceof Date &&
        read.getTime() === Date.parse(expected as string)
      );
    case "number":
      // Compared by their digits: two spellings a JS number rounds alike are still different
      // values, which is the very change a wide decimal suffers on the way back.
      return (
        read !== null &&
        read !== undefined &&
        digitsOf(read) === digitsOf(expected)
      );
    case "text":
      return read === expected;
    case "json":
      return JSON.stringify(read) === JSON.stringify(expected);
  }
}

/** A number's or a decimal spelling's digits, in one canonical form: sign, digits, exponent. */
function digitsOf(value: unknown): string {
  const parts = /^([+-])?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(
    String(value).trim()
  );
  if (!parts) return `not a number: ${String(value)}`;
  const all = `${parts[2] ?? ""}${parts[3] ?? ""}`;
  const first = all.search(/[1-9]/);
  if (first === -1) return "0";
  const significant = all.slice(first).replace(/0+$/, "");
  const exponent = (parts[2] ?? "").length - first + Number(parts[4] ?? 0);
  return `${parts[1] === "-" ? "-" : ""}0.${significant}e${String(exponent)}`;
}

/** A value as a failure names it: long text by its size. */
function named(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 40) {
    return `${value.slice(0, 6)}… (${String(value.length)} units)`;
  }
  return JSON.stringify(value);
}

/** What one write did: refused, or kept something that was read back. A failed read is not either. */
type Outcome = { refused: true } | { refused: false; read: unknown };

/** Whether what the database did is what the verdict predicted. */
function agrees(
  shape: Shape,
  value: unknown,
  verdict: ValueVerdict | null,
  outcome: Outcome
): boolean {
  const keptAsGiven = !outcome.refused && readsAs(shape, outcome.read, value);
  if (verdict === null) return keptAsGiven;
  if (verdict.severity === "warning") {
    return !outcome.refused && readsAs(shape, outcome.read, verdict.stored);
  }
  // Refused, or kept as something else: either way not stored as given.
  return !keptAsGiven;
}

function disagreement(
  field: string,
  value: unknown,
  column: TargetColumn,
  verdict: ValueVerdict | null,
  outcome: Outcome
): string {
  const predicted = verdict
    ? `${verdict.severity} ${verdict.rule}${verdict.stored ? ` → ${verdict.stored}` : ""}`
    : "kept";
  const did = outcome.refused ? "refused it" : `kept ${named(outcome.read)}`;
  return `${field} = ${named(value)} into ${column.dialectType ?? column.kind}: predicted ${predicted}, database ${did}`;
}

for (const entry of DIALECTS) {
  const suite = entry.url ? describe : describe.skip;

  suite(`value limits match what ${entry.dialect} stores`, () => {
    let adapter: TestAdapter;
    let db: QueryDb;
    let liveColumns: Map<string, ColumnSpec>;
    const session: SessionFacts = { characterSets: new Map() };
    // Per-run name, so this can never collide with a real table in a shared database.
    const tableName = `dc_vl${randomBytes(6).toString("hex")}`;
    const quoted =
      entry.dialect === "mysql" ? `\`${tableName}\`` : `"${tableName}"`;
    const fields = PROBES.map(probe => probe.field);
    const table = generateRuntimeSchema(tableName, fields, entry.dialect, {
      builtBy: "collection",
      status: false,
    }).table as Record<string, unknown>;

    beforeAll(async () => {
      adapter = entry.make(entry.url as string);
      await adapter.connect();
      db = adapter.getDrizzle() as QueryDb;
      // Built by the Schema Builder's creator, so each column is what a collection really gets
      // on this database rather than what this file would assume.
      const createSql = new DynamicCollectionSchemaService(
        undefined,
        entry.dialect
      ).generateMigrationSQL(tableName, fields, { hasStatus: false });
      for (const statement of splitStatements([createSql])) {
        await adapter.executeQuery(statement);
      }
      const snapshot = await introspectLiveColumns(
        adapter.getDrizzle(),
        entry.dialect,
        [tableName]
      );
      liveColumns = new Map(
        (snapshot.tables[0]?.columns ?? []).map(column => [column.name, column])
      );
      if (entry.dialect === "mysql") {
        // What the import engine reads beside the types on MySQL: whether this server cuts
        // fractional seconds, and each text column's character set.
        const [mode] = await adapter.executeQuery<{ mode: string }>(
          "SELECT @@SESSION.sql_mode AS mode"
        );
        session.truncatesFractionalSeconds = /TIME_TRUNCATE_FRACTIONAL/.test(
          mode?.mode ?? ""
        );
        const sets = await adapter.executeQuery<{
          name: string;
          charset: string | null;
        }>(
          "SELECT COLUMN_NAME AS name, CHARACTER_SET_NAME AS charset FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
          [tableName]
        );
        for (const row of sets) {
          if (row.charset) session.characterSets.set(row.name, row.charset);
        }
      }
    }, 30000);

    /** Writes one row holding `value` in `field`, through the runtime table, and reads it back. */
    async function writeAndRead(
      id: string,
      probe: (typeof PROBES)[number],
      value: unknown
    ): Promise<Outcome> {
      const field = probe.field.name;
      try {
        await db
          .insert(table)
          .values({ id, title: id, slug: id, [field]: value });
      } catch {
        return { refused: true };
      }
      // Outside the catch: a read that fails is a broken run, never a refusal that would agree
      // with an error verdict.
      const rows = await db
        .select()
        .from(table)
        .where(eq(table.id as never, id));
      if (rows.length !== 1)
        throw new Error(`${id}: written, but not read back`);
      return {
        refused: false,
        read: unbound(entry.dialect, probe.shape, rows[0]?.[field]),
      };
    }

    afterAll(async () => {
      await adapter.executeQuery(`DROP TABLE IF EXISTS ${quoted}`);
      await adapter.disconnect();
    });

    it("stores every value as the check predicts", async () => {
      const disagreements: string[] = [];
      const rulesFired = new Set<string>();
      let row = 0;

      for (const probe of PROBES) {
        const descriptor = getColumnDescriptor(
          probe.field,
          entry.dialect,
          "collection"
        );
        const live = descriptor ? liveColumns.get(descriptor.name) : undefined;
        if (!descriptor || !live) {
          disagreements.push(`${probe.field.name}: no live column`);
          continue;
        }
        const column = targetColumnOf(
          entry.dialect,
          probe.field,
          live,
          session
        );

        for (const value of probe.values) {
          const verdict = checkValue(column, value);
          if (verdict) rulesFired.add(verdict.rule);
          const outcome = await writeAndRead(
            `r${String(row++)}`,
            probe,
            bound(entry.dialect, probe.shape, value)
          );
          if (!agrees(probe.shape, value, verdict, outcome)) {
            disagreements.push(
              disagreement(probe.field.name, value, column, verdict, outcome)
            );
          }
        }
      }

      expect(disagreements).toEqual([]);
      expect([...rulesFired].sort()).toEqual(RULES_REACHED[entry.dialect]);
    }, 60000);
  });
}

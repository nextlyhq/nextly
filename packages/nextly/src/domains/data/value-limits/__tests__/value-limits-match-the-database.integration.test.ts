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
      0.1, 12_345_678.99, 123_456_789, 1.005, 1.004, -1.005, 2.675,
      99_999_999.995, 1e-7,
    ],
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
    ],
  },
  {
    field: { name: "email", type: "email" } as FieldDefinition,
    shape: "text",
    values: ["a".repeat(255), "a".repeat(256), "a\u0000b"],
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
    ],
  },
  {
    field: { name: "data", type: "json" } as FieldDefinition,
    shape: "json",
    values: [{ a: "x" }, { a: "x\u0000" }, { "k\u0000": 1 }],
  },
];

/** The rules each database's run must reach, so agreement cannot come from an unreached rule. */
const RULES_REACHED: Record<SupportedDialect, string[]> = {
  sqlite: ["date-precision"],
  postgresql: [
    "date-out-of-range",
    "number-not-whole",
    "number-out-of-range",
    "number-precision",
    "text-nul",
    "text-too-long",
  ],
  mysql: [
    "date-out-of-range",
    "date-precision",
    "number-out-of-range",
    "number-precision",
    "text-too-long",
  ],
};

/** The target column a field reached: the descriptor's kind, and the live type and sizes. */
function targetColumnOf(
  dialect: SupportedDialect,
  field: FieldDefinition,
  live: ColumnSpec
): TargetColumn {
  const descriptor = getColumnDescriptor(field, dialect, "collection");
  if (descriptor === null) throw new Error(`${field.name} has no column`);
  const modifier = live.typeModifier ?? "";
  const sizes = /^(\d+)(?:,(\d+))?$/.exec(modifier);
  const isDecimal = descriptor.kind === "decimal";
  return {
    dialect,
    kind: descriptor.kind,
    dialectType: live.type,
    ...(sizes && !isDecimal ? { length: Number(sizes[1]) } : {}),
    ...(isDecimal
      ? {
          precision: sizes ? Number(sizes[1]) : descriptor.precision,
          scale: sizes?.[2] !== undefined ? Number(sizes[2]) : descriptor.scale,
        }
      : {}),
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

/** Whether what was read back is `expected`, compared as the field's shape reads. */
function readsAs(shape: Shape, read: unknown, expected: unknown): boolean {
  switch (shape) {
    case "date":
      return (
        read instanceof Date &&
        read.getTime() === Date.parse(expected as string)
      );
    case "number":
      return read !== null && Number(read) === Number(expected);
    case "text":
      return read === expected;
    case "json": {
      const parsed =
        typeof read === "string" ? (JSON.parse(read) as unknown) : read;
      return JSON.stringify(parsed) === JSON.stringify(expected);
    }
  }
}

/** A value as a failure names it: long text by its size. */
function named(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 40) {
    return `${value.slice(0, 6)}… (${String(value.length)} units)`;
  }
  return JSON.stringify(value);
}

/** What one write did: refused, or kept something that was read back. */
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
    }, 30000);

    /** Writes one row holding `value` in `field`, through the runtime table, and reads it back. */
    async function writeAndRead(
      id: string,
      field: string,
      value: unknown
    ): Promise<Outcome> {
      try {
        await db
          .insert(table)
          .values({ id, title: id, slug: id, [field]: value });
        const rows = await db
          .select()
          .from(table)
          .where(eq(table.id as never, id));
        return { refused: false, read: rows[0]?.[field] };
      } catch {
        return { refused: true };
      }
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
        const column = targetColumnOf(entry.dialect, probe.field, live);

        for (const value of probe.values) {
          const verdict = checkValue(column, value);
          if (verdict) rulesFired.add(verdict.rule);
          const outcome = await writeAndRead(
            `r${String(row++)}`,
            probe.field.name,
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

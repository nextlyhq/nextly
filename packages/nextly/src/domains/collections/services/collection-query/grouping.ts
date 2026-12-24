/**
 * How a grouped read's key is checked and its buckets labelled: decimal, declared and
 * scalar labels.
 */

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { NextlyError } from "../../../../errors/nextly-error";
import { toCamelCase, toSnakeCase } from "../../../../lib/case-conversion";
import { isPasswordFieldName } from "../../../../shared/lib/password-fields";
import {
  DEFAULT_DECIMAL_SCALE,
  type ColumnDescriptor,
} from "../../../schema/services/field-column-descriptor";
import {
  declaredAsStored,
  groupKeyDeclarationProblem,
} from "../../query/group-key-declaration";

/**
 * Refuse a group key that would disclose by grouping, or that names nothing.
 *
 * The owner column is stripped from responses and excluded from sort, because
 * ordering by it lets a caller target rows by creator; grouping by it is that
 * disclosure in one request -- a bucket per author with how much each wrote.
 * `assertGroupableField` does not reach it: that guard judges fields carrying
 * a read rule, and this is a system column carrying none.
 *
 * An unresolved column is refused rather than skipped, which is the deliberate
 * difference from the sort path. A dropped ORDER BY returns the right rows in
 * the wrong order; a dropped GROUP BY collapses every bucket into one row and
 * answers with a single total that reads exactly like a real one.
 *
 * A column a schema hook contributed as hidden is refused as one that is not
 * there. It is on the physical table, so the runtime schema resolves it, but
 * the entry API strips it from every row it returns — and an aggregate returns
 * no rows for that strip to act on, so its buckets would publish every
 * distinct stored value as a label. Whatever the caller's trust, because the
 * strip applies to trusted reads too.
 */
export function assertGroupKeyUsable(
  groupBy: string,
  column: unknown,
  declaredFields: FieldDefinition[],
  /** Whether a key names a hidden contributed column of the read's table. */
  isHiddenColumn: (key: string) => boolean,
  /** Whether the collection keeps its translatable fields per language. */
  storedPerLanguage: boolean
): FieldDefinition | undefined {
  const snake = toSnakeCase(groupBy);
  const isOwner =
    groupBy === "created_by" ||
    groupBy === "createdBy" ||
    snake === "created_by";
  if (isOwner) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message:
            "Rows cannot be grouped by their creator. The buckets would report how many rows each user owns.",
        },
      ],
    });
  }
  // Resolved BEFORE the missing-column refusal below, because a declared field
  // can legitimately have no column on this table and the reason matters more
  // than the absence.
  const spelled = new Set([
    groupBy,
    toSnakeCase(groupBy),
    toCamelCase(groupBy),
  ]);
  const declared = declaredFields.find(field => spelled.has(field.name));

  const declaredProblem = groupKeyDeclarationProblem(
    declaredAsStored(declared, storedPerLanguage),
    groupBy
  );
  if (declaredProblem !== undefined) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message: declaredProblem,
        },
      ],
    });
  }

  if (!column || isHiddenColumn(groupBy)) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message: `"${groupBy}" is not a column on this collection, so there is nothing to group by.`,
        },
      ],
    });
  }

  // A password value never leaves the server, and the strip that enforces that
  // works on ROWS. An aggregate returns none, so a bucket label would carry the
  // stored hash out through a path with nothing on it to clear the value.
  // `assertGroupableField` does not reach this: it judges fields carrying an
  // `access.read` rule, and a password field's guarantee comes from its type.
  if (isPasswordFieldName(declaredFields, groupBy)) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message:
            "A password field cannot be grouped by. Its stored value never leaves the server, and buckets would carry it as their labels.",
        },
      ],
    });
  }

  // Handed back rather than looked up again by the caller. The declaration is
  // what decides how a bucket's value is rendered -- a decimal's scale, a
  // date's interval -- and a second lookup is a second answer that has to
  // agree with this one.
  return declared;
}

/**
 * Bucket rows as the wire carries them.
 *
 * Annotated rather than inferred because the group column is resolved from a
 * dynamic schema, so the select cannot describe its own row shape. A date
 * travels as ISO rather than through the platform's default rendering, so the
 * same row groups to the same label on every runtime.
 */
/**
 * One bucket's label, keeping values distinct that the database kept distinct.
 *
 * A JSON-backed column (`json`, `repeater`, `group`, `blocks`, a `hasMany`
 * relationship) comes back from PostgreSQL and MySQL as an object or an array.
 * `String()` renders every object as `[object Object]` and flattens arrays to
 * lossy comma-joined text, so two buckets the database grouped apart would
 * arrive wearing the same label — a chart that silently merges categories and
 * whose numbers no longer add up to the rows behind them.
 *
 * A date travels as ISO rather than through the platform's default rendering,
 * so the same row groups to the same label on every runtime.
 */
function decimalLabel(value: unknown, scale: number): string | undefined {
  // PostgreSQL and MySQL hand a decimal back as text precisely because it can
  // exceed what a double holds, so the text is never parsed to re-render it.
  // SQLite builds its numeric columns to read back as a JS number, which is the
  // one adapter whose decimal arrives already parsed; its own rendering is
  // taken rather than a fixed-point one.
  const text =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : undefined;
  if (text === undefined) return undefined;

  const match = /^(-?\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return undefined;
  const [, whole, fraction = ""] = match;

  // PADS up to the declared scale and never truncates below what the value
  // carries. Rounding to the scale would merge buckets the database kept
  // apart: SQLite's NUMERIC affinity is best-effort and does not enforce the
  // declared scale, so a column declared with scale 2 can hold 1.001 and 1.002
  // as two distinct groups -- and labelling both "1.00" hands back separate
  // counts under one label, which is the merge a bucket label exists to avoid.
  //
  // Two values that genuinely differ therefore still label differently on
  // different adapters, because they ARE different: PostgreSQL rounds 1.001 to
  // 1.00 on write while SQLite stores it whole. Making the labels agree by
  // discarding digits would report data that is not there.
  const padded = fraction.padEnd(Math.max(0, scale), "0");
  return padded === "" ? whole : `${whole}.${padded}`;
}

/**
 * The label the column's DECLARATION decides, where it decides one.
 *
 * Only a decimal has one today: the same stored value reaches this as the
 * number 1 on SQLite and the string "1.00" on the other two, so a rendering
 * chosen from the value alone would label identical data differently per
 * adapter.
 */
function declaredLabel(
  value: unknown,
  descriptor?: ColumnDescriptor
): string | undefined {
  if (descriptor?.kind !== "decimal") return undefined;
  return decimalLabel(value, descriptor.scale ?? DEFAULT_DECIMAL_SCALE);
}

/** The label a scalar renders to, or `undefined` when the value is structured. */
function scalarLabel(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  return undefined;
}

function bucketLabel(
  value: unknown,
  descriptor?: ColumnDescriptor
): string | null {
  if (value == null) return null;
  // The declaration is asked first: it is the only source that knows the
  // author's intent for the value, where the renderings below know only its
  // runtime shape.
  const declared = declaredLabel(value, descriptor);
  if (declared !== undefined) return declared;
  const scalar = scalarLabel(value);
  if (scalar !== undefined) return scalar;
  // Everything else is structured. `JSON.stringify` answers `undefined` for a
  // value it cannot represent, which becomes the null bucket rather than the
  // string "undefined" sitting among real labels.
  return JSON.stringify(value) ?? null;
}

export function toBuckets(
  rows: Array<{
    value: unknown;
    total: number | string | null;
  }>,
  descriptor?: ColumnDescriptor
): Array<{ value: string | null; count: number }> {
  return rows.map(row => ({
    value: bucketLabel(row.value, descriptor),
    count: Number(row.total ?? 0),
  }));
}

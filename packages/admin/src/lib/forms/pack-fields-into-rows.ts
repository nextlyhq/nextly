import type { FieldConfig } from "nextly/config";

/**
 * The field types a form always draws alone, taking a whole row whatever
 * width they set: a group, repeating rows, blocks and a component hold fields
 * of their own, and rich text is a tall writing surface. The shared table of
 * cases (`field-width-cases.json`) names the same types, and its test holds
 * the two equal.
 */
export const WHOLE_ROW_FIELD_TYPES: ReadonlySet<string> = new Set([
  "group",
  "repeater",
  "array",
  "blocks",
  "component",
  "richText",
]);

/**
 * Parses an `admin.width` string ("50%", "33%", "100%", etc.) into a number 0-100.
 * Returns 100 when the value is missing, malformed, or out of range — full
 * width is the safe default since it never overflows a row's running sum.
 */
function parseWidth(width: string | undefined): number {
  if (!width) return 100;
  const match = /^(\d+(?:\.\d+)?)%$/.exec(width.trim());
  if (!match) return 100;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0 || n > 100) return 100;
  return n;
}

function isBlockField(field: { type: string }): boolean {
  return WHOLE_ROW_FIELD_TYPES.has(field.type);
}

/**
 * Packs a flat list of fields into rows, the one rule every surface that draws
 * a form at its widths follows (the cases in `field-width-cases.json`).
 * Consecutive fields whose widths sum to at most 100 share a row; a field of a
 * whole-row type, a full-width field, or a field that would overflow the
 * running row starts a new row.
 *
 * Pure function — no side effects, no React, easy to unit-test. Consumed by
 * EntryFormContent which renders each row inside a flex container.
 */
export function packFieldsIntoRows<
  T extends { type: string; admin?: { width?: string } } = FieldConfig,
>(fields: T[]): T[][] {
  if (!fields || !Array.isArray(fields)) return [];
  const rows: T[][] = [];
  let current: T[] = [];
  let runningSum = 0;

  const flush = () => {
    if (current.length > 0) {
      rows.push(current);
      current = [];
      runningSum = 0;
    }
  };

  for (const field of fields) {
    if (isBlockField(field)) {
      flush();
      rows.push([field]);
      continue;
    }

    const widthValue = (field as { admin?: { width?: string } }).admin?.width;
    const w = parseWidth(widthValue);

    if (w >= 100) {
      flush();
      rows.push([field]);
      continue;
    }

    if (runningSum + w > 100) {
      flush();
    }
    current.push(field);
    runningSum += w;
  }

  flush();
  return rows;
}

/**
 * A field's share of its row, 0-100, as the row draws it: its `admin.width`,
 * 100 when absent or unreadable, and 100 for a whole-row type whatever width
 * it sets, so a field the rule places alone is drawn across the row it has.
 */
export function fieldWeight(field: unknown): number {
  if (!field || typeof field !== "object") return 100;
  const { type, admin } = field as {
    type?: unknown;
    admin?: { width?: string };
  };
  if (typeof type === "string" && WHOLE_ROW_FIELD_TYPES.has(type)) return 100;
  return parseWidth(admin?.width);
}

/**
 * Computes the CSS grid-template-columns string for a list of field widths in a row.
 */
export function computeGridColumns(weights: number[]): string {
  const sum = weights.reduce((a, b) => a + b, 0);
  return sum < 100
    ? [...weights, 100 - sum].map(w => `${w}fr`).join(" ")
    : weights.map(w => `${w}fr`).join(" ");
}

/**
 * What the form's preview shows and checks, worked out the way a visitor
 * meets it: which fields are on the page as the answers stand, and what a
 * submission of those answers would be refused for.
 *
 * The checks are the submission's own (`generateZodSchema` over the answers
 * `transformFormData` shapes, reported by `getValidationIssues`), so the
 * preview cannot come to accept what the site refuses, or the reverse.
 *
 * @module admin/components/builder/preview-checks
 */
import { isKnownFormField, type AnyFormField } from "../../../types";
import { fieldsHiddenByCondition } from "../../../utils/condition-visibility";
import {
  generateZodSchema,
  getValidationIssues,
  transformFormData,
} from "../../../utils/generate-schema";

/** What a blank answer to a required field is told. */
const REQUIRED_MESSAGE = "This field is required.";

/** Why a field is not on the visitor's page, when it is not. */
export type HiddenBecause = "hidden-field" | "condition";

/** One field of the preview: on the page, or why not. */
export interface PreviewField {
  field: AnyFormField;
  hidden?: HiddenBecause;
}

/**
 * Every field with whether a visitor would see it now. Visibility is worked
 * out in field order against the answers of fields that are themselves shown,
 * so a hidden field's leftover answer never keeps a later condition true.
 */
export function previewFields(
  fields: readonly AnyFormField[],
  values: Record<string, unknown>
): PreviewField[] {
  const hiddenByCondition = fieldsHiddenByCondition(fields, values);
  return fields.map(field => {
    if (field.type === "hidden") return { field, hidden: "hidden-field" };
    return hiddenByCondition.has(field.name)
      ? { field, hidden: "condition" }
      : { field };
  });
}

/**
 * The field types a form always draws alone, taking a whole row whatever
 * width they set. None is a Forms field type today; they are named because
 * the one width rule every surface follows names them, and the preview's
 * test runs that rule's shared cases.
 */
export const WHOLE_ROW_TYPES: ReadonlySet<string> = new Set([
  "group",
  "repeater",
  "array",
  "blocks",
  "component",
  "richText",
]);

/** What the width rule reads of a field: its type and stored width. */
type Placed = Readonly<{ type: string; admin?: { width?: unknown } }>;

/**
 * A field's share of its row, 0-100: its stored width ("50%"), or 100 where
 * none is stored, it cannot be read, or the field always takes a whole row.
 */
export function shareOfRow(field: Placed): number {
  if (WHOLE_ROW_TYPES.has(field.type)) return 100;
  const width = field.admin?.width;
  const match =
    typeof width === "string" ? /^(\d+(?:\.\d+)?)%$/.exec(width.trim()) : null;
  const share = match ? Number(match[1]) : 100;
  return share > 0 && share <= 100 ? share : 100;
}

/**
 * The items in rows, each placed as `placedOf` reads its field, by the width rule every surface that draws a form
 * follows: fields flow in order and share a row while their shares fit in
 * it; one that would not fit starts the next; a full-width field and a
 * whole-row type take a row of their own.
 */
export function rowsOf<T>(
  items: readonly T[],
  placedOf: (item: T) => Placed
): T[][] {
  const rows: T[][] = [];
  let row: T[] = [];
  let used = 0;
  for (const item of items) {
    const share = shareOfRow(placedOf(item));
    if (share >= 100 || used + share > 100) {
      if (row.length > 0) rows.push(row);
      row = [];
      used = 0;
    }
    if (share >= 100) {
      rows.push([item]);
      continue;
    }
    row.push(item);
    used += share;
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

/**
 * A row's columns, each as wide as its field's share; a row that does not
 * fill the width keeps the rest empty, so a lone 50% field is half wide.
 */
export function rowColumns(shares: readonly number[]): string {
  const used = shares.reduce((sum, share) => sum + share, 0);
  const tracks = used < 100 ? [...shares, 100 - used] : shares;
  return tracks.map(share => `${share}fr`).join(" ");
}

/**
 * Whether the preview can check a field: a file cannot be attached here, and
 * a plugin's field draws a placeholder with no answer to give, so asking for
 * either would refuse every submission with no way to satisfy it.
 */
function checkable(field: AnyFormField): boolean {
  return isKnownFormField(field) && field.type !== "file";
}

/**
 * What submitting `values` would be refused for, by field name: the first
 * message per field, as the site would report it. Only the fields the
 * visitor sees are checked, since only they are on the page to answer.
 */
export function previewIssues(
  shown: readonly AnyFormField[],
  values: Record<string, unknown>
): Map<string, string> {
  const fields = shown.filter(checkable);
  const result = generateZodSchema(fields).safeParse(
    transformFormData(values, fields)
  );
  return new Map(
    getValidationIssues(result, values).map(issue => [
      issue.path,
      // A blank answer is said in words a person reads; the schema's own text
      // for it names types. Any other refusal is the site's own message.
      issue.code === "REQUIRED" ? REQUIRED_MESSAGE : issue.message,
    ])
  );
}

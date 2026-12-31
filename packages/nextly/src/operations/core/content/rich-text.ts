/**
 * Entries with their rich text as Markdown, wherever it is stored: a field of its own, or one in a
 * group, a repeater's rows or a field group. Every other value is left as it is read.
 *
 * @module operations/core/content/rich-text
 * @experimental
 */
import { readFieldGroupType } from "../../../domains/field-groups/storage/field-group-type-key";
import type { SensitiveFieldSource } from "../../../domains/webhooks/sensitive-fields";

import type { ContentItem } from "./input";

/** Rich text as Markdown, or null for a value that is not rich text. */
type Convert = (value: unknown) => string | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One field's value, its rich text converted; the value itself where it holds none. */
function convertedValue(
  value: unknown,
  field: SensitiveFieldSource,
  convert: Convert
): unknown {
  if (field.type === "richText") return convert(value) ?? value;
  const { fields } = field;
  if (fields === undefined) return value;
  const inside = (row: unknown) =>
    isRecord(row) ? convertedItem(row, fields, convert) : row;
  return Array.isArray(value) ? value.map(inside) : inside(value);
}

/** A copy of `item`, whose fields are `fields`, with its rich text converted. */
function convertedItem(
  item: ContentItem,
  fields: readonly SensitiveFieldSource[],
  convert: Convert
): ContentItem {
  let converted: ContentItem = { ...item };
  for (const field of fields) {
    const { name } = field;
    if (name === undefined || name === "") {
      // A group with no name keeps its fields where it sits.
      converted = convertedItem(converted, field.fields ?? [], convert);
    } else if (name.startsWith("#")) {
      // One of the field groups a value here may be of: its fields are the value's own, where it
      // is of that one.
      if (readFieldGroupType(converted) === name.slice(1)) {
        converted = convertedItem(converted, field.fields ?? [], convert);
      }
    } else if (Object.hasOwn(converted, name)) {
      converted[name] = convertedValue(converted[name], field, convert);
    }
  }
  return converted;
}

/** `items`, whose fields are `fields`, with their rich text as Markdown. */
export async function withRichTextAsMarkdown(
  items: readonly ContentItem[],
  fields: readonly SensitiveFieldSource[]
): Promise<ContentItem[]> {
  // Loaded only for a run that asks for Markdown.
  const { convertRichTextToMarkdown } = await import(
    "../../../shared/lib/rich-text-markdown"
  );
  return items.map(item =>
    convertedItem(item, fields, convertRichTextToMarkdown)
  );
}

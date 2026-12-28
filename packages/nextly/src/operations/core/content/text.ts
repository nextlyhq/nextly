/**
 * Entries as a person reads them at a terminal: a table for a list, and one field a line for an
 * entry. A stored value is anyone's text, so every one is made printable: shown, never run by the
 * terminal it is printed on.
 *
 * @module operations/core/content/text
 * @experimental
 */
import type { ContentItem } from "./input";

/** The columns a list prints, those its entries carry, unless `--fields` names others. */
const LIST_COLUMNS = ["id", "title", "slug", "status", "createdAt"] as const;

/**
 * `value` with each control character (an escape sequence, a newline, DEL or a C1 control) as a
 * space, since one would act on the terminal or split a line.
 */
function printable(value: string): string {
  return value.replace(/\p{Cc}/gu, " ");
}

/** A value's own text: nothing for one that is absent, and JSON for an object or a list. */
function valueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

/**
 * Whether the run named the fields to show, read from the command as it was typed: `--fields`, or
 * `fields` in `--data`.
 */
function namesFields(again: readonly string[]): boolean {
  if (again.includes("--fields")) return true;
  const data = again[again.indexOf("--data") + 1];
  return again.includes("--data") && /"fields"\s*:/.test(data ?? "");
}

/**
 * The columns the table of `items` has: every field the run named, in its order, else the default
 * ones the entries carry.
 */
export function listColumns(
  items: readonly ContentItem[],
  again: readonly string[]
): string[] {
  const carried = new Set(items.flatMap(item => Object.keys(item)));
  return namesFields(again)
    ? [...carried]
    : LIST_COLUMNS.filter(column => carried.has(column));
}

/** `items` as the table shows them: each cell one line of printable text. */
export function printableItems(
  items: readonly ContentItem[]
): Record<string, string>[] {
  return items.map(item =>
    Object.fromEntries(
      Object.entries(item).map(([field, value]) => [
        field,
        printable(valueText(value)),
      ])
    )
  );
}

/**
 * The lines `get` prints: one field a line, and a value of several lines, such as Markdown, under
 * its field's name, each line set in, so none of it can read as another field.
 */
export function itemLines(item: ContentItem): string[] {
  return Object.entries(item).flatMap(([field, value]) => {
    const lines = valueText(value).split(/\r\n|\n/);
    if (lines.length > 1) {
      return [
        `${field}:`,
        ...lines.map(line => `  ${printable(line)}`.trimEnd()),
      ];
    }
    const [only] = lines;
    return [`${field}: ${only === "" ? "-" : printable(only)}`];
  });
}

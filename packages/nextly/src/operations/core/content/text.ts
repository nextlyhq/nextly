/**
 * Entries as a person reads them at a terminal: a table for a list, and one field a line for an
 * entry. A stored value is anyone's text, so every one is made printable: shown, never run by the
 * terminal it is printed on.
 *
 * @module operations/core/content/text
 * @experimental
 */
import type {
  ContentItem,
  DescribedOutputField,
  DescribeOutput,
} from "./input";

/** The columns a list prints, those its entries carry, unless `--fields` names others. */
const LIST_COLUMNS = ["id", "title", "slug", "status", "createdAt"] as const;

/**
 * The marks that turn the direction of the text after them (embeddings, overrides and isolates),
 * with which a value can be shown as another than it is. The marks ordinary Arabic and Hebrew text
 * uses, U+200E, U+200F and U+061C, turn no other text and are none of them.
 */
const TURNS_DIRECTION = /[\u202a-\u202e\u2066-\u2069]/gu;

/**
 * `value` with each control character (an escape sequence, a newline, DEL or a C1 control) as a
 * space, since one would act on the terminal or split a line, and without the marks that turn the
 * direction of text.
 */
function printable(value: string): string {
  return value.replace(/\p{Cc}/gu, " ").replace(TURNS_DIRECTION, "");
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

/** What a field takes, in a few words: "required, a list, links to authors". */
function takes(field: DescribedOutputField): string {
  const more = field.moreChoices ?? 0;
  const choices = [
    ...(field.choices ?? []).map(choice => choice.value),
    ...(more > 0 ? [`${more} more`] : []),
  ];
  return [
    ...(field.required ? ["required"] : []),
    ...(field.many ? ["a list"] : []),
    ...(field.markdown ? ["Markdown"] : []),
    ...(field.translated ? ["translated"] : []),
    ...(choices.length > 0 ? [`one of ${choices.join(", ")}`] : []),
    ...(field.linksTo ? [`links to ${field.linksTo.join(", ")}`] : []),
    ...(field.holds ? [`holds ${field.holds.join(", ")}`] : []),
    ...(field.accepts ? [`accepts ${field.accepts.join(", ")}`] : []),
    ...(field.filter ? ["filter"] : []),
    ...(field.sort ? ["sort"] : []),
  ].join("; ");
}

/**
 * The lines `describe` prints: what the collection or Single is, then one field a line with its
 * type and what it takes, its help text beneath it, and last that some may be missing.
 */
export function descriptionLines(result: DescribeOutput): string[] {
  const name =
    result.field === undefined ? result.slug : `${result.slug} ${result.field}`;
  const keeps = result.publishes
    ? result.keepsDrafts
      ? "draft and published, a change stays a draft until published"
      : "draft and published, a change of a published entry is live"
    : "no drafts, a change is live";
  const wide = Math.max(0, ...result.fields.map(field => field.name.length));
  return [
    `${result.kind === "single" ? "Single" : "Collection"} ${name}: ${keeps}`,
    ...(result.languages.length > 0
      ? [`Languages: ${result.languages.join(", ")}`]
      : []),
    "",
    ...result.fields.flatMap(field => {
      const what = takes(field);
      return [
        printable(
          `${field.name.padEnd(wide)}  ${field.type}${what === "" ? "" : `  ${what}`}`
        ),
        ...(field.help === undefined
          ? []
          : [printable(`${" ".repeat(wide)}  ${field.help}`)]),
      ];
    }),
    "",
    ...(result.shortened === undefined
      ? []
      : [
          `Left out for size: ${result.shortened.join(", ")}. Name one field to see all of it.`,
        ]),
    result.note,
  ];
}

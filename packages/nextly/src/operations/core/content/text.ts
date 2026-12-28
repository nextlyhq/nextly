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
const LIST_COLUMNS = [
  "id",
  "title",
  "slug",
  "status",
  "_draft",
  "createdAt",
] as const;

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

/** `item` with a waiting draft said beside its status, where it has one to say it beside. */
function withDraftInStatus(item: ContentItem): ContentItem {
  const { _draft: draft, ...rest } = item;
  return draft === "waiting" && typeof item.status === "string"
    ? { ...rest, status: `${item.status}, draft waiting` }
    : item;
}

/** `items` as the table shows them: each cell one line of printable text. */
function printableItems(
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

/** What the table of a list's `items` holds: its cells, and its columns in their order. */
export function listTable(
  items: readonly ContentItem[],
  again: readonly string[]
): { items: Record<string, string>[]; columns: string[] } {
  const said = items.map(withDraftInStatus);
  return { items: printableItems(said), columns: listColumns(said, again) };
}

/** What is said under a table with a waiting draft in it. */
export const DRAFTS_WAITING_LINE =
  "Draft waiting: later changes are saved and not published. Show them with get <id> --draft.";

/**
 * The lines `get` prints: one field a line, and a value of several lines, such as Markdown, under
 * its field's name, each line set in, so none of it can read as another field. What is said of a
 * draft comes last, under a line of its own, where it is seen after a long entry too.
 */
export function itemLines({ _draft, _note, ...item }: ContentItem): string[] {
  const said = typeof _note === "string" ? ["", printable(_note)] : [];
  const fields = Object.entries(item).flatMap(([field, value]) => {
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
  return [...fields, ...said];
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

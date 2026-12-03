/**
 * A list as text: a table of its items, then how many were shown and how to get the next page.
 *
 * A list never reads as the whole when it is not: the count says how many of how many, and where
 * there is a next page the line names the command that gets it (`--after <cursor>`, the list
 * flags' own). Where the page's byte cap cut it short, it says so. In color only when asked
 * (`textInColor`), so piped or saved output holds the words alone, with no escape codes.
 *
 * @module cli/render/list-text
 * @experimental
 */
import pc from "picocolors";

/** A list's page, as the JSON document's `page` carries it. */
export interface ListPage {
  /** How many items the whole list holds, where the reader may know; null where it is not counted. */
  total: number | null;
  /** The most a page holds. */
  limit: number;
  /** The cursor to pass as `--after` for the next page; null on the last page. */
  next: string | null;
  /** Whether the byte cap ended this page before `limit` items. */
  truncated: boolean;
}

/**
 * A cell as text: nothing for an absent value, a value's own text for a plain value, and JSON for
 * anything else (an object or a list), which has no text of its own worth showing.
 */
function cellText(value: unknown): string {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "boolean":
    case "bigint":
      return String(value);
    case "undefined":
      return "";
    default:
      return value === null ? "" : (JSON.stringify(value) ?? "");
  }
}

/**
 * The lines of `items` as a table of `columns`, then the count and the next page. `command` is the
 * command words as typed, so the next-page line can be run as it is.
 */
export function listText(args: {
  items: readonly Readonly<Record<string, unknown>>[];
  columns: readonly string[];
  page: ListPage;
  command: readonly string[];
  color: boolean;
}): string[] {
  const { items, columns, page, command } = args;
  const paint = pc.createColors(args.color);
  const rows = items.map(item => columns.map(column => cellText(item[column])));
  const widths = columns.map((column, at) =>
    Math.max(column.length, ...rows.map(row => row[at].length))
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, at) => cell.padEnd(widths[at]))
      .join("  ")
      .trimEnd();
  const lines =
    items.length === 0
      ? []
      : [
          paint.bold(line(columns)),
          paint.dim(widths.map(width => "─".repeat(width)).join("  ")),
          ...rows.map(line),
        ];
  const shown =
    page.total === null
      ? `${items.length} shown.`
      : `${items.length} of ${page.total}.`;
  lines.push(
    page.next === null
      ? shown
      : `${shown} Next page: ${paint.cyan(`nextly ${command.join(" ")} --after ${page.next}`)}`
  );
  if (page.truncated) {
    lines.push(
      `This page stopped early at its size limit; the next page goes on from there.`
    );
  }
  return lines;
}

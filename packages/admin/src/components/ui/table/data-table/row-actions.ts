/**
 * How a table row's actions are drawn, named once for the table and for a
 * table's outline, which holds the same column while the rows are on their
 * way. The trigger is a row's tallest part, so it is what sets the row's
 * height, and the outline's rows take that height from it rather than from a
 * number of their own.
 *
 * Imports nothing, so an outline drawn in the admin's first frame reads these
 * without pulling the table's code in with them. Also how a table laid out by
 * its columns' widths is drawn, for the same two readers.
 *
 * @module components/ui/table/data-table/row-actions
 */

/** The button that opens a row's actions: an icon button with no border. */
export const ROW_ACTIONS_TRIGGER = { size: "icon", variant: "ghost" } as const;

/**
 * The words a row's actions button is named by, before the row's own name:
 * "Actions for Spring launch". Every row draws one, so the row's name is what
 * tells a screen reader's list of them apart.
 */
export const ROW_ACTIONS_NAMED_FOR = "Actions for";

/**
 * A row's actions button's name, for a page that knows what its row is
 * called (`rowActionsLabel`): `undefined` when the row has no name to give,
 * so the button falls back to its row's identifying cell.
 */
export function rowActionsName(
  rowName: string | null | undefined
): string | undefined {
  const name = rowName?.trim();
  return name ? `${ROW_ACTIONS_NAMED_FOR} ${name}` : undefined;
}

/**
 * The row actions' column, at the row's end: its head and each row's cell.
 * As wide as the trigger (a control's height, as an icon button is) and the
 * cell's padding either side (`px-4`), so a table laid out by its columns'
 * widths (`FIXED_LAYOUT_TABLE`) holds the trigger as one laid out by its
 * content does.
 */
export const ROW_ACTIONS_COLUMN =
  "w-[calc(var(--nx-control-height)+2rem)] text-right";

/** The selection boxes' column, at the row's start: its head and each row's cell. */
export const SELECTION_COLUMN = "w-10";

/**
 * A list's table: the content column's width, laid out by its content.
 * Where the room is short, the columns that can give way do (a capped title
 * or address, `SHRINKING_COLUMN`, and a date and time breaking between the
 * two), so a list with its default columns fits rather than scrolling
 * across; past what they can give, the table scrolls. No head wraps onto a
 * second line, so the outline's head, drawn the same way, is as tall as the
 * table's.
 */
export const LIST_TABLE = "w-full [&_th]:whitespace-nowrap";

/**
 * The head and cells of a column that gives way when the list is short of
 * room: it takes its share of the room the other columns leave, down to a
 * floor that still reads, and its text is cut there with "…" (inside the
 * cap, `CAPPED_TITLE_CELL` or `CAPPED_ADDRESS_CELL`). `max-w-0` keeps the
 * text from setting the column's width; the share is what sets it.
 */
export const SHRINKING_COLUMN = {
  title: "w-[60%] min-w-[10rem] max-w-0",
  address: "w-[40%] min-w-[7rem] max-w-0",
} as const;

/**
 * A list's title cell, capped: past this width a long title is cut with "…"
 * and the whole of it is in the cell's tooltip. Without a cap a long title
 * widens its column and pushes the list's last columns off screen; where
 * the room is shorter than the cap, its column gives way
 * (`SHRINKING_COLUMN`) and the title is cut sooner.
 *
 * A title marked with its language ("Home (English)") is drawn as a row of
 * the title and its mark: held to the cap on one line, the title is cut
 * with "…" and the mark stays whole beside it, rather than the mark
 * wrapping below or the title being clipped without one.
 */
export const CAPPED_TITLE_CELL =
  "block max-w-[20rem] truncate [&>*]:max-w-full [&>*]:flex-nowrap [&_[data-title-language]]:min-w-0 [&_[data-title-language]]:truncate";

/**
 * A list's address (slug) cell, capped as the title is, narrower: an address
 * reads by its start, and the rest is in the tooltip.
 */
export const CAPPED_ADDRESS_CELL = "block max-w-[14rem] truncate";

/**
 * A table laid out by its columns' widths alone, never by what its rows hold:
 * its columns stand where they will stand before the rows arrive, and do not
 * move when they land. As wide as its columns at the least, and wider where
 * there is room; the extra is shared among the columns.
 */
export const FIXED_LAYOUT_TABLE = "table-fixed";

/**
 * Whether a table's columns are laid out by their widths: every one of them
 * declares one. A column without one would be sized by its content, which is
 * not there until the rows are.
 */
export function fixedColumnLayout(
  widths: readonly (number | undefined)[]
): boolean {
  return widths.length > 0 && widths.every(width => width !== undefined);
}

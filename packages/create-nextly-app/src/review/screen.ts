/**
 * The review screen as text, a plain function of what it shows and where the
 * focus is, so it can be checked without a terminal. The agreed design:
 *
 *   REVIEW
 *   ◆ Check your answers before anything is created
 *     Hosting and data
 *       Database             SQLite                   Change
 *     Detected
 *       Package manager      pnpm                     Change
 *       Usage data: on · change
 *         Anonymous: never your name, code, file paths or secrets. https://nextlyhq.com/docs/telemetry
 *     ▲ SQLite on Vercel loses data on every deploy. Pick PostgreSQL or MySQL.
 *
 *     › Create project    Back    Save as preset
 *
 * The focus moves over each "Change", the usage row's "change" while usage
 * data is on (it turns it off), then the three actions, and is marked with
 * "›" as well as colour, so it reads without colour too.
 *
 * @experimental
 */
import pc from "picocolors";

import { reviewRowText } from "../usage-data/notice";

import type { ReviewModel, ReviewRow } from "./model";

/** @experimental */
export type ReviewAction = "create" | "back" | "save";

/** Something the focus can rest on. */
export type ReviewItem =
  | { kind: "change"; id: string }
  | { kind: "action"; action: ReviewAction };

const ACTIONS: readonly { action: ReviewAction; label: string }[] = [
  { action: "create", label: "Create project" },
  { action: "back", label: "Back" },
  { action: "save", label: "Save as preset" },
];

/** The usage row's id among the items: its "change" turns usage data off. */
export const USAGE_ROW = "usageData";

/** Every "Change", top to bottom, the usage row's while on, then the three actions. */
export function reviewItems(model: ReviewModel): ReviewItem[] {
  return [
    ...model.sections.flatMap(section =>
      section.rows
        .filter(row => row.changeable)
        .map(row => ({ kind: "change" as const, id: row.id }))
    ),
    ...(model.usage.on ? [{ kind: "change" as const, id: USAGE_ROW }] : []),
    ...ACTIONS.map(({ action }) => ({ kind: "action" as const, action })),
  ];
}

/** Where the review opens: on Create project, so Enter creates. */
export function initialFocus(model: ReviewModel): number {
  return reviewItems(model).findIndex(
    item => item.kind === "action" && item.action === "create"
  );
}

/** The terminal's size, where it is known. */
export interface ScreenSize {
  rows?: number;
  columns?: number;
}

/** "  › " before a row's label, and "Change" after its value. */
const ROW_START = 4;
const CHANGE = "Change";

/**
 * The whole screen with the focus on `items[focus]`. `message` is said
 * under the actions, for something that went wrong there. Given the
 * terminal's size, no line is wider than it (a long value is cut with "…",
 * a warning wrapped) and the screen is shorter than it: the answers scroll,
 * keeping the focused one in view and saying how many are above or below.
 */
export function reviewFrame(
  model: ReviewModel,
  focus: number,
  message?: string,
  size: ScreenSize = {}
): string {
  const focused = reviewItems(model)[focus];
  const width = size.columns ? size.columns - 1 : Number.POSITIVE_INFINITY;
  const body = bodyLines(model, focused, width);
  const end = [
    ...usageLines(model, focused, width),
    ...model.warnings.flatMap(warning =>
      // A wrapped warning's next lines hang under its text, past the "▲ ".
      wrap(`▲ ${warning}`, width - 4).map(
        (line, index) =>
          `  ${index > 0 ? "  " : ""}${pc.yellow(cut(line, width - 4))}`
      )
    ),
    "",
    ...actionLines(focused, width),
    ...(message
      ? wrap(message, width - 2).map(
          line => `  ${pc.yellow(cut(line, width - 2))}`
        )
      : []),
    pc.dim(cut("↑↓ move · enter choose · esc Back", width)),
  ];
  const head = [
    pc.dim("REVIEW"),
    `${pc.cyan("◆")} ${cut("Check your answers before anything is created", width - 2)}`,
  ];
  // One row is left for the cursor, below the screen.
  const room = size.rows ? size.rows - 1 - head.length - end.length : undefined;
  return [...head, ...windowed(body, room), ...end].join("\n");
}

/**
 * The usage row: "Usage data: on · change", its "change" focusable, and the
 * sentence saying what usage data is under it; off, one line saying why and,
 * where a person turned it off, how to turn it back on.
 */
function usageLines(
  model: ReviewModel,
  focused: ReviewItem | undefined,
  width: number
): string[] {
  const { line, sentence } = reviewRowText(model.usage);
  if (!model.usage.on) return [`    ${pc.dim(cut(line, width - 4))}`];
  const on = focused?.kind === "change" && focused.id === USAGE_ROW;
  const label = line.slice(0, line.lastIndexOf(" change") + 1);
  const change = line.slice(label.length);
  return [
    `  ${on ? pc.cyan("›") : " "} ${pc.dim(cut(label, width - 4 - change.length))}${
      on ? pc.cyan(pc.underline(change)) : pc.dim(change)
    }`,
    ...(sentence
      ? wrap(sentence, width - 6).map(
          text => `      ${pc.dim(cut(text, width - 6))}`
        )
      : []),
  ];
}

/** A line of the answers, and whether the focus is on it. */
interface BodyLine {
  text: string;
  focused: boolean;
}

/** The sections and their rows, each row cut to `width`. */
function bodyLines(
  model: ReviewModel,
  focused: ReviewItem | undefined,
  width: number
): BodyLine[] {
  const widths = columnWidths(
    model.sections.flatMap(section => section.rows),
    width
  );
  return model.sections.flatMap(section => [
    { text: `  ${pc.bold(cut(section.title, width - 2))}`, focused: false },
    ...section.rows.map(row => {
      const on = focused?.kind === "change" && focused.id === row.id;
      return { text: rowLine(row, on, widths), focused: on };
    }),
  ]);
}

/**
 * The label and value columns: as wide as their widest entry, or, where the
 * line would not fit, sharing what the width leaves beside "Change", each
 * entry then cut with "…".
 */
function columnWidths(
  rows: readonly ReviewRow[],
  width: number
): { label: number; value: number } {
  const label = Math.max(...rows.map(row => row.label.length)) + 2;
  const value = Math.max(...rows.map(row => row.value.length)) + 2;
  const room = width - ROW_START - CHANGE.length;
  if (label + value <= room) return { label, value };
  const shared = Math.min(label, Math.max(6, Math.floor(room / 2)));
  return { label: shared, value: Math.max(4, room - shared) };
}

/**
 * The answers that fit in `room` lines: all of them when they fit, else a
 * window around the focused one (the last ones when the focus is on the
 * actions), with a line for those above and below it.
 */
function windowed(
  body: readonly BodyLine[],
  room: number | undefined
): string[] {
  if (room === undefined || body.length <= room)
    return body.map(line => line.text);
  const visible = Math.max(1, room - 2);
  const at = body.findIndex(line => line.focused);
  const target = at === -1 ? body.length - 1 : at;
  const start = Math.min(
    Math.max(0, target - Math.floor(visible / 2)),
    body.length - visible
  );
  const above = start;
  const below = body.length - start - visible;
  return [
    ...(above > 0 ? [`  ${pc.dim(`↑ ${above} more`)}`] : []),
    ...body.slice(start, start + visible).map(line => line.text),
    ...(below > 0 ? [`  ${pc.dim(`↓ ${below} more`)}`] : []),
  ];
}

/** Text cut to `width` characters, ending "…" when it was cut. */
function cut(text: string, width: number): string {
  return text.length <= width
    ? text
    : `${text.slice(0, Math.max(0, width - 1))}…`;
}

/** Text broken into lines of at most `width` characters, at spaces. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  return [...lines, line];
}

/** One answer: its question, its value, and "Change" where it can change. */
function rowLine(
  row: ReviewRow,
  on: boolean,
  widths: { label: number; value: number }
): string {
  const label = cut(row.label, widths.label - 2).padEnd(widths.label);
  const change = on ? pc.cyan(pc.underline(CHANGE)) : pc.dim(CHANGE);
  const value = row.changeable
    ? `${cut(row.value, widths.value - 2).padEnd(widths.value)}${change}`
    : cut(row.value, widths.value + CHANGE.length);
  return `  ${on ? pc.cyan("›") : " "} ${pc.dim(label)}${value}`;
}

/**
 * Create project, Back and Save as preset, the focused one marked: on one
 * line, or one a line where the terminal is too narrow for that.
 */
function actionLines(focused: ReviewItem | undefined, width: number): string[] {
  const actions = ACTIONS.map(({ action, label }) =>
    focused?.kind === "action" && focused.action === action
      ? pc.cyan(`› ${label}`)
      : `  ${label}`
  );
  const oneLine = ACTIONS.reduce((sum, { label }) => sum + label.length + 4, 0);
  return oneLine + 2 <= width
    ? [`  ${actions.join("  ")}`]
    : actions.map(action => `  ${action}`);
}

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
 *     Usage data: on · change
 *     ▲ SQLite on Vercel loses data on every deploy. Pick PostgreSQL or MySQL.
 *
 *     › Create project    Back    Save as preset
 *
 * The focus moves over each "Change", then the three actions, and is marked
 * with "›" as well as colour, so it reads without colour too.
 *
 * @experimental
 */
import pc from "picocolors";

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

/** Every "Change", top to bottom, then the three actions. */
export function reviewItems(model: ReviewModel): ReviewItem[] {
  return [
    ...model.sections.flatMap(section =>
      section.rows
        .filter(row => row.changeable)
        .map(row => ({ kind: "change" as const, id: row.id }))
    ),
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
    `  ${pc.dim(`Usage data: ${model.usageData ? "on" : "off"} · change`)}`,
    ...model.warnings.flatMap(warning =>
      // A wrapped warning's next lines hang under its text, past the "▲ ".
      wrap(`▲ ${warning}`, width - 4).map(
        (line, index) => `  ${index > 0 ? "  " : ""}${pc.yellow(line)}`
      )
    ),
    "",
    actionsLine(focused),
    ...(message
      ? wrap(message, width - 2).map(line => `  ${pc.yellow(line)}`)
      : []),
    pc.dim("↑↓ move · enter choose · esc Back"),
  ];
  const head = [
    pc.dim("REVIEW"),
    `${pc.cyan("◆")} Check your answers before anything is created`,
  ];
  // One row is left for the cursor, below the screen.
  const room = size.rows ? size.rows - 1 - head.length - end.length : undefined;
  return [...head, ...windowed(body, room), ...end].join("\n");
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
  const rows = model.sections.flatMap(section => section.rows);
  const label = Math.max(...rows.map(row => row.label.length)) + 2;
  // The values' column, narrowed so "Change" still fits on the line.
  const value = Math.min(
    Math.max(...rows.map(row => row.value.length)) + 2,
    Math.max(8, width - ROW_START - label - CHANGE.length)
  );
  return model.sections.flatMap(section => [
    { text: `  ${pc.bold(section.title)}`, focused: false },
    ...section.rows.map(row => {
      const on = focused?.kind === "change" && focused.id === row.id;
      return { text: rowLine(row, on, { label, value }), focused: on };
    }),
  ]);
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
  const label = row.label.padEnd(widths.label);
  const change = on ? pc.cyan(pc.underline(CHANGE)) : pc.dim(CHANGE);
  const value = row.changeable
    ? `${cut(row.value, widths.value - 2).padEnd(widths.value)}${change}`
    : cut(row.value, widths.value + CHANGE.length);
  return `  ${on ? pc.cyan("›") : " "} ${pc.dim(label)}${value}`;
}

/** Create project, Back and Save as preset, the focused one marked. */
function actionsLine(focused: ReviewItem | undefined): string {
  const actions = ACTIONS.map(({ action, label }) =>
    focused?.kind === "action" && focused.action === action
      ? pc.cyan(`› ${label}`)
      : `  ${label}`
  );
  return `  ${actions.join("  ")}`;
}

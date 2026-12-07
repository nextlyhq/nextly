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

/**
 * The whole screen with the focus on `items[focus]`. `message` is said
 * under the actions, for something that went wrong there.
 */
export function reviewFrame(
  model: ReviewModel,
  focus: number,
  message?: string
): string {
  const focused = reviewItems(model)[focus];
  const rows = model.sections.flatMap(section => section.rows);
  const widths = {
    label: Math.max(...rows.map(row => row.label.length)) + 2,
    value: Math.max(...rows.map(row => row.value.length)) + 2,
  };
  const isFocused = (row: ReviewRow) =>
    focused?.kind === "change" && focused.id === row.id;
  const lines = [
    pc.dim("REVIEW"),
    `${pc.cyan("◆")} Check your answers before anything is created`,
    ...model.sections.flatMap(section => [
      `  ${pc.bold(section.title)}`,
      ...section.rows.map(row => rowLine(row, isFocused(row), widths)),
    ]),
    `  ${pc.dim(`Usage data: ${model.usageData ? "on" : "off"} · change`)}`,
    ...model.warnings.map(warning => `  ${pc.yellow(`▲ ${warning}`)}`),
    "",
    actionsLine(focused),
    ...(message ? [`  ${pc.yellow(message)}`] : []),
    pc.dim("↑↓ move · enter choose · esc Back"),
  ];
  return lines.join("\n");
}

/** One answer: its question, its value, and "Change" where it can change. */
function rowLine(
  row: ReviewRow,
  on: boolean,
  widths: { label: number; value: number }
): string {
  const label = row.label.padEnd(widths.label);
  const change = on ? pc.cyan(pc.underline("Change")) : pc.dim("Change");
  const value = row.changeable
    ? `${row.value.padEnd(widths.value)}${change}`
    : row.value;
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

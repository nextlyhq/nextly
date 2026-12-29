/**
 * Review state as a person reads it at a terminal. Labels, titles and names were written by
 * people, so each is made printable: shown, never run by the terminal it is printed on.
 *
 * @module operations/core/workflows/text
 * @experimental
 */
import { printable } from "../../../cli/render/printable";

import type {
  WaitingListOutput,
  WorkflowGetOutput,
  WorkflowStatusOutput,
} from "./input";

type Part = WorkflowStatusOutput["parts"][number];
type Waiting = WaitingListOutput["items"][number];

/** A label and the name the workflow's code gives it. */
function named(label: string, name: string): string {
  return printable(`${label} (${name})`);
}

/** What a part's line starts with: its language, or, for a document in one part, nothing of one. */
function partName(part: string | null, alone: boolean): string {
  if (part !== null) return printable(part);
  return alone ? "Stage" : "every language";
}

/** Whom a part waits for, or undefined where it waits for no one with a name. */
function waitsFor(waiting: Part["waitingFor"]): string | undefined {
  if (waiting === null) return undefined;
  const names =
    waiting.kind === "user"
      ? [waiting.name]
      : waiting.roles.map(role => role.name);
  const known = names.filter(name => name !== null);
  return known.length === 0 ? undefined : printable(known.join(", "));
}

/** The lines `workflows get` prints. */
export function workflowLines({ workflow }: WorkflowGetOutput): string[] {
  if (workflow === null) return ["No workflow is attached."];
  return [
    named(workflow.label, workflow.slug),
    "Stages:",
    ...workflow.stages.map(
      stage =>
        `  ${named(stage.label, stage.name)}${stage.allowsPublish ? " · may be published" : ""}`
    ),
    "Steps:",
    ...workflow.steps.map(
      step =>
        `  ${named(step.label, step.name)} · ${printable(`${step.kind} · ${step.from.join(", ")} to ${step.to}`)}`
    ),
  ];
}

/** The lines `workflows status` prints for one part. */
function partLines(part: Part, alone: boolean): string[] {
  const stage =
    part.stage === null
      ? "live, with nothing waiting to go live"
      : named(part.stageLabel ?? part.stage, part.stage);
  const waiting = waitsFor(part.waitingFor);
  const steps = part.steps.filter(step => step.mayTake);
  return [
    `${partName(part.part, alone)}: ${stage}${part.publishable ? " · may be published" : ""}`,
    ...(waiting === undefined ? [] : [`  Waits for: ${waiting}`]),
    ...(part.dueAt === null ? [] : [`  Due: ${part.dueAt}`]),
    ...(part.steps.length === 0
      ? []
      : [
          `  Steps you may take: ${steps.length === 0 ? "none" : steps.map(step => named(step.label, step.name)).join(", ")}`,
        ]),
  ];
}

/** The lines `workflows status` prints. */
export function reviewStateLines(state: WorkflowStatusOutput): string[] {
  if (state.workflow === null) {
    return ["No workflow is attached, so nothing here goes through review."];
  }
  return [
    `Workflow: ${named(state.workflow.label, state.workflow.slug)}`,
    ...state.parts.flatMap(part => partLines(part, state.parts.length === 1)),
  ];
}

/** The columns `workflows waiting list` prints. */
export const WAITING_COLUMNS = [
  "document",
  "title",
  "language",
  "stage",
  "since",
  "due",
] as const;

/** A waiting part as the table shows it: each cell one line of printable text. */
export function waitingRow(
  item: Waiting
): Record<(typeof WAITING_COLUMNS)[number], string> {
  const { document } = item;
  return {
    document: printable(
      "single" in document
        ? document.single
        : `${document.collection} ${document.id}`
    ),
    title: printable(item.title ?? ""),
    language: item.part === null ? "all" : printable(item.part),
    stage: printable(item.stageLabel),
    since: item.enteredAt,
    due: item.dueAt ?? "",
  };
}

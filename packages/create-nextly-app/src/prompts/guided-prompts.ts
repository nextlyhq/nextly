/**
 * The guided setup's questions that follow an answer rather than standing
 * in the list: what to do with a folder that has files, what to do when the
 * connection test fails, and whether Save as preset replaces a preset of
 * the same name. Each is asked through the flow's own prompts, so their keys are the questions' keys: Enter chooses, Esc
 * goes Back to the answer before them, Ctrl+C cancels the run.
 */
import type { ConnectionPromptIO } from "../connection-test/prompt";
import { ui } from "../output/ui";

import { maskConnectionString } from "./connection-question";
import type { Asker } from "./flow";
import type { QuestionOutcome } from "./flow/types";

/** Where the asking question stands: its progress line, and whether Back is offered. */
export interface AskedAt {
  progress: string;
  first: boolean;
}

/** What the folder question answered; `back` is Esc, `interrupt` Ctrl+C. */
export type FolderAnswer =
  | "cancel"
  | "remove"
  | "ignore"
  | "back"
  | "interrupt";

/**
 * What a question's outcome chose: the answer, or the key that left it
 * (Esc or Ctrl+C), told apart from any answer, whatever its value.
 */
type Chosen = { left: "esc" | "ctrl-c" } | { value: string };

function chosenOf(outcome: QuestionOutcome): Chosen {
  if (outcome.action === "cancel") return { left: "ctrl-c" };
  if (outcome.action === "back") return { left: "esc" };
  return { value: String(outcome.value) };
}

/**
 * Today's folder-not-empty question, in today's words, with Cancel
 * operation first so a stray Enter changes nothing.
 */
export async function askFolderConflict(
  ask: Asker,
  label: string,
  at: AskedAt
): Promise<FolderAnswer> {
  const outcome = await ask(
    {
      id: "folder",
      section: "Project",
      kind: "select",
      title: `Target directory ${label} is not empty. How would you like to proceed?`,
      default: "cancel",
      options: [
        { value: "cancel", label: "Cancel operation" },
        { value: "remove", label: "Remove existing files and continue" },
        { value: "ignore", label: "Ignore files and continue" },
      ],
    },
    { ...at, skippable: false, before: [], answers: {}, value: "cancel" }
  );
  const chosen = chosenOf(outcome);
  if ("left" in chosen) return chosen.left === "esc" ? "back" : "interrupt";
  return chosen.value as FolderAnswer;
}

/** What the replace question answered; `back` is Go back or Esc, `interrupt` Ctrl+C. */
export type ReplaceAnswer = "replace" | "back" | "interrupt";

/**
 * Asked by Save as preset when a preset of that name is saved already,
 * starting on Go back so a stray Enter writes nothing.
 */
export async function askReplacePreset(
  ask: Asker,
  name: string
): Promise<ReplaceAnswer> {
  const outcome = await ask(
    {
      id: "preset-replace",
      section: "Project",
      kind: "select",
      title: `A preset named "${name}" already exists. Replace it?`,
      default: "back",
      options: [
        { value: "replace", label: "Replace" },
        { value: "back", label: "Go back" },
      ],
    },
    {
      progress: "PRESET",
      first: false,
      skippable: false,
      before: [],
      answers: {},
      value: "back",
    }
  );
  const chosen = chosenOf(outcome);
  if ("left" in chosen) return chosen.left === "esc" ? "back" : "interrupt";
  return chosen.value === "replace" ? "replace" : "back";
}

/**
 * How the connection test talks in the terminal. Esc on its choices or on a
 * changed string answers nothing, as Ctrl+C does, and is told apart by
 * `escaped`, so the caller goes back to the connection string. A dry run,
 * which changes nothing, never offers to create a missing database.
 */
export function connectionIO(
  ask: Asker,
  options: { dryRun: boolean; at: AskedAt }
): { io: ConnectionPromptIO; escaped: () => boolean } {
  let escaped = false;
  const answered = (outcome: QuestionOutcome): string | undefined => {
    const chosen = chosenOf(outcome);
    escaped = "left" in chosen && chosen.left === "esc";
    return "value" in chosen ? chosen.value : undefined;
  };
  const io: ConnectionPromptIO = {
    async choose(message, choices) {
      const offered = options.dryRun
        ? choices.filter(choice => choice.value !== "create")
        : choices;
      const first = offered[0]?.value ?? "retry";
      const outcome = await ask(
        {
          id: "connection-failure",
          section: "Hosting and data",
          kind: "select",
          title: message,
          default: first,
          options: offered,
        },
        {
          ...options.at,
          skippable: false,
          before: [],
          answers: {},
          value: first,
        }
      );
      return answered(outcome) as (typeof offered)[number]["value"] | undefined;
    },
    async askString(message) {
      const outcome = await ask(
        {
          id: "connection-change",
          section: "Hosting and data",
          kind: "text",
          title: message,
          default: "",
          mask: value => maskConnectionString(value, true),
          answerText: value => maskConnectionString(value),
        },
        { ...options.at, skippable: false, before: [], answers: {}, value: "" }
      );
      return answered(outcome);
    },
    connected: line => ui.log.success(line),
    warn: line => ui.log.warn(line),
    failed: line => ui.log.error(line),
  };
  return { io, escaped: () => escaped };
}

/**
 * Asks one flow question in the terminal. Built on clack's core prompts
 * rather than `@clack/prompts`, because Back and Skip to review need each
 * key press, which only the core prompt objects hand out.
 */
import type { Readable, Writable } from "node:stream";

import {
  MultiSelectPrompt,
  SelectPrompt,
  TextPrompt,
  getColumns,
  isCancel,
} from "@clack/core";
import pc from "picocolors";

import { FilterMultiSelectPrompt, KEPT_OPEN } from "./filter-prompt";
import type { AskContext, Asker } from "./flow";
import { BACK_ON_FIRST_QUESTION, flowActionOf } from "./keys";
import {
  SYMBOL_CANCELLED,
  answeredLine,
  questionFrame,
  titleOf,
  type FrameState,
} from "./render";
import type { FlowQuestion, FlowValue, QuestionOutcome } from "./types";

/** Where the flow reads keys and draws; the process's terminal by default. */
export interface FlowTerminal {
  input?: Readable;
  output?: Writable;
}

/** The state a clack prompt renders from. */
interface PromptView {
  state: string;
  value: unknown;
  cursor?: number;
  userInput?: string;
  error?: string;
}

/** Moves up `lines` lines and clears from there to the end of the screen. */
function eraseUp(output: Writable, lines: number): void {
  if (lines > 0) output.write(`\x1b[${lines}A\x1b[J`);
}

/**
 * An asker that draws each question in the terminal. Above each question it
 * keeps the answered lines of the questions before it, and clears any line
 * it drew for a question at or after it (after Back, or when Skip to review
 * brings the person back to an earlier answer), so the screen keeps one line
 * per answered question. It only clears answered lines it drew itself, so
 * make one for each run of the flow.
 */
export function terminalAsker(terminal: FlowTerminal = {}): Asker {
  const output = terminal.output ?? process.stdout;
  // The questions whose answered lines this asker drew, top to bottom.
  const lines: string[] = [];
  return async (question, context) => {
    while (lines.length > 0 && !context.before.includes(lines.at(-1) ?? "")) {
      eraseUp(output, 1);
      lines.pop();
    }
    // One column short of the width clack wraps each frame to, so a full
    // line never wraps. Read through clack itself, which counts 80 for an
    // output that reports no width: an answered line must stay one line,
    // or the erase above leaves the rest of it on screen.
    const width = getColumns(output) - 1;
    const outcome = await askQuestion(question, context, terminal, width);
    if (outcome.action === "continue") {
      lines.push(question.id);
    } else if (outcome.action === "back" || outcome.action === "skip") {
      // The blank line the question left as it closed.
      eraseUp(output, 1);
    }
    return outcome;
  };
}

/** What the shared path needs from a clack prompt. */
interface FlowPrompt {
  state: string;
  error: string;
  prompt(): Promise<unknown>;
  on(
    event: "key",
    listener: (
      char: string | undefined,
      key: { name?: string; shift?: boolean }
    ) => void
  ): void;
}

/** A question's clack prompt, how to read its answer, and when Skip may leave. */
interface Built {
  prompt: FlowPrompt;
  read: () => FlowValue;
  canLeave: () => string | undefined;
}

type Frame = (view: PromptView, value: FlowValue, state: FrameState) => string;

function askQuestion(
  question: FlowQuestion,
  context: AskContext,
  terminal: FlowTerminal,
  width: number | undefined
): Promise<QuestionOutcome> {
  let action: "back" | "skip" | undefined;

  const frame: Frame = (view, value, state) => {
    if (view.state === "submit") {
      return action
        ? ""
        : answeredLine(question, value, context.answers, width);
    }
    if (view.state === "cancel") {
      return `${pc.dim(SYMBOL_CANCELLED)} ${pc.dim(titleOf(question, context.answers))}`;
    }
    return questionFrame(question, {
      progress: context.progressFor?.(value) ?? context.progress,
      first: context.first,
      skippable: context.skippable !== false,
      answers: context.answers,
      state,
    });
  };

  const { prompt, read, canLeave } = build(question, context, terminal, frame);

  // Back and Skip to review end the prompt with the answer as it stands.
  prompt.on("key", (_char, key) => {
    const wanted = flowActionOf(key);
    if (!wanted) return;
    // A flow key is the flow's alone. clack reads the key's name again once
    // its listeners have run, and takes Esc (Back here) as cancel, so the
    // name comes off; Ctrl+C still cancels, by its character.
    key.name = undefined;
    if (wanted === "back" && context.first && !BACK_ON_FIRST_QUESTION) return;
    if (wanted === "skip" && context.skippable === false) return;
    const problem = wanted === "skip" ? canLeave() : undefined;
    if (problem) {
      prompt.error = problem;
      prompt.state = "error";
      return;
    }
    action = wanted;
    prompt.state = "submit";
  });

  return prompt
    .prompt()
    .then(result =>
      isCancel(result)
        ? { action: "cancel" }
        : { action: action ?? "continue", value: read() }
    );
}

/** The clack prompt for one question, drawn with the flow's frame. */
function build(
  question: FlowQuestion,
  context: AskContext,
  terminal: FlowTerminal,
  frame: Frame
): Built {
  const io = { input: terminal.input, output: terminal.output };
  const always = () => undefined;
  switch (question.kind) {
    case "select": {
      const prompt = new SelectPrompt({
        ...io,
        options: question.options.map(option => ({ ...option })),
        initialValue: context.value as string,
        render() {
          const value = (this.value ?? context.value) as string;
          return frame(this, value, { value });
        },
      });
      return { prompt, read: () => prompt.value as string, canLeave: always };
    }
    case "multiselect": {
      if (question.filterable) {
        const prompt = new FilterMultiSelectPrompt({
          ...io,
          options: question.options,
          initialValues: context.value as readonly string[],
          locked: question.filterable.locked,
          atLeast: question.filterable.atLeast,
          render() {
            // Refused in place, the reason under the list; an Enter that
            // ticked a match says nothing.
            const refused = this.state === "error" && this.error !== KEPT_OPEN;
            return frame(this, this.ticked, {
              value: this.ticked,
              cursor: this.cursor,
              filter: this.userInput,
              visible: this.visible,
              ...(refused ? { error: this.error } : {}),
            });
          },
        });
        return {
          prompt,
          read: () => [...prompt.ticked],
          canLeave: () => prompt.shortBy(),
        };
      }
      const prompt = new MultiSelectPrompt({
        ...io,
        options: question.options.map(option => ({ ...option })),
        initialValues: [...(context.value as readonly string[])],
        required: false,
        render() {
          const value = this.value ?? [];
          return frame(this, value, { value, cursor: this.cursor });
        },
      });
      return {
        prompt,
        read: () => [...(prompt.value ?? [])],
        canLeave: always,
      };
    }
    case "text": {
      const validate = question.validate;
      const prompt = new TextPrompt({
        ...io,
        initialUserInput: context.value as string,
        validate: validate
          ? value => validate(value ?? "", context.answers)
          : undefined,
        render() {
          const value = this.userInput;
          // The reason the flow brought the person back here, until they
          // change the answer.
          const returnedFor =
            value === context.value ? context.error : undefined;
          return frame(this, value, {
            value,
            userInput: value,
            cursorAt: this.cursor,
            error: this.state === "error" ? this.error : returnedFor,
          });
        },
      });
      return {
        prompt,
        read: () => prompt.userInput,
        canLeave: () => validate?.(prompt.userInput, context.answers),
      };
    }
  }
}

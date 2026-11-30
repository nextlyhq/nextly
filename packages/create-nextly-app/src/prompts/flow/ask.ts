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
  isCancel,
} from "@clack/core";
import pc from "picocolors";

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
 * An asker that draws each question in the terminal. After Back it clears
 * the question it leaves and the answered line of the one it returns to, so
 * the screen keeps one line per answered question.
 */
export function terminalAsker(terminal: FlowTerminal = {}): Asker {
  const output = terminal.output ?? process.stdout;
  return async (question, context) => {
    const outcome = await askQuestion(question, context, terminal);
    if (outcome.action === "back") {
      // The blank line this question left, and the previous answered line.
      eraseUp(output, context.first ? 1 : 2);
    } else if (outcome.action === "skip") {
      eraseUp(output, 1);
    }
    return outcome;
  };
}

function askQuestion(
  question: FlowQuestion,
  context: AskContext,
  terminal: FlowTerminal
): Promise<QuestionOutcome> {
  let action: "back" | "skip" | undefined;

  const frame = (view: PromptView, value: FlowValue, state: FrameState) => {
    if (view.state === "submit") {
      return action ? "" : answeredLine(question, value, context.answers);
    }
    if (view.state === "cancel") {
      return `${pc.dim(SYMBOL_CANCELLED)} ${pc.dim(titleOf(question, context.answers))}`;
    }
    return questionFrame(question, {
      progress: context.progress,
      first: context.first,
      answers: context.answers,
      state,
    });
  };

  /** Back and Skip to review: end the prompt with the answer as it stands. */
  const onKey = (
    prompt: { state: string; error: string },
    key: { name?: string; shift?: boolean },
    canLeave: () => string | undefined
  ) => {
    const wanted = flowActionOf(key);
    if (!wanted) return;
    if (wanted === "back" && context.first && !BACK_ON_FIRST_QUESTION) return;
    const problem = wanted === "skip" ? canLeave() : undefined;
    if (problem) {
      prompt.error = problem;
      prompt.state = "error";
      return;
    }
    action = wanted;
    prompt.state = "submit";
  };

  const io = { input: terminal.input, output: terminal.output };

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
      prompt.on("key", (_char, key) => onKey(prompt, key, () => undefined));
      return prompt
        .prompt()
        .then(result =>
          isCancel(result)
            ? { action: "cancel" }
            : { action: action ?? "continue", value: prompt.value as string }
        );
    }
    case "multiselect": {
      const prompt = new MultiSelectPrompt({
        ...io,
        options: question.options.map(option => ({ ...option })),
        initialValues: [...(context.value as readonly string[])],
        required: false,
        render() {
          const value = this.value ?? [];
          return frame(this, value, {
            value,
            cursor: this.cursor,
          });
        },
      });
      prompt.on("key", (_char, key) => onKey(prompt, key, () => undefined));
      return prompt.prompt().then(result =>
        isCancel(result)
          ? { action: "cancel" }
          : {
              action: action ?? "continue",
              value: [...(prompt.value ?? [])],
            }
      );
    }
    case "text": {
      const validate = question.validate;
      const prompt = new TextPrompt({
        ...io,
        initialUserInput: context.value as string,
        validate: validate ? value => validate(value ?? "") : undefined,
        render() {
          const value = this.userInput;
          return frame(this, value, {
            value,
            userInput: value,
            error: this.state === "error" ? this.error : undefined,
          });
        },
      });
      prompt.on("key", (_char, key) =>
        onKey(prompt, key, () => validate?.(prompt.userInput))
      );
      return prompt
        .prompt()
        .then(result =>
          isCancel(result)
            ? { action: "cancel" }
            : { action: action ?? "continue", value: prompt.userInput }
        );
    }
  }
}

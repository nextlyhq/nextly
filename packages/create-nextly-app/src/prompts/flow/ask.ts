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
 * the screen keeps one line per answered question. It only clears answered
 * lines it drew itself, so make one for each run of the flow.
 */
export function terminalAsker(terminal: FlowTerminal = {}): Asker {
  const output = terminal.output ?? process.stdout;
  // The answered lines this asker has drawn and not cleared, newest last.
  let drawn = 0;
  return async (question, context) => {
    // One column short of the width, so a full line never wraps.
    const columns = (output as { columns?: number }).columns;
    const width = columns ? columns - 1 : undefined;
    const outcome = await askQuestion(question, context, terminal, width);
    if (outcome.action === "continue") {
      drawn += 1;
    } else if (outcome.action === "back") {
      // The blank line this question left, and the answered line of the
      // question it goes back to, when this asker drew it.
      eraseUp(output, drawn > 0 ? 2 : 1);
      drawn = Math.max(0, drawn - 1);
    } else if (outcome.action === "skip") {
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
      progress: context.progress,
      first: context.first,
      answers: context.answers,
      state,
    });
  };

  const { prompt, read, canLeave } = build(question, context, terminal, frame);

  // Back and Skip to review end the prompt with the answer as it stands.
  prompt.on("key", (_char, key) => {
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
        validate: validate ? value => validate(value ?? "") : undefined,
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
        canLeave: () => validate?.(prompt.userInput),
      };
    }
  }
}

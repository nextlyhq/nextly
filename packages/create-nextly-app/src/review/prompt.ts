/**
 * The review screen in a terminal: the arrows move the focus over each
 * "Change" and the three actions, Enter chooses, Esc is Back (as on every
 * question) and Ctrl+C cancels. It opens on Create project, so pressing
 * Enter at every step makes the project. Once chosen, the screen is cleared,
 * so what follows draws where it stood.
 */
import type { Readable, Writable } from "node:stream";

import { SelectPrompt, isCancel } from "@clack/core";

import { flowActionOf } from "../prompts/flow/keys";

import type { ReviewModel } from "./model";
import {
  initialFocus,
  reviewFrame,
  reviewItems,
  type ReviewItem,
  type ScreenSize,
} from "./screen";

/** What the person did on the review. */
export type ReviewOutcome =
  | { action: "choose"; item: ReviewItem }
  | { action: "cancel" };

export interface ReviewTerminal {
  input?: Readable;
  output?: Writable;
}

/**
 * Shows the review until something is chosen. `message` is said under the
 * actions, for something that went wrong there.
 *
 * @experimental
 */
export async function askReview(
  model: ReviewModel,
  terminal: ReviewTerminal = {},
  message?: string
): Promise<ReviewOutcome> {
  const items = reviewItems(model);
  let back = false;
  const prompt = new SelectPrompt<{ value: number }>({
    input: terminal.input,
    output: terminal.output,
    options: items.map((_item, index) => ({ value: index })),
    initialValue: initialFocus(model),
    render() {
      // Cleared once chosen, so what comes next draws in its place.
      if (this.state === "submit" || this.state === "cancel") return "";
      // Drawn to fit the terminal, read again as it is resized.
      const screen = (terminal.output ?? process.stdout) as ScreenSize;
      return reviewFrame(model, this.cursor, message, {
        rows: screen.rows,
        columns: screen.columns,
      });
    },
  });
  prompt.on("key", (_char, key) => {
    // Esc is Back here as on the questions, never cancel; Tab does nothing.
    const action = flowActionOf(key);
    if (!action) return;
    key.name = undefined;
    if (action === "back") {
      back = true;
      prompt.state = "submit";
    }
  });
  const result = await prompt.prompt();
  // The blank line the prompt leaves as it closes.
  (terminal.output ?? process.stdout).write("\x1b[1A\x1b[J");
  if (isCancel(result)) return { action: "cancel" };
  if (back)
    return { action: "choose", item: { kind: "action", action: "back" } };
  const item = items[result as number];
  return item ? { action: "choose", item } : { action: "cancel" };
}

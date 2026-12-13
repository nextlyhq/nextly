/**
 * A tick list too long to read through, narrowed by typing. Built on clack's
 * base prompt, as its own filterable list is, with the keys the flow needs:
 * Tab is left to the flow (Skip to review). Everything acts on the
 * highlighted (›) row:
 *
 * - Space ticks or unticks it, and is never typed while a row is
 *   highlighted.
 * - Enter, with a filter typed, ticks it and clears the filter; with none,
 *   Enter confirms the answer.
 *
 * Some options can be locked on, and a least number of ticks can be asked
 * for, refused in place with a message.
 */
import type { Key } from "node:readline";
import type { Readable, Writable } from "node:stream";

import { Prompt } from "@clack/core";

import type { FlowOption } from "./types";

/** At least this many ticked, or `message` says what to do. */
export interface TickMinimum {
  count: number;
  message: string;
}

export interface FilterPromptOptions {
  options: readonly FlowOption[];
  initialValues: readonly string[];
  locked?: readonly string[];
  atLeast?: TickMinimum;
  input?: Readable;
  output?: Writable;
  render(this: FilterMultiSelectPrompt): string | undefined;
}

/** Whether an option holds what was typed, in its label, hint or value. */
export function matchesFilter(option: FlowOption, filter: string): boolean {
  const wanted = filter.trim().toLocaleLowerCase();
  if (!wanted) return true;
  return [option.label, option.hint ?? "", option.value].some(text =>
    text.toLocaleLowerCase().includes(wanted)
  );
}

/**
 * What the base prompt is told when Enter ticked a match rather than
 * confirming: an "error" that keeps the prompt open, never shown.
 */
export const KEPT_OPEN = "\u0000kept-open";

export class FilterMultiSelectPrompt extends Prompt<string[]> {
  readonly options: readonly FlowOption[];
  /** The options what was typed leaves, in the list's order. */
  visible: FlowOption[];
  /** Where the cursor is in `visible`. */
  cursor = 0;
  /** The ticked values, in the order they were ticked. */
  ticked: string[];
  private readonly locked: ReadonlySet<string>;
  private readonly atLeast: TickMinimum | undefined;
  /** Set when this Enter ticked a match, so it doesn't also confirm. */
  private enterTicked = false;

  constructor(options: FilterPromptOptions) {
    // The base prompt asks `validate` whether Enter may confirm; it can only
    // reach this prompt once it is made.
    const self: { prompt?: FilterMultiSelectPrompt } = {};
    super(
      {
        input: options.input,
        output: options.output,
        // Drawn by this prompt, which is what clack calls render on.
        render(this: Prompt<string[]>) {
          return options.render.call(this as FilterMultiSelectPrompt);
        },
        validate: () => self.prompt?.confirmProblem(),
      },
      true
    );
    self.prompt = this;
    this.options = options.options;
    this.locked = new Set(options.locked ?? []);
    this.atLeast = options.atLeast;
    // Locked options are ticked first, whatever the starting answer says.
    this.ticked = [
      ...new Set([...(options.locked ?? []), ...options.initialValues]),
    ];
    this.value = [...this.ticked];
    this.visible = [...this.options];
    this.on("userInput", text => this.narrow(text));
    this.on("key", (_char, key) => this.onKey(key));
  }

  /** The value under the cursor, if any option is left. */
  get focused(): string | undefined {
    return this.visible[this.cursor]?.value;
  }

  /** Why the answer can't be given yet, or nothing when it can. */
  shortBy(): string | undefined {
    const { atLeast } = this;
    return atLeast && this.ticked.length < atLeast.count
      ? atLeast.message
      : undefined;
  }

  /** What stops Enter confirming: the match it ticked, or too few ticks. */
  private confirmProblem(): string | undefined {
    if (this.enterTicked) {
      this.enterTicked = false;
      return KEPT_OPEN;
    }
    return this.shortBy();
  }

  // Tab belongs to the flow; Space on a highlighted row ticks, not types.
  protected override _isActionKey(char: string | undefined, key: Key): boolean {
    return (
      char === "\t" || (key.name === "space" && this.focused !== undefined)
    );
  }

  private onKey(key: Key): void {
    if (key.name === "up" || key.name === "down") {
      this.move(key.name === "up" ? -1 : 1);
    } else if (key.name === "space") {
      this.toggle(this.focused);
    } else if (key.name === "return" && this.userInput.trim() !== "") {
      // A filter typed: tick the match and clear it, and stay open.
      this.tick(this.focused);
      this._clearUserInput();
      this.enterTicked = true;
    }
  }

  private move(step: number): void {
    const count = this.visible.length;
    if (count > 0) this.cursor = (this.cursor + step + count) % count;
  }

  private tick(value: string | undefined): void {
    if (value === undefined || this.ticked.includes(value)) return;
    this.ticked = [...this.ticked, value];
    this.value = [...this.ticked];
  }

  private toggle(value: string | undefined): void {
    if (value === undefined || this.locked.has(value)) return;
    if (!this.ticked.includes(value)) {
      this.tick(value);
      return;
    }
    this.ticked = this.ticked.filter(ticked => ticked !== value);
    this.value = [...this.ticked];
  }

  private narrow(text: string): void {
    const focused = this.focused;
    this.visible = this.options.filter(option => matchesFilter(option, text));
    const kept = this.visible.findIndex(option => option.value === focused);
    this.cursor = kept === -1 ? 0 : kept;
  }
}

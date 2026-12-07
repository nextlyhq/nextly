/**
 * A tick list too long to read through, narrowed by typing. Built on clack's
 * base prompt, as its own filterable list is, with two differences the flow
 * needs: Tab is left to the flow (Skip to review), so Space ticks, and some
 * options can be locked on. Space ticks while the arrows are in use or
 * nothing is typed; otherwise it is part of what is typed, since a
 * language's name can hold one ("Scottish Gaelic").
 */
import type { Key } from "node:readline";
import type { Readable, Writable } from "node:stream";

import { Prompt } from "@clack/core";

import type { FlowOption } from "./types";

export interface FilterPromptOptions {
  options: readonly FlowOption[];
  initialValues: readonly string[];
  locked?: readonly string[];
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

export class FilterMultiSelectPrompt extends Prompt<string[]> {
  readonly options: readonly FlowOption[];
  /** The options what was typed leaves, in the list's order. */
  visible: FlowOption[];
  /** Where the cursor is in `visible`. */
  cursor = 0;
  /** The ticked values, in the order they were ticked. */
  ticked: string[];
  private readonly locked: ReadonlySet<string>;
  /** Moving with the arrows, so Space ticks rather than types. */
  private navigating = false;
  /** Whether the Space being handled ticks, decided before it is typed. */
  private spaceTicks = false;

  constructor(options: FilterPromptOptions) {
    super(
      {
        input: options.input,
        output: options.output,
        // Drawn by this prompt, which is what clack calls render on.
        render(this: Prompt<string[]>) {
          return options.render.call(this as FilterMultiSelectPrompt);
        },
      },
      true
    );
    this.options = options.options;
    this.locked = new Set(options.locked ?? []);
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

  // Tab belongs to the flow; a Space that ticks is not typed.
  protected override _isActionKey(char: string | undefined, key: Key): boolean {
    this.spaceTicks =
      key.name === "space" && (this.navigating || this.userInput.trim() === "");
    return char === "\t" || this.spaceTicks;
  }

  private onKey(key: Key): void {
    if (key.name === "up" || key.name === "down") {
      const count = this.visible.length;
      if (count > 0) {
        this.cursor =
          (this.cursor + (key.name === "up" ? -1 : 1) + count) % count;
      }
      this.navigating = true;
      return;
    }
    if (key.name === "space" && this.spaceTicks) {
      this.toggle(this.focused);
      return;
    }
    if (key.name !== "return") this.navigating = false;
  }

  private toggle(value: string | undefined): void {
    if (value === undefined || this.locked.has(value)) return;
    this.ticked = this.ticked.includes(value)
      ? this.ticked.filter(ticked => ticked !== value)
      : [...this.ticked, value];
    this.value = [...this.ticked];
  }

  private narrow(text: string): void {
    const focused = this.focused;
    this.visible = this.options.filter(option => matchesFilter(option, text));
    const kept = this.visible.findIndex(option => option.value === focused);
    this.cursor = kept === -1 ? 0 : kept;
  }
}

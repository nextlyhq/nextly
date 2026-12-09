/**
 * The prompt layer the installer talks through: `@clack/prompts`, with what
 * a screen that is not a terminal can't take left out. A spinner redraws its
 * line with cursor codes many times a second, so without a terminal (or
 * under `--json`) it says where it starts and where it stops, one line each.
 * A stop says why and is recorded for the JSON document too. The colours
 * that text is written in follow the same rule.
 *
 * @experimental
 */
import * as clack from "@clack/prompts";
import { createColors } from "picocolors";

import { activeRun } from "./run";

/**
 * Whether the screen is a terminal: standard output, unless the run writes
 * JSON there, when its lines go to standard error as plain text.
 */
function onTerminal(): boolean {
  return activeRun()?.mode !== "json" && Boolean(process.stdout.isTTY);
}

/** A spinner's two ends, which are all the installer uses of it. */
export interface Progress {
  start(message?: string): void;
  stop(message?: string): void;
}

/** A spinner as two lines, for a screen that can't be redrawn. */
function lines(): Progress {
  return {
    start: message => {
      if (message) clack.log.step(message);
    },
    stop: message => {
      if (message) clack.log.success(message);
    },
  };
}

/** The parts of clack the installer uses, two of them reshaped. */
export interface Ui {
  intro: typeof clack.intro;
  outro: typeof clack.outro;
  note: typeof clack.note;
  log: typeof clack.log;
  select: typeof clack.select;
  confirm: typeof clack.confirm;
  password: typeof clack.password;
  isCancel: typeof clack.isCancel;
  cancel(message: string, code?: string): void;
  spinner(): Progress;
}

/**
 * The installer's prompt layer: clack's, with the spinner and the stop
 * shaped for where the run's output goes. `cancel` takes the stop's code
 * for the JSON document; left out, the stop is the run's own.
 */
export const ui: Ui = {
  // Read from clack when used, not when this module loads.
  get intro() {
    return clack.intro;
  },
  get outro() {
    return clack.outro;
  },
  get note() {
    return clack.note;
  },
  get log() {
    return clack.log;
  },
  get select() {
    return clack.select;
  },
  get confirm() {
    return clack.confirm;
  },
  get password() {
    return clack.password;
  },
  get isCancel() {
    return clack.isCancel;
  },
  cancel(message: string, code = "stopped"): void {
    activeRun()?.stop(code, message);
    clack.cancel(message);
  },
  spinner(): Progress {
    return onTerminal() ? clack.spinner() : lines();
  },
};

/**
 * Whether text on the screen may be in colour: only on a terminal that takes
 * it, as Node reads it (`NO_COLOR` and the terminal's own type included).
 */
function colourOn(): boolean {
  return onTerminal() && (process.stdout.hasColors?.() ?? false);
}

type Colour = "bold" | "cyan" | "dim" | "green" | "yellow";

/** One colour, decided when the text is written rather than at start-up. */
function paint(name: Colour): (text: string) => string {
  return text => createColors(colourOn())[name](text);
}

/**
 * The colours the installer writes text in: on only on a terminal that takes
 * them, never because `CI` or `FORCE_COLOR` is set with no terminal there.
 */
export const pc: Readonly<Record<Colour, (text: string) => string>> = {
  bold: paint("bold"),
  cyan: paint("cyan"),
  dim: paint("dim"),
  green: paint("green"),
  yellow: paint("yellow"),
};

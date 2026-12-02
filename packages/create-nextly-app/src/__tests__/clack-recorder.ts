import { PassThrough, Writable } from "node:stream";

/**
 * A stand-in for `@clack/prompts` that records every line the scaffold shows
 * and every prompt it asks. A prompt with no answer set fails the run, so a
 * test of a run that must not prompt fails loudly if one does. Used as
 * `vi.mock("@clack/prompts", async () => (await import("./clack-recorder")).clack())`.
 * `terminal()` and `scripted()` below drive the guided setup's prompt flow
 * with real key presses instead.
 */
export const ui = {
  /** Every message shown: intro, log lines, notes, spinners, cancel. */
  out: [] as string[],
  /** Every prompt asked, as `<kind>: <message>`. */
  asked: [] as string[],
  /** The answer each kind of prompt gives; unset, the prompt fails. */
  answers: {} as Partial<
    Record<"select" | "text" | "password" | "confirm", unknown>
  >,
  reset(): void {
    this.out.length = 0;
    this.asked.length = 0;
    this.answers = {};
  },
};

type Kind = keyof typeof ui.answers;

export function clack() {
  const say = (...parts: unknown[]) => {
    ui.out.push(parts.map(part => String(part)).join(" "));
  };
  const ask =
    (kind: Kind) =>
    async (options: { message: string }): Promise<unknown> => {
      ui.asked.push(`${kind}: ${options.message}`);
      if (!(kind in ui.answers)) {
        throw new Error(`unexpected prompt: ${options.message}`);
      }
      return ui.answers[kind];
    };
  return {
    intro: say,
    outro: say,
    note: say,
    cancel: say,
    isCancel: () => false,
    spinner: () => ({ start: say, stop: say, message: say }),
    log: {
      success: say,
      warn: say,
      info: say,
      error: say,
      message: say,
      step: say,
    },
    select: ask("select"),
    text: ask("text"),
    password: ask("password"),
    confirm: ask("confirm"),
  };
}

export function telemetry() {
  return {
    init: async () => {},
    capture: () => {},
    shutdown: async () => {},
    classifyError: () => "unknown",
  };
}

/**
 * A terminal for the guided setup's prompt flow: an input to press keys
 * into, and an output that keeps what is left on screen, as a person would
 * see it. Escape codes for colour are dropped; cursor moves and erases are
 * applied, so a test sees what Back, Skip to review and cancel leave behind.
 */
export const KEYS = {
  enter: "\r",
  tab: "\t",
  esc: "\x1b",
  up: "\x1b[A",
  down: "\x1b[B",
  space: " ",
  backspace: "\x7f",
  ctrlC: "\x03",
} as const;

export interface FakeTerminal {
  input: PassThrough;
  output: Writable;
  /** The screen's lines as they stand, trailing blank lines dropped. */
  screen(): string;
}

export function terminal(options: { columns?: number } = {}): FakeTerminal {
  const input = new PassThrough();
  const lines: string[] = [""];
  let row = 0;
  let col = 0;
  const line = () => (lines[row] ??= "");
  const put = (text: string) => {
    const current = line().padEnd(col, " ");
    lines[row] =
      current.slice(0, col) + text + current.slice(col + text.length);
    col += text.length;
  };
  const apply = (chunk: string) => {
    // CSI sequences, then printable runs, \r and \n.
    const pattern = /\x1b\[(\??)([\d;]*)([A-Za-z])|\r|\n|[^\x1b\r\n]+|\x1b/g;
    for (const match of chunk.matchAll(pattern)) {
      const [whole, , params = "", command] = match;
      if (whole === "\r") col = 0;
      else if (whole === "\n") {
        row += 1;
        col = 0;
        line();
      } else if (command) {
        const n = Number.parseInt(params || "1", 10);
        if (command === "A") row = Math.max(0, row - n);
        else if (command === "B") {
          row += n;
          line();
        } else if (command === "C") col += n;
        else if (command === "D") col = Math.max(0, col - n);
        else if (command === "G") col = Math.max(0, n - 1);
        else if (command === "K") {
          const mode = params === "" ? 0 : n;
          lines[row] = mode === 0 ? line().slice(0, col) : "";
        } else if (command === "J") {
          lines[row] = line().slice(0, col);
          lines.length = row + 1;
        }
        // m (colour) and ?25l / ?25h (cursor shown or hidden) change nothing.
      } else if (whole !== "\x1b") put(whole);
    }
  };
  const output = new Writable({
    write(chunk, _encoding, done) {
      apply(String(chunk));
      done();
    },
  });
  // A terminal's width, as `process.stdout.columns` gives it.
  if (options.columns) Object.assign(output, { columns: options.columns });
  return {
    input,
    output,
    screen() {
      const shown = lines.map(text => text.replace(/\s+$/, ""));
      while (shown.length > 0 && shown.at(-1) === "") shown.pop();
      return shown.join("\n");
    },
  };
}

/**
 * Wraps an asker so each question it asks gets the next step's keys, pressed
 * once the question is listening and drawn. A step may be a function, called
 * at that moment (to read the screen first) and answering the keys to press.
 * A question beyond the script fails the run.
 */
export function scripted<Q, C, R>(
  ask: (question: Q, context: C) => Promise<R>,
  input: PassThrough,
  steps: readonly (readonly string[] | (() => readonly string[]))[]
): { ask: (question: Q, context: C) => Promise<R>; asked: Q[] } {
  const asked: Q[] = [];
  return {
    asked,
    ask(question, context) {
      const step = steps[asked.length];
      asked.push(question);
      if (!step) {
        return Promise.reject(
          new Error(`unexpected question ${asked.length}: no keys scripted`)
        );
      }
      const answer = ask(question, context);
      setImmediate(async () => {
        const keys = typeof step === "function" ? step() : step;
        for (const key of keys) {
          input.write(key);
          // readline holds a lone Esc for clack's escape-code wait (50 ms);
          // a key sent sooner would join it as Alt+key, as typing never does.
          if (key === KEYS.esc) await new Promise(r => setTimeout(r, 100));
        }
      });
      return answer;
    },
  };
}

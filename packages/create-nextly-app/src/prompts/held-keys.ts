/**
 * The guided setup's keys, kept from its first question to the end of its
 * review, so none typed between two prompts is lost.
 *
 * A prompt reads keys through readline, which decodes each chunk the
 * terminal hands over and emits every key in it at once. The key that
 * answers a prompt closes it there and then, so the keys after it in the
 * same chunk reach no prompt and are dropped. Keys share a chunk whenever
 * they arrive while the process is busy, such as when a terminal (or a
 * script driving one) is slow to take what is drawn. The next prompt, the
 * review included, then waits for a key that was already pressed. And
 * between prompts the terminal left raw mode, so Enter arrived as a newline,
 * which no prompt reads as Enter.
 *
 * Here the terminal is read once for the whole setup, in raw mode, and each
 * key is handed on by itself: a key no prompt is reading waits for the next
 * one. Ctrl+C that no prompt picks up within a moment (the setup is waiting
 * on something, such as a connection test) still interrupts, as the
 * terminal itself would have done outside raw mode.
 *
 * @experimental
 */
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

const ESC = "\u001b";
const CTRL_C = "\u0003";

/**
 * How long Ctrl+C waits for a prompt to read it before it interrupts: long
 * enough for the next prompt to open when nothing holds it up, so the run
 * ends as a cancel there, and short enough to feel immediate.
 */
const CTRL_C_GRACE_MS = 100;

/** A terminal's input, as Node gives a TTY: raw mode where it has one. */
type KeySource = Readable & {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?: (mode: boolean) => unknown;
};

/**
 * The keys in what a terminal sent, each whole: an escape sequence (an arrow,
 * Alt with a key) as one, any other character as one. A lone Esc at the end
 * stays one key, which readline reads as Esc once its short wait is over.
 *
 * @experimental
 */
export function keysOf(text: string): string[] {
  const chars = [...text];
  const keys: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char !== ESC || i + 1 >= chars.length) {
      keys.push(char);
      continue;
    }
    const next = chars[i + 1];
    let end = i + 1;
    if (next === "[") {
      // A control sequence: parameters, then one final character @ to ~.
      end = i + 2;
      while (end < chars.length && !isFinalByte(chars[end])) end++;
    } else if (next === "O") {
      end = i + 2;
    }
    keys.push(chars.slice(i, end + 1).join(""));
    i = end;
  }
  return keys;
}

function isFinalByte(char: string): boolean {
  const code = char.charCodeAt(0);
  return code >= 0x40 && code <= 0x7e;
}

/** The keys the guided setup's prompts read, and how to stop. */
export interface HeldKeys {
  /** What the prompts read instead of the terminal itself. */
  input: Readable;
  /** Stops reading the terminal and leaves it as it was found. */
  release(): void;
}

/**
 * Starts reading `source` for the guided setup. On a terminal it is put in
 * raw mode until `release`, and Ctrl+C that no prompt reads within a moment
 * calls `interrupt` (by default, the same SIGINT the terminal would have
 * sent).
 *
 * @experimental
 */
export function holdKeys(
  source: KeySource,
  options: { interrupt?: () => void } = {}
): HeldKeys {
  const input = new Readable({
    read() {
      // Keys are handed on as a prompt reads them, below.
    },
  });
  const tty = source.isTTY === true && typeof source.setRawMode === "function";
  const wasRaw = source.isRaw === true;
  const interrupt =
    options.interrupt ?? (() => process.kill(process.pid, "SIGINT"));
  const decoder = new StringDecoder("utf8");
  // Keys typed and not yet handed to a prompt, oldest first.
  const pending: string[] = [];
  let grace: ReturnType<typeof setTimeout> | undefined;
  // A prompt listens for keys while it is open, and pauses `input` as it
  // closes.
  const reading = () =>
    input.listenerCount("keypress") > 0 && input.readableFlowing === true;

  /** Ctrl+C still unread once its moment is over interrupts the run. */
  const interruptIfUnread = () => {
    grace = undefined;
    const at = pending.indexOf(CTRL_C);
    if (at < 0 || reading()) return;
    pending.splice(at, 1);
    interrupt();
  };

  /**
   * Hands the pending keys on one at a time, while a prompt reads: the key
   * that closes it stops the handing, and the rest wait for the next one.
   */
  const handOn = () => {
    while (pending.length > 0 && reading()) {
      input.push(pending.shift());
    }
    if (tty && grace === undefined && pending.includes(CTRL_C)) {
      grace = setTimeout(interruptIfUnread, CTRL_C_GRACE_MS);
    }
  };

  const onData = (chunk: Buffer | string) => {
    const text =
      typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk));
    pending.push(...keysOf(text));
    handOn();
  };
  if (tty) source.setRawMode?.(true);
  source.on("data", onData);
  source.resume();
  // A prompt opening resumes `input`: it then gets what was typed before.
  input.on("resume", handOn);

  return {
    input,
    release() {
      clearTimeout(grace);
      source.off("data", onData);
      input.off("resume", handOn);
      source.pause();
      if (tty) source.setRawMode?.(wasRaw);
    },
  };
}

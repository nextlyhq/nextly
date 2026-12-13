/**
 * The keys the guided setup holds between its prompts, on a terminal: raw
 * mode for the whole setup and as it was after, every key handed on by
 * itself and kept while no prompt reads, and Ctrl+C that no prompt reads
 * within a moment interrupting, as the terminal itself would outside raw
 * mode.
 */
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { holdKeys, keysOf } from "../prompts/held-keys";

/** A terminal's input: a stream with raw mode, as Node gives a TTY. */
function fakeTty() {
  const tty = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      tty.isRaw = mode;
      return tty;
    },
  });
  return tty;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

describe("keysOf", () => {
  it("keeps an escape sequence whole and splits everything else by character", () => {
    expect(keysOf("\r\x1b[A\x03")).toEqual(["\r", "\x1b[A", "\x03"]);
    expect(keysOf("\x1bOB\x1b")).toEqual(["\x1bOB", "\x1b"]);
    expect(keysOf("é\t")).toEqual(["é", "\t"]);
  });
});

describe("holdKeys on a terminal", () => {
  it("holds raw mode until released, then leaves it as it was", () => {
    const tty = fakeTty();
    const keys = holdKeys(tty, { interrupt: () => undefined });
    expect(tty.isRaw).toBe(true);
    keys.release();
    expect(tty.isRaw).toBe(false);
  });

  it("hands a prompt one key at a time, and keeps the rest once it stops reading", async () => {
    const tty = fakeTty();
    const keys = holdKeys(tty, { interrupt: () => undefined });
    emitKeypressEvents(keys.input);
    const first: string[] = [];
    // A prompt that closes on the first key it reads, as a question does on
    // Enter: it stops listening and pauses the stream there and then.
    const onFirst = (_char: string, key: { sequence: string }) => {
      first.push(key.sequence);
      keys.input.off("keypress", onFirst);
      keys.input.pause();
    };
    keys.input.on("keypress", onFirst);
    keys.input.resume();
    // Both keys in one read, as a terminal hands over keys pressed together.
    tty.write("\r\x1b[B");
    await tick();
    expect(first).toEqual(["\r"]);
    // The next prompt gets the key that came with the answer.
    const next: string[] = [];
    keys.input.on("keypress", (_char: string, key: { name?: string }) =>
      next.push(key.name ?? "")
    );
    keys.input.resume();
    await tick();
    expect(next).toEqual(["down"]);
    keys.release();
  });

  it("interrupts on Ctrl+C no prompt reads within a moment", async () => {
    const tty = fakeTty();
    const interrupt = vi.fn();
    const keys = holdKeys(tty, { interrupt });
    emitKeypressEvents(keys.input);
    tty.write("\x03");
    await tick();
    // A moment for a prompt to open and read it first.
    expect(interrupt).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(interrupt).toHaveBeenCalledTimes(1);
    // Spent on the interrupt: the next prompt does not read it again.
    const read: string[] = [];
    keys.input.on("keypress", (_char: string, key: { sequence: string }) =>
      read.push(key.sequence)
    );
    keys.input.resume();
    await tick();
    expect(read).toEqual([]);
    keys.release();
  });

  it("hands Ctrl+C typed just before a prompt opens to that prompt, as a cancel there", async () => {
    const tty = fakeTty();
    const interrupt = vi.fn();
    const keys = holdKeys(tty, { interrupt });
    emitKeypressEvents(keys.input);
    tty.write("\x03");
    await tick();
    const read: string[] = [];
    keys.input.on("keypress", (_char: string, key: { sequence: string }) =>
      read.push(key.sequence)
    );
    keys.input.resume();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(read).toEqual(["\x03"]);
    expect(interrupt).not.toHaveBeenCalled();
    keys.release();
  });
});

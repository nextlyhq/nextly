/**
 * An interrupt handed on reaches those listening without a signal being sent,
 * since a signal sent on Windows ends the process with no listener run; with
 * nobody listening, it ends the process.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { raiseSignal } from "../raise-signal";

/** The worker's own listeners, taken off so each case has the ones it names. */
let own: NodeJS.SignalsListener[] = [];
const kill = vi.fn((): true => true);

beforeEach(() => {
  own = process.listeners("SIGINT");
  process.removeAllListeners("SIGINT");
  kill.mockClear();
  vi.spyOn(process, "kill").mockImplementation(kill);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.removeAllListeners("SIGINT");
  for (const listener of own) process.on("SIGINT", listener);
});

it("reaches every listener with the signal, and sends none", () => {
  const first = vi.fn();
  const second = vi.fn();
  process.on("SIGINT", first);
  process.on("SIGINT", second);

  raiseSignal("SIGINT");

  expect(first.mock.calls).toEqual([["SIGINT"]]);
  expect(second.mock.calls).toEqual([["SIGINT"]]);
  expect(kill).not.toHaveBeenCalled();
});

it("ends the process with the signal where nobody listens", () => {
  raiseSignal("SIGINT");

  expect(kill.mock.calls).toEqual([[process.pid, "SIGINT"]]);
});

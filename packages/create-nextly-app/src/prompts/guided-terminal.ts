/**
 * Where the guided setup reads keys and draws: the process's own terminal.
 * One place for it, so a test can hand the whole setup a terminal of its
 * own and press keys into it.
 */
import type { FlowTerminal } from "./flow/ask";

export function guidedTerminal(): Required<FlowTerminal> {
  return { input: process.stdin, output: process.stdout };
}

/**
 * The requests a component makes as it mounts, held and then answered inside
 * the test that rendered it.
 *
 * A form that asks the server something on mount hears back after the test's
 * own assertions, which run synchronously after `render`. The answer updates
 * state outside `act`, React says so on `console.error`, and on a loaded
 * machine that log can still be on its way to the runner when the file closes:
 * `EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was pending`,
 * failing a run whose every test passed. Hiding the log would hide the next
 * real one too, so instead each answer is let through, and waited for, while
 * the test is still running.
 *
 * Holding the answers until `settle` is deliberate: every test then asserts
 * with its reads still outstanding, which is the slowest the machine can be,
 * on every run rather than only on a busy one.
 *
 * Needs real timers: `settle` waits for macrotask turns.
 *
 * @module test-utils/mount-reads
 */
import { act } from "@testing-library/react";

/** Rounds `settle` allows before it reports what is still asking. */
const MAX_ROUNDS = 10;

interface HeldRead {
  readonly url: string;
  readonly release: () => void;
  /** Settles, never rejects, once the answer has reached the caller. */
  readonly answered: Promise<void>;
}

export interface MountReads {
  /** Every request made while held, in the order made. */
  readonly requested: readonly string[];
  /** How many answers `settle` has let through. */
  readonly released: () => number;
  /**
   * Let every held answer through and wait for what it causes, inside `act`,
   * until a whole round passes with nothing asked. Follow-up requests an
   * answer starts are held and answered the same way. Safe to call twice.
   */
  readonly settle: () => Promise<void>;
  /** Put back the `fetch` that was in force before the hold. */
  readonly restore: () => void;
}

/** One macrotask turn, so timer-scheduled work (react-query's notify) runs. */
function nextTurn(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Hold every `fetch` from now on. Each answer is whatever the `fetch` in force
 * would have given (in unit tests, the setup's refusal), delivered only when
 * `settle` lets it through.
 */
export function holdMountReads(): MountReads {
  const answer = globalThis.fetch;
  const held: HeldRead[] = [];
  const requested: string[] = [];
  let released = 0;

  const holding = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    requested.push(url);
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const response = gate.then(() => answer.call(globalThis, input, init));
    held.push({
      url,
      release,
      answered: response.then(
        () => undefined,
        () => undefined
      ),
    });
    return response;
  }) as typeof fetch;
  globalThis.fetch = holding;

  async function settle(): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const batch = held.splice(0);
      await act(async () => {
        for (const read of batch) read.release();
        released += batch.length;
        await Promise.all(batch.map(read => read.answered));
        // The answer's own continuation runs in microtasks after it; the
        // state it sets is published on a timer. Two turns cover both.
        await nextTurn();
        await nextTurn();
      });
      if (batch.length === 0 && held.length === 0) return;
    }
    throw new Error(
      `Still asking after ${MAX_ROUNDS} rounds: ${held
        .map(read => read.url)
        .join(", ")}`
    );
  }

  return {
    requested,
    released: () => released,
    settle,
    restore: () => {
      if (globalThis.fetch === holding) globalThis.fetch = answer;
    },
  };
}

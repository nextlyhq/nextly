/**
 * Drives the guided setup through the real program on a fake terminal, by
 * what is on screen: each step waits for a question or the review to be
 * drawn ("◆ Database"), then presses its keys. The test file hands the
 * setup this terminal with
 * `vi.mock("../prompts/guided-terminal", async () => (await import("./questions-harness")).guidedTerminalModule())`.
 * What the guided setup draws lands here; what the rest of the run says
 * goes through the clack recorder as before.
 */
import { KEYS, terminal, type FakeTerminal } from "./clack-recorder";

/**
 * A fake terminal as tall as any screen drawn here. The fake keeps every
 * line, as if nothing ever scrolled away, so clack must not think it has
 * only its default 20 rows: it would then redraw a taller screen (the
 * review) as a real terminal that scrolled, and clear lines above it.
 */
function tallTerminal(): FakeTerminal {
  const term = terminal();
  Object.assign(term.output, { rows: 500 });
  return term;
}

const current: { term: FakeTerminal } = { term: tallTerminal() };

/** The fake terminal the next run draws on, new for each test. */
export function freshTerminal(): FakeTerminal {
  current.term = tallTerminal();
  return current.term;
}

export function guidedTerminalModule() {
  return {
    guidedTerminal: () => ({
      input: current.term.input,
      output: current.term.output,
    }),
  };
}

export interface Step {
  /** Text the screen must show before the keys are pressed. */
  on: string;
  keys: readonly string[];
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Presses each step's keys once the screen shows its text and has changed
 * since the step before. `screens` keeps the screen as each step found it.
 * `done` rejects, with the screen, when a step waits too long.
 */
export function drive(steps: readonly Step[]): {
  done: Promise<void>;
  screens: string[];
} {
  const term = current.term;
  const screens: string[] = [];
  const done = (async () => {
    let last = "";
    for (const step of steps) {
      const deadline = Date.now() + 5000;
      for (;;) {
        const now = term.screen();
        if (now !== last && now.includes(step.on)) break;
        if (Date.now() > deadline) {
          throw new Error(`Waited for "${step.on}". The screen:\n${now}`);
        }
        await pause(5);
      }
      // Let the prompt finish drawing and start listening.
      await pause(15);
      const shown = term.screen();
      screens.push(shown);
      last = shown;
      for (const key of step.keys) {
        term.input.write(key);
        // readline holds a lone Esc for 50 ms before reading it as Esc.
        await pause(key === KEYS.esc ? 100 : 5);
      }
    }
  })();
  // A run that ends first leaves the driver waiting; the test reads `done`.
  done.catch(() => undefined);
  return { done, screens };
}

/** Enter at a step: Continue, or the review's Create project. */
export const enter = (on: string): Step => ({ on, keys: [KEYS.enter] });

/** The review's title, as the screen shows it. */
export const REVIEW = "◆ Check your answers before anything is created";

/** The screen from the review's title down, the review alone. */
export function reviewOf(screen: string): string {
  return screen.slice(screen.lastIndexOf("REVIEW"));
}

/**
 * A run and its driver together: the run's result once both are done, or
 * the driver's error, with the screen it waited on, as soon as a step waits
 * too long, rather than the run hanging on a question nobody answers.
 */
export async function withDriver<T>(
  running: Promise<T>,
  driver: { done: Promise<void> }
): Promise<T> {
  await Promise.race([running.then(() => undefined), driver.done]);
  const result = await running;
  await driver.done;
  return result;
}

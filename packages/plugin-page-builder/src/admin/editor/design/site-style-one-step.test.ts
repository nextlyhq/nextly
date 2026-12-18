// @vitest-environment jsdom
/**
 * Several style writes joined into one step of the editor's history: one
 * Undo takes back every write, newest first, or none of them where one is
 * refused, and nothing written around the group joins it.
 *
 * @module admin/editor/design/site-style-one-step.test
 */
import { describe, expect, it, vi } from "vitest";

import {
  joinable,
  recordedAsOne,
  type EditorStep,
} from "./site-style-one-step";

/** An editor's history: the steps on it, as they are recorded and withdrawn. */
function history(): {
  steps: EditorStep[];
  record: (step: EditorStep) => () => void;
} {
  const steps: EditorStep[] = [];
  return {
    steps,
    record: step => {
      steps.push(step);
      return () => {
        steps.splice(steps.indexOf(step), 1);
      };
    },
  };
}

/** A write's step, saying in `log` which half ran, refused where asked. */
const write = (
  log: string[],
  name: string,
  refuses?: "undo" | "redo"
): EditorStep => {
  const half = (which: "undo" | "redo") => (): Promise<boolean> => {
    log.push(`${which} ${name}`);
    return Promise.resolve(refuses !== which);
  };
  return { undo: half("undo"), redo: half("redo") };
};

describe("several writes as one step", () => {
  it("takes one place, undone newest first and redone oldest first", async () => {
    const log: string[] = [];
    const { steps, record } = history();
    const group = recordedAsOne(record);
    group(write(log, "variables"));
    group(write(log, "text styles"));
    group(write(log, "Site text"));

    expect(steps).toHaveLength(1);
    expect(await steps[0]?.undo()).toBe(true);
    expect(log).toEqual([
      "undo Site text",
      "undo text styles",
      "undo variables",
    ]);
    log.length = 0;
    expect(await steps[0]?.redo()).toBe(true);
    expect(log).toEqual([
      "redo variables",
      "redo text styles",
      "redo Site text",
    ]);
  });

  it("puts back what had moved when a write is refused part-way", async () => {
    const log: string[] = [];
    const { steps, record } = history();
    const group = recordedAsOne(record);
    group(write(log, "variables"));
    group(write(log, "text styles", "undo"));
    group(write(log, "Site text"));

    expect(await steps[0]?.undo()).toBe(false);
    // The variables were never touched, and the rows are back.
    expect(log).toEqual([
      "undo Site text",
      "undo text styles",
      "redo Site text",
    ]);
  });

  it("leaves out a write that was withdrawn, and goes with its last", async () => {
    const log: string[] = [];
    const { steps, record } = history();
    const group = recordedAsOne(record);
    const variables = group(write(log, "variables"));
    const styles = group(write(log, "text styles"));

    // The site refused the text styles: the variables stay one Undo.
    styles();
    expect(steps).toHaveLength(1);
    await steps[0]?.undo();
    expect(log).toEqual(["undo variables"]);
    variables();
    expect(steps).toHaveLength(0);
  });

  it("gives a write made after the group was undone a step of its own", async () => {
    const log: string[] = [];
    const { steps, record } = history();
    const group = recordedAsOne(record);
    group(write(log, "variables"));
    await steps[0]?.undo();
    group(write(log, "text styles"));

    expect(steps).toHaveLength(2);
    await steps[1]?.undo();
    expect(log).toEqual(["undo variables", "undo text styles"]);
  });

  it("joins only what is written inside it, though others are written between", () => {
    const log: string[] = [];
    const { steps, record } = history();
    const { record: recordHere, oneStep } = joinable(() => record);
    const within = oneStep();
    within(() => recordHere(write(log, "variables")));
    // An edit made while the import is still being stored.
    recordHere(write(log, "a color"));
    within(() => recordHere(write(log, "text styles")));
    recordHere(write(log, "a size"));

    // The import, the color and the size.
    expect(steps).toHaveLength(3);
    // Another group is a step of its own.
    const next = oneStep();
    next(() => recordHere(write(log, "pasted colors")));
    expect(steps).toHaveLength(4);
  });

  it("stands aside again when a write throws", () => {
    const log: string[] = [];
    const { steps, record } = history();
    const { record: recordHere, oneStep } = joinable(() => record);
    const within = oneStep();
    within(() => recordHere(write(log, "variables")));
    expect(() =>
      within(() => {
        throw new Error("no");
      })
    ).toThrow("no");
    recordHere(write(log, "a color"));
    expect(steps).toHaveLength(2);
  });

  it("records nothing while no editor is connected", () => {
    const run = vi.fn(() => "made");
    const { record, oneStep } = joinable(() => null);
    expect(() => record(write([], "variables"))()).not.toThrow();
    expect(oneStep()(run)).toBe("made");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

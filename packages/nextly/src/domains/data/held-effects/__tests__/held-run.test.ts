/**
 * The run a write is held for is the run's own call chain: inside
 * `holdingFor`, through every await, and nowhere else.
 */
import { describe, expect, it } from "vitest";

import { heldRunInFlow, holdingFor } from "../held-run";

describe("holdingFor", () => {
  it("is the run inside, through awaits, and nothing outside", async () => {
    expect(heldRunInFlow()).toBeUndefined();
    const inside = await holdingFor({ runId: "run-1" }, async () => {
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 1));
      return heldRunInFlow();
    });
    expect(inside).toEqual({ runId: "run-1" });
    expect(heldRunInFlow()).toBeUndefined();
  });

  it("is not seen by work started beside it, and a run inside another is the inner one", async () => {
    let release!: () => void;
    const paused = new Promise<void>(resolve => {
      release = resolve;
    });
    const run = holdingFor({ runId: "outer" }, async () => {
      await paused;
      return [
        heldRunInFlow()?.runId,
        await holdingFor(
          { runId: "inner" },
          async () => heldRunInFlow()?.runId
        ),
        heldRunInFlow()?.runId,
      ];
    });
    const beside = heldRunInFlow();
    release();
    expect({ beside, run: await run }).toEqual({
      beside: undefined,
      run: ["outer", "inner", "outer"],
    });
  });
});

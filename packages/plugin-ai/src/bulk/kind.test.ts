/**
 * What a job says of a step nobody foresaw failing: a fixed sentence, while the
 * log gets the error's class. A driver's own message can quote what was read,
 * and whoever may see a job isn't who may read its entries.
 */
import type { PluginContext, RunStepContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { AIRuntime } from "../runtime";

import { firstPosition, type JobInput, type JobPosition } from "./job";
import { bulkRunKind } from "./kind";
import { startBulk } from "./started";

const SECRET = "duplicate key: (title)=(A private title)";

describe("a job's step that fails unforeseen", () => {
  it("stops the job in fixed words, and logs the error by its class alone", async () => {
    const runtime = {} as AIRuntime;
    const error = vi.fn();
    startBulk(runtime, {
      logger: { error },
      services: {
        runs: { list: () => Promise.reject(new TypeError(SECRET)) },
      },
    } as unknown as PluginContext);
    const step = {
      runId: "run-1",
      now: new Date(0),
      input: {
        task: { owner: "@test/words", name: "alt" },
        target: { collection: "posts", field: "summary" },
        entries: ["1"],
        confirm: "c",
        startId: "s",
        startedOn: null,
        entryCost: null,
      },
      position: firstPosition(new Date(0)),
    } as unknown as RunStepContext<JobInput, JobPosition>;

    const thrown: unknown = await bulkRunKind(runtime)
      .step(step)
      .catch((each: unknown) => each);
    expect(thrown).toMatchObject({
      message:
        "The job stopped unexpectedly. What's done is kept. Resume it to go on.",
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[1]).toMatchObject({
      runId: "run-1",
      error: "TypeError",
    });
    expect(JSON.stringify([thrown, error.mock.calls])).not.toContain(
      "private title"
    );
  });
});

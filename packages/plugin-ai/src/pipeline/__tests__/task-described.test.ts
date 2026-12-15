/**
 * A run is built from the task core describes with it. A run that comes
 * without that description (a Nextly older than this package) can't be
 * built, so it is refused with its own code, and nothing is read or sent.
 */
import { describe, expect, it } from "vitest";

import { pipelineRunner } from "../runner";

import {
  altTextTask,
  completion,
  noTracer,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

describe("a run core hands over without its task's description", () => {
  it("is refused with AI_TASK_NOT_DESCRIBED, reading and sending nothing", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const site = siteWith({ "posts/p1": POST });
    const { declaration: _declaration, ...undescribed } =
      requestFor(altTextTask());

    const refused = await rejection(
      pipelineRunner(runtimeOver(fetch), { site, tracer: noTracer }).run(
        undescribed
      )
    );

    expect(refused).toMatchObject({
      code: "AI_TASK_NOT_DESCRIBED",
      publicMessage: `The AI task "@test/media/alt-text" can't run: this version of Nextly doesn't describe its AI tasks to @nextlyhq/plugin-ai. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was sent to a model.`,
    });
    expect(fetch.bodies).toHaveLength(0);
    expect(site.reads).toEqual([]);
  });
});

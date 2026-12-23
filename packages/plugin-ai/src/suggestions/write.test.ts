/**
 * The order a draft run is admitted in: the draft writer's check, whose
 * version the draft is saved against, is read before the entry the model is
 * sent, so a save landing between the two reads leaves the pinned version
 * behind it and fails the draft as stale rather than being written over.
 */
import { describe, expect, it } from "vitest";

import type { StepDeps } from "../pipeline/steps/deps";
import type { PipelineRun } from "../pipeline/types";
import type { AIRuntime } from "../runtime";

import { startSuggestions } from "./started";
import { admittedEditorView, checkResultPlace } from "./write";

/** A started site: just what admitting a run reads of it. */
function startedRuntime(): AIRuntime {
  const runtime = {} as AIRuntime;
  startSuggestions(runtime, {
    db: {},
    dialect: "sqlite",
    audit: {},
    services: { jobs: { queue: () => Promise.resolve() } },
    logger: {},
    config: {},
  } as never);
  return runtime;
}

describe("a draft run, as it is admitted", () => {
  it("pins the version its draft is saved against before reading what its model is sent", async () => {
    const order: string[] = [];
    // The entry's version, which a save landing right after the model's read
    // moves on.
    let version = 1;
    const run = {
      task: { owner: "@test", name: "draft", resultGoesTo: "draft" },
      request: {
        target: { collection: "articles", id: "e1", field: "alt" },
        content: {
          findEntryById: (
            _collection: string,
            _id: string,
            options?: { withWorkingDraft?: boolean }
          ) => {
            if (options?.withWorkingDraft === true) {
              order.push(`model reads at ${String(version)}`);
              version += 1;
            }
            return Promise.resolve({ id: "e1", alt: "the alt" });
          },
        },
        drafts: {
          check: () => {
            order.push(`pinned at ${String(version)}`);
            return Promise.resolve();
          },
        },
      },
    } as unknown as PipelineRun;
    const deps = {
      runtime: startedRuntime(),
      site: {
        collectionFacts: () =>
          Promise.resolve({
            kind: "collection",
            fieldNames: new Set(["alt"]),
            declaredNames: ["alt"],
            heldBackPaths: new Set<string>(),
            holdsSubmissions: false,
          }),
        readTarget: () => Promise.resolve({ id: "e1" }),
      },
    } as unknown as StepDeps;

    await checkResultPlace(run, deps);

    // Pinned no later than the model's read, so a save after that read is
    // newer than the pinned version.
    expect(order).toEqual(["pinned at 1", "model reads at 1"]);
    expect(admittedEditorView(run)).toEqual({ id: "e1", alt: "the alt" });
  });
});

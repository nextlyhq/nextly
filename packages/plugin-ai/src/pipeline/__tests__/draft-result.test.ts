/**
 * The pipeline's part of a result kept as a draft: refused before anything is sent where it can't be
 * kept, told of the entry the draft is saved over, saved once from the answer core checked, and
 * followed by one activity line.
 */
import type { AIRunDraft } from "nextly/ai-contract";
import { describe, expect, it, vi } from "vitest";

import { gatherData } from "../data";
import { checkResultTarget, handResult } from "../steps/result";
import type { PipelineRun, PipelineTask } from "../types";

import {
  altTextTask,
  POST,
  requestFor,
  runtimeOver,
  siteWith,
} from "./fixtures";

const runtime = runtimeOver(() => Promise.reject(new Error("nothing is sent")));

function draftOn(entry: Record<string, unknown>) {
  const save = vi.fn<AIRunDraft["save"]>(() =>
    Promise.resolve({ keptBack: [] })
  );
  return { entry: { id: "p1", ...entry }, save };
}

async function runOf(
  task: PipelineTask,
  draft?: AIRunDraft,
  field = "title"
): Promise<PipelineRun> {
  return {
    request: {
      ...requestFor(task),
      target: { collection: "posts", id: "p1", field },
      ...(draft === undefined ? {} : { draft }),
    },
    task,
    role: await runtime.role(task.role),
    startedAt: Date.now(),
  };
}

const drafting = altTextTask({ resultGoesTo: "draft" });
const ANSWERED_BY = { provider: "stub", model: "small" };

describe("a result kept as a draft", () => {
  it("is refused where core hands the run no place for it, as is a suggestion", async () => {
    const site = siteWith({});
    for (const run of [
      await runOf(altTextTask({ resultGoesTo: "suggestion" }), draftOn(POST)),
      await runOf(drafting),
    ]) {
      await expect(
        checkResultTarget(run, { runtime, site })
      ).rejects.toMatchObject({
        code: "AI_RESULT_TARGET_UNAVAILABLE",
      });
    }
  });

  it("is refused in a field the site holds back from AI, whole or in part, and taken in another", async () => {
    const site = siteWith({}, [
      { collection: "posts", field: "notes" },
      { collection: "posts", field: "links.owner" },
    ]);
    const entry = {
      ...POST,
      settings: { theme: "dark", apiKey: "sk-in-a-group" },
      links: [{ label: "Home", owner: "someone" }],
      plain: { theme: "dark" },
    };
    for (const field of ["notes", "settings", "links"]) {
      await expect(
        checkResultTarget(await runOf(drafting, draftOn(entry), field), {
          runtime,
          site,
        })
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    for (const field of ["title", "plain", "neverSet"]) {
      await expect(
        checkResultTarget(await runOf(drafting, draftOn(entry), field), {
          runtime,
          site,
        })
      ).resolves.toBeUndefined();
    }
  });

  it("tells the model of the entry the draft is saved over, the declared fields only", async () => {
    const site = siteWith({ "posts/p1": POST });
    const waiting = draftOn({ ...POST, title: "Waiting title" });
    const { content } = await gatherData(await runOf(drafting, waiting), site);
    expect(content.entry?.fields).toEqual({
      title: "Waiting title",
      body: POST.body,
    });
    expect(site.reads).toEqual([]);
  });

  it("is saved from the answer core checked, then told in one activity line, which it doesn't wait on", async () => {
    const site = siteWith({});
    const draft = draftOn(POST);
    const run = await runOf(drafting, draft);
    const checked = { alt: "A red bicycle." };
    const deps = { runtime, site };
    await handResult(run, checked, ANSWERED_BY, deps);
    expect(draft.save).toHaveBeenCalledExactlyOnceWith(checked);
    expect(site.drafted).toEqual(["@test/media/alt-text"]);

    const silent = {
      ...site,
      draftSaved: () => Promise.reject(new Error("no log")),
    };
    await expect(
      handResult(run, checked, ANSWERED_BY, { runtime, site: silent })
    ).resolves.toBeUndefined();
  });

  it("writes no line where the draft is refused", async () => {
    const site = siteWith({});
    const draft = draftOn(POST);
    const refusal = new Error("refused");
    draft.save.mockRejectedValue(refusal);
    await expect(
      handResult(await runOf(drafting, draft), 1, ANSWERED_BY, {
        runtime,
        site,
      })
    ).rejects.toBe(refusal);
    expect(site.drafted).toEqual([]);
  });
});

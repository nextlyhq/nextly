/**
 * The pipeline's part of a result kept as a draft: refused before anything is sent where it can't be
 * kept, told of the entry the draft is saved over, saved once from the answer core checked, and
 * followed by one activity line; with it, the record of what made the version it recorded.
 */
import type { AIRunDraft } from "nextly/ai-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { startSuggestions } from "../../suggestions/started";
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

/** What was recorded in the transactions of the saves that stood. */
const recorded: unknown[] = [];
/** The package's own database, which a save is told of to write the record through. */
const db = {};
startSuggestions(runtime, { db } as never);
beforeEach(() => {
  recorded.length = 0;
});

function draftOn(entry: Record<string, unknown>) {
  // As core makes one: what is written with it runs in its transaction, told the version it saved.
  const save = vi.fn<AIRunDraft["save"]>(async (_answer, within) => {
    const rows: unknown[] = [];
    const insert = (_table: unknown, row: unknown) => {
      rows.push(row);
      return Promise.resolve();
    };
    if (within?.db !== db) throw new Error("another database's");
    await within.write({ insert }, { versionNo: 7 });
    recorded.push(...rows);
    return { keptBack: [], versionNo: 7 };
  });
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
    const kept = await handResult(run, checked, ANSWERED_BY, deps);
    expect(kept).toMatchObject({ suggestionId: null });
    expect(draft.save).toHaveBeenCalledOnce();
    expect(draft.save.mock.calls[0]?.[0]).toBe(checked);
    expect(recorded).toEqual([
      expect.objectContaining({
        collection: "posts",
        entryId: "p1",
        field: "title",
        versionNo: 7,
        via: "draft",
        provider: "stub",
        model: "small",
        runId: kept?.runId,
      }),
    ]);
    expect(site.drafted).toEqual(["@test/media/alt-text"]);

    const silent = {
      ...site,
      draftSaved: () => Promise.reject(new Error("no log")),
    };
    await expect(
      handResult(run, checked, ANSWERED_BY, { runtime, site: silent })
    ).resolves.toBeDefined();
  });

  it("writes no line and no record where the draft is refused", async () => {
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
    expect(recorded).toEqual([]);
  });
});

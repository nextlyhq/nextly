/**
 * The cache's key: any change that could change an answer, or who it is
 * for, gives another key; what can't change it gives the same one. Made from
 * what the run would send, so a field the site never sends can't be in it.
 */
import { describe, expect, it } from "vitest";

import { gatherData } from "../pipeline/data";
import {
  altTextTask,
  POST,
  requestFor,
  siteWith,
} from "../pipeline/__tests__/fixtures";
import type { ResolvedProvider } from "../options";
import type { PipelineRun, PipelineTask, Prepared } from "../pipeline/types";

import { cacheKeyOf, cacheKeyParts } from "./key";

/** The site's providers: `box`, the role's, and `spare`, at addresses of their own. */
const PROVIDERS: readonly ResolvedProvider[] = [
  {
    kind: "openai-compatible",
    id: "box",
    baseURL: "https://models.example.com/v1",
  },
  {
    kind: "openai-compatible",
    id: "spare",
    baseURL: "https://spare.example.com/v1",
  },
];

const ROLE: PipelineRun["role"] = {
  role: "fast",
  provider: "box",
  model: "m1",
  tested: "known",
  setIn: "config",
};

/** A run of `task` on `posts/p1` for `person`, on `role`. */
function runOf(
  options: {
    task?: Partial<PipelineTask>;
    input?: unknown;
    person?: string | null;
    role?: Partial<PipelineRun["role"]>;
    jobId?: string | null;
  } = {}
): PipelineRun {
  const task = altTextTask({ cacheable: true, ...options.task });
  return {
    request: {
      ...requestFor(task, options.input ?? { image: "red-bicycle.jpg" }),
      personId: options.person === undefined ? "person-1" : options.person,
      jobId: options.jobId ?? null,
    },
    task,
    role: { ...ROLE, ...options.role },
    startedAt: 0,
    runId: "0190a7f0-0000-7000-8000-000000000005",
  };
}

/** What the run would send, the post's fields as given. */
function preparedOf(
  run: PipelineRun,
  options: { fields?: Record<string, unknown>; site?: string[] } = {}
): Prepared {
  return {
    siteInstructions: options.site ?? [],
    data: {
      content: {
        input: run.request.input,
        entry: {
          collection: "posts",
          id: "p1",
          fields: options.fields ?? { title: POST.title, body: POST.body },
        },
      },
      leftOut: [],
    },
  };
}

function keyOf(
  run: PipelineRun,
  prepared = preparedOf(run),
  providers = PROVIDERS
): string {
  return cacheKeyOf(cacheKeyParts(run, prepared, providers));
}

/** The site's providers with `box` configured as `box`. */
function withBox(box: ResolvedProvider): readonly ResolvedProvider[] {
  return PROVIDERS.map(each => (each.id === "box" ? box : each));
}

describe("the cache's key", () => {
  const base = keyOf(runOf());

  it("is 64 hex characters, and the same for the same run", () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(keyOf(runOf())).toBe(base);
  });

  it("changes with the task's owner, though the name is the same", () => {
    expect(keyOf(runOf({ task: { owner: "@test/seo" } }))).not.toBe(base);
  });

  it("changes with the task's name", () => {
    expect(keyOf(runOf({ task: { name: "caption" } }))).not.toBe(base);
  });

  it("changes with the input", () => {
    expect(keyOf(runOf({ input: { image: "blue-bicycle.jpg" } }))).not.toBe(
      base
    );
  });

  it("changes with the task's version", () => {
    expect(keyOf(runOf({ task: { version: 3 } }))).not.toBe(base);
  });

  it("changes with the model, and with the provider serving it", () => {
    expect(keyOf(runOf({ role: { model: "m2" } }))).not.toBe(base);
    expect(keyOf(runOf({ role: { provider: "spare" } }))).not.toBe(base);
  });

  it("changes with the address the role's provider is called at, though its id and model stay", () => {
    const run = runOf();
    const moved = withBox({
      kind: "openai-compatible",
      id: "box",
      baseURL: "https://other-models.example.com/v1",
    });
    expect(keyOf(run, preparedOf(run), moved)).not.toBe(base);
  });

  it("stays the same whatever variable the provider's key is read from", () => {
    const run = runOf();
    const keyed = withBox({
      kind: "openai-compatible",
      id: "box",
      baseURL: "https://models.example.com/v1",
      apiKeyEnv: "OTHER_MODELS_KEY",
    });
    expect(keyOf(run, preparedOf(run), keyed)).toBe(base);
  });

  it("changes with the role", () => {
    expect(keyOf(runOf({ role: { role: "writer" } }))).not.toBe(base);
  });

  it("changes with the task's own instructions, and with the site's", () => {
    expect(
      keyOf(runOf({ task: { instructions: "Describe it in five words." } }))
    ).not.toBe(base);
    const run = runOf();
    expect(
      keyOf(run, preparedOf(run, { site: ["Write in British English."] }))
    ).not.toBe(base);
  });

  it("changes with the answer's shape, and with whether it is sent as structured output", () => {
    const output = {
      type: "object",
      properties: { caption: { type: "string" } },
      required: ["caption"],
    };
    expect(keyOf(runOf({ task: { output } }))).not.toBe(base);
    expect(
      keyOf(
        runOf({
          task: { abilities: { structuredOutput: true, imageInput: false } },
        })
      )
    ).not.toBe(base);
  });

  it("changes with what the entry holds", () => {
    const run = runOf();
    expect(
      keyOf(run, preparedOf(run, { fields: { title: "Autumn ride" } }))
    ).not.toBe(base);
  });

  it("changes with the person it is kept for, and keeps trusted server code apart", () => {
    const other = keyOf(runOf({ person: "person-2" }));
    const server = keyOf(runOf({ person: null }));
    expect(new Set([base, other, server]).size).toBe(3);
  });

  it("stays the same whatever job the run came in", () => {
    expect(keyOf(runOf({ jobId: "job-1" }))).toBe(base);
  });

  it("is made from what is sent: a field the site starts never sending changes it", async () => {
    const run = runOf();
    const entries = { "posts/p1": POST };
    const before = await gatherData(run, siteWith(entries));
    const after = await gatherData(
      run,
      siteWith(entries, [{ collection: "posts", field: "body" }])
    );
    const sentBefore = keyOf(run, { siteInstructions: [], data: before });
    const sentAfter = keyOf(run, { siteInstructions: [], data: after });
    expect(sentAfter).not.toBe(sentBefore);
    // Nothing else changed: the same list gives the same key.
    const again = await gatherData(
      run,
      siteWith(entries, [{ collection: "posts", field: "body" }])
    );
    expect(keyOf(run, { siteInstructions: [], data: again })).toBe(sentAfter);
  });
});

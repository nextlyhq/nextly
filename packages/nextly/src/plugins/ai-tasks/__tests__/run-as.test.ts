/**
 * Who a plugin's AI run is made as: always somebody, and never trusted code.
 *
 * What separates a right door from a plausible wrong one: an `overrideAccess`
 * carried through from an untyped call, a key's run judged as the person who
 * made the key, and a scope built by hand let run on no key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import type { AuthContext } from "../../../auth/middleware";

const seen = vi.hoisted(() => ({
  runs: [] as Array<{ caller: unknown; args: unknown }>,
  confirmed: [] as unknown[],
  bulk: [] as unknown[],
}));

vi.mock("../../../domains/ai/ai-wiring", () => ({
  aiService: () => ({
    run: async (caller: unknown, args: unknown) => {
      seen.runs.push({ caller, args });
      return { output: null, usage: null };
    },
    confirmCaller: async (caller: unknown) => {
      seen.confirmed.push(caller);
    },
    checkBulkJob: async (caller: unknown) => {
      seen.bulk.push(caller);
    },
    status: async () => ({
      tasks: [
        { owner: "@a/one", name: "alt", available: true },
        { owner: "@b/two", name: "alt", available: false },
      ],
    }),
  }),
}));

import { aiTaskStatusAs, checkBulkAIJobAs, runAITaskAs } from "../run-as";

const task = { owner: "@a/one", name: "alt" };
const person = { user: { id: "u1" } };
const grants = [
  { slug: "read-posts", action: "read", resource: "posts" },
] as const;
const onKey = {
  user: { id: "u1" },
  authenticatedScope: apiKeyScopeFrom({
    grants,
    roles: ["narrow"],
    apiKeyId: "key-1",
    userId: "u1",
  }),
};
const callerOf = (at = 0) => seen.runs[at]?.caller as AuthContext | null;

beforeEach(() => {
  seen.runs.length = 0;
  seen.confirmed.length = 0;
  seen.bulk.length = 0;
});

describe("an AI run from a plugin's code", () => {
  it("is made as the person named, part of the job named", async () => {
    await runAITaskAs(person, { task, input: {}, jobId: "job-1" });
    expect(callerOf()).toMatchObject({ userId: "u1", authMethod: "session" });
    expect(seen.runs[0]?.args).toMatchObject({
      startedBy: "bulk",
      jobId: "job-1",
    });
  });

  it("claims no job where none is named", async () => {
    await runAITaskAs(person, { task, input: {} });
    expect(seen.runs[0]?.args).toMatchObject({
      startedBy: undefined,
      jobId: undefined,
    });
  });

  it("says it came from the command line, and names the agent that asked, but for a job's run", async () => {
    const agent = { id: "pass-1", name: "Docs agent" };
    await runAITaskAs(person, { task, input: {}, startedBy: "cli", agent });
    await runAITaskAs(person, {
      task,
      input: {},
      startedBy: "cli",
      jobId: "job-1",
    });
    expect(seen.runs.map(each => each.args)).toMatchObject([
      { startedBy: "cli", agent },
      { startedBy: "bulk", jobId: "job-1", agent: null },
    ]);
  });

  it("is never trusted code, whatever an untyped call carries", async () => {
    const untyped = { task, input: {}, overrideAccess: true } as never;
    await runAITaskAs(person, untyped);
    expect(callerOf()).toMatchObject({ userId: "u1" });
    await expect(
      runAITaskAs({ user: undefined } as never, untyped)
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(seen.runs).toHaveLength(1);
  });

  it("is made on the key a scope came from, on the key's own grants", async () => {
    await runAITaskAs(onKey, { task, input: {} });
    expect(callerOf()).toMatchObject({
      authMethod: "api-key",
      apiKeyId: "key-1",
      permissions: ["read-posts"],
      roles: ["narrow"],
    });
    expect(seen.confirmed).toHaveLength(1);
  });

  it("is refused for a scope no key stands behind", async () => {
    const copied = {
      ...onKey,
      authenticatedScope: { ...onKey.authenticatedScope },
    };
    await expect(
      runAITaskAs(copied, { task, input: {} })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(seen.runs).toHaveLength(0);
  });
});

describe("what a caller may do", () => {
  it("is asked of the key for a caller on one", async () => {
    await checkBulkAIJobAs(onKey);
    expect(seen.bulk[0]).toMatchObject({
      authMethod: "api-key",
      permissions: ["read-posts"],
    });
  });

  it("is answered for the task named, not for another plugin's of its name", async () => {
    const target = { collection: "posts" };
    expect(
      await aiTaskStatusAs(person, { owner: "@b/two", name: "alt" }, target)
    ).toMatchObject({ available: false });
    expect(
      await aiTaskStatusAs(person, { owner: "@c/three", name: "alt" }, target)
    ).toBeUndefined();
  });
});

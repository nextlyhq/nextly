/**
 * What the Activity log's row for one tool call says, without a database: who
 * core says called, the names a tool declares and never what a caller wrote in
 * their place, and that a row that can't be written, or not in time, is no
 * matter of the call's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordSettingsActivity } from "../../domains/audit/record-settings-activity";
import { existingDocumentIds } from "../../services/lib/readable-documents";
import { registeredContentKinds } from "../../services/lib/registered-content-slugs";
import {
  LONGEST_WAIT_MS,
  recordToolCall,
  type PluginToolCall,
  type ToolCaller,
} from "../run/tool-call";

vi.mock("../../domains/audit/record-settings-activity", () => ({
  recordSettingsActivity: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../services/lib/readable-documents", () => ({
  existingDocumentIds: vi.fn(),
}));
vi.mock("../../services/lib/registered-content-slugs", () => ({
  registeredContentKinds: vi.fn(),
}));

const CREDENTIAL = "ncc_0123456789abcdef0123456789abcdef";
const REQUEST = "5b1c7f0e-9f0a-4b7e-8a52-0f6d3c1e2a4b";

const APP: ToolCaller = {
  actor: { type: "user", id: "u-1" },
  agentName: "Menu assistant",
  credential: { kind: "ai-app-pass", id: CREDENTIAL },
};

const callOf = (changes: Partial<PluginToolCall> = {}): PluginToolCall => ({
  tool: "get_review_state",
  changes: false,
  inputs: ["document"],
  outcome: "done",
  requestId: REQUEST,
  ...changes,
});

/** The one row written, as it was handed to the log. */
function written() {
  const rows = vi.mocked(recordSettingsActivity).mock.calls;
  expect(rows).toHaveLength(1);
  return rows[0][0];
}

beforeEach(() => {
  vi.mocked(recordSettingsActivity).mockReset().mockResolvedValue();
  vi.mocked(registeredContentKinds)
    .mockReset()
    .mockResolvedValue(
      new Map([
        ["posts", "collection"],
        ["homepage", "single"],
      ])
    );
  vi.mocked(existingDocumentIds)
    .mockReset()
    .mockImplementation(async (_slug, ids) =>
      new Set(ids.some(id => id.toLowerCase() === "post-1") ? ["post-1"] : [])
    );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a tool call's row", () => {
  it("is an agent's, for the person or key core authenticated", async () => {
    await recordToolCall(APP, callOf());
    expect(written()).toMatchObject({
      action: "read",
      entityTitle: "get_review_state",
      required: true,
      actor: {
        type: "user",
        id: "u-1",
        attribution: {
          door: "chat-app",
          agent: { name: "Menu assistant" },
          credentialId: CREDENTIAL,
        },
      },
      metadata: {
        tool: "get_review_state",
        outcome: "done",
        level: "read",
        inputs: ["document"],
        requestId: REQUEST,
        credential: "ai-app-pass",
      },
    });
  });

  it.each([null, "", "x".repeat(400), "Bearer abcdefghijklmnopqrstuvwxyz"])(
    "names an agent where its name is %j, so it is kept as agents' rows are",
    async agentName => {
      await recordToolCall({ ...APP, agentName }, callOf());
      expect(written().actor?.attribution?.agent).toEqual({ name: "an agent" });
    }
  );

  it("is a run for a tool that changes something, whatever became of it", async () => {
    await recordToolCall(
      APP,
      callOf({ changes: true, outcome: "refused", reason: "FORBIDDEN" })
    );
    expect(written()).toMatchObject({
      action: "run",
      metadata: { outcome: "refused", reason: "FORBIDDEN", level: "change" },
    });
  });

  it("names a document that is there, by the ID it is stored under, and no other", async () => {
    const memberOf = async (document: PluginToolCall["document"]) => {
      vi.mocked(recordSettingsActivity).mockClear();
      await recordToolCall(APP, callOf({ document }));
      return written().metadata?.member;
    };
    const posts = { scopeKind: "collection", scopeSlug: "posts" };
    expect(await memberOf({ collection: "posts", id: "POST-1" })).toEqual({
      ...posts,
      entryId: "post-1",
    });
    expect(await memberOf({ collection: "posts", id: "my secret" })).toEqual(
      posts
    );
    expect(await memberOf({ collection: "posts", id: "post-1\u0000" })).toEqual(
      posts
    );
    expect(await memberOf({ single: "homepage" })).toEqual({
      scopeKind: "single",
      scopeSlug: "homepage",
    });
    expect(await memberOf({ single: "posts" })).toBeUndefined();
    expect(await memberOf({ collection: "my secret" })).toBeUndefined();
  });

  it("holds no name that isn't one, whoever hands it over", async () => {
    await recordToolCall(
      APP,
      callOf({
        tool: "not a tool",
        inputs: ["document", "my secret value", "nx_live_0a1b2c3d4e5f_secret"],
        otherInputs: 2,
        reason: "it said: my secret",
        requestId: "whatever I like",
        address: async () => "my secret/value",
      })
    );
    expect(written().metadata).toEqual({
      outcome: "done",
      level: "read",
      inputs: ["document"],
      otherInputs: 4,
      credential: "ai-app-pass",
    });
    expect(written().entityTitle).toBe("");
  });

  it("is written without what can't be read", async () => {
    vi.mocked(registeredContentKinds).mockRejectedValue(new Error("away"));
    await recordToolCall(
      APP,
      callOf({
        document: { collection: "posts", id: "post-1" },
        address: () => Promise.reject(new Error("away")),
      })
    );
    expect(written().metadata).not.toHaveProperty("member");
    expect(written().metadata).not.toHaveProperty("address");
  });
});

describe("a row that isn't written", () => {
  it("fails nothing", async () => {
    vi.mocked(recordSettingsActivity).mockRejectedValue(new Error("no room"));
    await expect(recordToolCall(APP, callOf())).resolves.toBeUndefined();
  });

  it("is waited for two seconds and no longer", async () => {
    vi.useFakeTimers();
    vi.mocked(recordSettingsActivity).mockReturnValue(
      new Promise<void>(() => undefined)
    );
    let answered = false;
    const done = recordToolCall(APP, callOf()).then(() => {
      answered = true;
    });
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS - 1);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(answered).toBe(true);
  });
});

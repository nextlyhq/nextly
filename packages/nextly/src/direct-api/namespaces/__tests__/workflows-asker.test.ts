/**
 * Which key a `nextly.workflows` call is recorded as made with: the id that
 * goes beside the scope the call is judged by.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";
import {
  apiKeyScopeFrom,
  narrowScope,
} from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import type { NextlyContext } from "../context";

const seen = vi.hoisted(() => ({ keyIds: [] as unknown[] }));

vi.mock("../../../api/workflows", () => ({
  workflowAskerOf: async (_auth: unknown, keyId: unknown) => {
    seen.keyIds.push(keyId);
    return {};
  },
  workflowOperations: { list: async () => ({ items: [] }) },
}));

import { createWorkflowsNamespace } from "../workflows";

const workflows = createWorkflowsNamespace({
  defaultConfig: {},
} as unknown as NextlyContext);

const grants = grantsNamed(["read-settings"]);
const requestsKey = apiKeyScopeFrom({
  grants,
  apiKeyId: "key-1",
  userId: "owner",
});
const anotherKey = apiKeyScopeFrom({
  grants,
  apiKeyId: "key-2",
  userId: "owner",
});
const inRequest = <T>(work: () => T) => runWithCallerScope(requestsKey, work);

beforeEach(() => {
  seen.keyIds.length = 0;
});

describe("the key a workflow call is recorded under", () => {
  it("is the request's, for a call naming its owner", async () => {
    await inRequest(() => workflows.list({ user: { id: "owner" } }));
    expect(seen.keyIds).toEqual(["key-1"]);
  });

  it("is the request's, whatever id a call gives without a key", async () => {
    await inRequest(() =>
      workflows.list({ user: { id: "owner" }, apiKeyId: "key-2" })
    );
    expect(seen.keyIds).toEqual(["key-1"]);
  });

  it("is the request's where it runs under a narrowed scope", async () => {
    await runWithCallerScope(
      narrowScope(requestsKey, () => true),
      () => workflows.list({ user: { id: "owner" }, apiKeyId: "key-2" })
    );
    expect(seen.keyIds).toEqual(["key-1"]);
  });

  it("is the one a call gives beside the key it passes", async () => {
    await inRequest(() =>
      workflows.list({
        user: { id: "owner" },
        actor: anotherKey,
        apiKeyId: "key-2",
      })
    );
    expect(seen.keyIds).toEqual(["key-2"]);
  });

  it("is not guessed for a call that passes a key without its id", async () => {
    await inRequest(() =>
      workflows.list({ user: { id: "owner" }, actor: anotherKey })
    );
    expect(seen.keyIds).toEqual([undefined]);
  });
});

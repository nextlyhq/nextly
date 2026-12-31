/**
 * Which key a `nextly.workflows` call is recorded as made with: the id that
 * goes beside the scope the call is judged by.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";
import {
  apiKeyScope,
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

/** `call` is refused before anything asks for its key, as an AI call naming another key is. */
async function expectAnotherKeyRefused(
  call: () => Promise<unknown>
): Promise<void> {
  await expect(call()).rejects.toMatchObject({
    code: "AUTH_REQUIRED",
    logContext: { cause: "key-mismatch" },
  });
  expect(seen.keyIds).toEqual([]);
}

describe("the key a workflow call is recorded under", () => {
  it("is the request's, for a call naming its owner", async () => {
    await inRequest(() => workflows.list({ user: { id: "owner" } }));
    expect(seen.keyIds).toEqual(["key-1"]);
  });

  it("is the request's where it runs under a narrowed scope", async () => {
    await runWithCallerScope(
      narrowScope(requestsKey, () => true),
      () => workflows.list({ user: { id: "owner" }, apiKeyId: "key-1" })
    );
    expect(seen.keyIds).toEqual(["key-1"]);
  });

  it("is refused where a call names another than the request's", async () => {
    for (const scope of [requestsKey, narrowScope(requestsKey, () => true)]) {
      await expectAnotherKeyRefused(() =>
        runWithCallerScope(scope, () =>
          workflows.list({ user: { id: "owner" }, apiKeyId: "key-2" })
        )
      );
    }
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

  it("is the one a passed key's own scope names, for a call that gives no id", async () => {
    await inRequest(() =>
      workflows.list({ user: { id: "owner" }, actor: anotherKey })
    );
    expect(seen.keyIds).toEqual(["key-2"]);
  });

  it("is refused where a call names another than the key it passes, or the instance's", async () => {
    await expectAnotherKeyRefused(() =>
      workflows.list({
        user: { id: "owner" },
        actor: anotherKey,
        apiKeyId: "key-3",
      })
    );
    await expectAnotherKeyRefused(() =>
      createWorkflowsNamespace({
        defaultConfig: { user: { id: "owner" }, actor: anotherKey },
      } as unknown as NextlyContext).list({ apiKeyId: "key-3" })
    );
  });

  it("is the one a call gives beside a scope built by hand", async () => {
    await workflows.list({
      user: { id: "owner" },
      actor: apiKeyScope(grants),
      apiKeyId: "key-3",
    });
    expect(seen.keyIds).toEqual(["key-3"]);
  });

  it("is the instance's own key, for an instance made for one", async () => {
    const forKey = createWorkflowsNamespace({
      defaultConfig: { user: { id: "owner" }, actor: anotherKey },
    } as unknown as NextlyContext);
    await forKey.list();
    expect(seen.keyIds).toEqual(["key-2"]);
  });

  it("is not guessed for a call that passes a scope built by hand without its id", async () => {
    await inRequest(() =>
      workflows.list({ user: { id: "owner" }, actor: apiKeyScope(grants) })
    );
    expect(seen.keyIds).toEqual([undefined]);
  });
});

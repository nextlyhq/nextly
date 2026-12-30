/**
 * An answer a route handler goes on writing once it has returned is written as
 * the request it answers: by the key that made it, to its end.
 */
import { describe, expect, it } from "vitest";

import { grantsNamed } from "../../auth/__tests__/helpers/grants-named";
import { apiKeyScopeFrom } from "../../auth/authenticated-scope";
import {
  currentCallerScope,
  requestAuthenticatedAs,
} from "../../auth/caller-scope";
import { withErrorHandler } from "../with-error-handler";

const KEY = apiKeyScopeFrom({
  grants: grantsNamed(["read-posts"]),
  userId: "owner",
  apiKeyId: "key-1",
});
const encoder = new TextEncoder();

/** Three parts, each saying whose request it was written in. */
const parts = () => {
  let part = 0;
  return new ReadableStream({
    pull(controller) {
      part += 1;
      if (part > 3) return controller.close();
      const whose = currentCallerScope() === KEY ? "key" : "nobody";
      controller.enqueue(encoder.encode(`${part}:${whose} `));
    },
  });
};

/** What a handler answers whose request authenticated as `scope`. */
const answerTo = async (scope: typeof KEY | null) => {
  const handler = withErrorHandler((request: Request) => {
    requestAuthenticatedAs(request, scope);
    return Promise.resolve(
      new Response(parts(), { status: 202, headers: { "x-kept": "yes" } })
    );
  });
  return handler(new Request("http://localhost/"));
};

describe("withErrorHandler and an answer still being written", () => {
  it("writes every part in the request of the key that made it", async () => {
    const answer = await answerTo(KEY);
    expect(await answer.text()).toBe("1:key 2:key 3:key ");
    expect([answer.status, answer.headers.get("x-kept")]).toEqual([202, "yes"]);
    expect(currentCallerScope()).toBeUndefined();
  });

  it("control: writes one for a caller who is no key", async () => {
    expect(await (await answerTo(null)).text()).toBe(
      "1:nobody 2:nobody 3:nobody "
    );
  });
});

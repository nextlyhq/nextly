/**
 * The key a request authenticated with is the caller scope of all it runs, and
 * of nothing else: not of another request, nor of what runs once it has ended
 * or apart from it.
 */
import { AsyncResource } from "node:async_hooks";

import { describe, expect, it, vi } from "vitest";

import { authorizeTrigger } from "../api/trigger-auth";

import { grantsNamed } from "./__tests__/helpers/grants-named";
import { startAlone } from "../di/boot/start-alone";
import { makePrincipal } from "../plugins/principals/principal";

import { apiKeyScopeFrom } from "./authenticated-scope";
import {
  currentCallerScope,
  effectiveCallerScope,
  requestAuthenticatedAs,
  runDetachedFromRequest,
  runForRequest,
  runWithCallerScope,
} from "./caller-scope";
import { runAsPrincipal } from "./principal-scope";
import { readInThisContext } from "./read-in-this-context";

const request = (path = "/") => new Request(`http://localhost${path}`);
const keyOf = (userId: string, slug = "read-posts") =>
  apiKeyScopeFrom({ grants: grantsNamed([slug]), userId, apiKeyId: slug });
const KEY = keyOf("owner");
const REFUSED = expect.objectContaining({ code: "FORBIDDEN" });

/** A turn of the event loop, so two requests interleave. */
const turn = () => new Promise(resolve => setImmediate(resolve));

describe("the key a request authenticated with", () => {
  it("is in force for what the request runs after it, awaited or not", async () => {
    const seen = await runForRequest(request(), async () => {
      const before = currentCallerScope();
      await turn();
      requestAuthenticatedAs(request(), KEY);
      await turn();
      return [before, currentCallerScope()];
    });
    expect(seen).toEqual([undefined, KEY]);
    expect(currentCallerScope()).toBeUndefined();
  });

  it("is its own for each of two requests served at once", async () => {
    const serve = (scope: typeof KEY) =>
      runForRequest(request(), async () => {
        requestAuthenticatedAs(request(), scope);
        await turn();
        await turn();
        return currentCallerScope();
      });
    const other = keyOf("person-2");
    expect(await Promise.all([serve(KEY), serve(other)])).toEqual([KEY, other]);
  });

  it("is none for the next request on the same connection", async () => {
    // One callback chain serves both, as a kept-alive connection's does.
    const connection = new AsyncResource("CONNECTION");
    const serve = (work: () => unknown) =>
      connection.runInAsyncScope(() => runForRequest(request(), work));
    serve(() => requestAuthenticatedAs(request(), KEY));
    expect(serve(() => currentCallerScope())).toBeUndefined();
  });

  it("is kept where a request passes a second door", () => {
    const one = request();
    runForRequest(one, () => {
      requestAuthenticatedAs(request(), KEY);
      expect(runForRequest(one, () => currentCallerScope())).toBe(KEY);
    });
  });

  it("holds a request made from it until that one authenticates", () => {
    runForRequest(request("/outer"), () => {
      requestAuthenticatedAs(request(), KEY);
      runForRequest(request("/inner"), () => {
        expect(currentCallerScope()).toBe(KEY);
        requestAuthenticatedAs(request(), null);
        expect(currentCallerScope()).toBeUndefined();
      });
      expect(currentCallerScope()).toBe(KEY);
    });
  });

  it("reaches no request made from under a pinned scope, once that one says who it is", () => {
    runWithCallerScope(KEY, () =>
      runForRequest(request("/inner"), () => {
        expect(currentCallerScope()).toBe(KEY);
        requestAuthenticatedAs(request(), null);
        expect(currentCallerScope()).toBeUndefined();
      })
    );
  });

  it("is not that of a start the request began, nor of what the start left running", () => {
    let later: () => unknown = () => "never set";
    runForRequest(request(), () => {
      startAlone(() => {
        later = AsyncResource.bind(() => currentCallerScope());
      });
      requestAuthenticatedAs(request(), KEY);
      expect(later()).toBeUndefined();
    });
    expect(later()).toBeUndefined();
  });

  it("is left behind by work that runs apart from the request", () => {
    runForRequest(request(), () => {
      requestAuthenticatedAs(request(), KEY);
      expect(runDetachedFromRequest(() => currentCallerScope())).toBe(
        undefined
      );
    });
  });

  it("is not that of a pass a key starts by hand, which is nobody's", async () => {
    const post = new Request("http://localhost/jobs/run", { method: "POST" });
    const during = await runForRequest(post, async () => {
      await authorizeTrigger(post, {
        reason: "test",
        requirePermission: () => {
          requestAuthenticatedAs(post, KEY);
          return Promise.resolve({
            userId: "owner",
            authMethod: "api-key",
            permissions: [],
            roles: [],
          });
        },
      });
      return currentCallerScope();
    });
    expect(during).toBeUndefined();
  });

  it("is said of nothing where no request is being served", () => {
    requestAuthenticatedAs(request(), KEY);
    expect(currentCallerScope()).toBeUndefined();
  });

  it("gives way to the scope a call pins", () => {
    const narrower = keyOf("owner", "read-pages");
    runForRequest(request(), () => {
      requestAuthenticatedAs(request(), KEY);
      expect(runWithCallerScope(narrower, () => currentCallerScope())).toBe(
        narrower
      );
    });
  });
});

describe("another authentication while a request is served", () => {
  const bearing = (key: string) =>
    new Request("http://localhost/", {
      headers: { authorization: `Bearer ${key}` },
    });
  const signedIn = () =>
    new Request("http://localhost/", {
      headers: { cookie: "nextly_session=somebody" },
    });
  const OTHER = keyOf("person-2");
  const mine = bearing("nx_mine");
  /** What is in force after `said`, while `served` is being served. */
  const after = (
    served: Request,
    ...said: [Request, typeof KEY | null][]
  ): unknown =>
    runForRequest(served, () => {
      for (const [request, scope] of said) {
        requestAuthenticatedAs(request, scope);
      }
      return currentCallerScope();
    });

  it("leaves the request's key, whether it was a person's or another key's", () => {
    expect(after(mine, [mine, KEY], [signedIn(), null])).toBe(KEY);
    expect(after(mine, [mine, KEY], [bearing("nx_other"), OTHER])).toBe(KEY);
  });

  it("leaves the first answer where the same request is authenticated twice", () => {
    expect(after(mine, [mine, KEY], [mine, keyOf("owner", "x")])).toBe(KEY);
    expect(after(mine, [mine, KEY], [mine, null])).toBe(KEY);
  });

  it("is the request's own where a copy of it was authenticated", () => {
    const copy = new Request(mine, { method: "POST" });
    expect(copy).not.toBe(mine);
    expect(after(mine, [copy, KEY], [signedIn(), null])).toBe(KEY);
  });

  it("leaves a signed-in person's request that person's", () => {
    const served = signedIn();
    expect(after(served, [served, null], [mine, KEY])).toBeUndefined();
  });

  it("leaves the person of a request that carries a key too, where another carries that key alone", () => {
    const both = new Request("http://localhost/", {
      headers: {
        authorization: "Bearer nx_mine",
        cookie: "nextly_session=somebody",
      },
    });
    expect(after(both, [both, null], [mine, KEY])).toBeUndefined();
    // The control: that key is the caller of the request that carries it alone.
    expect(after(mine, [mine, KEY])).toBe(KEY);
  });

  it("is taken where nothing is known yet, until the request's own answer", () => {
    const other = bearing("nx_other");
    expect(after(mine, [other, OTHER])).toBe(OTHER);
    expect(after(mine, [other, OTHER], [mine, KEY])).toBe(KEY);
    expect(after(mine, [signedIn(), null], [mine, KEY])).toBe(KEY);
    // Within a request made from a key's, that key is what is known.
    runForRequest(mine, () => {
      requestAuthenticatedAs(mine, KEY);
      expect(after(signedIn(), [other, OTHER])).toBe(KEY);
    });
  });
});

describe("whom a key in force answers for", () => {
  const inside = <T>(work: () => T) =>
    runForRequest(request(), () => {
      requestAuthenticatedAs(request(), KEY);
      return work();
    });

  it("is its owner, and not nobody, who is a visitor", () => {
    expect(inside(() => effectiveCallerScope(undefined, "owner"))).toBe(KEY);
    expect(
      inside(() => effectiveCallerScope(undefined, undefined))
    ).toBeUndefined();
  });

  it("is not somebody else", () => {
    expect(() =>
      inside(() => effectiveCallerScope(undefined, "person-2"))
    ).toThrow(REFUSED);
  });

  it("is whom the call that passed the key names beside it", () => {
    const passed = keyOf("person-3");
    const nested = (userId: string) =>
      runWithCallerScope(
        passed,
        () => effectiveCallerScope(undefined, userId),
        "person-2"
      );
    expect(nested("person-2")).toBe(passed);
    expect(() => nested("person-3")).toThrow(REFUSED);
  });

  it("is no plugin-defined person, who is judged alone", () => {
    const member = makePrincipal("members:member", "m1", {});
    expect(
      inside(() =>
        runAsPrincipal(member, () => effectiveCallerScope(undefined, "x"))
      )
    ).toBeUndefined();
  });
});

describe("an answer read after its route returned", () => {
  const encoder = new TextEncoder();
  /** An answer whose every part says whose key it was written under. */
  const answerOf = (parts: number) => {
    let part = 0;
    return new Response(
      new ReadableStream({
        async pull(controller) {
          part += 1;
          if (part > parts) return controller.close();
          await turn();
          const whose = currentCallerScope() === KEY ? "key" : "nobody";
          controller.enqueue(encoder.encode(`${part}:${whose} `));
        },
      }),
      { status: 201, headers: { "x-kept": "yes" } }
    );
  };

  it("is written in the context that made it, to its end", async () => {
    const answer = runWithCallerScope(KEY, () =>
      readInThisContext(answerOf(3))
    );
    expect(await answer.text()).toBe("1:key 2:key 3:key ");
    expect([answer.status, answer.headers.get("x-kept")]).toEqual([201, "yes"]);
  });

  it("tells the body when its reader stops, and keeps an answer without one", async () => {
    let stopped: unknown;
    const answer = readInThisContext(
      new Response(
        new ReadableStream({
          pull: controller => controller.enqueue(encoder.encode("x")),
          cancel: reason => {
            stopped = reason;
          },
        })
      )
    );
    await answer.body?.cancel("enough");
    expect(stopped).toBe("enough");
    const empty = new Response(null, { status: 204 });
    expect(readInThisContext(empty)).toBe(empty);
    // The end of an answer is told at once where it has no body, and otherwise
    // when it has been read whole or its reader stops, once.
    const ended = vi.fn();
    readInThisContext(empty, ended);
    expect(ended).toHaveBeenCalledTimes(1);
    const whole = readInThisContext(new Response("whole"), ended);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(await whole.text()).toBe("whole");
    expect(ended).toHaveBeenCalledTimes(2);
    await readInThisContext(new Response("left"), ended).body?.cancel();
    expect(ended).toHaveBeenCalledTimes(3);
  });
});

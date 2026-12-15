// @vitest-environment jsdom
/**
 * What the SEO tab asks its route: the document as typed, the tab's own
 * values included, since the page's structured data reads them (a chosen
 * share image is the image an article is described with), and again once a
 * change to any of them settles.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { body: unknown }[]);
/** Whether the route answers at once, or never, as a slow read stays open. */
const route = vi.hoisted(() => ({
  answers: true,
  /** Whether the route refuses instead, as a failed read does. */
  fails: false,
  value: undefined as unknown,
}));
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  writePluginRoute: (request: { body: unknown }) => {
    sent.push({ body: request.body });
    if (route.fails) return Promise.reject(new Error("the read failed"));
    return route.answers
      ? Promise.resolve(route.value)
      : new Promise<undefined>(() => {});
  },
}));

import { useSeoTabContext } from "../use-seo-tab-context";

const TARGET = {
  kind: "collection" as const,
  slug: "posts",
  locale: null,
  id: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  route.answers = true;
  route.fails = false;
  route.value = undefined;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("what the SEO tab asks its route", () => {
  it("sends the tab's own values, and asks again when one of them changes", async () => {
    const { rerender } = renderHook(
      ({ document }) => useSeoTabContext(TARGET, document),
      {
        initialProps: {
          document: { title: "Post", seo: { ogImage: "m1" } } as Record<
            string,
            unknown
          >,
        },
      }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      document: { seo: { ogImage: "m1" } },
    });

    rerender({ document: { title: "Post", seo: { ogImage: "m2" } } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      document: { seo: { ogImage: "m2" } },
    });
  });

  it("waits for typing to settle even while a slow read is cut short", async () => {
    route.answers = false;
    const doc = (title: string) => ({ title, seo: {} });
    const { rerender } = renderHook(
      ({ document }) => useSeoTabContext(TARGET, document),
      { initialProps: { document: doc("P") as Record<string, unknown> } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(sent).toHaveLength(1);

    // Each key cuts the read in flight short; none is sent until the typing
    // has paused.
    for (const title of ["Po", "Pos", "Post"]) {
      rerender({ document: doc(title) });
      await act(() => vi.advanceTimersByTimeAsync(100));
    }
    expect(sent).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({ document: { title: "Post" } });
  });

  it("forgets another document's levels when it moves to a new one", async () => {
    route.value = { levels: {}, typeLabel: "Post" };
    const document = { title: "P" };
    const { result, rerender } = renderHook(
      ({ target }) => useSeoTabContext(target, document),
      { initialProps: { target: TARGET } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.context).toEqual(route.value);

    route.answers = false;
    rerender({ target: { ...TARGET, locale: "es" } });
    expect(result.current.context).toBeUndefined();
    expect(result.current.status).toBe("loading");
  });

  it("reads a language's levels again when it comes back to one before another's were read", async () => {
    route.value = { levels: {}, typeLabel: "Post" };
    const document = { title: "P" };
    const { result, rerender } = renderHook(
      ({ target }) => useSeoTabContext(target, document),
      { initialProps: { target: TARGET } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(sent).toHaveLength(1);

    // To Spanish and back before Spanish is asked about: the first
    // language's levels were let go, so they are read again.
    rerender({ target: { ...TARGET, locale: "es" } });
    await act(() => vi.advanceTimersByTimeAsync(100));
    rerender({ target: TARGET });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({ locale: null });
    expect(result.current.status).toBe("ready");
    expect(result.current.context).toEqual(route.value);
  });
});

describe("the SEO tab's levels on a past version", () => {
  /** One version's values, as the tab is handed them. */
  const versionA = { title: "Version A" };
  const versionB = { title: "Version B" };

  it("forgets one version's levels when another version is on screen", async () => {
    route.value = { levels: {}, typeLabel: "Read for A" };
    const { result, rerender } = renderHook(
      ({ snapshot }) => useSeoTabContext(TARGET, snapshot, snapshot),
      { initialProps: { snapshot: versionA } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.context).toEqual(route.value);

    // The same document and language, another version: until its own levels
    // are read, none are shown, never the first version's.
    route.answers = false;
    rerender({ snapshot: versionB });
    expect(result.current.context).toBeUndefined();
    expect(result.current.status).toBe("loading");
  });

  it("never shows one version's levels for another whose read failed", async () => {
    route.value = { levels: {}, typeLabel: "Read for A" };
    const { result, rerender } = renderHook(
      ({ snapshot }) => useSeoTabContext(TARGET, snapshot, snapshot),
      { initialProps: { snapshot: versionA } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));

    route.fails = true;
    rerender({ snapshot: versionB });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(sent).toHaveLength(2);
    expect(result.current.status).toBe("failed");
    expect(result.current.context).toBeUndefined();
  });

  it("keeps the levels shown while the live document is typed, as before", async () => {
    route.value = { levels: {}, typeLabel: "Post" };
    const { result, rerender } = renderHook(
      ({ document }) => useSeoTabContext(TARGET, document),
      { initialProps: { document: { title: "P" } } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));

    route.answers = false;
    rerender({ document: { title: "Po" } });
    expect(result.current.context).toEqual(route.value);
  });
});

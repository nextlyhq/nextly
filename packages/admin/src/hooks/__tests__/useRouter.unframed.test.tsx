/**
 * A page nobody may frame is drawn only in a document loaded at its own
 * address: the headers that forbid framing come with the document, and the
 * admin moves between its pages without loading one.
 *
 * Driven through the real `useRouter` and the real history methods, with what
 * the browser says of the document it loaded, and the load itself, stood in.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as unframed from "@admin/lib/plugins/unframed-document";

import { useRouter } from "../useRouter";

vi.mock("../useHydration", () => ({ useHydration: () => true }));

const UNFRAMED = "/admin/alone/acme/consent";

const load = vi
  .spyOn(unframed, "loadThisAddress")
  .mockImplementation(() => undefined);

/** The document the browser says it loaded, and how. */
function documentLoadedAt(
  pathname: string | null,
  type: "navigate" | "reload" | "back_forward" = "navigate"
): void {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue(
    pathname === null
      ? []
      : ([
          { name: `${window.location.origin}${pathname}`, type },
        ] as unknown as PerformanceEntryList)
  );
}

beforeEach(() => {
  load.mockClear();
  window.history.replaceState(null, "", "/admin/login");
});

afterEach(() => {
  vi.mocked(performance.getEntriesByType).mockRestore();
  window.history.replaceState(null, "", "/");
});

/** Lets the history patch's deferred `locationchange` arrive. */
const settled = () => act(async () => Promise.resolve());

describe("a move to a page nobody may frame", () => {
  it.each([
    [
      "pushed, as after signing in",
      () => window.history.pushState(null, "", UNFRAMED),
    ],
    ["replaced", () => window.history.replaceState(null, "", UNFRAMED)],
  ])("loads it as a document of its own when %s", async (_how, move) => {
    documentLoadedAt("/admin/login");
    const { result, unmount } = renderHook(() => useRouter());
    move();
    await settled();
    expect(load).toHaveBeenCalledTimes(1);
    // Until the browser has loaded it, the page being left stays.
    expect(result.current.pathname).toBe("/admin/login");
    unmount();
  });

  it("draws it in the document loaded at its address", () => {
    window.history.replaceState(null, "", `${UNFRAMED}?request=1`);
    documentLoadedAt(`${UNFRAMED}/?request=1`);
    const { result, unmount } = renderHook(() => useRouter());
    expect(load).not.toHaveBeenCalled();
    expect(result.current.pathname).toBe(UNFRAMED);
    unmount();
  });

  it("loads it on arriving from a page of the site that isn't the admin's", () => {
    window.history.replaceState(null, "", UNFRAMED);
    documentLoadedAt("/");
    const { unmount } = renderHook(() => useRouter());
    expect(load).toHaveBeenCalledTimes(1);
    unmount();
  });

  it.each([
    [
      "a reload still names another address",
      "/admin/login" as const,
      "reload" as const,
    ],
    ["the browser can't say what it loaded", null, "navigate" as const],
  ])("doesn't draw it, nor load it again, where %s", (_why, at, type) => {
    window.history.replaceState(null, "", UNFRAMED);
    documentLoadedAt(at, type);
    expect(unframed.unframedStanding(UNFRAMED)).toBe("refuse");
    const { unmount } = renderHook(() => useRouter());
    expect(load).not.toHaveBeenCalled();
    unmount();
  });

  it("leaves every other move as it was", async () => {
    documentLoadedAt("/admin/login");
    const { result, unmount } = renderHook(() => useRouter());
    window.history.pushState(null, "", "/admin/plugins/acme/overview");
    await settled();
    expect(load).not.toHaveBeenCalled();
    expect(result.current.pathname).toBe("/admin/plugins/acme/overview");
    unmount();
  });
});

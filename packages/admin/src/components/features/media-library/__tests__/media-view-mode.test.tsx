/**
 * Media's view, and the view its loading outline draws, come from the
 * person's preferences: the outline from the server's last answer kept on this
 * device for the person (`outlinedMediaView()`), and neither view where the
 * device kept none; Media from the answer this page has, never drawing a view
 * before it has one.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, useLayoutEffect } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "@admin/__tests__/utils";
import {
  DEFAULT_PREFERENCES,
  MY_PREFERENCES_PATH,
  type MyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

const prefs = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: prefs }));

import { outlinedMediaView, useMediaViewMode } from "../media-library-view";

const PERSON = "user-a";
const ANSWERED_KEY = `nextly:admin:preferences-answered:${PERSON}`;

/** One query client per test, as a page has one. */
let queryClient = createTestQueryClient();

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient = createTestQueryClient();
  window.localStorage.clear();
  resetDeviceMemoryForTests();
  confirmLabels({ user: PERSON, schemaVersion: "1", permissionVersion: "p1" });
  prefs.get.mockReset();
  prefs.patch.mockReset();
  prefs.patch.mockReturnValue(new Promise(() => {}));
});

afterEach(() => window.localStorage.clear());

describe("the view the loading outline draws", () => {
  it.each([
    ["nothing kept", undefined, undefined],
    ["the list kept", { ...DEFAULT_PREFERENCES, mediaView: "list" }, "list"],
    ["the grid kept", { ...DEFAULT_PREFERENCES, mediaView: "grid" }, "grid"],
    [
      "something else kept",
      { ...DEFAULT_PREFERENCES, mediaView: "table" },
      "grid",
    ],
    // An answer kept before Media's view was one of the preferences.
    [
      "an answer without a view",
      { contentFolds: [], editorPanel: "open" },
      "grid",
    ],
  ] as const)("with %s for the person", (_label, kept, view) => {
    if (kept !== undefined) {
      window.localStorage.setItem(ANSWERED_KEY, JSON.stringify(kept));
    }
    expect(outlinedMediaView()).toBe(view);
  });

  it("is not what a device alone kept before the server kept it", () => {
    window.localStorage.setItem("nextly:admin:media:view-mode", "list");
    expect(outlinedMediaView()).toBeUndefined();
  });
});

describe("Media's view", () => {
  it("is none while the answer is on its way, then the answer's, never another first", async () => {
    let answer!: (value: MyPreferences) => void;
    prefs.get.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const seen: (string | undefined)[] = [];
    renderHook(
      () => {
        const [mode] = useMediaViewMode();
        seen.push(mode);
      },
      { wrapper }
    );
    expect(new Set(seen)).toEqual(new Set([undefined]));

    await act(async () =>
      answer({ ...DEFAULT_PREFERENCES, mediaView: "list" })
    );
    expect(prefs.get).toHaveBeenCalledWith(MY_PREFERENCES_PATH);
    await waitFor(() => expect(seen.at(-1)).toBe("list"));
    expect(seen).not.toContain("grid");
  });

  it("keeps a choice made as the first view is drawn, before the view is held", async () => {
    prefs.get.mockResolvedValue(DEFAULT_PREFERENCES);
    let chosen = false;
    const { result } = renderHook(
      () => {
        const [mode, choose] = useMediaViewMode();
        // In the commit that first draws a view, before its effects hold it:
        // where a click landing between the two is handled.
        useLayoutEffect(() => {
          if (mode !== undefined && !chosen) {
            chosen = true;
            choose("list");
          }
        });
        return mode;
      },
      { wrapper }
    );
    await waitFor(() => expect(chosen).toBe(true));
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));

    expect(result.current).toBe("list");
  });

  it("is chosen at once, and sent for the person", async () => {
    prefs.get.mockResolvedValue(DEFAULT_PREFERENCES);
    const { result } = renderHook(() => useMediaViewMode(), { wrapper });
    await waitFor(() => expect(result.current[0]).toBe("grid"));

    act(() => result.current[1]("list"));

    await waitFor(() => expect(result.current[0]).toBe("list"));
    await waitFor(() =>
      expect(prefs.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
        mediaView: "list",
      })
    );
  });
});

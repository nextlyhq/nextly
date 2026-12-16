// @vitest-environment jsdom
/**
 * Setting the homepage names the reads it makes stale, the homepage read and
 * the read of which actions it holds, and reports a refusal once.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  HOME_PAGE_HOLDS_PATH,
  HOME_PAGE_ROUTE_PATH,
} from "../home-page/contract";

const { write, mutation } = vi.hoisted(() => ({
  write: vi.fn(),
  mutation: vi.fn(),
}));
let failure: Error | null = null;
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: vi.fn(),
  usePluginRouteMutation: (options: unknown) => {
    mutation(options);
    return { write, pending: false, error: failure };
  },
}));

import { useSetHomePage } from "./home-page-client";

describe("useSetHomePage", () => {
  it("writes the choice and names the homepage and holds reads as stale", async () => {
    write.mockResolvedValue({ item: { page: "a", previous: "h" } });
    const { result } = renderHook(() => useSetHomePage(vi.fn()));
    let chosen: unknown;
    await act(async () => {
      chosen = await result.current("a");
    });
    expect(write).toHaveBeenCalledWith({ page: "a" });
    expect(chosen).toEqual({ page: "a", previous: "h" });
    expect(mutation).toHaveBeenCalledWith(
      expect.objectContaining({
        path: HOME_PAGE_ROUTE_PATH,
        invalidates: [HOME_PAGE_ROUTE_PATH, HOME_PAGE_HOLDS_PATH],
      })
    );
  });

  it("answers undefined for a refusal and reports it once", async () => {
    write.mockResolvedValue(undefined);
    const refused = vi.fn();
    const { result, rerender } = renderHook(() => useSetHomePage(refused));
    let chosen: unknown = "unset";
    await act(async () => {
      chosen = await result.current("a");
    });
    expect(chosen).toBeUndefined();
    failure = new Error("This page isn't published.");
    rerender();
    rerender();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledWith(failure);
    failure = null;
  });
});

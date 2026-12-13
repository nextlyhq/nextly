/**
 * "Copy ID" as the title's menu runs it says every copy that lands in a
 * toast, since the menu has closed and nothing beside the id shows it: a
 * second copy straight after the first is said too, and a refused copy says
 * so with the whole id instead.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCopyIdAction } from "../DocumentIdCopy";

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast: toasts,
}));

function clipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    writable: true,
    value: { writeText },
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("Copy ID from the title's menu", () => {
  it("says each copy, a second one straight after the first included", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard(writeText);
    const { result } = renderHook(() => useCopyIdAction("p1"));
    result.current();
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    result.current();
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenCalledWith("p1");
    expect(toasts.success).toHaveBeenCalledWith("ID copied");
  });

  it("says a refused copy, with the whole id, and no success", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    const { result } = renderHook(() => useCopyIdAction("p1"));
    result.current();
    await vi.waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("Couldn't copy the ID", {
        description: "p1",
      })
    );
    expect(toasts.success).not.toHaveBeenCalled();
  });
});

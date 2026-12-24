// @vitest-environment jsdom
/**
 * The rows `useAdminSearch` gives are only ever ones found for the text typed
 * now: once the text changes, rows found for the earlier text are gone at
 * once, before the new text is even asked, so nothing drawn from them (the
 * palette's Enter) can open an entry found for something no longer typed.
 *
 * The server is the admin's HTTP client, replaced: it answers each text with
 * a row of its own.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const asked: string[] = [];

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: (path: string) => {
      const q = new URL(path, "http://admin.test").searchParams.get("q") ?? "";
      asked.push(q);
      return Promise.resolve({
        items: [
          {
            kind: "entry",
            slug: "posts",
            label: "Posts",
            id: `found-for-${q}`,
            title: `Found for ${q}`,
          },
        ],
      });
    },
  },
}));

import { useAdminSearch } from "../useAdminSearch";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("the rows found by title", () => {
  it("are gone as soon as the text changes, before the new text is asked", async () => {
    const { result, rerender } = renderHook(
      ({ text }: { text: string }) => useAdminSearch(text),
      { wrapper, initialProps: { text: "spring" } }
    );
    await waitFor(() =>
      expect(result.current.rows.map(row => row.id)).toEqual([
        "found-for-spring",
      ])
    );

    rerender({ text: "zebra" });

    // Not yet asked: the wait before a search has not passed.
    expect(asked).not.toContain("zebra");
    // And nothing found for "spring" is given for "zebra".
    expect(result.current.rows).toEqual([]);

    // Once "zebra" is asked and answered, its own row.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400));
    });
    await waitFor(() =>
      expect(result.current.rows.map(row => row.id)).toEqual([
        "found-for-zebra",
      ])
    );
  });
});

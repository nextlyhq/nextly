/**
 * The held banner's own code is fetched once the server says the site is
 * held, and a fetch that fails is made again the next time the answer is
 * counted, rather than leaving the banner away for the session.
 *
 * The failed fetch is the module's export throwing as it is read, which
 * rejects the `import()` the banner awaits as a failed chunk does; the next
 * read returns the real banner, as a later fetch would.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const fetched = vi.hoisted(() => ({ paths: [] as string[] }));
const chunk = vi.hoisted(() => ({ failures: 0, reads: 0 }));

vi.mock("@admin/lib/api/fetcher", async () => {
  const actual = await vi.importActual<typeof import("@admin/lib/api/fetcher")>(
    "@admin/lib/api/fetcher"
  );
  return {
    ...actual,
    fetcher: async (path: string) => {
      fetched.paths.push(path);
      return {
        held: true,
        environment: "staging",
        source: "config",
        reason: {
          kind: "differs-from-stamp",
          stamped: "production",
          environment: "staging",
        },
        sameDatabase: false,
        waiting: [{ kind: "email", count: 3 }],
        adopt: { may: false, ask: ["Sara Malik"] },
      };
    },
  };
});

vi.mock("../HeldBannerView", async importOriginal => {
  const actual = await importOriginal<typeof import("../HeldBannerView")>();
  return {
    ...actual,
    get HeldBannerBody() {
      chunk.reads += 1;
      if (chunk.failures > 0) {
        chunk.failures -= 1;
        throw new Error("the banner's chunk could not be fetched");
      }
      return actual.HeldBannerBody;
    },
  };
});

import { HeldBanner } from "../HeldBanner";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the held banner's code", () => {
  it("is fetched again when the answer is next counted, after a fetch that failed", async () => {
    chunk.failures = 1;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <HeldBanner />
      </QueryClientProvider>
    );

    // The site is held and the fetch failed: said in the console, and no
    // banner drawn from code that never arrived.
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        "[admin] The held banner's code could not be loaded:",
        expect.any(Error)
      )
    );
    expect(chunk.reads).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();

    // The next count of the answer fetches the code again, and the banner
    // is drawn.
    await act(() =>
      client.refetchQueries({ queryKey: ["environment", "held"] })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This site is held: nothing is sent"
    );
    expect(chunk.reads).toBe(2);
    expect(fetched.paths.filter(p => p === "/environment/held")).toHaveLength(
      2
    );
  });
});

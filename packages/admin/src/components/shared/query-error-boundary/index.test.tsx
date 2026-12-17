/**
 * A screen's query boundary keeps its error while the screen stays, and
 * clears it when the admin moves to another address: a screen with a
 * parameter (one entry, then another) is the same component, so nothing
 * else would draw the new address.
 */
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QueryErrorBoundary } from "./index";

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("QueryErrorBoundary", () => {
  it("clears its error when the admin moves to another address", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.history.replaceState(null, "", "/admin/collections/posts/1");
    let broken = true;
    const Screen = (): React.JSX.Element => {
      if (broken) throw new Error("the entry could not be read");
      return <p>the entry</p>;
    };
    render(
      <QueryErrorBoundary fallback={<p>it failed</p>}>
        <Screen />
      </QueryErrorBoundary>
    );
    expect(screen.getByText("it failed")).toBeInTheDocument();
    broken = false;

    act(() => {
      window.history.pushState(null, "", "/admin/collections/posts/2");
      window.dispatchEvent(new CustomEvent("locationchange"));
    });

    expect(screen.getByText("the entry")).toBeInTheDocument();
  });

  it("retries the failed query when Try again is pressed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let calls = 0;
    const read = (): Promise<string> => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("the entry could not be read"))
        : Promise.resolve("the entry");
    };
    const Screen = (): React.JSX.Element => {
      const { data } = useQuery({
        queryKey: ["entry"],
        queryFn: read,
        retry: false,
        throwOnError: true,
      });
      return <p>{data ?? "reading"}</p>;
    };
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <QueryErrorBoundary
          fallback={({ reset }) => (
            <button type="button" onClick={reset}>
              Try again
            </button>
          )}
        >
          <Screen />
        </QueryErrorBoundary>
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(screen.getByText("the entry")).toBeInTheDocument();
    });
    expect(calls).toBe(2);
  });
});

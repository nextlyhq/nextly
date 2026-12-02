/**
 * The three states a lazy route moves through — loading, page, recoverable
 * error — and the retry that turns a failed fetch into a rendered page
 * A failed chunk fetch keeps the error recoverable: one retry, then a
 * reload. The shell is outside the route by construction; a wrapping shell
 * div here stands in for it, asserting it never leaves.
 */
import { act, render, screen, waitFor } from "@admin/__tests__/utils";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { lazyRoute, type RouteModule } from "../lazy-route";
import { RouteLoadingOutline } from "../route-loading-outline";

const Page = () => <div data-testid="page">the page</div>;

/** A loader whose first call rejects and whose second resolves. */
function failingThenWorkingLoader(): () => Promise<{ default: typeof Page }> {
  const impl = vi
    .fn()
    .mockImplementationOnce(() => Promise.reject(new Error("offline")))
    .mockImplementationOnce(() => Promise.resolve({ default: Page }));
  return impl as unknown as () => Promise<{ default: typeof Page }>;
}

function renderInShell(ui: React.ReactElement) {
  return render(<div data-testid="shell">{ui}</div>);
}

describe("lazyRoute", () => {
  it("shows the loading state while the chunk is in flight, then the page", async () => {
    const loader = vi.fn((): Promise<RouteModule> => new Promise(() => {}));
    const Route = lazyRoute(loader);
    renderInShell(<Route />);

    expect(screen.getByTestId("route-loading")).toBeTruthy();
    expect(screen.queryByTestId("page")).toBeNull();
  });

  it("draws the screen's outline the page around it gives while the chunk is in flight", () => {
    // A signed-in screen's outline, as the frame drew it: kept, rather than
    // swapped for a loading state of the route's own and back.
    const loader = vi.fn((): Promise<RouteModule> => new Promise(() => {}));
    const Route = lazyRoute(loader);
    renderInShell(
      <RouteLoadingOutline.Provider
        value={<div data-testid="screen-outline-stand-in" />}
      >
        <Route />
      </RouteLoadingOutline.Provider>
    );

    expect(screen.getByTestId("screen-outline-stand-in")).toBeTruthy();
    expect(screen.queryByTestId("route-loading")).toBeNull();
  });

  it("still says it is loading, politely, while it draws the screen's outline", () => {
    // The outline is hidden from assistive technology, so the wait is said
    // beside it, at once, as the route's own loading state says it.
    const loader = vi.fn((): Promise<RouteModule> => new Promise(() => {}));
    const Route = lazyRoute(loader);
    renderInShell(
      <RouteLoadingOutline.Provider
        value={<div aria-hidden="true" data-testid="screen-outline-stand-in" />}
      >
        <Route />
      </RouteLoadingOutline.Provider>
    );

    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(screen.getByTestId("screen-outline-stand-in")).toBeTruthy();
  });

  it("renders the page once the chunk arrives", async () => {
    const Route = lazyRoute(() => Promise.resolve({ default: Page }));
    renderInShell(<Route />);

    await waitFor(() => expect(screen.getByTestId("page")).toBeTruthy());
    expect(screen.queryByTestId("route-loading")).toBeNull();
  });

  it("a route whose chunk already arrived starts at the page on its next mount", async () => {
    // Returning to a visited route re-mounts the same wrapper; the closure
    // still holds the resolved page, so no loading pass runs and the loader
    // is not asked again.
    const loader = vi.fn(() => Promise.resolve({ default: Page }));
    const Route = lazyRoute(loader);

    const first = renderInShell(<Route />);
    await waitFor(() => expect(screen.getByTestId("page")).toBeTruthy());
    first.unmount();

    renderInShell(<Route />);
    expect(screen.getByTestId("page")).toBeTruthy();
    expect(screen.queryByTestId("route-loading")).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("keeps the shell and shows a recoverable error when the fetch fails", async () => {
    const Route = lazyRoute(failingThenWorkingLoader());
    renderInShell(<Route />);

    await waitFor(() =>
      expect(screen.getByTestId("route-load-error")).toBeTruthy()
    );
    // The shell held through the failure.
    expect(screen.getByTestId("shell")).toBeTruthy();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("re-attempts the fetch on retry and renders the route when it arrives", async () => {
    const loader = failingThenWorkingLoader();
    const Route = lazyRoute(loader);
    renderInShell(<Route />);

    await waitFor(() =>
      expect(screen.getByTestId("route-load-error")).toBeTruthy()
    );

    await userEvent.click(screen.getByRole("button", { name: /try again/i }));

    await waitFor(() => expect(screen.getByTestId("page")).toBeTruthy());
    expect(loader).toHaveBeenCalledTimes(2);
    // The error left with the retry; the shell never did.
    expect(screen.queryByTestId("route-load-error")).toBeNull();
    expect(screen.getByTestId("shell")).toBeTruthy();
  });

  it("falls back to a reload once a second fetch has failed too", async () => {
    // jsdom's location cannot be spied in place; it is replaced wholesale
    // and restored, so only this test sees the fake.
    const originalLocation = window.location;
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { ...originalLocation, reload },
      configurable: true,
    });
    try {
      const loader = vi.fn(() => Promise.reject(new Error("offline")));
      const Route = lazyRoute(loader);
      renderInShell(<Route />);

      await waitFor(() =>
        expect(screen.getByTestId("route-load-error")).toBeTruthy()
      );
      await userEvent.click(screen.getByRole("button", { name: /try again/i }));

      // The second failure is past the fetch-blip stage: the recovery becomes
      // a reload, which refetches from scratch.
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: /reload the page/i })
        ).toBeTruthy()
      );
      await userEvent.click(
        screen.getByRole("button", { name: /reload the page/i })
      );
      expect(reload).toHaveBeenCalledTimes(1);
      expect(loader).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(window, "location", {
        value: originalLocation,
        configurable: true,
      });
    }
  });

  it("passes the route's props through to the page", async () => {
    const PageWithProps = (props: { params?: { slug?: string } }) => (
      <div data-testid="page">{props.params?.slug}</div>
    );
    const Route = lazyRoute(() => Promise.resolve({ default: PageWithProps }));
    render(<Route params={{ slug: "news" }} />);

    await waitFor(() =>
      expect(screen.getByTestId("page")).toHaveTextContent("news")
    );
  });

  it("logs why a chunk could not be fetched", async () => {
    const error = new Error("chunk 404");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const Route = lazyRoute(() => Promise.reject(error));
    renderInShell(<Route />);

    await waitFor(() =>
      expect(screen.getByTestId("route-load-error")).toBeTruthy()
    );
    expect(logged).toHaveBeenCalledWith(expect.any(String), error);
    logged.mockRestore();
  });

  it("shows the spinner only once the fetch has taken 200 ms", () => {
    vi.useFakeTimers();
    try {
      const Route = lazyRoute(() => new Promise<RouteModule>(() => {}));
      renderInShell(<Route />);

      // Announced at once, drawn only if it's slow: a fast load shows no flash.
      expect(screen.getByRole("status")).toHaveTextContent("Loading");
      expect(screen.queryByTestId("route-spinner")).toBeNull();
      act(() => vi.advanceTimersByTime(199));
      expect(screen.queryByTestId("route-spinner")).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByTestId("route-spinner")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fetches ahead on preload, and the visit uses that fetch", async () => {
    const loader = vi.fn(() => Promise.resolve({ default: Page }));
    const Route = lazyRoute(loader);

    Route.preload();
    Route.preload();
    expect(loader).toHaveBeenCalledTimes(1);

    renderInShell(<Route />);
    await waitFor(() => expect(screen.getByTestId("page")).toBeTruthy());
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("fetches afresh on the visit when a preload failed", async () => {
    const loader = failingThenWorkingLoader();
    const Route = lazyRoute(loader);

    Route.preload();
    await act(async () => {
      await Promise.resolve();
    });
    renderInShell(<Route />);

    await waitFor(() => expect(screen.getByTestId("page")).toBeTruthy());
  });

  it("starts the page's first read beside its code when preloaded, before the page has loaded", () => {
    // A click, or a tab opening on the address, preloads the route: the read
    // the page will make first goes out in the same round as its code.
    const loader = vi.fn((): Promise<RouteModule> => new Promise(() => {}));
    const firstRead = vi.fn();
    const Route = lazyRoute(loader, firstRead);

    Route.preload();

    expect(loader).toHaveBeenCalledTimes(1);
    expect(firstRead).toHaveBeenCalledTimes(1);
  });

  it("loads the page's code even when its first read throws", () => {
    const loader = vi.fn((): Promise<RouteModule> => new Promise(() => {}));
    const Route = lazyRoute(loader, () => {
      throw new Error("not this time");
    });

    expect(() => Route.preload()).not.toThrow();
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

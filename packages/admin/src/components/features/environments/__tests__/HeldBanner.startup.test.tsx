// @vitest-environment jsdom

/**
 * The held banner's first answer on a page comes from the admin's startup
 * request, so no screen sends a request of its own for it as it loads.
 *
 * Observed at the network: `fetch` is stood in for, the admin's startup
 * request is begun as a fresh tab begins it (`beginAdminStartup`, with the
 * paths every screen names), and the banner is rendered with the shared
 * fetcher. The startup request answers held; the held route asked on its
 * own answers not held. So a drawn banner can only have come from the
 * startup request's part, and the requests the network saw show that
 * nothing else was sent. The minute's count after it is the server's, so
 * the route itself still answers the banner.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { beginAdminStartup } from "@admin/context/providers/admin-startup";
import { resetStartupRequestForTests } from "@admin/lib/api/startup-request";

import { HeldBanner } from "../HeldBanner";

const fetchSpy = vi.fn();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** The server's answer for a production copy started as staging. */
const HELD = {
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

/** Each admin API request the network saw, as its path within the API. */
const sent = () =>
  fetchSpy.mock.calls.map(([url]) =>
    new URL(String(url)).pathname.replace(/^\/admin\/api/, "")
  );

beforeEach(() => {
  resetStartupRequestForTests();
  fetchSpy.mockReset();
  // The startup request answers each path it names, the held route's as
  // held; any request of the held route's own is answered not held.
  fetchSpy.mockImplementation(async (url: string) => {
    const target = new URL(String(url));
    if (target.pathname.endsWith("/startup")) {
      return json({
        parts: target.searchParams.getAll("path").map(path => ({
          path,
          status: 200,
          body: path === "/environment/held" ? HELD : {},
        })),
      });
    }
    return json({ held: false });
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the held banner on a fresh page", () => {
  it("is drawn from the startup request, with no request of the held route's own", async () => {
    beginAdminStartup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <HeldBanner />
      </QueryClientProvider>
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This site is held: nothing is sent"
    );
    expect(sent()).toEqual(["/startup"]);

    // The next count of what waits is asked of the held route itself.
    await act(() =>
      client.refetchQueries({ queryKey: ["environment", "held"] })
    );
    expect(sent()).toEqual(["/startup", "/environment/held"]);
  });
});

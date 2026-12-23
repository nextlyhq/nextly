/**
 * A server that is up but could not start Nextly answers the session read with
 * a 503. Outside production its error names the start failure
 * (`data.startFailure`) and its message says what to run; the admin shows that
 * Nextly couldn't start, with the message, rather than "can't reach the
 * server". A production server answers the generic 503 with no such data, and
 * the admin keeps the generic screen.
 *
 * Runs the real session read, session query and guard, with only the network
 * call faked, so the answer is followed from the server's body to the screen.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SIGNED_IN_HERE_KEY } from "@admin/lib/device-memory/device-memory";

const mockAuthFetch = vi.fn();
vi.mock("@admin/lib/api/refreshInterceptor", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/lib/api/refreshInterceptor")
  >()),
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

// Setup-status failed too, as it does when Nextly could not start, so the
// session read alone decides the screen.
vi.mock("@admin/lib/auth/setup-status", () => ({
  readSetupState: async () => ({
    answered: false,
    isSetup: true,
    requiresSetupToken: true,
    allowRegistration: false,
  }),
  resetSetupStatusCache: () => {},
}));

vi.mock("@admin/lib/device-memory/server-answer", () => ({
  confirmDeviceMemory: async () => {},
}));

vi.mock("@admin/lib/navigation", () => ({
  navigateTo: () => {},
}));

vi.mock("@admin/hooks/useLogout", () => ({
  useLogout: () => vi.fn(),
}));

import { invalidateSessionCache } from "@admin/lib/auth/session";

import { PrivateRoute } from "../PrivateRoute";

/** What a development server says, its fix on lines of their own. */
const DEVELOPMENT_MESSAGE =
  "Nextly could not open the SQLite database: its driver, better-sqlite3, was never built.\n" +
  "  pnpm (this project): pnpm approve-builds better-sqlite3";

/** The 503 a server that could not start Nextly answers, as its envelope writes it. */
function notStarted(environment: "development" | "production"): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message:
          environment === "development"
            ? DEVELOPMENT_MESSAGE
            : "Service unavailable. Please try again later.",
        requestId: "req-1",
        ...(environment === "development"
          ? { data: { startFailure: "sqlite-driver-not-built" } }
          : {}),
      },
    }),
    {
      status: 503,
      headers: { "Content-Type": "application/problem+json" },
    }
  );
}

function renderGuard() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <PrivateRoute signIn={<span>sign-in form</span>}>
        {confirmed =>
          confirmed ? <span>protected</span> : <span>frame, no data</span>
        }
      </PrivateRoute>
    </QueryClientProvider>
  );
}

/** Lets the clock run `ms`, and what it starts run with it. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  invalidateSessionCache();
  window.localStorage.clear();
  window.localStorage.setItem(SIGNED_IN_HERE_KEY, "1");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PrivateRoute, a server that could not start Nextly", () => {
  it("in development, says Nextly couldn't start and shows the server's reason and fix", async () => {
    mockAuthFetch.mockImplementation(() =>
      Promise.resolve(notStarted("development"))
    );

    renderGuard();
    // The session query's own retries, 1 s then 2 s apart.
    await wait(4_000);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Nextly couldn't start.");
    expect(alert).toHaveTextContent("was never built.");
    expect(alert).toHaveTextContent("pnpm approve-builds better-sqlite3");
    expect(screen.queryByText(/can't reach the server/)).toBeNull();
  });

  it("in production, keeps the generic can't-reach-the-server screen", async () => {
    mockAuthFetch.mockImplementation(() =>
      Promise.resolve(notStarted("production"))
    );

    renderGuard();
    await wait(4_000);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "can't reach the server"
    );
    expect(screen.queryByText(/Nextly couldn't start/)).toBeNull();
    expect(screen.queryByText(/Service unavailable/)).toBeNull();
  });

  it("asks again on Try again, and draws the admin once Nextly has started", async () => {
    mockAuthFetch.mockImplementation(() =>
      Promise.resolve(notStarted("development"))
    );

    renderGuard();
    await wait(4_000);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Nextly couldn't start."
    );

    mockAuthFetch.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              user: { id: "u1", email: "a@example.com", roleIds: ["r"] },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await wait(50);

    expect(screen.getByText("protected")).toBeInTheDocument();
  });
});

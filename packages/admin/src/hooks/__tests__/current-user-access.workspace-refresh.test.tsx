/**
 * A change to the signed-in user's access asks again for the workspace answer,
 * which says whether they may change the schema: a role granted opens the
 * builder's screens, a role taken away closes them, and while the answer is
 * asked again the screen already open stays open, with everything it holds.
 *
 * The real branding provider and the real guard, with only the network and the
 * session supplied.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";

const get = vi.fn();
const protectedGet = vi.fn();

vi.mock("@admin/lib/api/publicApi", () => ({
  publicApi: { get: (...args: unknown[]) => get(...args) },
}));
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { get: (...args: unknown[]) => protectedGet(...args) },
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({
    data: { isSetup: true, isAuthenticated: true },
    isPending: false,
  }),
  authSessionKey: ["auth", "session"],
}));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));
// The shared page, its words read through the translation provider this test
// does not mount: a marker says which page the guard chose.
vi.mock("@admin/components/shared/no-access-page", () => ({
  NoAccessPage: () => <p>no access</p>,
}));

import { SchemaChangeGuard } from "@admin/components/guards/BuilderGuard";
import { BrandingProvider } from "@admin/context/providers/BrandingProvider";

import { invalidateCurrentUserAccess } from "../current-user-access";

/** How many times the builder screen was mounted and taken away. */
const mounts = { mounted: 0, unmounted: 0 };
function Builder() {
  useEffect(() => {
    mounts.mounted += 1;
    return () => {
      mounts.unmounted += 1;
    };
  }, []);
  return <span>builder</span>;
}

/** The workspace answers the server gives, in turn; the last one repeats. */
function workspaceAnswers(...answers: Partial<AdminBranding>[]) {
  let next = 0;
  protectedGet.mockImplementation(() => {
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    return Promise.resolve(answer);
  });
}

function renderGuard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <BrandingProvider>
        <SchemaChangeGuard>
          <Builder />
        </SchemaChangeGuard>
      </BrandingProvider>
    </QueryClientProvider>
  );
  return client;
}

afterEach(() => {
  vi.clearAllMocks();
});
// Counted from each test's own start: Testing Library unmounts the previous
// test's tree in a cleanup that runs after this file's own afterEach.
beforeEach(() => {
  mounts.mounted = 0;
  mounts.unmounted = 0;
});

describe("the workspace answer after a change to the user's access", () => {
  it("opens the builder's screens once a role grants the schema-change permissions", async () => {
    get.mockResolvedValue({});
    workspaceAnswers(
      { showBuilder: true, mayChangeSchema: false },
      { showBuilder: true, mayChangeSchema: true }
    );
    const client = renderGuard();
    expect(await screen.findByText("no access")).toBeInTheDocument();

    act(() => invalidateCurrentUserAccess(client));

    expect(await screen.findByText("builder")).toBeInTheDocument();
    expect(protectedGet).toHaveBeenCalledTimes(2);
  });

  it("closes them once a role that granted them is taken away", async () => {
    get.mockResolvedValue({});
    workspaceAnswers(
      { showBuilder: true, mayChangeSchema: true },
      { showBuilder: true, mayChangeSchema: false }
    );
    const client = renderGuard();
    expect(await screen.findByText("builder")).toBeInTheDocument();

    act(() => invalidateCurrentUserAccess(client));

    expect(await screen.findByText("no access")).toBeInTheDocument();
    expect(mounts.unmounted).toBe(1);
  });

  it("keeps an open builder screen mounted while the answer is asked again, when it has not changed", async () => {
    get.mockResolvedValue({});
    const same = { showBuilder: true, mayChangeSchema: true };
    let release: (value: Partial<AdminBranding>) => void = () => {};
    protectedGet.mockResolvedValueOnce(same).mockImplementationOnce(
      () =>
        new Promise<Partial<AdminBranding>>(resolve => {
          release = resolve;
        })
    );
    const client = renderGuard();
    expect(await screen.findByText("builder")).toBeInTheDocument();

    act(() => invalidateCurrentUserAccess(client));
    // The new answer is on its way, and the open screen is still there.
    await waitFor(() => expect(protectedGet).toHaveBeenCalledTimes(2));
    expect(screen.getByText("builder")).toBeInTheDocument();

    await act(async () => release(same));
    expect(screen.getByText("builder")).toBeInTheDocument();
    expect(mounts).toEqual({ mounted: 1, unmounted: 0 });
  });
});

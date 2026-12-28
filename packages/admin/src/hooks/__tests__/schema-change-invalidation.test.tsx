/**
 * A schema change asks the content caches again without taking the open
 * screen away.
 *
 * A schema change made elsewhere (a deploy, a code-first change, another
 * tab) reaches every open tab with its next request, and the content caches
 * are asked again. What the user may do with each collection is among them,
 * and the screen's guard waits for that answer whenever it is missing. Taken
 * away while the new answer was asked, the open screen unmounted and drew
 * again from scratch: a page builder lost its open popover and the field the
 * author was typing in, and the keys still being typed landed on the
 * editor's single-key shortcuts. A schema change says nothing about this
 * user's access, so the answer on screen counts until the new one arrives,
 * and only that new answer can close the screen.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CapabilitiesResponse,
  UserPermissionsResponse,
} from "../../types/permissions";

const server = vi.hoisted(() => ({
  capabilities: undefined as CapabilitiesResponse | undefined,
  /** Held until released, for the next capabilities request. */
  capabilitiesGate: null as Promise<void> | null,
  capabilityAsks: 0,
  /** Every path asked, in order. */
  asked: [] as string[],
}));

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: async (path: string) => {
      server.asked.push(path);
      if (path === "/me/permissions") return EDITOR;
      if (path.split("?")[0] === "/me/capabilities") {
        server.capabilityAsks += 1;
        // Answered as the server stood when asked, however late it arrives.
        const asAsked = server.capabilities;
        const gate = server.capabilitiesGate;
        server.capabilitiesGate = null;
        if (gate) await gate;
        return asAsked;
      }
      throw new Error(`unexpected request ${path}`);
    },
  },
}));

vi.mock("../useRouter", () => ({
  useRouter: () => ({
    route: { routeType: "private" },
    pathname: "/admin/collections/pages/p1/builder",
  }),
}));

vi.mock("../useLocaleParam", () => ({
  useLocaleParam: () => undefined,
}));

import { PermissionGuard } from "../../components/guards/PermissionGuard";
import { protectedApi } from "../../lib/api/protectedApi";
import { invalidateCurrentUserAccess } from "../current-user-access";
import { invalidateContentCaches } from "../schema-change-invalidation";

/** A user whose role holds read and update on pages. */
const EDITOR: UserPermissionsResponse = {
  permissions: ["read-pages", "update-pages"],
  isSuperAdmin: false,
  roles: ["editor"],
};

const answering = (update: boolean): CapabilitiesResponse => ({
  isSuperAdmin: false,
  validUntil: null,
  entities: {
    pages: {
      kind: "collection",
      read: true,
      create: false,
      update,
      delete: false,
      publish: false,
      unpublish: false,
    },
  },
});

/** How many times the guarded screen has mounted, and unmounted. */
const lifecycle = { mounts: 0, unmounts: 0 };

function Editor() {
  useEffect(() => {
    lifecycle.mounts += 1;
    return () => {
      lifecycle.unmounts += 1;
    };
  }, []);
  return <p>the editor</p>;
}

/**
 * The guarded screen, as a new element each call: React draws the guard again
 * only for an element that changed, and on a real screen everything else the
 * change asks again (the collections, the entry) draws it again meanwhile.
 */
function guarded(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <PermissionGuard
        requiredPermission="update-pages"
        subject="collection"
        entity={{ slug: "pages", action: "update" }}
      >
        <Editor />
      </PermissionGuard>
    </QueryClientProvider>
  );
}

/** Hold the next capabilities answer until the returned call releases it. */
function holdNextAnswer(): () => void {
  let release = () => {};
  server.capabilitiesGate = new Promise<void>(done => {
    release = done;
  });
  return release;
}

beforeEach(() => {
  server.capabilities = answering(true);
  server.capabilitiesGate = null;
  server.capabilityAsks = 0;
  server.asked = [];
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
});

const newClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });

describe("a schema change made elsewhere", () => {
  it("keeps the open screen mounted while what the user may do is asked again", async () => {
    const client = newClient();
    const { rerender } = render(guarded(client));
    await screen.findByText("the editor");
    expect(lifecycle.mounts).toBe(1);
    const asked = server.capabilityAsks;

    const release = holdNextAnswer();
    act(() => {
      invalidateContentCaches(client);
    });
    // The answer is asked again, and held: the screen stays as it was, with
    // no outline drawn in its place.
    await waitFor(() => expect(server.capabilityAsks).toBe(asked + 1));
    rerender(guarded(client));
    expect(screen.getByText("the editor")).toBeTruthy();
    expect(screen.queryByTestId("screen-outline")).toBeNull();

    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(client.isFetching({ queryKey: ["currentUserCapabilities"] })).toBe(
        0
      )
    );
    expect(screen.getByText("the editor")).toBeTruthy();
    // Drawn once, never again: the editor kept everything it held.
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("still takes the screen away at once on a change to access itself", async () => {
    // The control: a role, permission or assignment change is news about this
    // user's access, so the answer on screen stops counting the moment it
    // lands, and the screen waits for the new one rather than staying open on
    // an answer that may no longer hold.
    const client = newClient();
    const { rerender } = render(guarded(client));
    await screen.findByText("the editor");
    const asked = server.capabilityAsks;

    const release = holdNextAnswer();
    act(() => {
      invalidateCurrentUserAccess(client);
    });
    await waitFor(() => expect(server.capabilityAsks).toBe(asked + 1));
    rerender(guarded(client));
    expect(screen.getByTestId("screen-outline")).toBeTruthy();
    expect(screen.queryByText("the editor")).toBeNull();
    expect(lifecycle.unmounts).toBe(1);

    await act(async () => {
      release();
      await Promise.resolve();
    });
  });

  it("does not let a first request asked before the change stand in for the new answer", async () => {
    // The screen's first answer is still on its way when the change lands:
    // asked before it, it may lack a collection the change just added, so it
    // is asked again rather than taken as the answer after the change.
    server.capabilities = answering(false);
    const release = holdNextAnswer();
    const client = newClient();
    render(guarded(client));
    await waitFor(() => expect(server.capabilityAsks).toBe(1));

    server.capabilities = answering(true);
    act(() => {
      invalidateContentCaches(client);
    });
    await act(async () => {
      release();
      await Promise.resolve();
    });

    await screen.findByText("the editor");
    expect(server.capabilityAsks).toBe(2);
  });

  it("closes the screen when the new answer refuses it", async () => {
    const client = newClient();
    render(guarded(client));
    await screen.findByText("the editor");

    // The change came with a rule that refuses this user the collection.
    server.capabilities = answering(false);
    act(() => {
      invalidateContentCaches(client);
    });
    await screen.findByRole("heading", {
      name: "You don't have access to this collection",
    });
    expect(screen.queryByText("the editor")).toBeNull();
  });

  it("asks a language not on screen again once it is shown, not before", async () => {
    // Kept while nothing reads it, as a language moved from is.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(guarded(client));
    await screen.findByText("the editor");
    // Another content language's answer, cached and not on screen, asked
    // through the server as the hook asks it.
    const elsewhere = ["currentUserCapabilities", "fr"];
    const FRENCH = "/me/capabilities?locale=fr";
    await client.prefetchQuery({
      queryKey: elsewhere,
      queryFn: async () => ({
        ...(await protectedApi.get<CapabilitiesResponse>(FRENCH)),
        askedAt: Date.now(),
      }),
    });
    const frenchAsks = () => server.asked.filter(p => p === FRENCH).length;
    expect(frenchAsks()).toBe(1);
    const asked = server.capabilityAsks;

    act(() => {
      invalidateContentCaches(client);
    });
    await waitFor(() => expect(server.capabilityAsks).toBe(asked + 1));
    // Marked stale, so returning to it asks again, but not asked now: only
    // the answer on screen is.
    await waitFor(() =>
      expect(client.getQueryState(elsewhere)?.isInvalidated).toBe(true)
    );
    expect(frenchAsks()).toBe(1);
  });
});

// @vitest-environment jsdom
/**
 * Content's own address forwards once per visit. The forward really moves the
 * address here, as the router's history does, while the page is still
 * mounted: the query it was opened with (`leaving`) is then gone, and a page
 * that read the address afresh would decide again and forward a second time,
 * back into the Single it was asked to leave.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentLandingState } from "@admin/hooks/useContentLanding";

/** Every forward, as the page asks for it. */
const forwards = vi.hoisted(() => [] as string[]);

// The landing as `useContentLanding` decides it: leaving the Homepage, Posts;
// otherwise the Homepage, the person's kept Single, in its builder.
vi.mock("@admin/hooks/useContentLanding", () => ({
  useContentLanding: ({
    leaving,
  }: { leaving?: string | null } = {}): ContentLandingState => ({
    status: "settled",
    landing: {
      kind: "open",
      href:
        leaving === "homepage"
          ? "/admin/collections/posts"
          : "/admin/singles/homepage/builder?field=layout",
    },
  }),
}));
// The address really moves, and the page hears it as it hears the router's.
vi.mock("@admin/lib/navigation", () => ({
  replaceTo: (path: string) => {
    forwards.push(path);
    window.history.replaceState(null, "", path);
    window.dispatchEvent(new Event("locationchange"));
  },
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => false,
    hasAnswer: true,
    error: null,
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ showBuilder: true }),
}));

import ContentLandingPage from "../index";

beforeEach(() => {
  forwards.length = 0;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("Content's own address, forwarding", () => {
  it("forwards once, to the next place, when the Single being left is the kept one", async () => {
    window.history.replaceState(null, "", "/admin/content?leaving=homepage");
    render(<ContentLandingPage />);
    // Let the address move and the page hear it, as many times as it would.
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    // Fails against reading the address afresh after the forward: `leaving`
    // is gone from it, and the page forwards again into the Homepage.
    expect(forwards).toEqual(["/admin/collections/posts"]);
    expect(window.location.pathname).toBe("/admin/collections/posts");
  });

  it("decides afresh on a later visit to its address, with what that one names", async () => {
    window.history.replaceState(null, "", "/admin/content?leaving=homepage");
    render(<ContentLandingPage />);
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    // Back at Content's own address while still mounted, naming no Single.
    await act(async () => {
      window.history.replaceState(null, "", "/admin/content");
      window.dispatchEvent(new Event("locationchange"));
      await new Promise(done => setTimeout(done, 0));
    });
    expect(forwards).toEqual([
      "/admin/collections/posts",
      "/admin/singles/homepage/builder?field=layout",
    ]);
  });
});

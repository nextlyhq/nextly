/**
 * The lock surface of a user who may read a document and not change it.
 *
 * They make no claim, since the server refuses one without update. A reader
 * who may publish still writes the document's status, so a colleague's claim
 * holds those writes back until it is let go: a publish while the colleague
 * is mid-edit would put their unfinished change live.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { get, post, patch, del } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { get, post, patch, delete: del },
}));
// Who is signed in: nobody known yet, so no holder reads as this user's own.
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => null,
}));

import { DOCUMENT_LOCK_HEARTBEAT_INTERVAL_MS } from "nextly/document-lock";

import { useDocumentLockSurface } from "../useDocumentLockSurface";

const ref = {
  scopeKind: "collection" as const,
  slug: "posts",
  entryId: "42",
};
const other = { ownerId: "u2", ownerLabel: "Bob", expiresInSeconds: 90 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  get.mockResolvedValue({ holder: other });
  post.mockResolvedValue({
    message: "",
    item: { status: "acquired", claimToken: "t1" },
  });
  // An editor's claim is released when the surface unmounts.
  del.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

const asReader = () =>
  renderHook(() => useDocumentLockSurface({ ...ref, readOnlyForReader: true }));

describe("the lock surface of a reader", () => {
  it("holds their writes while a colleague holds the document, and claims nothing", async () => {
    const { result } = asReader();

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current.actionsDisabled).toBe(true);
    expect(result.current.readOnly).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it("holds their writes until the lock has been read", () => {
    get.mockReturnValue(new Promise(() => {}));
    const { result } = asReader();

    expect(result.current.actionsDisabled).toBe(true);
  });

  it("lets their writes through once nobody holds the document", async () => {
    get.mockResolvedValue({ holder: null });
    const { result } = asReader();

    await waitFor(() => expect(result.current.actionsDisabled).toBe(false));
    expect(result.current.readOnly).toBe(true);
  });

  it("holds them again when a colleague claims it later", async () => {
    get.mockResolvedValueOnce({ holder: null });
    const { result } = asReader();
    await waitFor(() => expect(result.current.actionsDisabled).toBe(false));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOCUMENT_LOCK_HEARTBEAT_INTERVAL_MS);
    });

    await waitFor(() => expect(result.current.actionsDisabled).toBe(true));
  });

  it("says who is editing in words that hold for a colleague with no name, and promises no action", async () => {
    get.mockResolvedValue({ holder: { ...other, ownerLabel: null } });
    const { result } = asReader();

    await waitFor(() =>
      expect(result.current.notice?.message).toMatch(/is editing/)
    );
    expect(result.current.notice?.message).not.toContain("null");
    // A reader may hold no publish either, so nothing is promised them.
    expect(result.current.notice?.message).not.toMatch(/publish/i);
  });

  it("leaves an editor claiming the document as before", async () => {
    // POPULATION CONTROL: only the reader observes instead of claiming.
    const { result } = renderHook(() => useDocumentLockSurface(ref));

    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(get).not.toHaveBeenCalled();
    expect(result.current.actionsDisabled).toBe(false);
  });

  it("says what they read may be out of date when a read of it fails", async () => {
    // A reader writes nothing, so nothing is held back for it; but the page
    // keeps the copy on screen through the failure, and they are told.
    const reload = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() =>
      useDocumentLockSurface({
        ...ref,
        readOnlyForReader: true,
        latest: { readAt: 1, failed: true, reload },
      })
    );

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current.readOnly).toBe(true);
    expect(result.current.notice?.message).toMatch(
      /couldn't load the latest version of this document, so what you see may be out of date/
    );
    expect(result.current.notice?.retryLabel).toBe("Try again");
    act(() => {
      result.current.retryLoad();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("says the document is read-only for their access, for as long as it is open", async () => {
    // What a document view reads to draw the document for reading rather
    // than wait for the lock, whoever holds it and whether the read failed.
    get.mockResolvedValueOnce({ holder: null });
    const { result } = asReader();
    expect(result.current.readOnlyBecause).toBe("access");
    await waitFor(() => expect(result.current.actionsDisabled).toBe(false));
    expect(result.current.readOnlyBecause).toBe("access");

    const failed = renderHook(() =>
      useDocumentLockSurface({
        ...ref,
        readOnlyForReader: true,
        latest: { readAt: 1, failed: true, reload: () => Promise.resolve() },
      })
    );
    await waitFor(() =>
      expect(failed.result.current.notice?.retryLabel).toBe("Try again")
    );
    expect(failed.result.current.readOnlyBecause).toBe("access");
  });

  it("names the removal from code as the reason where that is why", () => {
    const { result } = renderHook(() =>
      useDocumentLockSurface({
        ...ref,
        readOnlyForReader: true,
        readOnlyBecause: "removed-from-code",
      })
    );
    expect(result.current.readOnly).toBe(true);
    expect(result.current.readOnlyBecause).toBe("removed-from-code");
  });

  it("gives no lasting reason to an editor kept out by a colleague's claim", async () => {
    // CONTROL: a colleague's claim is read-only only for now, so a view
    // waits it out rather than drawing the document for reading.
    post.mockResolvedValue({
      message: "",
      item: { status: "held", holder: other },
    });
    const { result } = renderHook(() => useDocumentLockSurface(ref));

    await waitFor(() => expect(result.current.readOnly).toBe(true));
    expect(result.current.readOnlyBecause).toBeUndefined();
  });
});

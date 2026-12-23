/**
 * The form tells the publish dialog what its status line offers for the
 * language's shared changes, so the dialog never offers a discard the form
 * cannot open: the discard itself, why it waits, or nothing.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { createTestQueryClient, renderHook } from "@admin/__tests__/utils";

import { SAVE_FIRST, type SharedDiscardOffer } from "../shared-changes-copy";
import { useSharedChangesNote } from "../useSharedChangesNote";

/** What the form knows that decides the offer. */
interface NoteState {
  document: unknown;
  mayDiscard: boolean;
  unsaved: boolean;
}

type OnOffer = (offer: SharedDiscardOffer | undefined) => void;

const PENDING = { id: "1", _sharedChangesPending: true };
const OFFERED: NoteState = {
  document: PENDING,
  mayDiscard: true,
  unsaved: false,
};

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

function renderNote(onOffer: OnOffer) {
  return renderHook(
    (state: NoteState) =>
      useSharedChangesNote({
        ...state,
        language: "French",
        onOffer,
        discard: {
          scope: { kind: "collection", slug: "posts", entryId: "1" },
          queryKey: ["posts", "1"],
          version: () => undefined,
          fields: [],
        },
      }),
    {
      wrapper,
      initialProps: OFFERED,
    }
  );
}

describe("what the form tells the publish dialog", () => {
  it("tells the offer the note makes, and tells again when it changes", () => {
    const onOffer = vi.fn<OnOffer>();
    const { result, rerender, unmount } = renderNote(onOffer);
    expect(onOffer).toHaveBeenLastCalledWith({ offered: true });
    expect(result.current.onDiscard).toBeDefined();

    rerender({ document: PENDING, mayDiscard: true, unsaved: true });
    expect(onOffer).toHaveBeenLastCalledWith({
      offered: false,
      reason: SAVE_FIRST,
    });
    expect(result.current.unavailable).toBe(SAVE_FIRST);

    // An author who may not save: the note offers no action, nor the dialog.
    rerender({ document: PENDING, mayDiscard: false, unsaved: false });
    expect(onOffer).toHaveBeenLastCalledWith(undefined);
    expect(result.current.onDiscard).toBeUndefined();

    rerender({ document: PENDING, mayDiscard: true, unsaved: false });
    expect(onOffer).toHaveBeenLastCalledWith({ offered: true });
    // A form gone offers nothing.
    unmount();
    expect(onOffer).toHaveBeenLastCalledWith(undefined);
  });

  it("offers nothing while the read holds no shared changes", () => {
    const onOffer = vi.fn<OnOffer>();
    const { rerender } = renderNote(onOffer);
    rerender({ document: { id: "1" }, mayDiscard: true, unsaved: false });
    expect(onOffer).toHaveBeenLastCalledWith(undefined);
  });
});

/**
 * The form tells the publish dialog what its status line offers for the
 * language's shared changes, so the dialog never offers a discard the form
 * cannot open: the discard itself, why it waits, or nothing. And the
 * confirmation opens from the note's action, or from a request the dialog
 * makes, with or without the note drawn. A discard that lands is told to the
 * editor, which moves its preview on.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import userEvent from "@testing-library/user-event";

import {
  act,
  createTestQueryClient,
  render,
  renderHook,
  screen,
} from "@admin/__tests__/utils";

const api = vi.hoisted(() => ({
  discard: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock("@admin/components/ui", async importOriginal => {
  const real = await importOriginal<typeof import("@admin/components/ui")>();
  return {
    ...real,
    toast: { ...real.toast, error: api.toastError, success: api.toastSuccess },
  };
});
vi.mock("@admin/services/versionApi", async importOriginal => {
  const real =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...real,
    versionApi: { ...real.versionApi, discardSharedChanges: api.discard },
  };
});

import { parseApiError } from "@admin/lib/api/parseApiError";
import { DISCARD_CHANGED_SINCE } from "@admin/lib/document-version";

import { SAVE_FIRST, type SharedDiscardOffer } from "../shared-changes-copy";
import { SharedChangesConfirm, SharedChangesNote } from "../SharedChangesNote";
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

const DISCARD = {
  scope: { kind: "collection", slug: "posts", entryId: "1" },
  queryKey: ["posts", "1"],
  version: () => undefined,
  fields: [],
} as const;

/** The two parts as a form mounts them: the note where it may be drawn, the confirmation always. */
function Editor(props: NoteState & { asked?: number; noteDrawn?: boolean }) {
  const { note, confirm } = useSharedChangesNote({
    document: props.document,
    language: "French",
    mayDiscard: props.mayDiscard,
    unsaved: props.unsaved,
    asked: props.asked,
    discard: DISCARD,
  });
  return (
    <>
      {props.noteDrawn === false ? null : <SharedChangesNote {...note} />}
      <SharedChangesConfirm {...confirm} />
    </>
  );
}

function renderNote(onOffer: OnOffer) {
  return renderHook(
    (state: NoteState) =>
      useSharedChangesNote({
        ...state,
        language: "French",
        onOffer,
        discard: DISCARD,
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
    expect(result.current.note.onAsk).toBeDefined();

    rerender({ document: PENDING, mayDiscard: true, unsaved: true });
    expect(onOffer).toHaveBeenLastCalledWith({
      offered: false,
      reason: SAVE_FIRST,
    });
    expect(result.current.note.unavailable).toBe(SAVE_FIRST);

    // An author who may not save: the note offers no action, nor the dialog.
    rerender({ document: PENDING, mayDiscard: false, unsaved: false });
    expect(onOffer).toHaveBeenLastCalledWith(undefined);
    expect(result.current.note.onAsk).toBeUndefined();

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

describe("the confirmation the form mounts", () => {
  it("opens from the note's action", async () => {
    const user = userEvent.setup();
    render(<Editor {...OFFERED} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Discard shared changes" })
    );
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Discard shared changes in French?"
    );
  });

  it("opens on a request from the publish dialog with no note drawn, only where the discard is offered", () => {
    const { rerender } = render(<Editor {...OFFERED} noteDrawn={false} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // Held by unsaved work: the request opens nothing, and nothing later.
    rerender(<Editor {...OFFERED} unsaved noteDrawn={false} asked={1} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(<Editor {...OFFERED} noteDrawn={false} asked={1} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(<Editor {...OFFERED} noteDrawn={false} asked={2} />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Discard shared changes in French?"
    );
  });
});

describe("what the note and its confirmation show", () => {
  it.each([
    [
      "by part",
      {},
      "Discards the shared changes you can edit, including ones saved from other languages. Each language's own changes stay.",
    ],
    [
      "whole",
      { _sharedChangesKeptWhole: true },
      "Resets the shared fields you can edit in French's pending change back to their live values. Its other changes stay.",
    ],
  ] as const)(
    "say their own words only, kept %s: no value of any language, and no editor or time, whatever the read carries",
    async (_kept, layout, promise) => {
      const user = userEvent.setup();
      // A read holding what a reader of one language may not see: another
      // language's values, who changed the document and when.
      const read = {
        id: "1",
        _sharedChangesPending: true,
        ...layout,
        title: "Bonjour le monde",
        price: 42,
        _translations: { es: { title: "Hola", status: "draft" } },
        updatedBy: { name: "Zoe Martin", email: "zoe@example.com" },
        updatedAt: "2026-12-20T10:00:00.000Z",
      };
      render(<Editor document={read} mayDiscard unsaved={false} />);
      expect(screen.getByRole("note").textContent).toBe(
        "Shared changes wait for a publish that includes Shared.Discard shared changes"
      );
      await user.click(
        screen.getByRole("button", { name: "Discard shared changes" })
      );
      expect(screen.getByRole("alertdialog").textContent).toBe(
        `Discard shared changes in French?${promise}CancelDiscard shared changes`
      );
    }
  );
});

describe("after a discard", () => {
  it("tells the editor once the discard has landed, so its preview moves on, and not when it is refused", async () => {
    const onDiscarded = vi.fn();
    const { result } = renderHook(
      () =>
        useSharedChangesNote({
          ...OFFERED,
          language: "French",
          discard: { ...DISCARD, onDiscarded },
        }),
      { wrapper }
    );

    api.discard.mockResolvedValueOnce({
      message: "Shared changes discarded.",
      item: { discarded: ["price"], kept: [] },
    });
    await act(() => result.current.confirm.onDiscard());
    expect(api.discard).toHaveBeenCalledTimes(1);
    expect(onDiscarded).toHaveBeenCalledTimes(1);

    api.discard.mockRejectedValueOnce(new Error("refused"));
    await act(async () => {
      await expect(result.current.confirm.onDiscard()).rejects.toThrow(
        "refused"
      );
    });
    expect(onDiscarded).toHaveBeenCalledTimes(1);
  });

  it("reads the document again and says it changed when the discard meets a newer version, counting no discard", async () => {
    const onDiscarded = vi.fn();
    const queryClient = createTestQueryClient();
    const invalidated = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(
      () =>
        useSharedChangesNote({
          ...OFFERED,
          language: "French",
          discard: { ...DISCARD, onDiscarded },
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      }
    );
    api.discard.mockRejectedValueOnce(
      parseApiError(
        {
          error: {
            code: "STALE_VERSION",
            message: "Changed since.",
            requestId: "r1",
            data: { currentVersion: "5" },
          },
        },
        409
      )
    );
    await act(async () => {
      await expect(result.current.confirm.onDiscard()).rejects.toBeTruthy();
    });
    expect(invalidated).toHaveBeenCalledWith({ queryKey: DISCARD.queryKey });
    expect(api.toastError).toHaveBeenCalledWith(DISCARD_CHANGED_SINCE);
    expect(onDiscarded).not.toHaveBeenCalled();
  });
});

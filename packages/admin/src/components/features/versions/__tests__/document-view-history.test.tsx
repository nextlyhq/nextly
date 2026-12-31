/**
 * A document's history as a document view places it: offered and opened as
 * the bar's History is, the version chosen in it handed to the view, and that
 * version's Restore as draft, which asks first, and asks about unsaved work
 * rather than saving it unasked.
 */
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { act, render, screen, waitFor } from "@admin/__tests__/utils";

const { toastSuccess, toastError, offered } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  offered: { value: true },
}));

vi.mock("@admin/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@admin/components/ui")>(
    "@admin/components/ui"
  );
  return { ...actual, toast: { success: toastSuccess, error: toastError } };
});
// The list itself is the form's panel, tested on its own; here it is a stub
// that says it was drawn and with what.
vi.mock("../LazyVersionHistorySheet", () => ({
  LazyVersionHistorySheet: (props: { canRestore: boolean; open: boolean }) => (
    <p data-testid="sheet" data-can-restore={String(props.canRestore)}>
      {props.open ? "open" : "closed"}
    </p>
  ),
}));
vi.mock("../history-offered", () => ({
  useHistoryOffered: () => offered.value,
}));

import {
  DocumentHistoryContext,
  type DocumentHistoryValue,
  type ViewedVersion,
} from "../document-history-context";
import {
  DocumentViewHistoryProvider,
  useDocumentViewHistory,
  type DocumentViewHistory,
  type DocumentViewHistoryProviderProps,
} from "../document-view-history";

const scope = { kind: "collection" as const, slug: "pages", entryId: "e1" };

function viewed(overrides: Partial<ViewedVersion> = {}): ViewedVersion {
  return {
    versionNo: 3,
    snapshot: { title: "Then", content: { kind: "page" } },
    locale: null,
    withheld: [],
    isLoading: false,
    error: null,
    scope,
    comparedWith: { kind: "version", versionNo: 2 },
    about: {
      id: "v3",
      versionNo: 3,
      status: "draft",
      isAutosave: false,
      label: "Spring offers",
      locale: null,
      sourceVersionNo: null,
      createdBy: "u1",
      author: { id: "u1", name: "Sara Khan" },
      createdAt: "2026-12-12T16:10:00.000Z",
      updatedAt: "2026-12-12T16:10:00.000Z",
    },
    ...overrides,
  };
}

let seen: DocumentViewHistory | null = null;
function Probe(): null {
  seen = useDocumentViewHistory();
  return null;
}

function setup(
  props: Partial<DocumentViewHistoryProviderProps> = {},
  viewing: ViewedVersion | null = viewed()
) {
  const returnToCurrent = vi.fn();
  const compareCurrent = vi.fn();
  const restoreAsDraft = vi.fn(() => Promise.resolve({ ok: true as const }));
  const history: DocumentHistoryValue = {
    viewing,
    setViewing: vi.fn(),
    restore: {
      canRestore: false,
      request: vi.fn(),
      returnToCurrent,
      compareCurrent,
    },
    setRestore: vi.fn(),
  };
  const wrap = (children: ReactNode) => (
    <DocumentHistoryContext.Provider value={history}>
      <DocumentViewHistoryProvider
        scope={scope}
        slug="pages"
        facts={{ mode: "edit", documentId: "e1", fields: [], enabled: true }}
        localized={false}
        lifecycle
        editingLocale={null}
        mayRestore
        mayName
        writesRefused={false}
        writesHeld={false}
        unsaved={() => false}
        restoreAsDraft={restoreAsDraft}
        {...props}
      >
        {children}
      </DocumentViewHistoryProvider>
    </DocumentHistoryContext.Provider>
  );
  render(wrap(<Probe />));
  return { restoreAsDraft, returnToCurrent, compareCurrent };
}

beforeEach(() => {
  seen = null;
  offered.value = true;
  window.history.replaceState(null, "", "/admin/collections/pages/e1/builder");
});

describe("a document view's history", () => {
  it("is offered, opened in the address and drawn as the form's own list, without its field-by-field restore", async () => {
    setup();
    expect(seen?.offered).toBe(true);
    expect(seen?.open).toBe(false);

    act(() => seen?.setOpen(true));
    await waitFor(() => expect(seen?.open).toBe(true));
    expect(new URLSearchParams(window.location.search).get("history")).toBe(
      "1"
    );
    expect(screen.getByTestId("sheet")).toHaveAttribute(
      "data-can-restore",
      "false"
    );
  });

  it("is not offered where the document's history is not", () => {
    offered.value = false;
    setup();
    expect(seen?.offered).toBe(false);
    expect(screen.queryByTestId("sheet")).toBeNull();
  });

  it("hands the view the version on screen, with who saved it when, its name and its values", () => {
    setup();
    expect(seen?.version).toMatchObject({
      versionNo: 3,
      name: "Spring offers",
      savedBy: "Sara Khan",
      values: { title: "Then", content: { kind: "page" } },
      loading: false,
      failed: false,
    });
    expect(seen?.version?.savedAt).not.toBe("");
  });

  it("routes Back to current draft and Compare with current through the list", () => {
    const { returnToCurrent, compareCurrent } = setup();
    seen?.backToCurrent();
    expect(returnToCurrent).toHaveBeenCalled();
    expect(seen?.compare).toBe(compareCurrent);
  });

  it.each([
    ["the person may not", { mayRestore: false }, viewed()],
    ["writes are held", { writesHeld: true }, viewed()],
    [
      "the version is still being read",
      {},
      viewed({ snapshot: undefined, isLoading: true }),
    ],
  ] as const)("offers no restore while %s", (_case, props, version) => {
    setup(props, version);
    expect(seen?.restore).toBeUndefined();
  });

  it("asks once, then restores the version as the draft and says what was kept", async () => {
    const { restoreAsDraft } = setup();
    act(() => seen?.restore?.());

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Restore this version as the draft?");
    expect(dialog).toHaveTextContent("Before restore");
    expect(dialog).toHaveTextContent("Nothing is published");
    expect(restoreAsDraft).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "Restore as draft" })
    );
    expect(restoreAsDraft).toHaveBeenCalledWith({
      versionNo: 3,
      locale: null,
      choice: null,
    });
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        expect.stringContaining('History as "Before restore"')
      )
    );
  });

  it("names each field the restore left as the draft has it, but none hidden from the person", async () => {
    const restoreAsDraft = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        left: ["box", "openingHours", "salary", "box.formerly"],
      })
    );
    setup(
      {
        restoreAsDraft,
        facts: {
          mode: "edit",
          documentId: "e1",
          fields: [
            { name: "title", type: "text" },
            { name: "box", type: "group", label: "Offer", fields: [] },
            { name: "openingHours", type: "repeater", fields: [] },
            { name: "salary", type: "group", fields: [] },
          ],
          enabled: true,
        },
      },
      viewed({ withheld: ["salary"] })
    );
    act(() => seen?.restore?.());
    await screen.findByRole("alertdialog");
    await userEvent.click(
      screen.getByRole("button", { name: "Restore as draft" })
    );

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Restored as draft from .+ as far as possible\. This restore couldn't bring back Offer and Opening Hours completely, so they stay as they are now, with everything in them\. If this changed your draft, the one before is in History as "Before restore"\.$/
        )
      )
    );
  });

  it.each([
    ["Save and restore", "save"],
    ["Discard and restore", "discard"],
  ] as const)(
    "asks about unsaved work first, and %s carries that choice",
    async (label, choice) => {
      const { restoreAsDraft } = setup({ unsaved: () => true });
      act(() => seen?.restore?.());

      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(
        "You have unsaved changes. Save them as a draft first?"
      );
      // No restore that would save or drop the work without asking.
      expect(
        screen.queryByRole("button", { name: "Restore as draft" })
      ).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: label }));
      expect(restoreAsDraft).toHaveBeenCalledWith({
        versionNo: 3,
        locale: null,
        choice,
      });
    }
  );

  it("says why a refused restore changed nothing, and keeps History open", async () => {
    const restoreAsDraft = vi.fn(() =>
      Promise.resolve({ ok: false as const, message: "Someone saved it." })
    );
    setup({ restoreAsDraft });
    act(() => seen?.setOpen(true));
    act(() => seen?.restore?.());
    await userEvent.click(
      await screen.findByRole("button", { name: "Restore as draft" })
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Someone saved it.")
    );
    expect(seen?.open).toBe(true);
  });

  it("leaves the version on screen before saving or restoring, since the editor holds writes while one is shown", async () => {
    const order: string[] = [];
    const restoreAsDraft = vi.fn(() => {
      order.push("restore");
      return Promise.resolve({ ok: true as const });
    });
    const { returnToCurrent } = setup({ unsaved: () => true, restoreAsDraft });
    returnToCurrent.mockImplementation(() => order.push("back"));
    act(() => seen?.restore?.());
    await userEvent.click(
      await screen.findByRole("button", { name: "Save and restore" })
    );

    await waitFor(() => expect(order).toEqual(["back", "restore"]));
    expect(restoreAsDraft).toHaveBeenCalledWith({
      versionNo: 3,
      locale: null,
      choice: "save",
    });
  });
});

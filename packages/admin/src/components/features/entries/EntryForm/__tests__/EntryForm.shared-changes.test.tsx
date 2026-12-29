/**
 * The entry editor offers to discard the shared changes of the language it
 * shows only where it may change the entry now: a past version on screen holds
 * it, as it holds every other write, though the note still says the changes
 * wait. The same editor with the live entry on screen offers it, so a hold
 * that never reaches the note shows as the two agreeing. Work a field holds
 * outside the form's values (the page builder's store) holds it too, as the
 * form's own unsaved edits do.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render } from "@admin/__tests__/utils";

const hooks = vi.hoisted(() => ({
  /** The version on screen in place of the live entry, or null for live. */
  viewing: null as unknown,
  /** Whether a field reports work the form's values do not hold. */
  fieldWork: false,
  /** The update answer in the language on screen. */
  updateAnswer: "allowed" as "allowed" | "refused",
  /** Whether the person may update the default language, as a request naming none is judged. */
  defaultLanguageUpdate: true,
  discard: vi.fn(),
}));

vi.mock("@admin/services/versionApi", async importOriginal => {
  const real =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...real,
    versionApi: { ...real.versionApi, discardSharedChanges: hooks.discard },
  };
});

vi.mock("../DocumentBar", () => ({ DocumentBar: () => null }));
vi.mock("../../PreviewMode/PreviewPanes", () => ({
  PreviewPanes: (props: { children?: unknown }) => props.children ?? null,
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => hooks.updateAnswer,
}));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => hooks.defaultLanguageUpdate,
}));
vi.mock("../UnsavedWorkContext", async importOriginal => {
  const real = await importOriginal<typeof import("../UnsavedWorkContext")>();
  return {
    ...real,
    // The form's own state, with a field's unsaved work set by the test.
    useFormUnsavedWork: (formIsDirty: boolean) => {
      const own = real.useFormUnsavedWork(formIsDirty);
      return hooks.fieldWork ? { ...own, hasUnsavedWork: true } : own;
    },
  };
});
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock(
  "@admin/components/features/versions/viewed-version-host",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("@admin/components/features/versions/viewed-version-host")
      >();
    return {
      ...real,
      // The editor's own host, with the version on screen set by the test.
      useViewedVersion: (...args: Parameters<typeof real.useViewedVersion>) => {
        const host = real.useViewedVersion(...args);
        return hooks.viewing === null
          ? host
          : { ...host, viewingVersion: hooks.viewing };
      },
      ViewedVersionBody: (props: { children?: unknown }) =>
        props.children ?? null,
    };
  }
);

import { EntryForm } from "../EntryForm";

const NOTICE = "Shared changes wait for a publish that includes Shared.";
const ACTION = "Discard shared changes";

const entry = {
  id: "e1",
  title: "Hello",
  _sharedChangesPending: true,
} as never;
const collection = {
  name: "posts",
  label: "Posts",
  fields: [{ name: "title", type: "text", label: "Title" }],
  versions: { enabled: true, drafts: { enabled: true } },
} as never;

const pastVersion = {
  versionNo: 2,
  snapshot: { title: "Earlier" },
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope: { kind: "collection", slug: "posts", entryId: "e1" },
  comparedWith: null,
  about: null,
};

beforeEach(() => {
  hooks.viewing = null;
  hooks.fieldWork = false;
  hooks.updateAnswer = "allowed";
  hooks.defaultLanguageUpdate = true;
});

describe("the entry editor's offer to discard shared changes", () => {
  it("offers the discard with the live entry on screen", () => {
    render(<EntryForm collection={collection} entry={entry} mode="edit" />);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: ACTION })).toBeInTheDocument();
  });

  // Broken by judging the discard in the default language: it names the language on screen.
  it("offers the discard to a person who may update the language on screen, not the default", () => {
    hooks.defaultLanguageUpdate = false;
    render(<EntryForm collection={collection} entry={entry} mode="edit" />);
    expect(screen.getByRole("button", { name: ACTION })).toBeInTheDocument();
  });

  it("holds the discard from a person who may update the default language, not the one on screen", () => {
    hooks.updateAnswer = "refused";
    render(<EntryForm collection={collection} entry={entry} mode="edit" />);
    expect(screen.queryByRole("button", { name: ACTION })).toBeNull();
  });

  it("holds the discard while a past version is on screen, still saying the changes wait", () => {
    hooks.viewing = pastVersion;
    render(<EntryForm collection={collection} entry={entry} mode="edit" />);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: ACTION })).toBeNull();
  });

  it("says why the discard waits while a field holds unsaved work the form's values do not", () => {
    hooks.fieldWork = true;
    render(<EntryForm collection={collection} entry={entry} mode="edit" />);
    expect(screen.getByRole("note")).toHaveTextContent(
      "Save or discard your unsaved changes first."
    );
    expect(screen.queryByRole("button", { name: ACTION })).toBeNull();
  });

  it("discards shared changes kept by part from the note, end to end: asks first, sends this entry's discard, and closes once it is done", async () => {
    const user = userEvent.setup();
    hooks.discard.mockResolvedValue({
      message: "Shared changes discarded.",
      item: { discarded: ["title"], kept: [] },
    });
    render(<EntryForm collection={collection} entry={entry} mode="edit" />);
    await user.click(screen.getByRole("button", { name: ACTION }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      "Discards the shared changes you can edit, including ones saved from other languages."
    );
    expect(hooks.discard).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: ACTION }));
    await waitFor(() => expect(hooks.discard).toHaveBeenCalledTimes(1));
    expect(hooks.discard.mock.calls[0]?.[0]).toEqual({
      kind: "collection",
      slug: "posts",
      entryId: "e1",
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});

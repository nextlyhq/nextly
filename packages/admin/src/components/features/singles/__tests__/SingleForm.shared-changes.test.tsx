/**
 * The Single editor offers to discard the shared changes of the language it
 * shows only where it may change the Single now: a past version on screen
 * holds it, as it holds every other write, though the note still says the
 * changes wait. The same editor with the live Single on screen offers it, so a
 * hold that never reaches the note shows as the two agreeing.
 */
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

const hooks = vi.hoisted(() => ({
  /** The version on screen in place of the live Single, or null for live. */
  viewing: null as unknown,
  /** Whether a field reports work the form's values do not hold. */
  fieldWork: false,
  /** The update answer in the language on screen. */
  updateAnswer: "allowed" as "allowed" | "refused",
}));

vi.mock(
  "@admin/components/features/entries/EntryForm/UnsavedWorkContext",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("@admin/components/features/entries/EntryForm/UnsavedWorkContext")
      >();
    return {
      ...real,
      // The form's own state, with a field's unsaved work set by the test.
      useFormUnsavedWork: (formIsDirty: boolean) => {
        const own = real.useFormUnsavedWork(formIsDirty);
        return hooks.fieldWork ? { ...own, hasUnsavedWork: true } : own;
      },
    };
  }
);

vi.mock(
  "@admin/components/features/entries/EntryForm/entry-details-read",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/features/entries/EntryForm/entry-details-read")
    >()),
    useEntryDetailsRead: () => ({ details: undefined, settled: true }),
  })
);
vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => hooks.updateAnswer,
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
      ViewedVersionBody: ({ children }: { children?: ReactNode }) => (
        <>{children}</>
      ),
    };
  }
);

import {
  SingleForm,
  type SingleDocumentData,
  type SingleSchema,
} from "../SingleForm";

const NOTICE = "Shared changes wait for a publish that includes Shared.";
const ACTION = "Discard shared changes";

const schema = {
  slug: "announcement",
  label: "Announcement",
  status: true,
  fields: [{ type: "text", name: "title", label: "Title" }],
} as unknown as SingleSchema;

const document = {
  id: "s1",
  updatedAt: "2026-01-01T00:00:00.000Z",
  title: "Announcement",
  status: "published",
  _sharedChangesPending: true,
} as unknown as SingleDocumentData;

const pastVersion = {
  versionNo: 2,
  snapshot: { title: "Earlier" },
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope: { kind: "single", slug: "announcement" },
  comparedWith: null,
  about: null,
};

const renderEditor = () =>
  render(<SingleForm schema={schema} document={document} onSubmit={vi.fn()} />);

beforeEach(() => {
  hooks.viewing = null;
  hooks.fieldWork = false;
  hooks.updateAnswer = "allowed";
  window.localStorage.clear();
});

describe("the Single editor's offer to discard shared changes", () => {
  it("offers the discard with the live Single on screen", () => {
    renderEditor();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: ACTION })).toBeInTheDocument();
  });

  // The discard names the language on screen, so it is judged there.
  it("holds the discard from a person who may not update the language on screen", () => {
    hooks.updateAnswer = "refused";
    renderEditor();
    expect(screen.queryByRole("button", { name: ACTION })).toBeNull();
  });

  it("holds the discard while a past version is on screen, still saying the changes wait", () => {
    hooks.viewing = pastVersion;
    renderEditor();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: ACTION })).toBeNull();
  });

  it("says why the discard waits while a field holds unsaved work the form's values do not", () => {
    hooks.fieldWork = true;
    renderEditor();
    expect(screen.getByText(NOTICE).closest('[role="note"]')).toHaveTextContent(
      "Save or discard your unsaved changes first."
    );
    expect(screen.queryByRole("button", { name: ACTION })).toBeNull();
  });
});

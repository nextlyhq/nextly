/**
 * Where focus goes after a restore made beside the document, drawn as the app
 * draws it: the panel the editors mount, beside a form built the way the
 * editors build theirs, its fields marked as the document marks them. Focus
 * goes to the first restored field the person can edit — trying each restored
 * field in turn, past the title (which the document never marks) and past a
 * read-only copy of the document drawn before it (translation mode's source)
 * — and to the notice's Undo when nothing restored is marked.
 */
import userEvent from "@testing-library/user-event";
import type { FieldConfig } from "nextly/config";
import type { JSX } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerMediaQueries } from "@admin/__tests__/helpers/media-query";
import { act, render, screen, waitFor, within } from "@admin/__tests__/utils";

const {
  useVersionsMock,
  useVersionMock,
  eventsMock,
  restoreMock,
  setLabelMock,
  markSeenMock,
} = vi.hoisted(() => ({
  useVersionsMock: vi.fn(),
  useVersionMock: vi.fn(),
  // No events unless a case gives some: a document's versions alone.
  eventsMock: vi.fn(
    (): Record<string, unknown> => ({
      data: { pages: [{ items: [], meta: { total: 0 } }] },
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    })
  ),
  restoreMock: vi.fn(),
  setLabelMock: vi.fn(),
  // Resolves like the route; `clearAllMocks` keeps this between tests.
  markSeenMock: vi.fn(() =>
    Promise.resolve({ message: "Marked as seen.", item: {} })
  ),
}));

// The mark a shown version sends. Only this call is replaced; everything else
// the panel reads stays real.
vi.mock("@admin/services/versionApi", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/services/versionApi")
  >("@admin/services/versionApi");
  return {
    ...actual,
    versionApi: { ...actual.versionApi, markSeen: markSeenMock },
  };
});

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useVersions: (...a: unknown[]) => useVersionsMock(...a),
  useVersion: (...a: unknown[]) => useVersionMock(...a),
  useRestoreVersion: (...a: unknown[]) => restoreMock(...a),
  useSetVersionLabel: (...a: unknown[]) => setLabelMock(...a),
  useDocumentEvents: () => eventsMock(),
  useVersionDiff: () => ({ data: undefined, isLoading: false, isError: false }),
}));

import { FieldRow } from "@admin/components/features/entries/EntryForm/FieldRow";
import { ReadOnlyDocumentForm } from "@admin/components/features/entries/EntryForm/ReadOnlyDocumentForm";

import {
  DocumentHistoryContext,
  type EditorRestoreSurface,
} from "../document-history-context";
import { VersionHistorySheet } from "../VersionHistorySheet";
import { useFormRestore } from "../useEditorRestoreSurface";

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };
const fields = [
  { name: "title", type: "text", label: "Title" },
  { name: "excerpt", type: "text", label: "Excerpt" },
] as FieldConfig[];

function listState(overrides: Record<string, unknown> = {}) {
  return {
    data: { pages: [{ items: [], meta: { hasNext: false } }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    error: null,
    ...overrides,
  };
}

/** The document's events as the query hands them over: none, unless given. */
function eventState(overrides: Record<string, unknown> = {}) {
  return {
    data: { pages: [{ items: [], meta: { total: 0 } }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    ...overrides,
  };
}

function detailState(overrides: Record<string, unknown> = {}) {
  return { data: undefined, isLoading: false, error: null, ...overrides };
}

function version(versionNo: number) {
  return {
    id: `v${versionNo}`,
    versionNo,
    status: "published",
    isAutosave: false,
    label: null,
    locale: null,
    sourceVersionNo: null,
    createdBy: "u1",
    author: { id: "u1", name: "Ada" },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/** The restore trigger the panel publishes to the document. */
interface Published {
  canRestore: boolean;
  request: () => void;
  returnToCurrent: () => void;
}

/**
 * The document a restore goes back into, and the panel beside it, as the
 * editors mount them: the form the editor builds, whose restore the history
 * shares, its fields drawn in rows, and the history panel publishing into the
 * same history. With `sourcePane`, translation mode's read-only source of the
 * document, drawn first under a form of its own.
 */
function mountDocument({ sourcePane = false }: { sourcePane?: boolean } = {}): {
  published: () => Published | undefined;
} {
  const setRestore = vi.fn();
  const setViewing = vi.fn();

  function DocumentPage(): JSX.Element {
    const form = useForm({ defaultValues: { title: "Now", excerpt: "Now" } });
    const restore = useFormRestore(form);
    const editor: EditorRestoreSurface = {
      restore,
      fields,
      currentValues: () => form.getValues(),
      dirtyFields: () => new Set(Object.keys(form.formState.dirtyFields)),
      canEdit: () => true,
    };
    return (
      <DocumentHistoryContext.Provider
        value={{
          viewing: null,
          setViewing,
          restore: null,
          setRestore,
          editor,
        }}
      >
        {sourcePane ? (
          <ReadOnlyDocumentForm
            fields={fields}
            values={{ title: "Then", excerpt: "Then" }}
          />
        ) : null}
        <div data-testid="editor">
          <FormProvider {...form}>
            <FieldRow fields={fields} />
          </FormProvider>
        </div>
        <VersionHistorySheet
          open
          onOpenChange={vi.fn()}
          scope={scope}
          canRestore
        />
      </DocumentHistoryContext.Provider>
    );
  }

  render(<DocumentPage />);
  const published = () =>
    setRestore.mock.calls.at(-1)?.[0] as Published | undefined;
  return { published };
}

/**
 * Chooses the version and asks for its restore, as the document's "Restore…"
 * does with the trigger the panel publishes, then confirms the restore.
 */
async function restoreFromVersion(
  published: () => Published | undefined,
  button: RegExp
): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));
  await waitFor(() => expect(published()).toBeDefined());
  act(() => published()!.request());
  await userEvent.click(await screen.findByRole("button", { name: button }));
}

/** The editor's own excerpt input (a source pane's copy of it is disabled). */
function editorExcerpt(): HTMLElement {
  return within(screen.getByTestId("editor")).getByRole("textbox", {
    name: "Excerpt",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  eventsMock.mockReturnValue(eventState());
  // Every test starts from an address naming no panel, as a page load does.
  window.history.replaceState(null, "", "/");
  useVersionsMock.mockReturnValue(
    listState({
      data: {
        pages: [
          {
            items: [{ ...version(3), label: "Launch copy" }],
            meta: { hasNext: false },
          },
        ],
      },
    })
  );
  // The version holds "Then" in both fields, against the form's "Now".
  useVersionMock.mockReturnValue(
    detailState({ data: { snapshot: { title: "Then", excerpt: "Then" } } })
  );
  restoreMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
  setLabelMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
  // The window holds the panel beside the document, so the notice is the foot's.
  answerMediaQueries(true);
});

describe("focus after a restore made beside the document", () => {
  it("moves to the marked field restored after the title", async () => {
    const { published } = mountDocument();

    await restoreFromVersion(published, /Restore 2 fields/);

    // The title took the restore first and is never marked; the excerpt after
    // it is, and its editor takes focus.
    await waitFor(() => expect(editorExcerpt()).toHaveFocus());
  });

  it("passes over a read-only copy of the document to the editor's own field", async () => {
    const { published } = mountDocument({ sourcePane: true });

    await restoreFromVersion(published, /Restore 2 fields/);

    // The source pane's copy cannot take focus, and is never marked; the
    // editor's own excerpt takes it.
    await waitFor(() => expect(editorExcerpt()).toHaveFocus());
  });

  it("goes to the notice's Undo when nothing restored is marked", async () => {
    // Only the title differs, and the document never marks the title.
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then", excerpt: "Now" } } })
    );
    const { published } = mountDocument();

    await restoreFromVersion(published, /Restore 1 field/);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Undo" })).toHaveFocus()
    );
  });
});

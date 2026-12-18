/**
 * A copy of a document that a field recorded itself (the page builder's canvas
 * records its own recovery points), restored over a newer version of that
 * document and then saved, is judged by the version it began from: the save
 * is refused as a conflict rather than replacing the newer work.
 *
 * The case seen on a real site: a published component with two exposed
 * properties, Label and Number, lost Number. An older copy of it, recorded by
 * the builder before Number was exposed (another tab, or an earlier visit),
 * was offered as "Changes from your last visit" and kept. The builder's
 * recordings carried no starting version, so the save was judged by the
 * version on screen and stored the older copy unrefused.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { update, saveAutosave, getAutosave } = vi.hoisted(() => ({
  update: vi.fn(),
  saveAutosave: vi.fn(),
  getAutosave: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useCreateEntry", () => ({
  useCreateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/useCanRequest", () => ({
  useAsksTranslationStatus: () => false,
}));
vi.mock("@admin/hooks/queries/useDeleteEntry", () => ({
  useDeleteEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useDiscardWorkingDraft", () => ({
  useDiscardWorkingDraft: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...actual,
    versionApi: { ...actual.versionApi, saveAutosave, getAutosave },
  };
});
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en", locales: [], enabled: true }),
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "author-1",
}));

import { useAutosaveRecovery } from "@admin/hooks/useAutosaveRecovery";
import { useDocumentCheckpoint } from "@admin/hooks/useDocumentCheckpoint";

import { EntryFormContextProvider } from "../EntryFormContext";
import { useEntryForm } from "../useEntryForm";

const collection = {
  name: "components",
  label: "Components",
  fields: [
    { name: "title", type: "text", label: "Title" },
    // The component's exposed properties, by name.
    { name: "properties", type: "text", label: "Properties" },
  ],
} as never;
const SCOPE = {
  kind: "collection" as const,
  slug: "components",
  entryId: "c1",
};
/** As published with both properties exposed. */
const stored = {
  id: "c1",
  title: "Stat card",
  properties: "Label, Number",
  updatedAt: "2026-12-18T18:08:00.000Z",
  _rev: "4",
};
/** A copy of it from before Number was exposed, as the builder holds it. */
const older = { title: "Stat card", properties: "Label" };

/** The refusal of a save made from an older version, as the fetcher throws it. */
function staleVersion(): Error {
  return Object.assign(
    new Error("This document changed since the version you gave."),
    {
      status: 409,
      code: "STALE_VERSION",
      data: {
        currentVersion: "4",
        changedBy: { kind: "person", name: "You" },
        changedAt: stored.updatedAt,
      },
    }
  );
}

afterEach(() => {
  vi.useRealTimers();
  update.mockReset();
  saveAutosave.mockReset();
  getAutosave.mockReset();
});

/**
 * What the builder recorded in a tab whose copy began from version 3: the
 * whole document, through the same hook it records with, inside the editor's
 * context as the editor hands it down.
 */
async function recordedByTheBuilder(): Promise<Record<string, unknown>> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  saveAutosave.mockResolvedValue({
    updatedAt: "2026-12-18T19:20:00.000Z",
    locale: null,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EntryFormContextProvider
      kind="collection"
      collectionSlug="components"
      entryId="c1"
      isCreateMode={false}
      recordingVersion={() => "3"}
    >
      {children}
    </EntryFormContextProvider>
  );
  const tab = renderHook(
    () => useDocumentCheckpoint({ snapshot: older, debounceMs: 100 }),
    { wrapper }
  );
  act(() => tab.result.current.schedule());
  act(() => void vi.advanceTimersByTime(100));
  await waitFor(() => expect(saveAutosave).toHaveBeenCalledTimes(1));
  tab.unmount();
  vi.useRealTimers();
  return saveAutosave.mock.calls[0]?.[1] as Record<string, unknown>;
}

/** The editor on the stored component, offering the builder's recording back. */
function openTheEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => {
      const editor = useEntryForm({
        collection,
        entry: stored as never,
        mode: "edit",
      });
      const recovery = useAutosaveRecovery({
        scope: SCOPE,
        form: editor.form,
        onRestored: editor.adoptRecoveredVersion,
      });
      return { editor, recovery };
    },
    { wrapper }
  );
}

describe("an older copy the builder recorded, kept over a newer version", () => {
  it("is refused as a conflict on Save, rather than storing the copy without the newer property", async () => {
    const point = await recordedByTheBuilder();
    // The server answers the point, marked as written since its version.
    getAutosave.mockResolvedValue({
      snapshot: point,
      updatedAt: "2026-12-18T19:20:00.000Z",
      locale: null,
      superseded: "by-another",
    });
    // The server refuses a write from version 3, and stores one from 4.
    update.mockImplementation(async (payload: Record<string, unknown>) => {
      if (payload._rev !== "4") throw staleVersion();
      return { message: "Saved", item: { ...stored, ...payload, _rev: "5" } };
    });
    const editor = openTheEditor();
    await waitFor(() =>
      expect(editor.result.current.recovery.offer).not.toBeNull()
    );

    // Changes from the last visit, kept: restored, then saved.
    act(() => editor.result.current.recovery.restore());
    await waitFor(() =>
      expect(editor.result.current.editor.form.getValues("properties")).toBe(
        "Label"
      )
    );
    await act(async () => {
      await editor.result.current.editor.handleSubmit();
    });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]).toMatchObject({ _rev: "3" });
    // Refused: the conflict is open, and the older copy stays on screen for
    // the author to decide on, never stored over the newer component.
    await waitFor(() =>
      expect(editor.result.current.editor.versionConflict).not.toBeNull()
    );
    expect(editor.result.current.editor.form.getValues("properties")).toBe(
      "Label"
    );
  });
});

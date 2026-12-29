/**
 * What a document view is told of a document's history, for a collection
 * entry and for a Single from one builder: the scope its history is read at,
 * a restore offered only where the document keeps drafts and the person may
 * edit it, the version a restore waits for, and the restored draft read back
 * through the same refresh the document's own save uses.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { FieldConfig } from "nextly/config";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "@admin/__tests__/utils";
import { singleDocumentKeys } from "@admin/hooks/queries/useSingles";
import { entryKeys } from "@admin/services/entryApi";

import {
  useEntryViewHistory,
  useSingleViewHistory,
  type SingleViewHistoryFacts,
} from "../entry-view-history";

const fields = [{ type: "text", name: "title" }] as unknown as FieldConfig[];

function withClient() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { invalidate, wrapper };
}

function single(
  overrides: Partial<SingleViewHistoryFacts> = {}
): SingleViewHistoryFacts {
  return {
    single: {
      slug: "homepage",
      status: true,
      draftsEnabled: true,
      localized: false,
    },
    fields,
    documentId: "single-1",
    editingLocale: null,
    mayEdit: true,
    writesRefused: false,
    expectOwnChange: vi.fn(),
    document: { id: "single-1", _rev: "rev-7" },
    ...overrides,
  };
}

/** Whether a call to `invalidateQueries` named exactly this key. */
function invalidated(
  invalidate: ReturnType<typeof withClient>["invalidate"],
  key: readonly unknown[]
): boolean {
  return invalidate.mock.calls.some(
    ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(key)
  );
}

describe("a Single's view history", () => {
  it("is read at the Single's own address, waits for the version it was read at, and offers a restore", () => {
    const { wrapper } = withClient();
    const { result } = renderHook(() => useSingleViewHistory(single()), {
      wrapper,
    });

    expect(result.current.scope).toEqual({
      kind: "single",
      slug: "homepage",
      documentId: "single-1",
    });
    expect(result.current.slug).toBe("homepage");
    expect(result.current.facts).toMatchObject({
      mode: "edit",
      documentId: "single-1",
    });
    expect(result.current.lifecycle).toBe(true);
    expect(result.current.readVersion).toBe("rev-7");
    expect(result.current.mayRestore).toBe(true);
  });

  it("offers no restore where the Single keeps no drafts, or the person may not edit it", () => {
    const { wrapper } = withClient();
    const noDrafts = renderHook(
      () =>
        useSingleViewHistory(
          single({ single: { slug: "homepage", status: true } })
        ),
      { wrapper }
    );
    const reader = renderHook(
      () => useSingleViewHistory(single({ mayEdit: false })),
      { wrapper }
    );

    expect(noDrafts.result.current.mayRestore).toBe(false);
    expect(reader.result.current.mayRestore).toBe(false);
    // Naming a version is an edit too.
    expect(reader.result.current.mayName).toBe(false);
  });

  it("has no history to read before the Single has a document", () => {
    const { wrapper } = withClient();
    const { result } = renderHook(
      () => useSingleViewHistory(single({ documentId: "" })),
      { wrapper }
    );

    expect(result.current.scope).toBeNull();
    expect(result.current.facts.documentId).toBeUndefined();
  });

  it("is told which version a restore made, and waits for none where the restore named none", async () => {
    const { wrapper } = withClient();
    const expectOwnChange = vi.fn();
    const { result } = renderHook(
      () => useSingleViewHistory(single({ expectOwnChange })),
      { wrapper }
    );

    await result.current.takeOwnChange(undefined);
    expect(expectOwnChange).not.toHaveBeenCalled();

    await result.current.takeOwnChange("rev-8");
    expect(expectOwnChange).toHaveBeenCalledWith("rev-8");
  });

  it("reads the restored draft back through the Single's document reads", async () => {
    const { invalidate, wrapper } = withClient();
    const { result } = renderHook(() => useSingleViewHistory(single()), {
      wrapper,
    });

    await result.current.takeOwnChange();

    expect(invalidated(invalidate, singleDocumentKeys.detail("homepage"))).toBe(
      true
    );
    expect(invalidated(invalidate, singleDocumentKeys.all())).toBe(true);
  });
});

describe("a collection entry's view history", () => {
  it("is read at the entry's address, and reads the restore back as the author's own change", async () => {
    const { invalidate, wrapper } = withClient();
    const expectOwnChange = vi.fn();
    const { result } = renderHook(
      () =>
        useEntryViewHistory({
          mode: "edit",
          collection: { name: "pages", status: true, draftsEnabled: true },
          fields,
          entryId: "e1",
          editingLocale: null,
          mayEdit: true,
          writesRefused: false,
          expectOwnChange,
          entry: { id: "e1", _rev: "rev-2" },
        }),
      { wrapper }
    );

    expect(result.current.scope).toEqual({
      kind: "collection",
      slug: "pages",
      entryId: "e1",
    });
    expect(result.current.readVersion).toBe("rev-2");
    expect(result.current.mayRestore).toBe(true);

    // A restore that named no version it made is not guessed at.
    await result.current.takeOwnChange(undefined);
    expect(expectOwnChange).not.toHaveBeenCalled();

    await result.current.takeOwnChange("rev-3");

    expect(expectOwnChange).toHaveBeenCalledTimes(1);
    // Told which version the restore made, the only copy that is the author's.
    expect(expectOwnChange).toHaveBeenCalledWith("rev-3");
    expect(invalidated(invalidate, entryKeys.detail("pages", "e1"))).toBe(true);
  });
});

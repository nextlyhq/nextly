/**
 * The document's ⋯ rows for a view that draws Save and Publish as a pair:
 * the header's own ⋯ rows, by group and in order, with their reasons, less
 * Unpublish, which the pair keeps on Publish's arrow. Read from the same one
 * list `useDocumentActions` flattens, so a row and its flattened action can
 * never disagree.
 */
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { DocumentActionsHost } from "../DocumentActionsContext";
import type { DocumentActionBindingsInput } from "../useDocumentActionBindings";
import {
  useDocumentActions,
  useDocumentMenuActions,
} from "../useDocumentActionHooks";

const { can } = vi.hoisted(() => ({
  can: vi.fn((_permission: string) => true),
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (permission: string) => can(permission),
}));
// The answers behind those permissions are in hand.
vi.mock("@admin/hooks/usePermissionKnown", () => ({
  usePermissionKnown: () => true,
}));

const saved = { ok: true as const, item: { id: "p1" } };

/** A live page with a saved working draft and unsaved edits on top. */
function hostedBy(input: Partial<DocumentActionBindingsInput> = {}) {
  return function Host({ children }: { children: ReactNode }) {
    return (
      <DocumentActionsHost
        input={{
          mode: "edit",
          hasStatus: true,
          draftsEnabled: true,
          isDirty: true,
          entry: {
            id: "p1",
            title: "Pricing",
            status: "published",
            _isWorkingDraft: true,
          },
          collectionSlug: "pages",
          onSaveWorkingDraft: () => Promise.resolve(saved),
          onPublish: () => Promise.resolve(saved),
          onUnpublish: () => Promise.resolve(saved),
          onDiscardWorkingDraft: () => Promise.resolve(),
          onCancel: () => undefined,
          onDuplicate: () => undefined,
          onViewApi: () => undefined,
          onDelete: () => Promise.resolve({ ok: true }),
          ...input,
        }}
      >
        {children}
      </DocumentActionsHost>
    );
  };
}

function both(input: Partial<DocumentActionBindingsInput> = {}) {
  return renderHook(
    () => ({ menu: useDocumentMenuActions(), all: useDocumentActions() }),
    { wrapper: hostedBy(input) }
  ).result.current;
}

const ids = (rows: readonly { id: string }[] | undefined) =>
  rows?.map(row => row.id);

describe("useDocumentMenuActions", () => {
  it("is null outside a document editor", () => {
    const { result } = renderHook(() => useDocumentMenuActions());
    expect(result.current).toBeNull();
  });

  it("holds the header's ⋯ rows in order, destructive ones apart, and not Unpublish", () => {
    const { menu } = both();
    expect(ids(menu?.document)).toEqual(["duplicate", "copy-id", "view-api"]);
    // Unpublish is the header's too, but the pair keeps it on Publish's
    // arrow, so it is not offered a second time here.
    expect(ids(menu?.danger)).toEqual([
      "discard-draft",
      "discard-changes",
      "delete",
    ]);
    expect(ids(both().all?.actions)).toContain("unpublish");
  });

  it("offers Discard draft only where a published version has a draft over it", () => {
    const { menu } = both({
      entry: { id: "p1", title: "Pricing", status: "published" },
    });
    expect(ids(menu?.danger)).not.toContain("discard-draft");
  });

  it("lists each row exactly as useDocumentActions lists that action, reason included", () => {
    // A colleague's claim, so a reason travels with every writing row.
    const { menu, all } = both({ documentLocked: true });
    const rows = [...(menu?.document ?? []), ...(menu?.danger ?? [])];
    expect(rows.some(row => row.disabledReason !== undefined)).toBe(true);
    for (const row of rows) {
      expect(all?.actions.find(action => action.id === row.id)).toStrictEqual(
        row
      );
    }
  });

  it("carries the reason a row can't run, as the header's row does", () => {
    const { menu } = both({ documentLocked: true });
    const discard = menu?.danger.find(row => row.id === "discard-draft");
    expect(discard?.disabledReason).toBe(
      "This document is being edited elsewhere"
    );
  });

  it("holds Unpublish where the pair draws no arrow to hold it", () => {
    // May unpublish, but neither publish nor change the page: the pair
    // draws neither Publish nor Save, so no arrow; Unpublish is here.
    can.mockImplementation(permission => permission !== "publish-pages");
    const { menu } = both({ canEdit: false, isDirty: false });
    expect(ids(menu?.danger)).toContain("unpublish");
    can.mockImplementation(() => true);
  });

  it("answers Duplicate with what the copy came to, a refused one as failed", async () => {
    const refused = {
      ok: false as const,
      reason: "failed" as const,
      message: "You can't create pages.",
      reported: true as const,
    };
    const { all } = both({ onDuplicate: () => Promise.resolve(refused) });
    await expect(all?.run("duplicate")).resolves.toEqual(refused);
  });
});

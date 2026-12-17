/**
 * A plugin's holds on a document's built-in actions (`views[slug].actionHolds`):
 * a held Delete is refused in the plugin's words and its write never runs;
 * a held Unpublish asks the plugin's question; with no hold, or where the
 * read answered nothing, both run as they do without a plugin.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, createTestQueryClient, render } from "@admin/__tests__/utils";
import type { EntryHolds } from "@admin/lib/plugins/action-holds";

const { holds } = vi.hoisted(() => ({
  holds: { current: new Map<string, EntryHolds>() },
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ plugins: [] }),
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
    retry: () => {},
  }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/lib/plugins/action-holds", () => ({
  useActionHolds: (_collection: string, ids: readonly string[]) =>
    new Map([...holds.current].filter(([id]) => ids.includes(id))),
}));

import {
  DocumentActionsHost,
  useHostedDocumentActions,
} from "../DocumentActionsContext";
import type { DocumentActionBindings } from "../useDocumentActionBindings";
import { usePluginDocumentSurfaces } from "../usePluginDocumentSurfaces";

const REASON = "Choose another one first.";

function renderHost(onDelete: () => Promise<{ ok: true }>) {
  const seen: {
    run?: DocumentActionBindings["run"];
    question?: { title: string; text: string };
  } = {};
  function Surface(): null {
    seen.run = useHostedDocumentActions().run;
    return null;
  }
  function Harness(): ReactElement {
    const surfaces = usePluginDocumentSurfaces({
      collectionSlug: "things",
      entryId: "t1",
      documentLock: { readOnly: false, actionsDisabled: false },
      mayWrite: () => true,
      onDeleted: undefined,
    });
    seen.question = surfaces.unpublishQuestion;
    return (
      <DocumentActionsHost
        input={{
          mode: "edit",
          hasStatus: true,
          entry: { id: "t1", title: "Thing", status: "published" },
          collectionSlug: "things",
          onDelete,
          onUnpublish: () =>
            Promise.resolve({ ok: true as const, item: { id: "t1" } }),
          actionOverrides: surfaces.actionOverrides,
        }}
      >
        <Surface />
      </DocumentActionsHost>
    );
  }
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Harness />
    </QueryClientProvider>
  );
  return seen;
}

async function runOf(
  seen: { run?: DocumentActionBindings["run"] },
  id: string
): Promise<unknown> {
  let outcome: unknown;
  await act(async () => {
    outcome = await seen.run!(id);
  });
  return outcome;
}

beforeEach(() => {
  holds.current = new Map();
});

describe("a plugin's holds on a document's actions", () => {
  it("refuses a held Delete in the plugin's words, and never runs its write", async () => {
    holds.current = new Map([["t1", { delete: REASON }]]);
    const onDelete = vi.fn(() => Promise.resolve({ ok: true as const }));
    const seen = renderHost(onDelete);
    expect(await runOf(seen, "delete")).toEqual({
      ok: false,
      reason: "refused",
      message: REASON,
    });
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("hands Unpublish the plugin's question", () => {
    holds.current = new Map([
      ["t1", { unpublish: { title: "Unpublish it?", text: "It goes away." } }],
    ]);
    const seen = renderHost(() => Promise.resolve({ ok: true as const }));
    expect(seen.question).toEqual({
      title: "Unpublish it?",
      text: "It goes away.",
    });
  });

  it("holds nothing where the plugin holds nothing on this document", async () => {
    holds.current = new Map([["other", { delete: REASON }]]);
    const onDelete = vi.fn(() => Promise.resolve({ ok: true as const }));
    const seen = renderHost(onDelete);
    expect(seen.question).toBeUndefined();
    const outcome = await runOf(seen, "delete");
    expect(outcome).not.toMatchObject({ message: REASON });
  });
});

/**
 * The way back under a new entry's page whose collection is not found leads
 * where the reader may go. The schema builder's Collections list refuses a
 * reader who may not change the schema, so for them, and while the workspace
 * answer has not arrived, it leads to the Dashboard; a reader who may
 * change the schema goes back to the Collections list.
 *
 * The plausible broken page keeps the builder's list for everyone, which ends
 * a non-changer's click on "You don't have access to this page".
 *
 * @module pages/dashboard/entries/[slug]/way-back.test
 */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../../../__tests__/utils";

/** What the server's workspace answer says of the reader. */
const reader = vi.hoisted(() => ({
  workspace: {} as { showBuilder?: boolean; mayChangeSchema?: boolean },
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => reader.workspace,
}));
// No collection read, and no error: the page says the collection is not found.
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollectionSchema: () => ({
    data: undefined,
    isLoading: false,
    error: null,
  }),
}));

import CreateEntryPage from "./create";

const SCHEMA_CHANGER = { showBuilder: true, mayChangeSchema: true };
const NON_CHANGER = { showBuilder: true, mayChangeSchema: false };

beforeEach(() => {
  reader.workspace = {};
});

describe("the way back under a new entry whose collection is not found", () => {
  it.each([
    [
      "a reader who may not change the schema",
      NON_CHANGER,
      "/admin",
      "← Back to Dashboard",
    ],
    [
      "a reader whose answer has not arrived",
      {},
      "/admin",
      "← Back to Dashboard",
    ],
    [
      "a reader who may change the schema",
      SCHEMA_CHANGER,
      "/admin/builder/collections",
      "← Back to Collections",
    ],
  ] as const)("leads %s where they may go", (_who, workspace, href, words) => {
    reader.workspace = workspace;

    renderWithProviders(<CreateEntryPage params={{ slug: "site_pages" }} />);

    expect(screen.getByRole("link", { name: words }).getAttribute("href")).toBe(
      href
    );
  });
});

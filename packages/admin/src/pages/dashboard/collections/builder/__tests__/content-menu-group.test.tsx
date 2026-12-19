/**
 * A Builder collection's Content menu group on its page, from load to the
 * definition file: a hidden collection grouped only by the older
 * `sidebarGroup` opens its settings with the group the server resolves for it,
 * and a save of another setting sends that group and mirrors it into the
 * definition file. The plausible broken page: a group guessed from the slug
 * because no heading lists a hidden collection, or a mirror that drops the
 * group the save had just written.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import { RestartProvider } from "@admin/context/RestartContext";
import { schemaFileApi } from "@admin/services/schemaFileApi";
import type { Collection } from "@admin/types/collection";

import { candidatesAnswer } from "@admin/components/features/schema-builder/builder-settings-modal/__tests__/workflow-fixtures";

import CollectionBuilderEditPage from "../[slug]";

/** Hidden, and grouped only by the older `sidebarGroup` slug. */
const PRODUCTS = {
  id: "col_products",
  name: "products",
  slug: "products",
  label: "Products",
  labels: { singular: "Product", plural: "Products" },
  tableName: "dc_products",
  source: "ui",
  status: false,
  admin: { hidden: true, sidebarGroup: "shop", icon: "Box" },
  fields: [
    {
      name: "price",
      label: "Price",
      type: "number",
      required: false,
      unique: false,
      index: false,
    },
  ],
} as unknown as Collection;

const updateCollection = vi.fn();

vi.mock("@admin/hooks/queries", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries")>()),
  useCollection: () => ({ data: PRODUCTS, isLoading: false, error: null }),
  useUpdateCollection: () => ({ mutate: updateCollection, isPending: false }),
  useFieldGroups: () => ({ data: { items: [], meta: {} }, isLoading: false }),
}));
// The Content menu's answer: no heading lists the hidden collection, and its
// row carries the group the site's custom groups name its slug.
vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuCollections: () => ({
    data: [
      {
        slug: "products",
        admin: {
          hidden: true,
          sidebarGroup: "shop",
          group: "Online Shop",
          icon: "Box",
        },
      },
    ],
    isError: false,
  }),
  useContentMenuGroups: () => ({
    data: [{ kind: "group", key: "blog", name: "Blog", items: [] }],
  }),
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowCandidates: async () => candidatesAnswer(),
}));
vi.mock("@admin/services/schemaFileApi", () => ({
  schemaFileApi: { writeCollection: vi.fn(async () => undefined) },
}));

/** The preview of a save that changes no field: nothing to migrate. */
const NO_FIELD_CHANGE = {
  hasChanges: false,
  hasDestructiveChanges: false,
  classification: "safe",
  changes: { added: [], removed: [], changed: [], unchanged: [] },
  warnings: [],
  interactiveFields: [],
  ddlPreview: [],
  schemaVersion: 4,
  renamed: [],
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  updateCollection.mockReset();
  vi.mocked(schemaFileApi.writeCollection).mockClear();
  updateCollection.mockImplementation(
    (_: unknown, options?: { onSuccess?: () => void }) => {
      setTimeout(() => options?.onSuccess?.(), 0);
    }
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/collections/schema/products/preview")) {
        return Promise.resolve(json(NO_FIELD_CHANGE));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: "NOT_FOUND", message: "no stub", requestId: "s" },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        )
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a Builder collection's Content menu group on its page", () => {
  it("opens a hidden collection's older sidebarGroup as the server names it, and saves and mirrors it as group", async () => {
    render(
      <RestartProvider>
        <CollectionBuilderEditPage params={{ slug: "products" }} />
      </RestartProvider>
    );
    const user = userEvent.setup();
    await screen.findByTestId("field-row-price");

    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("option", { name: "Online Shop" })
    ).toHaveProperty("selected", true);

    await user.type(
      within(dialog).getByRole("textbox", { name: /Description/ }),
      "What the shop sells"
    );
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
    await user.click(screen.getByRole("button", { name: /^save/i }));
    const review = await screen.findByRole("alertdialog");
    await user.click(within(review).getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(updateCollection).toHaveBeenCalledTimes(1));
    expect(updateCollection.mock.calls[0]?.[0].updates).toMatchObject({
      group: "Online Shop",
    });
    await waitFor(() =>
      expect(schemaFileApi.writeCollection).toHaveBeenCalledTimes(1)
    );
    const mirrored = vi.mocked(schemaFileApi.writeCollection).mock
      .calls[0]?.[0] as { admin?: Record<string, unknown> };
    // The whole admin block, so wherever the definition is replayed the
    // collection stays hidden, keeps its icon, and loses the older alias.
    expect(mirrored.admin).toEqual({
      hidden: true,
      icon: "Box",
      group: "Online Shop",
    });
  });
});

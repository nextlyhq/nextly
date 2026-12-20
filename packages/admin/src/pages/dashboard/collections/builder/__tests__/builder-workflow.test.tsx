/**
 * A Builder collection's review workflow on its page: the one its registry row names opens in
 * its settings, a change is reviewed with what happens to the entries and saved with the
 * settings, and a collection whose workflow fell back at this start shows the warning, whose
 * "Choose a workflow" opens its settings on Advanced. The plausible broken page: a loaded
 * workflow that reads as none (so the next save removes it), a save that drops the choice, or a
 * warning with nowhere to choose.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import { RestartProvider } from "@admin/context/RestartContext";
import type { Collection } from "@admin/types/collection";

import { candidatesAnswer } from "@admin/components/features/schema-builder/builder-settings-modal/__tests__/workflow-fixtures";

import CollectionBuilderEditPage from "../[slug]";

/** As the registry row reads: the slug it names, history with the drafts the workflow keeps. */
const MENU_ITEMS = {
  id: "col_menu",
  name: "menu-items",
  slug: "menu-items",
  label: "Menu items",
  labels: { singular: "Menu item", plural: "Menu items" },
  tableName: "dc_menu_items",
  source: "ui",
  status: true,
  versions: { enabled: true, drafts: { enabled: true }, maxPerDoc: 50 },
  workflow: "review",
  workflowFallback: null,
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

let loaded: Collection = MENU_ITEMS;
const updateCollection = vi.fn();

vi.mock("@admin/hooks/queries", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries")>()),
  useCollection: () => ({ data: loaded, isLoading: false, error: null }),
  useUpdateCollection: () => ({ mutate: updateCollection, isPending: false }),
  useFieldGroups: () => ({ data: { items: [], meta: {} }, isLoading: false }),
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowCandidates: async () => candidatesAnswer(),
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

/** The preview of a save that adds a field. */
const FIELD_CHANGE = { ...NO_FIELD_CHANGE, hasChanges: true };

/** The writes a save made, in the order they landed: its settings write and its apply. */
const writes: string[] = [];
let preview: typeof NO_FIELD_CHANGE = NO_FIELD_CHANGE;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  loaded = MENU_ITEMS;
  preview = NO_FIELD_CHANGE;
  writes.length = 0;
  updateCollection.mockReset();
  // The settings write lands a moment later, as a request answers it.
  updateCollection.mockImplementation(
    (_: unknown, options?: { onSuccess?: () => void }) => {
      setTimeout(() => {
        writes.push("settings");
        options?.onSuccess?.();
      }, 0);
    }
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/collections/schema/menu-items/preview")) {
        return Promise.resolve(json(preview));
      }
      if (url.endsWith("/collections/schema/menu-items/apply")) {
        writes.push("apply");
        return Promise.resolve(
          json({ message: "Applied", newSchemaVersion: 5 })
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              code: "NOT_FOUND",
              message: "no stub",
              requestId: "s",
            },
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

function renderPage() {
  render(
    <RestartProvider>
      <CollectionBuilderEditPage params={{ slug: "menu-items" }} />
    </RestartProvider>
  );
  return userEvent.setup();
}

async function openAdvanced(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: /advanced/i }));
  return dialog;
}

describe("a Builder collection's review workflow on its page", () => {
  it("opens with the workflow its row names, and saves a change of it after the review says what happens", async () => {
    const user = renderPage();
    await screen.findByTestId("field-row-price");
    const dialog = await openAdvanced(user);
    const select = within(dialog).getByRole("combobox", {
      name: "Review workflow",
    });
    await waitFor(() => expect(select).toHaveValue("review"));

    await user.selectOptions(select, "menu-signoff");
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
    await user.click(screen.getByRole("button", { name: /^save/i }));

    const review = await screen.findByRole("alertdialog");
    expect(
      within(review).getByText("Review workflow: Review → Menu sign-off")
    ).toBeInTheDocument();
    expect(
      within(review).getByRole("note", { name: "What happens to the entries" })
    ).toHaveTextContent("Where they stood in Review, and its approvals");
    await user.click(within(review).getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(updateCollection).toHaveBeenCalledTimes(1));
    expect(updateCollection.mock.calls[0]?.[0]).toMatchObject({
      collectionName: "menu-items",
      updates: { workflow: "menu-signoff", status: true, versions: true },
    });
  });

  it("warns of a workflow that fell back, naming it, and Choose a workflow opens Advanced", async () => {
    loaded = {
      ...MENU_ITEMS,
      workflow: null,
      workflowFallback: {
        kind: "collection",
        slug: "menu-items",
        workflow: "seasonal-review",
        reason: "missing",
        why: "`seasonal-review` is not defined.",
      },
    } as unknown as Collection;
    const user = renderPage();
    const warning = await screen.findByText(
      "Menu items has no review workflow right now"
    );
    expect(warning.closest("[role=status]")).toHaveTextContent(
      "It names seasonal-review, which this site no longer defines in code."
    );

    await user.click(screen.getByRole("button", { name: "Choose a workflow" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("tab", { name: /advanced/i })
    ).toHaveAttribute("aria-selected", "true");
    // Still naming the missing one until a person picks another.
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Review workflow" })
      ).toHaveValue("seasonal-review")
    );
    expect(
      within(dialog).getByRole("option", {
        name: "seasonal-review (no longer defined)",
      })
    ).toBeInTheDocument();
  });

  it("sends no workflow with a save of another setting on a collection whose workflow fell back", async () => {
    loaded = {
      ...MENU_ITEMS,
      workflow: null,
      workflowFallback: {
        kind: "collection",
        slug: "menu-items",
        workflow: "seasonal-review",
        reason: "missing",
        why: "`seasonal-review` is not defined.",
      },
    } as unknown as Collection;
    const user = renderPage();
    await screen.findByTestId("field-row-price");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: /Description/ }),
      "Seasonal dishes"
    );
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
    await user.click(screen.getByRole("button", { name: /^save/i }));
    const review = await screen.findByRole("alertdialog");
    await user.click(within(review).getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(updateCollection).toHaveBeenCalledTimes(1));
    const updates = updateCollection.mock.calls[0]?.[0].updates;
    expect(updates).toMatchObject({ description: "Seasonal dishes" });
    expect(updates).not.toHaveProperty("workflow");
  });

  /**
   * Adds a field and chooses `choice` in the settings, then confirms the save's review: the
   * save that both applies a field and writes the settings.
   */
  async function saveFieldAndWorkflow(choice: string) {
    const user = renderPage();
    (await screen.findByTestId("field-row-price")).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(
      await screen.findByRole("menuitem", { name: "Duplicate" })
    );
    const dialog = await openAdvanced(user);
    const select = within(dialog).getByRole("combobox", {
      name: "Review workflow",
    });
    await waitFor(() =>
      expect(within(select).getByRole("option", { name: /Menu sign-off/ }))
    );
    await user.selectOptions(select, choice);
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
    await user.click(screen.getByRole("button", { name: /^save/i }));
    const review = await screen.findByRole("alertdialog");
    await user.click(
      within(review).getByRole("button", { name: /apply and restart/i })
    );
  }

  it("writes a changed workflow before the field apply where the stored one fell back, as the apply is judged with the stored one", async () => {
    loaded = {
      ...MENU_ITEMS,
      workflow: null,
      workflowFallback: {
        kind: "collection",
        slug: "menu-items",
        workflow: "seasonal-review",
        reason: "missing",
        why: "`seasonal-review` is not defined.",
      },
    } as unknown as Collection;
    preview = FIELD_CHANGE;
    await saveFieldAndWorkflow("menu-signoff");

    await waitFor(() => expect(writes).toEqual(["settings", "apply"]));
    expect(updateCollection).toHaveBeenCalledTimes(1);
    expect(updateCollection.mock.calls[0]?.[0]).toMatchObject({
      collectionName: "menu-items",
      updates: { workflow: "menu-signoff" },
    });
    expect(updateCollection.mock.calls[0]?.[0].updates).not.toHaveProperty(
      "fields"
    );
  });

  it("applies the fields first and then writes the settings where the stored workflow is in force", async () => {
    preview = FIELD_CHANGE;
    await saveFieldAndWorkflow("menu-signoff");

    await waitFor(() => expect(writes).toEqual(["apply", "settings"]));
    expect(updateCollection).toHaveBeenCalledTimes(1);
    expect(updateCollection.mock.calls[0]?.[0]).toMatchObject({
      updates: { workflow: "menu-signoff" },
    });
  });

  it("writes a workflow's removal before the field apply, so the fields are judged without it", async () => {
    preview = FIELD_CHANGE;
    await saveFieldAndWorkflow("No workflow");

    await waitFor(() => expect(writes).toEqual(["settings", "apply"]));
    expect(updateCollection).toHaveBeenCalledTimes(1);
    expect(updateCollection.mock.calls[0]?.[0]).toMatchObject({
      updates: { workflow: null },
    });
  });

  it("writes the switches turned back on before the field apply where the workflow fell back for drafts off, keeping the workflow it names", async () => {
    loaded = {
      ...MENU_ITEMS,
      versions: null,
      workflow: null,
      workflowFallback: {
        kind: "collection",
        slug: "menu-items",
        workflow: "review",
        reason: "cannot-attach",
        why: "it does not keep drafts: turn on Status and Version history for this collection in the Schema Builder.",
      },
    } as unknown as Collection;
    preview = FIELD_CHANGE;
    const user = renderPage();
    (await screen.findByTestId("field-row-price")).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(
      await screen.findByRole("menuitem", { name: "Duplicate" })
    );
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: /advanced/i }));
    await user.click(
      within(dialog).getByRole("switch", { name: /version history/i })
    );
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
    await user.click(screen.getByRole("button", { name: /^save/i }));
    const review = await screen.findByRole("alertdialog");
    await user.click(
      within(review).getByRole("button", { name: /apply and restart/i })
    );

    // The apply is judged with the stored history, so the switch lands first.
    await waitFor(() => expect(writes).toEqual(["settings", "apply"]));
    const updates = updateCollection.mock.calls[0]?.[0].updates;
    expect(updates).toMatchObject({ versions: true });
    expect(updates).not.toHaveProperty("workflow");
    expect(updates).not.toHaveProperty("fields");
  });
});

// What the page draws for a collection without an icon, and the limit the server counts with where
// none is set, are not the collection's: sent with every save, they were stored as if chosen.
describe("a Builder collection's save of fields", () => {
  it("sends neither an icon nor a number of versions nobody chose", async () => {
    preview = FIELD_CHANGE;
    const user = renderPage();
    (await screen.findByTestId("field-row-price")).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(
      await screen.findByRole("menuitem", { name: "Duplicate" })
    );
    await user.click(screen.getByRole("button", { name: /^save/i }));
    const review = await screen.findByRole("alertdialog");
    await user.click(
      within(review).getByRole("button", { name: /apply and restart/i })
    );

    await waitFor(() => expect(writes).toEqual(["apply", "settings"]));
    const { updates } = updateCollection.mock.calls[0]?.[0] as {
      updates: object;
    };
    expect(updates).toMatchObject({ versions: true });
    expect(updates).not.toHaveProperty("icon");
    expect(updates).not.toHaveProperty("versionsMaxPerDoc");
  });
});

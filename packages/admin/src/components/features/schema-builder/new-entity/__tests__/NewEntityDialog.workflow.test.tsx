/**
 * Creating a collection offers its review workflow inside "More options", right after Status:
 * "No workflow" chosen, then each workflow the site may name, by label. Choosing one turns on the
 * Status and Version history it needs and holds them on while it is chosen, the folded options
 * name it among what is on, and Create sends it. The plausible broken dialogs: the choice
 * elsewhere or offering only "Review"; a workflow chosen with history left off, which the server
 * refuses; the switches still free to turn off under a chosen workflow; a fold that never names
 * it; a create that drops it.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render } from "@admin/__tests__/utils";
import { COLLECTION_BUILDER_CONFIG } from "@admin/pages/dashboard/collections/builder/builder-config";

import { candidatesAnswer } from "../../builder-settings-modal/__tests__/workflow-fixtures";
import { NewEntityDialog } from "../NewEntityDialog";

vi.mock("@admin/components/field-ui", () => ({
  usePluginFieldTypeEntries: () => [],
}));
vi.mock("@admin/services/addressCheckApi", () => ({
  addressCheckApi: {
    check: async (kind: string, address: string) => ({
      kind,
      address,
      refusal: null,
    }),
  },
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
const listWorkflowCandidates = vi.fn(async () => candidatesAnswer());
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowCandidates: () => listWorkflowCandidates(),
}));

beforeEach(() => listWorkflowCandidates.mockClear());
afterEach(() => vi.clearAllMocks());

function renderDialog() {
  const onCreate = vi.fn();
  render(
    <NewEntityDialog
      open
      config={COLLECTION_BUILDER_CONFIG}
      onCancel={vi.fn()}
      onCreate={onCreate}
    />
  );
  return { onCreate, user: userEvent.setup() };
}

const workflowSelect = () =>
  screen.getByRole("combobox", { name: "Review workflow" });
const statusSwitch = () => screen.getByRole("switch", { name: "Status" });
const historySwitch = () =>
  screen.getByRole("switch", { name: "Version history" });

async function openOptions(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /More options/ }));
  // The choices arrive with the candidates read.
  await waitFor(() =>
    expect(
      within(workflowSelect()).getByRole("option", { name: /Review/ })
    ).toBeInTheDocument()
  );
}

describe("the new collection dialog's review workflow", () => {
  it("sits right after Status inside More options, No workflow chosen, then each workflow by its label", async () => {
    const { user } = renderDialog();
    expect(
      screen.queryByRole("combobox", { name: "Review workflow" })
    ).toBeNull();
    await openOptions(user);

    // In document order: the Status switch, then the choice, then Internationalization.
    const status = statusSwitch();
    const select = workflowSelect();
    const i18n = screen.getByRole("switch", { name: "Internationalization" });
    expect(
      status.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      select.compareDocumentPosition(i18n) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(
      within(select)
        .getAllByRole("option")
        .map(option => option.textContent)
    ).toEqual([
      "No workflow",
      "Menu sign-off (defined in code)",
      "Review (built in)",
    ]);
    expect(select).toHaveValue("");
    expect(
      screen.getByText("Anyone who may publish can publish.")
    ).toBeInTheDocument();
  });

  it("turns on Status and Version history with a workflow, says so, and holds them on while it is chosen", async () => {
    const { user } = renderDialog();
    await openOptions(user);
    // Status starts on at create; history starts off, so Review turns it on.
    expect(statusSwitch()).toBeChecked();
    expect(historySwitch()).not.toBeChecked();

    await user.selectOptions(workflowSelect(), "review");

    expect(statusSwitch()).toBeChecked();
    expect(historySwitch()).toBeChecked();
    expect(statusSwitch()).toBeDisabled();
    expect(historySwitch()).toBeDisabled();
    expect(
      screen.getByText("Version history turned on: review needs it.")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Review needs drafts and publishing. Choose No workflow to turn this off."
      )
    ).toBeInTheDocument();
    // Its stages, read-only, by the labels Settings shows.
    const stages = screen.getByRole("list", {
      name: "Review stages, in order",
    });
    expect(
      within(stages)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Drafting", "In review", "Ready to publish"]);

    // No workflow frees the switches again, as they now stand.
    await user.selectOptions(workflowSelect(), "");
    expect(statusSwitch()).not.toBeDisabled();
    expect(historySwitch()).not.toBeDisabled();
    expect(historySwitch()).toBeChecked();
  });

  it("names the workflow among what is on when More options is folded", async () => {
    const { user } = renderDialog();
    await openOptions(user);
    await user.selectOptions(workflowSelect(), "menu-signoff");
    await user.click(screen.getByRole("button", { name: /More options/ }));

    expect(
      screen.getByRole("button", { name: /More options/ })
    ).toHaveAccessibleName(
      "More options, on: drafts and publishing, review workflow: Menu sign-off, version history, cache revalidation, webhook recording"
    );
  });

  it("creates the collection naming the workflow, with the drafts it needs", async () => {
    const { user, onCreate } = renderDialog();
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Special");
    await openOptions(user);
    await user.selectOptions(workflowSelect(), "review");
    const create = screen.getByRole("button", { name: "Create" });
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({
      workflow: "review",
      status: true,
      versions: true,
    });
  });
});

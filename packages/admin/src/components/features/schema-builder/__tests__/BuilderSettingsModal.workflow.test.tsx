/**
 * A collection's or Single's settings show its review workflow in Advanced, right after Status:
 * a choice of "No workflow" and each workflow by its label, with the chosen one's stages below it
 * read-only, by the labels Settings shows. While drafts are off it is unavailable and says why;
 * the settings never turn drafts on by themselves; and a workflow kept while a switch it needs is
 * turned off holds Save. The plausible broken settings: stages drawn by the code's labels or
 * editable here; a choice offered with drafts off and saved without them; switches flipped on
 * behind the person's back; Save left free with a workflow that cannot be used.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import { COLLECTION_BUILDER_CONFIG } from "@admin/pages/dashboard/collections/builder/builder-config";
import { SINGLE_BUILDER_CONFIG } from "@admin/pages/dashboard/singles/builder/builder-config";

import { candidatesAnswer } from "../builder-settings-modal/__tests__/workflow-fixtures";
import type { BuilderConfig } from "../builder-config";
import {
  BuilderSettingsModal,
  type BuilderSettingsValues,
} from "../BuilderSettingsModal";

vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowCandidates: async () => candidatesAnswer(),
}));

const MENU_ITEMS: BuilderSettingsValues = {
  singularName: "Menu item",
  pluralName: "Menu items",
  slug: "menu-items",
  description: "",
  icon: "FileText",
  status: true,
  versions: true,
  workflow: "review",
};

function renderSettings(
  values: Partial<BuilderSettingsValues> = {},
  config: BuilderConfig = COLLECTION_BUILDER_CONFIG
) {
  const onSubmit = vi.fn();
  render(
    <BuilderSettingsModal
      open
      mode="edit"
      config={config}
      initialValues={{ ...MENU_ITEMS, ...values }}
      initialTab="advanced"
      onCancel={vi.fn()}
      onSubmit={onSubmit}
    />
  );
  return { onSubmit, user: userEvent.setup() };
}

const workflowSelect = () =>
  screen.getByRole("combobox", { name: "Review workflow" });

/** Waits for the choices, which arrive with the candidates read. */
async function choicesRead() {
  await waitFor(() =>
    expect(
      within(workflowSelect())
        .getAllByRole("option")
        .map(o => o.textContent)
    ).toEqual([
      "No workflow",
      "Menu sign-off (defined in code)",
      "Review (built in)",
    ])
  );
}

describe("the Review workflow setting", () => {
  it("sits in Advanced right after Status, with the chosen workflow's stages read-only by the labels Settings shows", async () => {
    renderSettings();
    await choicesRead();
    const status = screen.getByRole("switch", { name: "Status" });
    const select = workflowSelect();
    expect(
      status.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(select).toHaveValue("review");

    const stages = screen.getByRole("list", {
      name: "Review stages, in order",
    });
    expect(
      within(stages)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Drafting", "In review", "Ready to publish"]);
    // The code's label is not shown, and nothing here edits a stage.
    expect(screen.queryByText("Approved")).toBeNull();
    expect(within(stages).queryByRole("textbox")).toBeNull();
    expect(within(stages).queryByRole("button")).toBeNull();
    expect(
      screen.getByText(/Read-only here\. Built into Nextly\./)
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Change labels and colours" })
    ).toHaveAttribute("href", "/admin/settings/workflows/review");
  });

  it("shows another workflow's stages once it is chosen, and saves its slug", async () => {
    const { user, onSubmit } = renderSettings();
    await choicesRead();
    await user.selectOptions(workflowSelect(), "menu-signoff");
    expect(
      within(
        screen.getByRole("list", { name: "Menu sign-off stages, in order" })
      )
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Drafting", "Kitchen check", "Approved"]);
    expect(screen.getByText(/Defined in this site's code\./)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      workflow: "menu-signoff",
    });
  });

  it("is offered to a Single in its settings too", async () => {
    renderSettings({ pluralName: undefined }, SINGLE_BUILDER_CONFIG);
    await choicesRead();
    expect(workflowSelect()).toHaveValue("review");
  });
});

describe("the Review workflow setting with drafts off", () => {
  it("is unavailable and says review needs drafts and that Status and Version history turn them on", async () => {
    renderSettings({ status: false, versions: false, workflow: null });
    await choicesRead();
    expect(workflowSelect()).toBeDisabled();
    expect(workflowSelect()).toHaveAccessibleDescription(
      expect.stringContaining(
        "Review needs drafts. Turn on Status and Version history above to choose a workflow."
      )
    );
  });

  it("names only the switch still off, and becomes available once both are on, turning nothing on by itself", async () => {
    const { user } = renderSettings({
      status: true,
      versions: false,
      workflow: null,
    });
    await choicesRead();
    expect(
      screen.getByText(
        "Review needs drafts. Turn on Version history above to choose a workflow."
      )
    ).toBeInTheDocument();
    // Nothing was switched on for the person.
    expect(
      screen.getByRole("switch", { name: "Version history" })
    ).not.toBeChecked();

    await user.click(screen.getByRole("switch", { name: "Version history" }));
    expect(workflowSelect()).toBeEnabled();
  });

  it("holds Save while a chosen workflow lacks the drafts it needs, saying why", async () => {
    const { user, onSubmit } = renderSettings();
    await choicesRead();
    await user.click(screen.getByRole("switch", { name: "Status" }));

    // The choice stays, says why it can't be saved, and Save waits.
    expect(workflowSelect()).toHaveValue("review");
    expect(
      screen.getByText(
        "Review needs drafts, and Status is off. Turn it back on, or choose No workflow, to save."
      )
    ).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription(
      "Turn Status and Version history on, or choose No workflow."
    );

    await user.selectOptions(workflowSelect(), "");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      workflow: null,
      status: false,
    });
  });
});

/**
 * Before a saved collection's review workflow changes, the save's review says what happens to
 * its entries: adding one moves the drafts of entries not yet published to its first stage, and a
 * published entry's draft to the stage it sets for after a publish; changing it does the same
 * under the new one and leaves the old approvals behind; removing it removes review state and
 * approvals, recorded in the history of each entry that held review state. Published entries
 * stay live in every case. Each workflow is named by its label and
 * the first stage by the label Settings shows. A create, with no entries yet, says none of it.
 * The plausible broken review: one message for every change, the slugs in place of labels, the
 * code's stage label, or no word about entries at all.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";
import type { SettingChange } from "@admin/lib/builder/settings-changes";

import { candidatesAnswer } from "../builder-settings-modal/__tests__/workflow-fixtures";
import { SettingChangesList } from "../SettingChangesList";
import { SettingsChangeConfirmDialog } from "../SettingsChangeConfirmDialog";

vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowCandidates: async () => candidatesAnswer(),
}));

const change = (from: string, to: string): SettingChange => ({
  key: "workflow",
  label: "review workflow",
  from,
  to,
});

function renderReview(changes: SettingChange[]) {
  render(
    <SettingsChangeConfirmDialog
      open
      onOpenChange={vi.fn()}
      kind="collection"
      entityName="menu-items"
      settingChanges={changes}
      onConfirm={vi.fn()}
      isApplying={false}
    />
  );
}

const consequences = () =>
  screen.getByRole("note", { name: "What happens to the entries" });

describe("the save's review of a workflow change", () => {
  it("adding one: published entries stay live, drafts move to its first stage", async () => {
    renderReview([change("", "review")]);
    await waitFor(() =>
      expect(
        screen.getByText("Review workflow: none → Review")
      ).toBeInTheDocument()
    );
    expect(consequences()).toHaveTextContent("Published entries stay live.");
    expect(consequences()).toHaveTextContent(
      "Drafts of entries not yet published move to Drafting, the first stage of Review; drafts of published entries move to the stage Review sets for after a publish. Each needs approval before it’s published."
    );
    expect(consequences()).toHaveTextContent(
      "It applies on this site now, and on staging and production with your next deploy."
    );
    expect(
      screen.getByText(
        "Only these settings change. No field does; review state changes as below."
      )
    ).toBeInTheDocument();
  });

  it("changing it: drafts move to the new one's first stage, the old approvals aren't kept", async () => {
    renderReview([change("review", "menu-signoff")]);
    await waitFor(() =>
      expect(
        screen.getByText("Review workflow: Review → Menu sign-off")
      ).toBeInTheDocument()
    );
    expect(consequences()).toHaveTextContent("Published entries stay live.");
    expect(consequences()).toHaveTextContent(
      "Drafts of entries not yet published move to Drafting, the first stage of Menu sign-off; drafts of published entries move to the stage Menu sign-off sets for after a publish. Where they stood in Review, and its approvals, aren’t kept."
    );
  });

  it("removing it: review state and approvals are removed, and each entry's history records it", async () => {
    renderReview([change("review", "")]);
    await waitFor(() =>
      expect(
        screen.getByText("Review workflow: Review → none")
      ).toBeInTheDocument()
    );
    expect(consequences()).toHaveTextContent("Published entries stay live.");
    expect(consequences()).toHaveTextContent(
      "Review state and approvals are removed from the drafts, so anyone who may publish can publish them."
    );
    expect(consequences()).toHaveTextContent(
      "The history of each entry that held review state records the change."
    );
    expect(consequences()).not.toHaveTextContent("move to");
  });

  it("says nothing of entries for a change of another setting, or in a create's review", async () => {
    renderReview([
      { key: "status", label: "drafts and publishing", from: "on", to: "off" },
    ]);
    expect(screen.queryByRole("note")).toBeNull();
    expect(
      screen.getByText(
        "Only these settings change. No field or stored value does."
      )
    ).toBeInTheDocument();

    render(
      <SettingChangesList changes={[change("", "review")]} saved={false} />
    );
    await waitFor(() =>
      expect(
        screen.getByText("Review workflow: none → Review")
      ).toBeInTheDocument()
    );
    expect(screen.queryByRole("note")).toBeNull();
  });
});

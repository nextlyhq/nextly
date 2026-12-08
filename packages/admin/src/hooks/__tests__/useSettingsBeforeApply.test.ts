/**
 * The order of a Schema Builder save that applies fields and writes the settings.
 *
 * A save that removes the workflow writes the settings first, so the apply is judged without the
 * workflow it drops: judged with the stored one, a field that workflow cannot hold (a password
 * field) would be refused although the saved entity holds no workflow. Adding or changing a
 * workflow on an entity whose workflow did not fall back keeps the usual order, so the new
 * workflow is judged with the fields as applied.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { SettingChange } from "@admin/lib/builder/settings-changes";

vi.mock("@admin/components/ui", () => ({ toast: { error: vi.fn() } }));

const { useSettingsBeforeApply } = await import("../useSettingsBeforeApply");

const workflowChange: SettingChange = {
  key: "workflow",
  label: "workflow",
  from: "Review",
  to: "No workflow",
};

/** Runs one save through the hook, recording when the settings write happens. */
async function orderOf(options: {
  fellBack: boolean;
  workflowAfter: string | null;
}): Promise<string[]> {
  const order: string[] = [];
  const { result } = renderHook(() =>
    useSettingsBeforeApply({
      fellBack: options.fellBack,
      settingChanges: [workflowChange],
      workflowAfter: options.workflowAfter,
      write: handlers => {
        order.push("settings");
        handlers.onSuccess();
      },
    })
  );
  await result.current.beforeApply();
  order.push("apply");
  await result.current.afterApply();
  return order;
}

describe("useSettingsBeforeApply", () => {
  it("writes a workflow's removal before the apply, though the workflow did not fall back", async () => {
    expect(await orderOf({ fellBack: false, workflowAfter: null })).toEqual([
      "settings",
      "apply",
    ]);
  });

  it("applies the fields before writing a workflow added or changed where none fell back", async () => {
    expect(await orderOf({ fellBack: false, workflowAfter: "review" })).toEqual(
      ["apply", "settings"]
    );
  });

  it("writes the settings first where the stored workflow fell back", async () => {
    expect(await orderOf({ fellBack: true, workflowAfter: "review" })).toEqual([
      "settings",
      "apply",
    ]);
  });
});

// Why: a keyboard user adding and editing fields keeps their place. A field
// just added opens with focus in its Label; closing the drawer, by ✕, Escape
// or the sheet's own controls, puts focus back on the field's row, never on
// the page body. Docked and over the list, as the drawer opens at each size.
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import {
  BuilderFieldSettings,
  type DrawerPlacement,
} from "../BuilderFieldSettings";
import type { BuilderField } from "../types";

const SUMMARY: BuilderField = {
  id: "f-summary",
  name: "summary",
  label: "Summary",
  type: "text",
  validation: {},
};

/** The field's row, as the outline draws it, and the drawer while it is open. */
function Page({
  opensAs,
  focusOnOpen,
  rowDrawn = true,
}: {
  opensAs: DrawerPlacement;
  focusOnOpen?: "label";
  /** False: the field's row is out of sight, another row the tree's current. */
  rowDrawn?: boolean;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      {rowDrawn ? (
        <div role="treeitem" data-field-id="f-summary" tabIndex={-1}>
          Summary
        </div>
      ) : (
        <div role="tree">
          <div role="treeitem" data-field-id="f-other" tabIndex={0}>
            Other
          </div>
        </div>
      )}
      {open && (
        <BuilderFieldSettings
          kind="collection"
          fields={[SUMMARY]}
          fieldId="f-summary"
          savedFieldIds={new Set()}
          readOnly={false}
          opensAs={opensAs}
          focusOnOpen={focusOnOpen}
          onFieldChange={() => {}}
          onFieldDelete={() => {}}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const row = () => screen.getByRole("treeitem");
const label = () => screen.getByRole("textbox", { name: "Label" });

describe("focus as the drawer opens on a field just added", () => {
  it.each(["docked", "over"] as const)("is in its Label, %s", opensAs => {
    render(<Page opensAs={opensAs} focusOnOpen="label" />);
    expect(label()).toHaveFocus();
  });

  it("stays where it was for a field opened from its row", () => {
    render(<Page opensAs="docked" />);
    expect(label()).not.toHaveFocus();
  });
});

describe("focus as the drawer closes", () => {
  it("returns to the field's row when ✕ closes the docked drawer", async () => {
    const user = userEvent.setup();
    render(<Page opensAs="docked" />);
    await user.click(
      screen.getByRole("button", { name: "Close field settings" })
    );
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(row()).toHaveFocus();
  });

  it("returns to the field's row when Escape closes the docked drawer", async () => {
    const user = userEvent.setup();
    render(<Page opensAs="docked" focusOnOpen="label" />);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(row()).toHaveFocus();
  });

  it("returns to the field's row when Escape closes it over the list", async () => {
    const user = userEvent.setup();
    render(<Page opensAs="over" />);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row()).toHaveFocus();
  });

  it("goes to the outline's current row where the field's row is not drawn", async () => {
    const user = userEvent.setup();
    render(<Page opensAs="docked" focusOnOpen="label" rowDrawn={false} />);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("treeitem")).toHaveFocus();
  });

  it("returns to the field's row when the phone's Back closes it", async () => {
    const user = userEvent.setup();
    render(<Page opensAs="sheet" />);
    await user.click(screen.getByRole("button", { name: "Back to fields" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row()).toHaveFocus();
  });
});

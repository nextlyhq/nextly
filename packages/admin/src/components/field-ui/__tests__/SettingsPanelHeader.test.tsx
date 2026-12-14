// Why: the drawer is headed as the board heads it, by the field's type box,
// its label, and under it the plain type name and the field's path; and each
// surface's help lines speak of who fills the field in there, from the
// surface's own words, with the neutral ones where it names none.
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { BUILDER_FIELD_WORDS } from "@admin/components/features/schema-builder/builder-config";
import type { BuilderField } from "@admin/components/features/schema-builder/types";
import { usersFieldSurface } from "@admin/components/features/settings/UserFieldForm/users-field-surface";
import { toSnakeName } from "@admin/lib/builder";

import { FieldSettingsPanel } from "../settings-panel";
import type { FieldSettingsSurface } from "../settings-panel/types";

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({}),
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    retry: () => {},
    isBrandingUnavailable: false,
  }),
}));

const NEUTRAL: FieldSettingsSurface = {
  surface: "entries",
  deriveName: toSnakeName,
  conditions: "sibling",
};

const NAME: BuilderField = {
  id: "f-name",
  name: "name",
  label: "Name",
  type: "text",
  validation: {},
};

function renderPanel(
  surface: FieldSettingsSurface,
  field: BuilderField = NAME,
  ancestors: readonly BuilderField[] = []
) {
  return render(
    <FieldSettingsPanel
      surface={surface}
      field={field}
      ancestors={ancestors}
      siblings={[]}
      saved={false}
      onChange={() => {}}
      onClose={() => {}}
    />
  );
}

/** The drawer's header: what heads it before the tabs. */
const header = () =>
  screen.getByRole("heading", { level: 2 }).closest("header")!;

describe("the drawer's header", () => {
  it("shows a top-level field's type box, label, plain type name and path", () => {
    renderPanel(NEUTRAL);
    const top = within(header());
    expect(top.getByTestId("field-type-mark")).toHaveTextContent("Aa");
    expect(top.getByRole("heading", { name: "Name" })).toBeInTheDocument();
    expect(top.getByText("name", { selector: "code" })).toBeInTheDocument();
    expect(header()).toHaveTextContent(/Text · name/);
    // The close control is there, and the old "Type:" line is not.
    expect(
      top.getByRole("button", { name: "Close field settings" })
    ).toBeInTheDocument();
    expect(header()).not.toHaveTextContent(/Type:/);
  });

  it("shows a nested field's path through its containers, outermost first", () => {
    const authors: BuilderField = {
      id: "f-authors",
      name: "authors",
      label: "Authors",
      type: "repeater",
      validation: {},
      fields: [],
    };
    const details: BuilderField = {
      id: "f-details",
      name: "details",
      label: "Details",
      type: "group",
      validation: {},
      fields: [],
    };
    renderPanel(NEUTRAL, NAME, [authors, details]);
    expect(
      within(header()).getByText("authors › details › name", {
        selector: "code",
      })
    ).toBeInTheDocument();
    // The path is the header's alone now: no "API path:" line in General.
    expect(screen.queryByText(/API path:/)).not.toBeInTheDocument();
  });
});

describe("each surface's words", () => {
  it("speaks of editors and entries on the Schema Builder", () => {
    renderPanel({ ...NEUTRAL, words: BUILDER_FIELD_WORDS });
    expect(screen.getByText(BUILDER_FIELD_WORDS.labelHelp)).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Required" })
    ).toHaveAccessibleDescription("Editors can't save without it");
  });

  it("speaks of the user form on user fields, never of entries or the record editor", () => {
    renderPanel(usersFieldSurface(false));
    expect(
      screen.getByText(
        "What admins see on the user form. Left blank, the name is shown."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Required" })
    ).toHaveAccessibleDescription("A user can't be saved without it");
    expect(
      screen.queryByText(/record editor|\bentry\b|\bentries\b/i)
    ).not.toBeInTheDocument();
  });

  it("uses the neutral words for a surface that names none", () => {
    renderPanel(NEUTRAL);
    expect(
      screen.getByText(
        "What people see above the field. Left blank, the name is shown."
      )
    ).toBeInTheDocument();
  });
});

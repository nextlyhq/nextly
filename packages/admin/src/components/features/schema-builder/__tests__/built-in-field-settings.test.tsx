/**
 * The entity's built-in fields (title, slug), opened from their chips above the outline, which does
 * not draw them. Their settings open as an outline row's do, every one shown and none changeable,
 * except a collection title's Unique: the one setting of a built-in field a save sends. Driven
 * through the whole page frame on the real field builder and entity state, as a builder page uses
 * them, so the switch is reached the way a person reaches it.
 */
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { useBuilderEntityState } from "@admin/hooks/useBuilderEntityState";
import { useBuilderFieldActions } from "@admin/hooks/useBuilderFieldActions";
import { useFieldBuilder } from "@admin/hooks/useFieldBuilder";
import type { SchemaTemplateKind } from "@admin/lib/builder/schema-templates";
import type { FieldDefinition } from "@admin/types/collection";

import { BuilderPageLayout } from "../BuilderPageLayout";
import type { BuilderConfig, BuilderKind } from "../builder-config";
import type { ActiveOverlay } from "../BuilderOverlays";
import type { BuilderSettingsValues } from "../BuilderSettingsModal";

// The layout's exits are watched, not followed, and it reads no field groups.
vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo: vi.fn(),
}));
vi.mock("@admin/services/fieldGroupApi", () => ({
  fieldGroupApi: {
    fetchComponents: vi.fn(() =>
      Promise.resolve({ items: [], meta: { hasNext: false } })
    ),
  },
}));

type Entity = { slug: string; name: string; fields: FieldDefinition[] };

// The entity stores no title of its own: the title row is the built-in one, never saved.
const entity: Entity = {
  slug: "posts",
  name: "Post",
  fields: [
    {
      name: "body",
      label: "Body",
      type: "text",
      required: false,
      unique: false,
      index: false,
    },
  ],
};

const settingsOf = (loaded: Entity): BuilderSettingsValues => ({
  singularName: loaded.name,
  slug: loaded.slug,
  icon: "Database",
});

const configOf = (kind: BuilderKind): BuilderConfig => ({
  kind,
  basicsFields: ["singularName", "slug"],
  advancedFields: [],
  toolbar: { previewSchemaChange: true },
  picker: {},
});

const TEMPLATE_KIND: Record<"collection" | "single", SchemaTemplateKind> = {
  collection: "collection",
  single: "single",
};

/** What the page's save would send now: each field's name and Unique, or null when refused. */
let sentNow: () => Array<[string, boolean | undefined]> | null;

/** The whole builder page frame on the real hooks, with the page's own open-panel state. */
function Harness({
  kind,
  locked = false,
}: {
  kind: "collection" | "single";
  locked?: boolean;
}) {
  const [active, setActive] = useState<ActiveOverlay>({ kind: "none" });
  const fieldBuilder = useFieldBuilder({
    resolver: async values => ({ values, errors: {} }),
    defaultValues: {},
  });
  const { getValidatedFields } = useBuilderFieldActions(
    fieldBuilder,
    TEMPLATE_KIND[kind]
  );
  const state = useBuilderEntityState({
    kind: TEMPLATE_KIND[kind],
    entity,
    builder: fieldBuilder,
    toFields: loaded => loaded.fields,
    toSettings: settingsOf,
    onLoad: () => {},
    identity: loaded => loaded.slug,
  });
  // Measured from the rows as loaded, as the builder pages hand them to the save.
  sentNow = () =>
    getValidatedFields(state.pending.saved, state.pending.savedBuiltIns)?.map(
      (field): [string, boolean | undefined] => [field.name, field.unique]
    ) ?? null;
  if (!state.settings) return null;
  return (
    <BuilderPageLayout
      config={configOf(kind)}
      builder={fieldBuilder}
      entitySlug="posts"
      name="Post"
      locked={locked}
      unsavedCount={state.unsavedCount}
      pending={state.pending}
      savedFieldIds={state.savedFieldIds}
      onSave={() => {}}
      settings={state.settings}
      onSettingsChange={state.setSettings}
      active={active}
      onActiveChange={setActive}
      onDuplicateField={() => {}}
      isSaving={false}
      savingLabel="Saving"
    />
  );
}

const countText = () => screen.getByTestId("pending-changes-count").textContent;

/**
 * Open a built-in field's settings from its chip, named by the field's name, then their Advanced
 * tab; the panel is headed by the field's label.
 */
async function openAdvancedFromChip(
  user: ReturnType<typeof userEvent.setup>,
  label: string
) {
  await user.click(
    screen.getByRole("button", {
      name: new RegExp(`^Open settings for ${label.toLowerCase()}\\b`),
    })
  );
  // Without media queries the panel opens as a sheet, a dialog of its own.
  const panel = screen.getByRole("dialog");
  expect(
    within(panel).getByRole("heading", { name: label })
  ).toBeInTheDocument();
  await user.click(within(panel).getByRole("tab", { name: "Advanced" }));
  return panel;
}

describe("a built-in field's settings, opened from its chip", () => {
  it("opens a collection's title read-only but for its Unique, which counts and saves", async () => {
    const user = userEvent.setup();
    render(<Harness kind="collection" />);
    expect(countText()).toBe("No unsaved changes");

    await user.click(
      screen.getByRole("button", { name: /^Open settings for title\b/ })
    );
    const panel = screen.getByRole("dialog");
    expect(
      within(panel).getByRole("heading", { name: "Title" })
    ).toBeInTheDocument();
    // Said why nothing else changes, and nothing else does.
    expect(within(panel).getByText("Built in.")).toBeInTheDocument();
    expect(within(panel).getByLabelText(/^Label$/)).toBeDisabled();
    expect(
      within(panel).getByLabelText(/^Name in the database and API/)
    ).toBeDisabled();
    // Every other General setting too: a change there would ride along when
    // the title is sent for its Unique.
    expect(within(panel).getByLabelText(/^Help text$/)).toBeDisabled();
    expect(within(panel).getByLabelText(/^Default value$/)).toBeDisabled();
    expect(
      within(panel).getByRole("switch", { name: "Required" })
    ).toBeDisabled();
    expect(
      within(panel).queryByRole("button", { name: /delete field/i })
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Change type…" })
    ).toBeNull();
    expect(within(panel).queryByRole("button", { name: /^Rename/ })).toBeNull();
    // And on the other sections: Display's switches and a new condition.
    await user.click(within(panel).getByRole("tab", { name: "Display" }));
    expect(
      within(panel).getByRole("switch", { name: "Hidden" })
    ).toBeDisabled();
    await user.click(within(panel).getByRole("tab", { name: "Conditions" }));
    expect(
      within(panel).getByRole("button", { name: /Add condition/ })
    ).toBeDisabled();

    await user.click(within(panel).getByRole("tab", { name: "Advanced" }));
    const unique = within(panel).getByRole("switch", { name: "Unique" });
    expect(unique).toBeEnabled();
    expect(unique).not.toBeChecked();
    // The title stays shared across languages: only its Unique is the person's.
    expect(
      within(panel).getByRole("switch", { name: "Translatable" })
    ).toBeDisabled();

    await user.click(unique);
    expect(within(panel).getByRole("switch", { name: "Unique" })).toBeChecked();
    expect(countText()).toBe("1 unsaved change");
    expect(sentNow()).toEqual([
      ["title", true],
      ["body", false],
    ]);
  });

  it("sends nothing of the title once its Unique is turned on and back off", async () => {
    const user = userEvent.setup();
    render(<Harness kind="collection" />);
    const panel = await openAdvancedFromChip(user, "Title");

    await user.click(within(panel).getByRole("switch", { name: "Unique" }));
    expect(countText()).toBe("1 unsaved change");
    await user.click(within(panel).getByRole("switch", { name: "Unique" }));

    expect(countText()).toBe("No unsaved changes");
    expect(sentNow()).toEqual([["body", false]]);
  });

  it("shows a collection's slug always unique, its switch on and not changeable", async () => {
    const user = userEvent.setup();
    render(<Harness kind="collection" />);
    const panel = await openAdvancedFromChip(user, "Slug");

    const unique = within(panel).getByRole("switch", { name: "Unique" });
    expect(unique).toBeChecked();
    expect(unique).toBeDisabled();
    expect(
      within(panel).getByText("Every entry's slug is unique.")
    ).toBeInTheDocument();
    // Kept on the collection's own table, unique across every entry, so it is
    // never translated: the switch says so rather than the text-field default.
    expect(
      within(panel).getByRole("switch", { name: "Translatable" })
    ).not.toBeChecked();
  });

  it("opens a Single's title fully read-only: its built-in fields are never saved", async () => {
    const user = userEvent.setup();
    render(<Harness kind="single" />);
    await user.click(
      screen.getByRole("button", { name: /^Open settings for title\b/ })
    );
    // General first, where it opens: nothing there changes.
    const panel = screen.getByRole("dialog");
    expect(within(panel).getByLabelText(/^Label$/)).toBeDisabled();
    await user.click(within(panel).getByRole("tab", { name: "Advanced" }));

    expect(
      within(panel).getByRole("switch", { name: "Unique" })
    ).toBeDisabled();
    expect(countText()).toBe("No unsaved changes");
  });

  it("keeps a code-first collection's title Unique read-only with the rest", async () => {
    const user = userEvent.setup();
    render(<Harness kind="collection" locked />);
    const panel = await openAdvancedFromChip(user, "Title");

    expect(within(panel).getByText("Defined in code.")).toBeInTheDocument();
    expect(
      within(panel).getByRole("switch", { name: "Unique" })
    ).toBeDisabled();
  });

  it("leaves the internal names as labels, with no settings to open", () => {
    render(<Harness kind="collection" />);
    const box = screen.getByText(/^System fields$/).parentElement;
    if (!box) throw new Error("no system fields box");
    for (const internal of ["id", "createdAt", "updatedAt"]) {
      expect(within(box).getByText(internal).closest("button")).toBeNull();
    }
    // The built-in fields' chips, and Hide, are the box's only buttons.
    expect(
      within(box)
        .getAllByRole("button")
        .map(button => button.getAttribute("aria-label") ?? button.textContent)
    ).toEqual(["Hide", "Open settings for title", "Open settings for slug"]);
  });
});

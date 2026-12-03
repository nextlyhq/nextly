/**
 * The user fields page: the shared field rows, a field added through the
 * shared picker and edited in the shared drawer, reordered, turned off and
 * deleted from its row's menu, and every change sent by one save through the
 * existing routes. Built-in fields and fields defined in code show read-only.
 *
 * What each test separates from a plausible broken page:
 * - a field added and edited reaches the create route with the panel's
 *   settings in the user field's own spelling, not only on screen;
 * - a saved field's name and type are fixed with the reason, and a new
 *   field's are not, so its type can still be changed;
 * - only the bounds a user field stores are offered, and no width;
 * - a reserved name is refused before anything is sent;
 * - a move, a turn-off and a delete each reach their route on save, and a
 *   change the server refuses stays pending, said so.
 */
import userEvent from "@testing-library/user-event";
import type { JSX, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { UserFieldDefinitionRecord } from "@admin/services/userFieldsApi";

const api = vi.hoisted(() => ({
  fields: [] as UserFieldDefinitionRecord[],
  calls: [] as string[],
  refuse: new Set<string>(),
}));

vi.mock("@admin/services/userFieldsApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/userFieldsApi")>();
  const answer = <Value,>(name: string, arg: unknown, value: Value) => {
    api.calls.push(`${name}:${JSON.stringify(arg)}`);
    return api.refuse.has(name)
      ? Promise.reject(new Error(`${name} was refused`))
      : Promise.resolve(value);
  };
  return {
    ...actual,
    listFields: () => Promise.resolve({ fields: api.fields }),
    // A created field is held, as the server holds it, for the refresh after.
    createField: (data: Record<string, unknown>) => {
      if (!api.refuse.has("create")) {
        api.fields = [
          ...api.fields,
          {
            ...(api.fields[0] as object),
            ...data,
            id: "created",
            sortOrder: 99,
            source: "ui",
          } as UserFieldDefinitionRecord,
        ];
      }
      return answer("create", data, { id: "created" });
    },
    updateField: (id: string, data: unknown) =>
      answer("update", { id, data }, {}),
    deleteField: (id: string) => answer("delete", id, undefined),
    reorderFields: (ids: string[]) => answer("reorder", ids, {}),
  };
});
// A wide window, so the drawer docks beside the list and the picker is the
// only dialog.
vi.mock("@admin/hooks/useMediaQuery", () => ({ useMediaQuery: () => true }));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({ hasPermission: () => true }),
}));
vi.mock(
  "@admin/components/features/entries/EntryForm/UnsavedChangesGuard",
  () => ({
    UnsavedChangesGuard: ({ children }: { children: ReactNode }) => children,
  })
);
vi.mock("../user-fields-guard", () => ({
  UserFieldsGuard: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@admin/components/features/user-management/breadcrumbs", () => ({
  UserBreadcrumbs: (): JSX.Element | null => null,
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({}),
}));

import UserFieldsPage from "../index";

function record(
  id: string,
  sortOrder: number,
  more: Partial<UserFieldDefinitionRecord> = {}
): UserFieldDefinitionRecord {
  return {
    id,
    name: id,
    label: id[0].toUpperCase() + id.slice(1),
    type: "text",
    required: false,
    defaultValue: null,
    options: null,
    hasMany: false,
    minLength: null,
    maxLength: null,
    minValue: null,
    maxValue: null,
    placeholder: null,
    description: null,
    sortOrder,
    source: "ui",
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...more,
  };
}

beforeEach(() => {
  api.fields = [
    record("company", 0),
    record("team", 1, {
      type: "select",
      options: [
        { label: "Sales", value: "sales" },
        { label: "Support", value: "support" },
      ],
    }),
    record("region", 2, { source: "code" }),
  ];
  api.calls = [];
  api.refuse = new Set();
});
afterEach(() => vi.clearAllMocks());

type User = ReturnType<typeof userEvent.setup>;

async function openPage(): Promise<User> {
  render(<UserFieldsPage />);
  await screen.findByTestId("user-field-row-company");
  return userEvent.setup();
}

const row = (name: string) => screen.getByTestId(`user-field-row-${name}`);
const drawer = () =>
  screen.getByRole("complementary", { name: "Field settings" });

/** Opens a row's ⋯ menu and chooses an item. */
async function menu(user: User, name: string, item: string) {
  await user.click(
    within(row(name)).getByRole("button", { name: /^Actions for/ })
  );
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

/** Chooses a type in the picker by search, with a label. */
async function choose(user: User, search: string, label: string) {
  const picker = screen.getByRole("dialog");
  await user.type(
    within(picker).getByRole("combobox", { name: "Search field types" }),
    `${search}{Enter}`
  );
  const labelBox = within(picker).getByRole("textbox", { name: "Label" });
  await user.clear(labelBox);
  await user.type(labelBox, label);
  await user.click(within(picker).getByRole("button", { name: "Add field" }));
}

const save = (user: User) =>
  user.click(screen.getByRole("button", { name: "Save" }));

describe("the user fields page", () => {
  it("draws the built-in fields and those defined in code read-only, saying so", async () => {
    const user = await openPage();
    expect(within(row("email")).getByText("Built in")).toBeInTheDocument();
    expect(
      within(row("email")).queryByRole("button", { name: /^Actions for/ })
    ).toBeNull();
    expect(
      within(row("region")).getByText("Defined in code")
    ).toBeInTheDocument();

    await menu(user, "region", "View settings");
    expect(within(drawer()).getByText(/Defined in code/)).toBeInTheDocument();
    expect(
      within(drawer()).getByRole("textbox", { name: "Label" })
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    await user.click(
      within(row("region")).getByRole("button", { name: /^Actions for/ })
    );
    expect(screen.queryByRole("menuitem", { name: "Turn off" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("adds a field through the picker, edits it in the drawer, and creates it on save", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Add field" }));
    await choose(user, "phone", "Mobile number");

    expect(
      within(drawer()).getByRole("textbox", {
        name: /^Name in the database and API/,
      })
    ).toHaveValue("mobile_number");
    await user.type(
      within(drawer()).getByRole("textbox", { name: "Description" }),
      "For delivery calls"
    );
    await user.click(
      within(drawer()).getByRole("switch", { name: "Required" })
    );
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument();

    await save(user);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    const [call] = api.calls;
    expect(call.startsWith("create:")).toBe(true);
    expect(JSON.parse(call.slice("create:".length))).toMatchObject({
      type: "phone",
      name: "mobile_number",
      label: "Mobile number",
      description: "For delivery calls",
      required: true,
      isActive: true,
    });
  });

  it("fixes a saved field's name and type, with the reason", async () => {
    const user = await openPage();
    await menu(user, "team", "Edit settings");
    expect(
      within(drawer()).getByRole("textbox", {
        name: /^Name in the database and API/,
      })
    ).toBeDisabled();
    expect(
      within(drawer()).getAllByText(/cannot change once the field exists/)
        .length
    ).toBeGreaterThan(0);
    expect(
      within(drawer()).getByRole("switch", { name: "Allow several choices" })
    ).toBeDisabled();
    expect(
      within(drawer()).queryByRole("button", { name: "Change type…" })
    ).toBeNull();
  });

  // The choices editor is a component the surface makes: drawn afresh with
  // each keystroke it would remount, and the typing would stop at a letter.
  it("keeps a choice's input focused while typing in it", async () => {
    const user = await openPage();
    await menu(user, "team", "Edit settings");
    const [firstLabel] = within(drawer()).getAllByRole("textbox", {
      name: "Option label",
    });
    await user.clear(firstLabel);
    await user.type(firstLabel, "Wholesale");
    expect(
      within(drawer()).getAllByRole("textbox", { name: "Option label" })[0]
    ).toHaveValue("Wholesale");
  });

  it("offers Change type… before the field is saved, keeping its label", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Add field" }));
    await choose(user, "text", "Nickname");
    await user.click(
      within(drawer()).getByRole("button", { name: "Change type…" })
    );
    const picker = screen.getByRole("dialog");
    await user.type(
      within(picker).getByRole("combobox", { name: "Search field types" }),
      "textarea{Enter}"
    );
    expect(within(picker).getByRole("textbox", { name: "Label" })).toHaveValue(
      "Nickname"
    );
    await user.click(within(picker).getByRole("button", { name: "Add field" }));
    await save(user);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(JSON.parse(api.calls[0].slice("create:".length))).toMatchObject({
      type: "textarea",
      label: "Nickname",
      name: "nickname",
    });
  });

  it("adds one field at a time, offering no Add and add another", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Add field" }));
    const picker = screen.getByRole("dialog");
    await user.type(
      within(picker).getByRole("combobox", { name: "Search field types" }),
      "text{Enter}"
    );
    expect(
      within(picker).queryByRole("button", { name: "Add and add another" })
    ).toBeNull();
  });

  it("offers only the bounds a user field stores, and no width", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Add field" }));
    await choose(user, "number", "Age");
    expect(
      within(drawer()).queryByRole("radiogroup", { name: "Width" })
    ).toBeNull();
    await user.click(within(drawer()).getByRole("tab", { name: "Validation" }));
    expect(
      within(drawer()).getByLabelText("Min", { exact: true })
    ).toBeInTheDocument();
    expect(within(drawer()).queryByLabelText("Pattern")).toBeNull();
  });

  it("refuses a reserved name before anything is sent", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Add field" }));
    await choose(user, "text", "Email");
    await save(user);
    expect(screen.getByText("Email cannot be saved yet")).toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });

  it("turns a field off, marks its row, and saves it turned off", async () => {
    const user = await openPage();
    await menu(user, "company", "Turn off");
    expect(within(row("company")).getByText("Off")).toBeInTheDocument();
    await save(user);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toContain('"isActive":false');
    expect(api.calls[0].startsWith('update:{"id":"company"')).toBe(true);
  });

  it("moves a field by its menu, and sends the new order on save", async () => {
    const user = await openPage();
    await menu(user, "company", "Move down");
    await save(user);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toBe(
      `reorder:${JSON.stringify(["team", "company", "region"])}`
    );
  });

  it("deletes a field on save, once the delete is confirmed", async () => {
    const user = await openPage();
    await menu(user, "team", "Delete");
    expect(screen.queryByTestId("user-field-row-team")).toBeNull();
    expect(api.calls).toEqual([]);
    await save(user);
    // Deleting removes the field's values on every account: asked first.
    const confirm = await screen.findByRole("alertdialog");
    expect(
      within(confirm).getByText(/Team is removed from every user account/)
    ).toBeInTheDocument();
    await user.click(
      within(confirm).getByRole("button", { name: "Delete and save" })
    );
    await waitFor(() => expect(api.calls).toEqual(['delete:"team"']));
  });

  it("sends nothing when the delete is not confirmed", async () => {
    const user = await openPage();
    await menu(user, "team", "Delete");
    await save(user);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Keep them",
      })
    );
    expect(api.calls).toEqual([]);
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument();
  });

  it("keeps a new field's drawer open on it once it is saved", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Add field" }));
    await choose(user, "text", "Nickname");
    await save(user);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    await screen.findByText("No unsaved changes");
    expect(
      within(drawer()).getByRole("textbox", {
        name: /^Name in the database and API/,
      })
    ).toHaveValue("nickname");
  });

  it("says which change was not saved, and keeps it pending", async () => {
    api.refuse = new Set(["update"]);
    const user = await openPage();
    await menu(user, "company", "Turn off");
    await save(user);
    expect(
      await screen.findByText("Some changes were not saved")
    ).toBeInTheDocument();
    expect(screen.getByText(/update was refused/)).toBeInTheDocument();
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument();
  });

  it("has nothing to save once an edit is undone", async () => {
    const user = await openPage();
    await menu(user, "company", "Turn off");
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument();
    await menu(user, "company", "Turn on");
    expect(screen.getByText("No unsaved changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

// The Content menu group a collection or Single is listed under: the site's
// groups to choose from, "+ New group" to name another, and an empty value for
// the default heading.
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import {
  ContentMenuGroupField,
  savedContentMenuGroup,
} from "../ContentMenuGroupField";

vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuGroups: () => ({
    data: [
      { kind: "group", key: "blog", name: "Blog", items: [] },
      { kind: "collections", items: [] },
      { kind: "group", key: "site", name: "Site", items: [] },
      { kind: "singles", items: [] },
      { kind: "plugin", plugin: "Forms", items: [] },
    ],
  }),
}));

const HELP =
  "Collections and Singles with the same group are listed together. Leave empty for the default heading.";

function Controlled(props: {
  initial?: string;
  onChange?: (next: string | undefined) => void;
}) {
  const [value, setValue] = useState<string | undefined>(props.initial);
  return (
    <ContentMenuGroupField
      value={value}
      onChange={next => {
        setValue(next);
        props.onChange?.(next);
      }}
    />
  );
}

function optionNames(): string[] {
  const select = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Content menu group",
  });
  return Array.from(select.options).map(option => option.text);
}

describe("ContentMenuGroupField", () => {
  it("offers the site's groups and a new one, with its help text", () => {
    render(<Controlled />);
    expect(optionNames()).toEqual(["No group", "Blog", "Site", "+ New group"]);
    expect(
      screen.getByRole("combobox", { name: "Content menu group" })
    ).toHaveAccessibleDescription(HELP);
  });

  it("chooses one of the site's groups", async () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Content menu group" }),
      "Site"
    );
    expect(onChange).toHaveBeenLastCalledWith("Site");
  });

  it("names a new group", async () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Content menu group" }),
      "+ New group"
    );
    const name = screen.getByRole("textbox", { name: "New group name" });
    expect(name).toHaveFocus();
    await userEvent.type(name, "Shop");
    expect(onChange).toHaveBeenLastCalledWith("Shop");
  });

  it("saves an empty value as no group", async () => {
    const onChange = vi.fn();
    render(<Controlled initial="Blog" onChange={onChange} />);
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Content menu group" }),
      "No group"
    );
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("keeps a group the menu does not list yet chosen", () => {
    render(<Controlled initial="Shop" />);
    expect(optionNames()).toEqual([
      "No group",
      "Blog",
      "Site",
      "Shop",
      "+ New group",
    ]);
    expect(screen.getByRole("option", { name: "Shop" })).toHaveProperty(
      "selected",
      true
    );
  });
});

describe("ContentMenuGroupField, a group kept until another is named", () => {
  it("keeps the group chosen when + New group is picked and nothing is typed", async () => {
    const onChange = vi.fn();
    render(<Controlled initial="Blog" onChange={onChange} />);
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Content menu group" }),
      "+ New group"
    );
    expect(screen.getByRole("textbox", { name: "New group name" })).toHaveValue(
      ""
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("goes back to the group chosen before when the new name is emptied", async () => {
    const onChange = vi.fn();
    render(<Controlled initial="Blog" onChange={onChange} />);
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Content menu group" }),
      "+ New group"
    );
    const name = screen.getByRole("textbox", { name: "New group name" });
    await userEvent.type(name, "S");
    await userEvent.clear(name);
    expect(onChange).toHaveBeenLastCalledWith("Blog");
  });

  // The Content menu lists groups by name with case ignored, so one heading
  // stands for "Blog" and "blog": the field offers it once.
  it("lists a group the menu spells differently once, as the menu spells it", () => {
    render(<Controlled initial="blog" />);
    expect(optionNames()).toEqual(["No group", "Blog", "Site", "+ New group"]);
    expect(screen.getByRole("option", { name: "Blog" })).toHaveProperty(
      "selected",
      true
    );
  });
});

describe("savedContentMenuGroup", () => {
  // The menu's rows, each with its group as the server resolves it (from
  // `group`, else an older `sidebarGroup`): a hidden entity is among them
  // though no heading lists it.
  const rows = [
    { slug: "products", admin: { hidden: true, group: "Online Shop" } },
    { slug: "posts", admin: {} },
  ];

  it("reads the group the server resolves for the entity's row, a hidden one's too", () => {
    expect(savedContentMenuGroup("products", rows)).toBe("Online Shop");
  });

  it("reads no group where the row has none", () => {
    expect(savedContentMenuGroup("posts", rows)).toBeUndefined();
  });

  it("reads no group where the menu's row can't be read", () => {
    expect(savedContentMenuGroup("products", undefined)).toBeUndefined();
    expect(savedContentMenuGroup("missing", rows)).toBeUndefined();
  });
});

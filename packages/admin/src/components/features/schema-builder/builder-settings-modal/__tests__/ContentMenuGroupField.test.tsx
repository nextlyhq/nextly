// The Content menu group a collection or Single is listed under: the site's
// groups to choose from, "+ New group" to name another, and an empty value for
// the default heading.
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import {
  ContentMenuGroupField,
  needsMenuForGroup,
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

describe("savedContentMenuGroup", () => {
  const menu = [
    {
      kind: "group" as const,
      key: "online-shop",
      name: "Online Shop",
      items: [{ kind: "collection" as const, slug: "products" }],
    },
  ];
  const products = { kind: "collection" as const, slug: "products" };

  it("reads `group` as it is written", () => {
    expect(savedContentMenuGroup({ group: " Blog " }, products, menu)).toBe(
      "Blog"
    );
  });

  it("reads an older `sidebarGroup` by the name the menu lists it under", () => {
    expect(
      savedContentMenuGroup({ sidebarGroup: "shop" }, products, menu)
    ).toBe("Online Shop");
  });

  it("falls back to the slug with a capital, as the server shows it", () => {
    expect(
      savedContentMenuGroup({ sidebarGroup: "shop" }, products, undefined)
    ).toBe("Shop");
  });

  it("reads the built-in sections, or nothing, as no group", () => {
    expect(
      savedContentMenuGroup({ sidebarGroup: "collections" }, products, menu)
    ).toBeUndefined();
    expect(savedContentMenuGroup(undefined, products, menu)).toBeUndefined();
  });

  it("needs the menu only for an older `sidebarGroup`", () => {
    expect(needsMenuForGroup({ sidebarGroup: "shop" })).toBe(true);
    expect(needsMenuForGroup({ sidebarGroup: "singles" })).toBe(false);
    expect(needsMenuForGroup({ group: "Blog", sidebarGroup: "shop" })).toBe(
      false
    );
    expect(needsMenuForGroup(undefined)).toBe(false);
  });
});

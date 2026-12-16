/**
 * PluginLevelGroup — a plugin's collections and its own permissions, folded
 * under the plugin's name on the roles screen.
 *
 * Folded, a group says what the role holds across it in one word; open, it
 * sets each collection by level and each of the plugin's own permissions by
 * a switch. Nothing a plugin declares may be left without a control.
 */
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import type { PluginGroup } from "@admin/lib/permissions/level-rows";
import type { Permission } from "@admin/types/ui/form";

import { PluginLevelGroup } from "./PluginLevelGroup";

const FORMS = "@nextlyhq/plugin-form-builder";

function permission(
  resource: string,
  action: string,
  owner?: string
): Permission {
  return {
    id: `${resource}-${action}`,
    name: owner ? `Export ${resource}` : `${action} ${resource}`,
    resource,
    action,
    ...(owner ? { owner } : {}),
  };
}

const GROUP: PluginGroup = {
  plugin: FORMS,
  rows: [
    {
      slug: "forms",
      kind: "collection",
      label: "Form",
      plural: "Forms",
      plugin: FORMS,
      declaredRules: [],
      permissions: ["read", "create", "update", "delete"].map(action =>
        permission("forms", action)
      ),
    },
    {
      slug: "form-submissions",
      kind: "collection",
      label: "Submission",
      plural: "Submissions",
      plugin: FORMS,
      declaredRules: [],
      permissions: ["read", "create", "update", "delete"].map(action =>
        permission("form-submissions", action)
      ),
    },
  ],
  permissions: [permission("submissions", "export", FORMS)],
};

let saved: string[] = [];

function Harness({
  group = GROUP,
  initial,
  visitors = false,
}: {
  group?: PluginGroup;
  initial: string[];
  visitors?: boolean;
}) {
  const [value, setValue] = useState(initial);
  saved = value;
  return (
    <PluginLevelGroup
      group={group}
      displayName="Form builder"
      value={value}
      visitors={visitors}
      onChange={next => {
        saved = next;
        setValue(next);
      }}
    />
  );
}

/** The group's fold button, named for the plugin. */
function fold() {
  return screen.getByRole("button", { name: /Form builder/ });
}

describe("PluginLevelGroup", () => {
  it("folds a plugin under its name, listing its collections, closed at first", () => {
    render(<Harness initial={[]} />);

    expect(fold()).toHaveAttribute("aria-expanded", "false");
    expect(within(fold()).getByText("Forms, Submissions")).toBeInTheDocument();
    expect(
      screen.queryByRole("radiogroup", { name: "Form (forms) level" })
    ).not.toBeInTheDocument();
  });

  it("says in one word what the role holds across the plugin", () => {
    const { unmount } = render(<Harness initial={[]} />);
    expect(within(fold()).getByText("No access")).toBeInTheDocument();
    unmount();

    render(<Harness initial={["forms-read", "form-submissions-read"]} />);
    expect(within(fold()).getByText("Can view")).toBeInTheDocument();
  });

  it("reads Custom where the plugin's own permission is held beside a level", () => {
    render(<Harness initial={["submissions-export"]} />);

    expect(within(fold()).getByText("Custom")).toBeInTheDocument();
  });

  it("opens to set each collection by level, keeping the rest of the role", async () => {
    const user = userEvent.setup();
    render(<Harness initial={["pages-read"]} />);

    await user.click(fold());
    await user.click(
      within(
        screen.getByRole("radiogroup", { name: "Form (forms) level" })
      ).getByRole("radio", { name: "Can view" })
    );

    expect([...saved].sort()).toEqual(["forms-read", "pages-read"]);
  });

  it("gives each of the plugin's own permissions a switch, by its name", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);

    await user.click(fold());
    await user.click(
      screen.getByRole("switch", { name: "Form builder: Export submissions" })
    );

    expect(saved).toEqual(["submissions-export"]);
  });

  it("names a plugin's own permission by its name even where its action is a standard one", async () => {
    // A plugin's own "read" is not a collection's View: only its name says
    // what it reads.
    const user = userEvent.setup();
    render(
      <Harness
        group={{
          ...GROUP,
          permissions: [permission("form-exports", "read", FORMS)],
        }}
        initial={[]}
      />
    );

    await user.click(fold());

    expect(
      screen.getByRole("switch", { name: "Form builder: Export form-exports" })
    ).toBeInTheDocument();
  });

  it("warns of a permission that takes data off the site, as the grid did", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        group={{
          ...GROUP,
          permissions: [
            { ...permission("submissions", "export", FORMS), danger: true },
          ],
        }}
        initial={[]}
      />
    );

    await user.click(fold());
    const dangerous = screen.getByRole("switch", {
      name: /Form builder: Export submissions — grant with care, this gives access to data beyond this site/,
    });
    expect(dangerous).toHaveAttribute("data-danger", "true");
  });

  it("tells apart two of the plugin's own permissions that share a name", async () => {
    const user = userEvent.setup();
    const shared = (resource: string): Permission => ({
      id: `${resource}-export`,
      name: "Export",
      resource,
      action: "export",
      owner: FORMS,
    });
    render(
      <Harness
        group={{
          ...GROUP,
          permissions: [shared("reports"), shared("submissions")],
        }}
        initial={[]}
      />
    );

    await user.click(fold());

    expect(
      screen.getByRole("switch", { name: "Form builder: Export (reports)" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Form builder: Export (submissions)" })
    ).toBeInTheDocument();
  });

  it("adds the action where two of its permissions share a name and a resource", async () => {
    const user = userEvent.setup();
    const onReports = (action: string): Permission => ({
      id: `reports-${action}`,
      name: "Export",
      resource: "reports",
      action,
      owner: FORMS,
    });
    render(
      <Harness
        group={{
          ...GROUP,
          permissions: [
            onReports("export-csv"),
            onReports("export-pdf"),
            { ...onReports("export"), resource: "submissions", id: "s-export" },
          ],
        }}
        initial={[]}
      />
    );

    await user.click(fold());

    expect(
      screen.getByRole("switch", {
        name: "Form builder: Export (reports, export-csv)",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", {
        name: "Form builder: Export (reports, export-pdf)",
      })
    ).toBeInTheDocument();
    // A name shared only across resources still reads by its resource alone.
    expect(
      screen.getByRole("switch", { name: "Form builder: Export (submissions)" })
    ).toBeInTheDocument();
  });

  it("keeps the folded level's words on one line beside a long name", () => {
    render(<Harness group={GROUP} initial={[]} />);

    const badge = within(fold()).getByText("No access");
    expect(badge).toHaveClass("shrink-0", "whitespace-nowrap");
  });

  it("gives a plugin with no collection a switch for each permission it declares", async () => {
    const user = userEvent.setup();
    render(<Harness group={{ ...GROUP, rows: [] }} initial={[]} />);

    expect(within(fold()).getByText("1 permission")).toBeInTheDocument();
    await user.click(fold());
    expect(
      screen.getByRole("switch", { name: "Form builder: Export submissions" })
    ).toBeInTheDocument();
  });

  it("warns that visitors can change entries where the Public role holds one of the plugin's own writes", async () => {
    const user = userEvent.setup();
    const manage = permission("accounts", "manage", FORMS);
    const group = { ...GROUP, rows: [], permissions: [manage] };
    const warning = /Visitors who aren't signed in can change/;

    const { unmount } = render(
      <Harness group={group} initial={[manage.id]} visitors />
    );
    await user.click(fold());
    expect(screen.getByText(warning)).toBeInTheDocument();
    unmount();

    // CONTROLS: not held, or held by a signed-in role, nothing is warned of.
    const first = render(<Harness group={group} initial={[]} visitors />);
    await user.click(fold());
    expect(screen.queryByText(warning)).toBeNull();
    first.unmount();
    render(<Harness group={group} initial={[manage.id]} />);
    await user.click(fold());
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("shows each of a plugin's own permissions with its one-line description, tied to its switch, under the heading it filed it in", async () => {
    const user = userEvent.setup();
    const switches: PluginGroup = {
      ...GROUP,
      permissions: [
        {
          ...permission("page-builder-layout", "edit", FORMS),
          name: "Change layout and spacing",
          description: "Change how blocks are laid out.",
          group: "Page editor",
        },
        {
          ...permission("page-builder-code", "edit", FORMS),
          name: "Edit code",
          description: "Add custom CSS to blocks.",
          group: "Page editor",
        },
        permission("submissions", "export", FORMS),
      ],
    };
    render(<Harness group={switches} initial={[]} />);
    await user.click(fold());

    const layout = screen.getByRole("switch", {
      name: "Form builder: Change layout and spacing",
    });
    expect(layout).toHaveAccessibleDescription(
      "Change how blocks are laid out."
    );
    expect(screen.getByText("Page editor")).toBeInTheDocument();
    // The one filed under no heading of its own sits under the default one.
    expect(screen.getByText("General")).toBeInTheDocument();
  });

  it("keeps a single list with no heading where a plugin files nothing under one", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(fold());
    expect(screen.queryByText("General")).toBeNull();
  });

  it("says publishing is each collection's Can publish level, where a collection offers it", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(fold());
    expect(
      screen.getByText(
        "Publishing is each collection's Can publish level above."
      )
    ).toBeInTheDocument();
  });
});

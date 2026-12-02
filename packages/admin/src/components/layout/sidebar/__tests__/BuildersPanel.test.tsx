/**
 * The Builders panel: every collection, Single and field group under its
 * heading, User fields as a fourth, a find box that narrows every group, how
 * many places use each field group, the open entity marked, each plugin's
 * entities folded under the plugin and read-only, and the schema changes for
 * a super admin once that page exists.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";

const { branding, who, routes } = vi.hoisted(() => ({
  branding: {
    plugins: [
      {
        name: "@acme/plugin-forms",
        appearance: { label: "Forms" },
        collections: ["form_submissions"],
        fieldGroups: ["consent"],
      },
    ],
  } as unknown as AdminBranding,
  who: { isSuperAdmin: false },
  routes: {} as Record<string, unknown>,
}));

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => who,
}));
vi.mock("@admin/pages/registry", () => ({ routeConfig: routes }));
vi.mock("@admin/components/features/dashboard/PluginMenuItems", () => ({
  PluginMenuItems: () => null,
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  useEveryNavCollection: () => ({
    data: [
      { name: "posts", label: "Blog posts" },
      { name: "authors", label: "Authors" },
      { name: "form_submissions", label: "Submissions" },
    ],
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useEverySingle: () => ({
    data: [{ slug: "site_settings", label: "Site settings" }],
  }),
}));
vi.mock("@admin/hooks/useOutlineFieldGroups", () => ({
  useOutlineFieldGroups: () => ({
    fieldGroups: new Map([
      ["seo", { slug: "seo", label: "SEO", fields: [], placedBy: 3 }],
      [
        "address",
        { slug: "address", label: "Address", fields: [], placedBy: 0 },
      ],
      [
        "consent",
        { slug: "consent", label: "Consent", fields: [], placedBy: 1 },
      ],
    ]),
    load: "loaded",
  }),
}));

import { BuildersPanel } from "../BuildersPanel";

const PLUGINS = branding.plugins;

afterEach(cleanup);
beforeEach(() => {
  branding.plugins = PLUGINS;
  who.isSuperAdmin = false;
  for (const key of Object.keys(routes)) delete routes[key];
  // The user fields route as the table declares it: a Builder route, opened
  // with the settings read grant.
  routes["/admin/builder/user-fields"] = {
    requiresBuilder: true,
    requiredPermission: "read-settings",
  };
});

function renderPanel({
  open = "",
  showBuilder = true,
  canReadSettings = true,
}: { open?: string; showBuilder?: boolean; canReadSettings?: boolean } = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BuildersPanel
        isActive={(href, exact) =>
          exact ? href === open : open !== "" && open.startsWith(href ?? "\0")
        }
        hasPermission={() => canReadSettings}
        showBuilder={showBuilder}
      />
    </QueryClientProvider>
  );
}

const group = (heading: string) =>
  screen.getByRole("region", { name: heading });
/** The entities listed under a heading: its links, less the heading's own. */
const names = (heading: string) =>
  within(group(heading))
    .queryAllByRole("link")
    .filter(link => link.closest("h2") === null)
    .map(link => link.textContent)
    .filter(text => text !== "");

describe("the Builders panel", () => {
  it("lists every entity under Collections, Singles, Field groups and User fields", () => {
    renderPanel();
    expect(names("Collections")).toEqual(["Blog posts", "Authors"]);
    expect(names("Singles")).toEqual(["Site settings"]);
    expect(names("Field groups")).toEqual(["SEOused in 3", "Address"]);
    expect(names("User fields")).toEqual(["User fields"]);
    expect(
      within(group("Collections"))
        .getByRole("link", { name: "Authors" })
        .getAttribute("href")
    ).toBe("/admin/builder/collections/authors");
    expect(
      within(group("User fields"))
        .getByRole("link", { name: "User fields" })
        .getAttribute("href")
    ).toBe("/admin/builder/user-fields");
  });

  it("says how many places use each field group, and nothing for none", () => {
    renderPanel();
    const fieldGroups = group("Field groups");
    expect(within(fieldGroups).getByText("used in 3")).toBeInTheDocument();
    expect(within(fieldGroups).queryByText("used in 0")).toBeNull();
  });

  it("puts a plugin's entities under the plugin, folded and read-only", () => {
    renderPanel();
    const collections = group("Collections");
    const plugin = within(collections).getByRole("button", { name: "Forms" });
    expect(plugin).toHaveAttribute("aria-expanded", "false");
    expect(within(collections).queryByText("Submissions")).toBeNull();

    fireEvent.click(plugin);
    expect(plugin).toHaveAttribute("aria-expanded", "true");
    const submission = within(collections).getByRole("link", {
      name: /Submissions/,
    });
    expect(submission).toHaveTextContent("(read-only)");
    expect(submission.getAttribute("href")).toBe(
      "/admin/builder/collections/form_submissions"
    );
    // A plugin's entity is listed once, under the plugin, after the site's own.
    expect(names("Collections")).toEqual([
      "Blog posts",
      "Authors",
      "Submissions(read-only)",
    ]);
  });

  it("narrows every group to what the find box finds, plugins' included", () => {
    renderPanel();
    fireEvent.change(
      screen.getByRole("textbox", {
        name: "Find a collection, Single or field group",
      }),
      { target: { value: "s" } }
    );
    expect(names("Collections")).toEqual([
      "Blog posts",
      "Authors",
      "Submissions(read-only)",
    ]);

    fireEvent.change(
      screen.getByRole("textbox", {
        name: "Find a collection, Single or field group",
      }),
      { target: { value: "cons" } }
    );
    expect(screen.queryByRole("region", { name: "Collections" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Singles" })).toBeNull();
    expect(names("Field groups")).toEqual(["Consent(read-only)used in 1"]);
    expect(screen.queryByRole("region", { name: "User fields" })).toBeNull();
  });

  it("says when the find box finds nothing", () => {
    renderPanel();
    fireEvent.change(
      screen.getByRole("textbox", {
        name: "Find a collection, Single or field group",
      }),
      { target: { value: "zzz" } }
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Nothing matches “zzz”."
    );
  });

  // Which entities a plugin provides is known from its metadata: before it
  // arrives a plugin's entities would be drawn as the site's own.
  it("lists nothing until the plugins' metadata has arrived", () => {
    branding.plugins = undefined as unknown as typeof PLUGINS;
    renderPanel();
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryByRole("region", { name: "Collections" })).toBeNull();
    expect(screen.queryByText("Submissions")).toBeNull();
  });

  it("opens a plugin's group when it holds the entity open in the editor", () => {
    renderPanel({ open: "/admin/builder/collections/form_submissions" });
    const collections = group("Collections");
    expect(
      within(collections).getByRole("button", { name: "Forms" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      within(collections).getByRole("link", { name: /Submissions/ })
    ).toHaveAttribute("aria-current", "page");
  });

  it("marks the entity open in the editor, and only that one", () => {
    renderPanel({ open: "/admin/builder/collections/posts" });
    const collections = group("Collections");
    expect(
      within(collections).getByRole("link", { name: "Blog posts" })
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(collections).getByRole("link", { name: "Authors" })
    ).not.toHaveAttribute("aria-current");
  });

  it("leads from each heading to its list page", () => {
    renderPanel();
    for (const [heading, href] of [
      ["Collections", "/admin/builder/collections"],
      ["Singles", "/admin/builder/singles"],
      ["Field groups", "/admin/builder/field-groups"],
    ] as const) {
      expect(
        within(group(heading))
          .getByRole("link", { name: heading })
          .getAttribute("href")
      ).toBe(href);
    }
  });

  it("offers a new collection beside Collections only", () => {
    renderPanel();
    expect(
      within(group("Collections"))
        .getByRole("link", { name: "New collection" })
        .getAttribute("href")
    ).toBe("/admin/builder/collections/new");
    expect(
      within(group("Singles")).queryByRole("link", { name: /^New/ })
    ).toBeNull();
    expect(
      within(group("Field groups")).queryByRole("link", { name: /^New/ })
    ).toBeNull();
  });
});

describe("the panel's Schema changes link", () => {
  it("is drawn for a super admin once a page answers at its address", () => {
    who.isSuperAdmin = true;
    routes["/admin/builder/schema-changes"] = {};
    renderPanel();
    expect(
      screen.getByRole("link", { name: "Schema changes" }).getAttribute("href")
    ).toBe("/admin/builder/schema-changes");
  });

  it("is not drawn for an admin who is not a super admin", () => {
    routes["/admin/builder/schema-changes"] = {};
    renderPanel();
    expect(screen.queryByRole("link", { name: "Schema changes" })).toBeNull();
  });

  it("is named by the find box like any entity", () => {
    who.isSuperAdmin = true;
    routes["/admin/builder/schema-changes"] = {};
    renderPanel();
    const find = screen.getByRole("textbox", {
      name: "Find a collection, Single or field group",
    });
    fireEvent.change(find, { target: { value: "posts" } });
    expect(screen.queryByRole("link", { name: "Schema changes" })).toBeNull();
    fireEvent.change(find, { target: { value: "schema" } });
    expect(screen.getByRole("link", { name: "Schema changes" })).toBeTruthy();
  });

  it("is not drawn while no page answers at its address", () => {
    who.isSuperAdmin = true;
    renderPanel();
    expect(screen.queryByRole("link", { name: "Schema changes" })).toBeNull();
  });
});

describe("the panel's User fields", () => {
  it("are not offered while the Builder is not", () => {
    renderPanel({ showBuilder: false });
    expect(screen.queryByRole("region", { name: "User fields" })).toBeNull();
    expect(screen.queryByRole("link", { name: "User fields" })).toBeNull();
  });

  it("are not offered to someone who may not read them", () => {
    renderPanel({ canReadSettings: false });
    expect(screen.queryByRole("region", { name: "User fields" })).toBeNull();
  });
});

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

const { branding, status, reads, who, routes } = vi.hoisted(() => ({
  branding: {
    plugins: [
      {
        name: "@acme/plugin-forms",
        appearance: { label: "Forms" },
        collections: ["form_submissions"],
        fieldGroups: ["consent"],
      },
    ],
    // The reader may change the schema, unless a case says otherwise.
    mayChangeSchema: true,
  } as unknown as AdminBranding,
  /** The workspace answer's state, as the branding provider reports it. */
  status: { isUnavailable: false, retry: () => undefined },
  /** How many times each list was asked for, to see which reads ran. */
  reads: { singles: 0, fieldGroups: 0 },
  who: { isSuperAdmin: false },
  routes: {} as Record<string, unknown>,
}));

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding,
  useBrandingStatus: () => status,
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
  useEverySingle: () => {
    reads.singles += 1;
    return { data: [{ slug: "site_settings", label: "Site settings" }] };
  },
}));
vi.mock("@admin/hooks/useOutlineFieldGroups", () => ({
  useOutlineFieldGroups: () => ({
    // Counted as it is asked for.
    ...(() => {
      reads.fieldGroups += 1;
      return {};
    })(),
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
  status.isUnavailable = false;
  reads.singles = 0;
  reads.fieldGroups = 0;
  who.isSuperAdmin = false;
  branding.mayChangeSchema = true;
  for (const key of Object.keys(routes)) delete routes[key];
  // The user fields route as the table declares it: a Builder route, opened
  // with the settings read grant.
  routes["/admin/builder/user-fields"] = {
    requiresBuilder: true,
    requiredPermission: "read-settings",
  };
});

/** Every grant the panel asks about: the settings read and the users read. */
const ALL_GRANTS = ["read-settings", "read-users"];

function renderPanel({
  open = "",
  showBuilder = true,
  grants = ALL_GRANTS,
}: { open?: string; showBuilder?: boolean; grants?: string[] } = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BuildersPanel
        isActive={(href, exact) =>
          exact ? href === open : open !== "" && open.startsWith(href ?? "\0")
        }
        hasPermission={grant => grants.includes(grant)}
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
  it("is a navigation landmark of its own name, holding every entity", () => {
    renderPanel();
    const panel = screen.getByRole("navigation", { name: "Builders" });
    const links = within(panel).getAllByRole("link");
    expect(links).toEqual(screen.getAllByRole("link"));
    expect(links.map(link => link.textContent)).toContain("Blog posts");
  });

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

describe("the panel for a reader who may not change the schema", () => {
  // Someone who manages the user fields, whose screens ask settings
  // permissions of their own: the panel lists what they may use, and no
  // collection, Single or field group, whose screens are closed to them.
  it("lists the user fields alone", () => {
    branding.mayChangeSchema = false;
    renderPanel();
    expect(names("User fields")).toEqual(["User fields"]);
    for (const heading of ["Collections", "Singles", "Field groups"]) {
      expect(screen.queryByRole("region", { name: heading })).toBeNull();
    }
    expect(screen.queryByRole("link", { name: "Blog posts" })).toBeNull();
  });
});

describe("the panel's User fields", () => {
  it("are not offered while the Builder is not", () => {
    renderPanel({ showBuilder: false });
    expect(screen.queryByRole("region", { name: "User fields" })).toBeNull();
    expect(screen.queryByRole("link", { name: "User fields" })).toBeNull();
  });

  it("are not offered to someone who may not read them", () => {
    renderPanel({ grants: ["read-users"] });
    expect(screen.queryByRole("region", { name: "User fields" })).toBeNull();
  });
});

describe("the panel for a reader who may not read settings", () => {
  // The Singles and field group lists ask the settings read grant: without it
  // they are refused, so they are not asked for and their groups are not
  // drawn, rather than drawn as a failure no retry can mend.
  it("reads and lists only the collections", () => {
    renderPanel({ grants: ["read-users"] });
    expect(reads.singles).toBe(0);
    expect(reads.fieldGroups).toBe(0);
    expect(names("Collections")).toEqual(["Blog posts", "Authors"]);
    expect(screen.queryByRole("region", { name: "Singles" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Field groups" })).toBeNull();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
  });
});

describe("the panel when the workspace answer is unavailable", () => {
  // Which entities plugins provide comes with that answer: when it cannot be
  // had, the panel says so and offers to ask again, rather than waiting.
  it("says it could not load, with a retry, instead of loading for ever", () => {
    branding.plugins = undefined as unknown as typeof PLUGINS;
    status.isUnavailable = true;
    renderPanel();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByText(/Couldn't load/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /try again|retry/i })
    ).toBeTruthy();
  });
});

describe("the panel's User fields for a reader who may not read users", () => {
  // The user fields pages also ask the users read grant, so the panel offers
  // them only to a reader who holds it.
  it("are not offered", () => {
    renderPanel({ grants: ["read-settings"] });
    expect(screen.queryByRole("region", { name: "User fields" })).toBeNull();
  });
});

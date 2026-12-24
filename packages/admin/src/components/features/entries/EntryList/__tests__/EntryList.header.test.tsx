/**
 * The list's header: its trail, its title's actions and what the Columns menu
 * offers besides columns.
 *
 * - "New <singular>" in sentence case ("New note"), a name or an acronym kept
 *   as written ("New FAQ").
 * - No API button until the reader turns it on in Columns ("API button").
 * - A plugin's block can take the New button's place on the lists it names
 *   (`collection.list.actions`, built-in part `create`); every other list
 *   keeps the button.
 * - The trail starts at the plugin whose own menu entry lists the collection,
 *   linking where that entry opens; any other list starts at Content, then
 *   the group the Content menu lists it under, if any, which has no page of
 *   its own and so is not a link.
 *
 * The data hooks are replaced and the page itself is real.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminContributionsMeta } from "nextly/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearRegistry,
  registerComponents,
} from "@admin/lib/plugins/component-registry";

import { renderWithProviders } from "../../../../../__tests__/utils";

const state = vi.hoisted(() => ({
  label: "Note",
  /** The Content menu's headings, as the server arranges them. */
  groups: [] as unknown[],
  plugins: [] as unknown[],
  contributions: undefined as AdminContributionsMeta | undefined,
}));

vi.mock("@admin/hooks/queries", () => ({
  useEntries: () => ({
    data: {
      items: [{ id: "n1", title: "First note" }],
      meta: {
        total: 1,
        page: 1,
        limit: 25,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    },
    isLoading: false,
    error: null,
  }),
  useBulkDeleteEntries: () => ({ mutate: vi.fn(), isPending: false }),
  useBulkUpdateEntries: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  // The sidebar's collections read, which the list's trail follows.
  useCollections: () => ({ data: undefined }),
  NAV_COLLECTIONS_PARAMS: {},
  useEveryNavCollection: () => ({ data: undefined }),
  useCollection: () => ({
    data: {
      name: "notes",
      label: state.label,
      fields: [{ name: "title", type: "text", label: "Title" }],
      admin: { useAsTitle: "title" },
    },
    isLoading: false,
  }),
}));
vi.mock("@admin/hooks/queries/useContentMenu", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useContentMenu")
  >()),
  // The Content menu's arranged headings, which name the list's group.
  useContentMenuGroups: () => ({ data: state.groups, isPending: false }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
// Signed in: a place draws its contributions once it knows who is looking.
vi.mock("@admin/hooks/useDashboardUser", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useDashboardUser")>()),
  useDashboardUser: () => ({ user: { id: "u1" } }),
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => {
  const original = await importOriginal<{
    useBranding: () => Record<string, unknown>;
  }>();
  return {
    ...original,
    useBranding: () => ({
      ...original.useBranding(),
      plugins: state.plugins,
      contributions: state.contributions,
    }),
  };
});
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ enabled: false, locales: [], defaultLocale: "" }),
}));
vi.mock("@admin/hooks/useSearchParams", () => ({
  useSearchParams: () => ({}),
}));

import { EntryList } from "../EntryList";

const NEW_MENU = "@acme/builder#NewMenu";

function NewMenu() {
  return <button type="button">New ▾</button>;
}

/** A block in the New button's place on the lists named. */
function replacingCreate(collections: string[]): AdminContributionsMeta {
  return {
    "collection.list.actions": {
      block: [
        {
          id: "acme-builder.new-menu",
          plugin: "@acme/builder",
          kind: "block",
          place: "collection.list.actions",
          component: NEW_MENU,
          replaces: "create",
          collections,
        },
      ],
    },
  } as unknown as AdminContributionsMeta;
}

/** A plugin in the main menu whose own entry links to the list it declares. */
const BUILDER = {
  name: "@acme/builder",
  placement: "standalone",
  collections: ["notes"],
  menu: [{ label: "Notes", to: "/admin/collections/notes" }],
  appearance: { label: "Site Builder" },
  landing: "/admin/plugins/acme-builder/overview",
};

beforeEach(() => {
  state.label = "Note";
  state.plugins = [];
  state.groups = [];
  state.contributions = undefined;
  clearRegistry();
  registerComponents({ [NEW_MENU]: NewMenu });
  window.localStorage.clear();
});

describe("EntryList header", () => {
  it('says "New <singular>" in sentence case', async () => {
    renderWithProviders(<EntryList collectionSlug="notes" />);
    expect(
      await screen.findByRole("button", { name: "New note" })
    ).toBeVisible();
  });

  it("keeps a singular that is an acronym as written", async () => {
    state.label = "FAQ";
    renderWithProviders(<EntryList collectionSlug="notes" />);
    expect(
      await screen.findByRole("button", { name: "New FAQ" })
    ).toBeVisible();
  });

  it("shows no API button until it is turned on in Columns", async () => {
    const user = userEvent.setup();
    renderWithProviders(<EntryList collectionSlug="notes" />);
    await screen.findByRole("button", { name: "New note" });
    expect(screen.queryByRole("button", { name: "API" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Columns" }));
    const apiItem = await screen.findByRole("menuitemcheckbox", {
      name: "API button",
    });
    expect(apiItem).toHaveAttribute("aria-checked", "false");
    await user.click(apiItem);

    expect(await screen.findByRole("button", { name: "API" })).toBeVisible();
  });

  it("draws a plugin's block in the New button's place on the lists it names", async () => {
    state.contributions = replacingCreate(["notes"]);
    renderWithProviders(<EntryList collectionSlug="notes" />);
    expect(await screen.findByRole("button", { name: "New ▾" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "New note" })).toBeNull();
  });

  it("keeps the New button on a list the block does not name", async () => {
    state.contributions = replacingCreate(["posts"]);
    renderWithProviders(<EntryList collectionSlug="notes" />);
    expect(
      await screen.findByRole("button", { name: "New note" })
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "New ▾" })).toBeNull();
  });

  it("starts the trail at Content, then the group the menu lists it under, which is no link", async () => {
    state.groups = [
      {
        kind: "group",
        key: "blog",
        name: "Blog",
        items: [{ kind: "collection", slug: "notes" }],
      },
    ];
    renderWithProviders(<EntryList collectionSlug="notes" />);
    const trail = await screen.findByRole("navigation", { name: "Breadcrumb" });

    expect(
      within(trail)
        .getAllByRole("listitem")
        .map(item => item.textContent?.replace("/", "").trim())
    ).toEqual(["Content", "Blog", "Notes"]);
    // The group has no page of its own.
    expect(within(trail).queryByRole("link", { name: "Blog" })).toBeNull();
    expect(within(trail).queryByText(/Dashboard/)).toBeNull();
  });

  it("starts the trail at Content alone where the list is in no group", async () => {
    state.groups = [
      { kind: "collections", items: [{ kind: "collection", slug: "notes" }] },
    ];
    renderWithProviders(<EntryList collectionSlug="notes" />);
    const trail = await screen.findByRole("navigation", { name: "Breadcrumb" });

    expect(
      within(trail)
        .getAllByRole("listitem")
        .map(item => item.textContent?.replace("/", "").trim())
    ).toEqual(["Content", "Notes"]);
  });

  it("starts the trail at the plugin whose own entry lists the collection", async () => {
    state.plugins = [BUILDER];
    renderWithProviders(<EntryList collectionSlug="notes" />);
    const trail = await screen.findByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(trail).getByRole("link", { name: "Site Builder" })
    ).toHaveAttribute("href", "/admin/plugins/acme-builder/overview");
    expect(within(trail).queryByRole("link", { name: /Dashboard/ })).toBeNull();
  });

  it("starts the trail at Content where the plugin declares the collection and its entry leaves it out", async () => {
    state.plugins = [{ ...BUILDER, menu: [] }];
    renderWithProviders(<EntryList collectionSlug="notes" />);
    const trail = await screen.findByRole("navigation", { name: "Breadcrumb" });
    // Content, as every list its plugin's entry does not hold, and no link.
    expect(
      within(trail)
        .getAllByRole("listitem")
        .map(item => item.textContent?.replace("/", "").trim())
    ).toEqual(["Content", "Notes"]);
    expect(within(trail).queryByText(/Dashboard/)).toBeNull();
    expect(
      within(trail).queryByRole("link", { name: "Site Builder" })
    ).toBeNull();
  });
});

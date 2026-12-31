/**
 * Every core admin place is wired: for each one, the component that draws it
 * draws one contribution of each kind the place accepts, and with nothing
 * contributed draws as it did before.
 *
 * The hosts are a map typed over the catalogue's place ids, so a place added
 * to the catalogue without a host here fails to compile, naming the place. A
 * host is the component that draws its place (the page, or the part of it
 * that holds the place), rendered with the page tests' own stand-ins for
 * data, not the page's whole data path.
 *
 * Which kinds each place accepts is read from the catalogue, so a kind added
 * to a place is asked of its host too.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CORE_ADMIN_PLACES,
  type AdminContributionsMeta,
  type CoreAdminPlaceId,
} from "nextly/config";
import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFormContext } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "@admin/__tests__/utils";
import {
  HeaderTrail,
  HeaderTrailProvider,
} from "@admin/components/layout/header/HeaderTrail";
import { registerComponent } from "@admin/lib/plugins/component-registry";

const SIGNED_IN = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

// What the admin metadata delivers, set per case.
const meta = vi.hoisted(() => ({
  contributions: undefined as AdminContributionsMeta | undefined,
}));
// Stable across renders, as a query cache returns them.
const data = vi.hoisted(() => ({
  settings: { timezone: "UTC", dateFormat: "MM/DD/YYYY", timeFormat: "12h" },
  roles: { items: [] },
  userFields: { fields: [] },
  shownUser: {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Grace",
    email: "grace@example.com",
    isActive: true,
    roles: [],
  },
  entries: {
    items: [{ id: "p1", title: "First", status: "draft" }],
    meta: {
      total: 1,
      page: 1,
      limit: 25,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    },
  },
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ contributions: meta.contributions }),
}));
// The module's other exports stay real: the account page reads the person's
// interface language through the same query key.
vi.mock("@admin/hooks/useDashboardUser", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useDashboardUser")>()),
  useDashboardUser: () => ({ user: { id: SIGNED_IN }, isLoading: false }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => true,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const real =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  // Everything, as the product derives it for a super-admin.
  const capabilities = real.buildCapabilities([], true, undefined);
  return {
    // A reader allowed everything, whose answer is in.
    useCurrentUserPermissions: () => ({
      capabilities,
      hasPermission: () => true,
      canAccessCollection: () => true,
      knows: () => true,
      content: { isPlaceholder: false, hasAnswer: true },
      retry: vi.fn(),
    }),
  };
});
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));
vi.mock("@admin/hooks/useSearchParams", () => ({
  useSearchParams: () => ({}),
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

// The editors' document lock, autosave and banners, as the edit-place tests
// stand them in.
vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => ({
    offer: null,
    isResolved: true,
    dismiss: () => {},
    restore: () => {},
  }),
}));
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock(
  "@admin/components/features/versions/viewed-version-host",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/features/versions/viewed-version-host")
    >()),
    ViewedVersionBody: ({
      children,
      bannerSlot,
    }: {
      children?: ReactNode;
      bannerSlot?: HTMLElement | null;
    }) => {
      const banner = <p>version banner</p>;
      return (
        <>
          {bannerSlot ? createPortal(banner, bannerSlot) : banner}
          {children}
        </>
      );
    },
  })
);

// The dashboard's own two parts, as markers.
vi.mock("@admin/components/features/dashboard/WelcomeHeader", () => ({
  WelcomeHeader: () => <h1>Welcome, Ada</h1>,
}));
vi.mock("@admin/components/features/widgets/WidgetGrid", () => ({
  WidgetGrid: () => <section aria-label="Cards">the cards</section>,
}));

// The entry list's reads.
vi.mock("@admin/hooks/queries", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries")>()),
  useEntries: () => ({ data: data.entries, isLoading: false, error: null }),
  useBulkDeleteEntries: () => ({ mutate: vi.fn(), isPending: false }),
  useBulkUpdateEntries: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollection: () => ({
    data: {
      name: "posts",
      slug: "posts",
      label: "Posts",
      fields: [{ name: "title", type: "text", label: "Title" }],
    },
    isLoading: false,
  }),
}));

// Settings' reads.
vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: data.settings, isLoading: false }),
  useUpdateGeneralSettings: () => ({ mutate: vi.fn(), isPending: false }),
}));

// A user's edit page's reads, and its heavier parts as stand-ins.
vi.mock("@admin/hooks/useRouter", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useRouter")>()),
  useRouter: () => ({ route: { params: { id: OTHER } } }),
}));
vi.mock("@admin/hooks/queries/useUsers", () => ({
  useUser: () => ({
    data: data.shownUser,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useUpdateUser: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useRoles", () => ({
  useRoles: () => ({
    data: data.roles,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/queries/useUserFields", () => ({
  useUserFields: () => ({ data: data.userFields }),
}));
vi.mock("@admin/hooks/useLogout", () => ({ useLogout: () => vi.fn() }));
vi.mock("@admin/components/features/user-management/form-fields", () => ({
  UserFormFields: () => {
    const { register } = useFormContext();
    return <input aria-label="name" {...register("name")} />;
  },
}));
vi.mock("@admin/components/features/user-management/avatar-uploader", () => ({
  AvatarUploader: () => null,
}));
vi.mock("@admin/components/features/user-management/breadcrumbs", () => ({
  UserBreadcrumbs: () => null,
}));
vi.mock("@admin/components/features/users/UserCustomFields", () => ({
  UserCustomFields: () => null,
}));

// The sign-in form itself is not under test here, only where it stands.
vi.mock("@admin/components/features/auth-login", () => ({
  Login: () => <form aria-label="Sign in" />,
}));

import LoginPage from "@admin/pages/(auth)/login";
import DashboardPage from "@admin/pages/dashboard";
import AccountPage from "@admin/pages/dashboard/account";
import SettingsGeneralPage from "@admin/pages/dashboard/settings";
import EditUserPage from "@admin/pages/dashboard/users/edit";
import { EntryForm } from "@admin/components/features/entries/EntryForm/EntryForm";
import { EntryFormPlace } from "@admin/components/features/entries/EntryForm/EntryFormPlace";
import { EntryList } from "@admin/components/features/entries/EntryList/EntryList";
import {
  SingleForm,
  type SingleDocumentData,
  type SingleSchema,
} from "@admin/components/features/singles/SingleForm";

/** A contribution kind, as the catalogue lists what each place accepts. */
type Kind = (typeof CORE_ADMIN_PLACES)[CoreAdminPlaceId]["accepts"][number];

/**
 * The fixture component each kind's contribution draws, one per kind, each
 * marked as its own: one kind drawn cannot stand in for another, as a list's
 * column cell would for a list's missing block.
 */
const fixtureOf = (kind: Kind) => `@acme/hosts/admin#Fixture_${kind}`;
const KINDS = [
  ...new Set(
    Object.values(CORE_ADMIN_PLACES).flatMap(
      (place): readonly Kind[] => place.accepts
    )
  ),
];
for (const kind of KINDS) {
  registerComponent(fixtureOf(kind), ((props: { rows?: unknown }) => (
    <aside data-testid={`fixture-${kind}`}>
      {props.rows ? "fixture dialog" : "fixture part"}
    </aside>
  )) as never);
}

/** One contribution of `kind` at `place`, as the server delivers it. */
function contribution(kind: Kind): Record<string, unknown> {
  const base = {
    plugin: "@acme/hosts",
    id: `acme-hosts.${kind}`,
    kind,
    label: `Fixture ${kind}`,
  };
  if (kind === "rowAction" || kind === "bulkAction") {
    return { ...base, action: { open: fixtureOf(kind) } };
  }
  return { ...base, component: fixtureOf(kind) };
}

/**
 * One contribution of each kind the place accepts, after the place's own
 * parts of that kind, as the server sends a place's list: built-in markers
 * and contributions, in order.
 */
function contributeEveryKind(place: CoreAdminPlaceId): void {
  const accepts: readonly Kind[] = CORE_ADMIN_PLACES[place].accepts;
  const builtIns: Partial<Record<Kind, readonly string[]>> =
    CORE_ADMIN_PLACES[place].builtIns;
  meta.contributions = {
    [place]: Object.fromEntries(
      accepts.map(kind => [
        kind,
        [
          ...(builtIns[kind] ?? []).map(name => ({ builtIn: name })),
          contribution(kind),
        ],
      ])
    ),
  } as AdminContributionsMeta;
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>
        <HeaderTrailProvider>
          <HeaderTrail />
          {children}
        </HeaderTrailProvider>
      </ShortcutProvider>
    </QueryClientProvider>
  );
}

/** How each kind shows itself once its host has drawn it. */
const SHOWN: Record<Kind, () => Promise<void>> = {
  block: async () => {
    expect(
      (await screen.findAllByTestId("fixture-block")).length
    ).toBeGreaterThan(0);
  },
  tab: async () => {
    expect(
      await screen.findByRole("tab", { name: "Fixture tab" })
    ).toBeTruthy();
  },
  sidebarSection: async () => {
    expect(await screen.findByText("Fixture sidebarSection")).toBeTruthy();
  },
  column: async () => {
    expect(
      await screen.findByRole("columnheader", { name: "Fixture column" })
    ).toBeTruthy();
  },
  rowAction: async () => {
    const user = userEvent.setup();
    await user.click(
      screen.getAllByRole("button", { name: /^Actions for / })[0]!
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu).getByRole("menuitem", { name: "Fixture rowAction" })
    ).toBeTruthy();
    await user.keyboard("{Escape}");
  },
  bulkAction: async () => {
    const user = userEvent.setup();
    const table = within(screen.getByRole("table", { name: "Entries table" }));
    await user.click(table.getAllByRole("checkbox").slice(1)[0]!);
    const bar = within(screen.getByRole("region", { name: "Bulk actions" }));
    expect(
      bar.getByRole("button", { name: "Fixture bulkAction" })
    ).toBeTruthy();
  },
};

/** A place's host: what draws it, and the page's own part seen without one. */
interface PlaceHost {
  render: () => void;
  /** The page's own part, there with or without a contribution. */
  own: () => Promise<HTMLElement>;
}

const posts = {
  name: "posts",
  slug: "posts",
  label: "Posts",
  labels: { singular: "Post", plural: "Posts" },
  status: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "body", type: "text", label: "Body" },
  ],
} as never;
const post = { id: "p1", title: "Hello", body: "", status: "draft" } as never;
const homepage = {
  slug: "homepage",
  label: "Homepage",
  status: true,
  fields: [
    { type: "text", name: "title", label: "Title" },
    { type: "text", name: "heroTitle", label: "Hero Title" },
  ],
} as unknown as SingleSchema;
const homepageDocument = {
  id: "s1",
  updatedAt: "2026-01-01T00:00:00.000Z",
  title: "Homepage",
  heroTitle: "",
  status: "draft",
} as unknown as SingleDocumentData;

/** The host of every core place: a place without one fails to compile here. */
const PLACE_HOSTS: { [P in CoreAdminPlaceId]: PlaceHost } = {
  dashboard: {
    render: () => render(<DashboardPage />, { wrapper: Providers }),
    own: () => screen.findByRole("heading", { name: "Welcome, Ada" }),
  },
  account: {
    render: () => render(<AccountPage />, { wrapper: Providers }),
    // The page's own card: the person's profile form.
    own: () => screen.findByLabelText("Name"),
  },
  "collection.list": {
    render: () =>
      render(<EntryList collectionSlug="posts" />, { wrapper: Providers }),
    own: () => screen.findByRole("table", { name: "Entries table" }),
  },
  "collection.list.actions": {
    render: () =>
      render(<EntryList collectionSlug="posts" />, { wrapper: Providers }),
    // The list's New button, beside its title.
    own: () => screen.findByRole("button", { name: /^New / }),
  },
  "collection.edit": {
    render: () =>
      render(<EntryForm collection={posts} entry={post} mode="edit" />, {
        wrapper: Providers,
      }),
    own: () => screen.findByLabelText("Body"),
  },
  "single.edit": {
    render: () =>
      render(
        <SingleForm
          schema={homepage}
          document={homepageDocument}
          onSubmit={vi.fn()}
        />,
        { wrapper: Providers }
      ),
    own: () => screen.findByLabelText("Hero Title"),
  },
  "entry.form": {
    render: () =>
      render(
        <EntryFormPlace kind="collection" slug="posts" entryId="p1">
          <input aria-label="Fields" />
        </EntryFormPlace>,
        { wrapper: Providers }
      ),
    own: () => screen.findByLabelText("Fields"),
  },
  settings: {
    render: () => render(<SettingsGeneralPage />, { wrapper: Providers }),
    own: () => screen.findByRole("heading", { name: "General Settings" }),
  },
  "user.detail": {
    render: () => render(<EditUserPage />, { wrapper: Providers }),
    own: () => screen.findByRole("heading", { name: "Edit User" }),
  },
  login: {
    render: () => render(<LoginPage />, { wrapper: Providers }),
    own: () => screen.findByRole("form", { name: "Sign in" }),
  },
};

beforeEach(() => {
  meta.contributions = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("every core place's host", () => {
  for (const [place, host] of Object.entries(PLACE_HOSTS) as [
    CoreAdminPlaceId,
    PlaceHost,
  ][]) {
    const accepts: readonly Kind[] = CORE_ADMIN_PLACES[place].accepts;

    it(`${place}: draws one contribution of each kind it accepts (${accepts.join(", ")})`, async () => {
      contributeEveryKind(place);
      host.render();

      expect(await host.own()).toBeTruthy();
      for (const kind of accepts) await SHOWN[kind]();
    });

    it(`${place}: with nothing contributed, draws its own part and nothing more`, async () => {
      host.render();

      expect(await host.own()).toBeTruthy();
      expect(screen.queryByTestId(/^fixture-/)).toBeNull();
      expect(screen.queryByRole("tab", { name: "Fixture tab" })).toBeNull();
    });
  }
});

describe("the entry list's place", () => {
  it("lays out its own parts and a contributed block as one column, spaced by one gap", async () => {
    contributeEveryKind("collection.list");
    PLACE_HOSTS["collection.list"].render();

    const table = await screen.findByRole("table", { name: "Entries table" });
    const block = (await screen.findAllByTestId("fixture-block"))[0]!;
    const heading = screen.getByRole("heading", { level: 1 });
    const place = block.closest(".gap-8");
    expect(place?.className).toContain("flex-col");

    // The part of the place each sits in: its child of the place's column.
    const partOf = (element: Element): Element => {
      let node = element;
      while (node.parentElement !== place) node = node.parentElement!;
      return node;
    };
    const parts = [heading, block, table].map(partOf);
    // Three parts, not one: the gap stands between each.
    expect(new Set(parts).size).toBe(3);
    // The gap is the only space: the header keeps no margin of its own.
    expect(parts[0]!.className).not.toMatch(/\bmb-/);
  });
});

/**
 * The signed-in person's own Account settings: its sections in order, their
 * profile and interface language, saved through `/me`, the held places drawn
 * only with content, and the account place's blocks and tabs around Profile.
 */
import userEvent from "@testing-library/user-event";
import type { AdminContributionsMeta } from "nextly/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import { AdminI18nProvider } from "@admin/context/providers/AdminI18nProvider";
import { registerComponent } from "@admin/lib/plugins/component-registry";

import type { AccountHeldSections } from "./account-held-sections";

/** The signed-in person as `/me` holds them, what was written, and the place. */
const state = vi.hoisted(() => ({
  me: {
    id: "u1",
    name: "Ada",
    email: "ada@example.com",
    image: null as string | null,
    interfaceLanguage: null as string | null,
  },
  written: [] as Array<[string, unknown]>,
  contributions: undefined as AdminContributionsMeta | undefined,
  /** The permissions the signed-in person holds. */
  held: ["read-media"] as string[],
  /** The installed plugins, whose catalogs add interface languages. */
  plugins: [] as Array<{
    name: string;
    translations: Record<string, Record<string, string>>;
  }>,
  /**
   * The next save waits on this before it answers, and fails as it fails,
   * as a slow or lost connection would.
   */
  hold: null as Promise<void> | null,
  /** What the page's held places hold. */
  sections: { password: null, notifications: null } as AccountHeldSections,
}));

/** A plugin with French strings, so French is an interface language too. */
const FRENCH_PLUGIN = {
  name: "@acme/shop",
  translations: {
    en: { "acme-shop.cart.title": "Cart" },
    fr: { "acme-shop.cart.title": "Panier" },
  },
};

vi.mock("@admin/hooks/useApi", () => ({
  useApi: () => ({
    api: {
      protected: {
        get: async () => ({ ...state.me }),
        // As `/me` writes: only the fields the body names.
        patch: async (
          path: string,
          body: {
            name?: string;
            image?: string;
            interfaceLanguage?: string | null;
          }
        ) => {
          if (state.hold) {
            const hold = state.hold;
            state.hold = null;
            await hold;
          }
          state.written.push([path, body]);
          state.me = {
            ...state.me,
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.image !== undefined ? { image: body.image } : {}),
            ...(body.interfaceLanguage !== undefined
              ? { interfaceLanguage: body.interfaceLanguage }
              : {}),
          };
          return { message: "Profile updated.", item: {} };
        },
      },
    },
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({
    contributions: state.contributions,
    plugins: state.plugins,
  }),
}));
// Signed in, as the page only ever is.
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isSetup: true, isAuthenticated: true } }),
}));
vi.mock("./account-held-sections", () => ({
  get ACCOUNT_HELD_SECTIONS() {
    return state.sections;
  },
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@admin/components/ui/toaster", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui/toaster")>()),
  toast,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => state.held.includes(slug),
  }),
}));
// The picker itself is tested where it is written; here only what the page
// tells it.
vi.mock("@admin/components/features/media-library/MediaPickerDialog", () => ({
  MediaPickerDialog: ({
    open,
    allowCreate = true,
  }: {
    open: boolean;
    allowCreate?: boolean;
  }) =>
    open ? (
      <div data-testid="media-picker" data-allow-create={String(allowCreate)} />
    ) : null,
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));

import AccountPage from ".";

/** The page as the admin draws it: inside the interface-language provider. */
function renderPage() {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
  return render(
    <AdminI18nProvider signedIn>
      <AccountPage />
    </AdminI18nProvider>
  );
}

const BLOCK = "@acme/a/admin#AccountBlock";
const TAB = "@acme/a/admin#AccountTab";
registerComponent(BLOCK, ((props: { context?: unknown }) => (
  <pre data-testid="account-block">{JSON.stringify(props.context)}</pre>
)) as never);
registerComponent(TAB, () => <p>plugin tab body</p>);

afterEach(() => {
  state.me = {
    id: "u1",
    name: "Ada",
    email: "ada@example.com",
    image: null,
    interfaceLanguage: null,
  };
  state.written = [];
  state.contributions = undefined;
  state.held = ["read-media"];
  state.plugins = [];
  state.hold = null;
  state.sections = { password: null, notifications: null };
  toast.error.mockReset();
  vi.restoreAllMocks();
});

/** The page's own card: the form holding the person's profile. */
async function profileForm(): Promise<HTMLElement> {
  const name = await screen.findByLabelText("Name");
  return name.closest("form")!;
}

/** The Profile section: the labelled card holding the profile's form. */
async function profileSection(): Promise<HTMLElement> {
  return (await profileForm()).closest("section")!;
}

/** The page's sections' names, top to bottom. */
function sectionNames(): string[] {
  return Array.from(
    document.querySelectorAll("section[aria-labelledby]"),
    section =>
      document.getElementById(section.getAttribute("aria-labelledby") ?? "")
        ?.textContent ?? ""
  );
}

/** The Language section's list of interface languages. */
function languageField(): HTMLElement {
  return screen.getByRole("combobox", { name: "Interface language" });
}

/** Open the list, and read its choices top to bottom with the one chosen. */
async function openLanguages(
  user: ReturnType<typeof userEvent.setup>
): Promise<{ names: string[]; chosen: string[] }> {
  await user.click(languageField());
  const options = await screen.findAllByRole("option");
  return {
    names: options.map(option => option.textContent ?? ""),
    chosen: options
      .filter(option => option.getAttribute("aria-selected") === "true")
      .map(option => option.textContent ?? ""),
  };
}

/** A save the test lets finish, or fail, when it chooses. */
function heldSave(): { release: () => void; fail: (error: Error) => void } {
  let release = () => {};
  let fail: (error: Error) => void = () => {};
  state.hold = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { release, fail };
}

describe("Account settings", () => {
  it("is titled Account settings, and its trail is that name alone", async () => {
    renderPage();
    await profileForm();

    expect(
      screen.getByRole("heading", { level: 1, name: "Account settings" })
    ).toBeTruthy();
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(trail)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Account settings"]);
  });

  it("shows Profile, Password, Language and Notifications in that order, once each has content", async () => {
    state.plugins = [FRENCH_PLUGIN];
    state.sections = {
      password: () => <p>password form</p>,
      notifications: () => <p>notification settings</p>,
    };
    renderPage();
    await profileForm();
    await screen.findByRole("combobox", { name: "Interface language" });

    expect(sectionNames()).toEqual([
      "Profile",
      "Password",
      "Language",
      "Notifications",
    ]);
    // Each held place draws what it was given, under its own heading.
    expect(
      within(screen.getByRole("region", { name: "Password" })).getByText(
        "password form"
      )
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Notifications" })).getByText(
        "notification settings"
      )
    ).toBeTruthy();
    // Profile holds the name, the avatar and the email.
    const profile = screen.getByRole("region", { name: "Profile" });
    expect(within(profile).getByLabelText("Name")).toBeTruthy();
    expect(within(profile).getByLabelText("Email")).toBeTruthy();
    expect(within(profile).getByText("ada@example.com")).toBeTruthy();
  });

  it("draws no Password or Notifications heading while neither has content", async () => {
    state.plugins = [FRENCH_PLUGIN];
    renderPage();
    await profileForm();
    await screen.findByRole("combobox", { name: "Interface language" });

    expect(sectionNames()).toEqual(["Profile", "Language"]);
    expect(screen.queryByText("Password")).toBeNull();
    expect(screen.queryByText("Notifications")).toBeNull();
  });

  it("draws Notifications alone of the held places when only it has content", async () => {
    state.sections = {
      password: null,
      notifications: () => <p>notification settings</p>,
    };
    renderPage();
    await profileForm();

    expect(sectionNames()).toEqual(["Profile", "Notifications"]);
  });
});

describe("Account settings' Language", () => {
  it("is hidden while the admin offers one interface language and none other is stored", async () => {
    renderPage();
    await profileForm();
    // The page has settled: the stored language was read with the profile.
    await waitFor(() => expect(sectionNames()).toEqual(["Profile"]));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Language")).toBeNull();
  });

  it("is hidden too when the one stored is the admin's only language", async () => {
    state.me = { ...state.me, interfaceLanguage: "en" };
    renderPage();
    await profileForm();
    expect(sectionNames()).toEqual(["Profile"]);
  });

  it("is shown with one interface language when the person has stored another", async () => {
    // Its plugin removed, say: the admin falls back, and the page still shows
    // what is stored, chosen and marked, which returns if the catalog does.
    state.me = { ...state.me, interfaceLanguage: "de" };
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("combobox", { name: "Interface language" });

    expect(languageField().textContent).toBe("Deutsch (not available)");
    expect(await openLanguages(user)).toEqual({
      names: ["Follow the browser", "Deutsch (not available)", "English"],
      chosen: ["Deutsch (not available)"],
    });
  });

  it("offers Follow the browser first, then every catalog's language, each named in itself", async () => {
    state.plugins = [FRENCH_PLUGIN];
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("combobox", { name: "Interface language" });

    expect(languageField().textContent).toBe("Follow the browser");
    expect(await openLanguages(user)).toEqual({
      names: ["Follow the browser", "English", "Français"],
      chosen: ["Follow the browser"],
    });
    expect(
      screen.getByRole("option", { name: "Français" }).getAttribute("lang")
    ).toBe("fr");
  });

  it("saves the choice through /me, showing it chosen while it saves", async () => {
    state.plugins = [FRENCH_PLUGIN];
    const save = heldSave();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("combobox", { name: "Interface language" });

    await openLanguages(user);
    await user.click(screen.getByRole("option", { name: "Français" }));

    // Under way: the choice made shows, not the one stored before it.
    await waitFor(() => expect(languageField().textContent).toBe("Français"));
    expect(state.me.interfaceLanguage).toBeNull();
    save.release();
    await waitFor(() =>
      expect(state.written).toEqual([["/me", { interfaceLanguage: "fr" }]])
    );
    // Read back from the server: the stored language is the one chosen.
    await waitFor(() => expect(state.me.interfaceLanguage).toBe("fr"));
    expect(languageField().textContent).toBe("Français");
  });

  it("following the browser again clears the stored language", async () => {
    state.plugins = [FRENCH_PLUGIN];
    state.me = { ...state.me, interfaceLanguage: "fr" };
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("combobox", { name: "Interface language" });

    await openLanguages(user);
    await user.click(
      screen.getByRole("option", { name: "Follow the browser" })
    );

    await waitFor(() =>
      expect(state.written).toEqual([["/me", { interfaceLanguage: null }]])
    );
  });

  it("tells the person when the choice could not be saved, and goes back to what is stored", async () => {
    state.plugins = [FRENCH_PLUGIN];
    const save = heldSave();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("combobox", { name: "Interface language" });

    await openLanguages(user);
    await user.click(screen.getByRole("option", { name: "Français" }));
    await waitFor(() => expect(languageField().textContent).toBe("Français"));
    save.fail(new Error("The connection was lost."));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Your interface language could not be saved.",
        { description: "The connection was lost." }
      )
    );
    expect(state.written).toEqual([]);
    await waitFor(() =>
      expect(languageField().textContent).toBe("Follow the browser")
    );
  });
});

describe("the account page", () => {
  it("with no contributions the page draws as before", async () => {
    render(<AccountPage />);

    // No strip: the page's sections form one column straight in the page
    // container, after the page's heading, Profile first.
    const profile = await profileSection();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(profile.parentElement?.parentElement).toBe(
      screen.getByTestId("page-container")
    );
    expect(profile.parentElement?.firstElementChild).toBe(profile);
  });

  it("draws the profile and the place's contributions", async () => {
    state.contributions = {
      account: {
        block: [
          { builtIn: "profile" },
          {
            plugin: "@acme/a",
            id: "acme-a.account-block",
            kind: "block",
            component: BLOCK,
          },
        ],
        tab: [
          {
            plugin: "@acme/a",
            id: "acme-a.account-tab",
            kind: "tab",
            label: "Security",
            component: TAB,
          },
        ],
      },
    };
    render(<AccountPage />);

    const profile = await profileSection();
    const block = screen.getByTestId("account-block");
    // The block stands in the wrapper that keeps its own form's submit its own.
    expect(profile.nextElementSibling).toBe(block.parentElement);
    expect(JSON.parse(block.textContent ?? "")).toEqual({ userId: "u1" });
    const tabs = within(screen.getByRole("tablist"))
      .getAllByRole("tab")
      .map(tab => tab.textContent);
    expect(tabs).toEqual(["General", "Security"]);
  });

  it("a plugin's tab shows in place of every section of the page's own tab", async () => {
    state.plugins = [FRENCH_PLUGIN];
    state.sections = {
      password: null,
      notifications: () => <p>notification settings</p>,
    };
    state.contributions = {
      account: {
        tab: [
          {
            plugin: "@acme/a",
            id: "acme-a.account-tab",
            kind: "tab",
            label: "Security",
            component: TAB,
          },
        ],
      },
    };
    const user = userEvent.setup();
    renderPage();
    await profileForm();
    const language = await screen.findByRole("region", { name: "Language" });
    // The positive control: on the page's own tab, its sections show.
    expect(language).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Security" }));

    expect(await screen.findByText("plugin tab body")).toBeVisible();
    // Every section of the page's own tab is still there, hidden with it.
    expect(sectionNames()).toEqual(["Profile", "Language", "Notifications"]);
    for (const section of document.querySelectorAll(
      "section[aria-labelledby]"
    )) {
      expect(section).not.toBeVisible();
    }
  });

  it("shows the email for reading only", async () => {
    render(<AccountPage />);

    const email = (await screen.findByLabelText("Email")) as HTMLInputElement;
    expect(email.value).toBe("ada@example.com");
    expect(email.readOnly).toBe(true);
  });

  it("saves the name through /me, and shows what was stored", async () => {
    const user = userEvent.setup();
    render(<AccountPage />);

    const name = await screen.findByLabelText("Name");
    const save = screen.getByRole("button", { name: "Save changes" });
    // Nothing to save until something differs from what is stored.
    expect(save).toBeDisabled();

    await user.clear(name);
    await user.type(name, "  Ada Lovelace ");
    await user.click(save);

    await waitFor(() =>
      expect(state.written).toEqual([["/me", { name: "Ada Lovelace" }]])
    );
    // Read again after the save: the form shows the stored, trimmed name.
    await waitFor(() =>
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
        "Ada Lovelace"
      )
    );
  });

  it("saves a name edit without resending an avatar it did not change", async () => {
    // An avatar address stored before `/me` held it to 255 characters: a
    // save that resent it would be refused, though only the name changed.
    const longImage = `https://cdn.example.com/${"a".repeat(300)}.png`;
    state.me = { ...state.me, image: longImage };
    const user = userEvent.setup();
    render(<AccountPage />);

    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Ada Lovelace");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(state.written).toEqual([["/me", { name: "Ada Lovelace" }]])
    );
    expect(state.me.image).toBe(longImage);
  });

  it("offers no save for an empty name", async () => {
    const user = userEvent.setup();
    render(<AccountPage />);

    await user.clear(await screen.findByLabelText("Name"));

    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(screen.getByText("Enter your name.")).toBeTruthy();
    expect(state.written).toEqual([]);
  });

  it("offers the avatar picker only to a reader of media, who can open it", async () => {
    // The picker lists the media library, which a person without
    // `read-media` is refused: they are not offered a picker that would fail,
    // and can still remove the avatar they have.
    state.held = [];
    state.me = { ...state.me, image: "https://cdn.example.com/ada.png" };
    const { unmount } = render(<AccountPage />);
    await screen.findByLabelText("Name");
    expect(
      screen.getByRole("button", { name: "Change avatar" })
    ).toBeDisabled();
    // Removing their own avatar reads nothing from the library, so it stays.
    expect(
      screen.getByRole("button", { name: "Remove avatar" })
    ).not.toBeDisabled();
    unmount();

    state.held = ["read-media"];
    render(<AccountPage />);
    await screen.findByLabelText("Name");
    expect(
      screen.getByRole("button", { name: "Change avatar" })
    ).not.toBeDisabled();
  });

  it("holds the name to what the users table stores", async () => {
    const user = userEvent.setup();
    render(<AccountPage />);

    const name = (await screen.findByLabelText("Name")) as HTMLInputElement;
    await user.clear(name);
    await user.type(name, "a".repeat(300));

    // Typing stops at the column's width, so the save never sends more.
    expect(name.value).toHaveLength(255);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(state.written).toHaveLength(1));
    expect((state.written[0]?.[1] as { name: string }).name).toHaveLength(255);
  });

  it("offers uploading in the avatar picker only to someone who may create media", async () => {
    const user = userEvent.setup();
    state.held = ["read-media"];
    const { unmount } = render(<AccountPage />);
    await user.click(
      await screen.findByRole("button", { name: "Change avatar" })
    );
    expect(screen.getByTestId("media-picker").dataset.allowCreate).toBe(
      "false"
    );
    unmount();

    state.held = ["read-media", "create-media"];
    render(<AccountPage />);
    await user.click(
      await screen.findByRole("button", { name: "Change avatar" })
    );
    expect(screen.getByTestId("media-picker").dataset.allowCreate).toBe("true");
  });
});

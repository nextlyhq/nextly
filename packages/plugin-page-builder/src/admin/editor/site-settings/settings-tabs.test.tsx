// @vitest-environment jsdom
/**
 * The Settings screen's tabs, drawn alike by the admin's Settings page and the
 * builder's dialog: General, Fonts, Screen sizes and Code, in that order, each with
 * one way to save; Screen sizes with the breakpoint editor's own Save; Code
 * with the site's code, and the CSS variable prefix inside a closed
 * "For developers" part.
 *
 * The dialog asks before it closes over a tab's draft, General's included.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteSettingsRead } from "../../../library-contract";
import { askedSettingsTab } from "../../settings/settings-address";

const SET = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
  container: [],
};

const READ: SiteSettingsRead = {
  mayManageSite: true,
  mayChooseDefaultLayout: true,
  defaultLayout: null,
  breakpoints: SET,
  layouts: [],
  prefix: { current: "--site-" },
};

const refetch = vi.fn();

// General reads its own routes and is tested on its own; here it says
// whether it holds a draft, as it does once a choice is made.
let generalEditing = false;
let generalSaving = false;
vi.mock("../../settings/general-tab", () => ({
  GeneralTab: ({
    onEditingChange,
    onSavingChange,
  }: {
    onEditingChange?: (editing: boolean) => void;
    onSavingChange?: (saving: boolean) => void;
  }): JSX.Element => {
    useEffect(() => onEditingChange?.(generalEditing), [onEditingChange]);
    useEffect(() => onSavingChange?.(generalSaving), [onSavingChange]);
    return <p>General's choices</p>;
  },
}));

/** What the site's settings read answers. */
let read: SiteSettingsRead;

// The site's code is tested on its own (`site-code-settings.test`).
vi.mock("./site-code-settings", () => ({
  SiteCodeSection: (): JSX.Element => <section aria-label="Site code" />,
}));

// Whether this person may change the site's design, which the Fonts tab is
// shown by; the other tabs follow the site settings read's own answer.
let mayChangeDesign = true;
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (action: string) =>
    action === "update-site-style" ||
    action === "edit-page-builder-design-system"
      ? mayChangeDesign
      : false,
}));

// The Fonts tab reads the site's fonts through its own client and is tested
// on its own (`fonts-tab.test`); here it says only that it is drawn.
// The Fonts tab is tested on its own. Here it is a region, and in one test it
// opens a menu, to show where Settings draws what its tabs open.
let fontsTabOpensMenu = false;
vi.mock("../../fonts/fonts-tab", async () => {
  const {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
  } = await import("@nextlyhq/ui");
  return {
    SiteFontsTab: (): JSX.Element => (
      <section aria-label="Site fonts">
        {fontsTabOpensMenu ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger>Add font</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>Upload a font file</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </section>
    ),
  };
});

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: () => ({
    data: read,
    pending: false,
    error: null,
    fetching: false,
    refetch,
  }),
  readPluginRoute: async () => undefined,
  writePluginRoute: async () => undefined,
}));

const { SiteSettingsDialog, SiteSettingsTabs } = await import(
  "./settings-site"
);
const { usePluginRoute } = await import("@nextlyhq/plugin-sdk/admin");

/** A guard that guards nothing, as a screen with nothing to close has. */
const NO_GUARD = {
  setEditing: () => {},
  setSaving: () => {},
  setEditingCode: () => {},
  setSavingCode: () => {},
  setEditingGeneral: () => {},
  setSavingGeneral: () => {},
};

const breakpoints = {
  value: SET,
  onSave: vi.fn(async () => undefined),
  status: "ready" as const,
  refresh: vi.fn(),
};

/** The tabs as the Settings page draws them at an address with this query. */
function Tabs({ search = "" }: { search?: string }): JSX.Element {
  const site = usePluginRoute<SiteSettingsRead>({
    plugin: "@nextlyhq/plugin-page-builder",
    path: "/site/settings",
  });
  const asked = askedSettingsTab(search);
  return (
    <SiteSettingsTabs
      site={site}
      breakpoints={breakpoints}
      onShown={() => {}}
      guard={NO_GUARD}
      {...(asked === undefined ? {} : { initialTab: asked })}
      onClose={() => {}}
    />
  );
}

beforeEach(() => {
  fontsTabOpensMenu = false;
  mayChangeDesign = true;
  generalEditing = false;
  generalSaving = false;
  read = READ;
});
afterEach(cleanup);

describe("the Settings screen's tabs", () => {
  it("offers General, Fonts, Screen sizes and Code, opening on General", () => {
    render(<Tabs />);
    const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent)).toEqual([
      "General",
      "Fonts",
      "Screen sizes",
      "Code",
    ]);
    expect(screen.getByRole("tab", { name: "General" })).toHaveProperty(
      "ariaSelected",
      "true"
    );
    expect(screen.getByText("General's choices")).toBeTruthy();
  });

  it("keeps the site's fonts on their own tab", async () => {
    render(<Tabs />);
    expect(screen.queryByRole("region", { name: "Site fonts" })).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Fonts" }));
    expect(screen.getByRole("region", { name: "Site fonts" })).toBeTruthy();
  });

  it("draws Fonts only once its tab is opened, and keeps it drawn after", async () => {
    render(<Tabs />);
    // Long enough for a part fetched on mount to arrive and be drawn.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    // Not drawn while hidden either: a drawn Fonts tab reads the site's
    // fonts and their uses whether or not anyone looks at it.
    expect(
      screen.queryByRole("region", { name: "Site fonts", hidden: true })
    ).toBeNull();

    await userEvent.click(screen.getByRole("tab", { name: "Fonts" }));
    expect(
      await screen.findByRole("region", { name: "Site fonts" })
    ).toBeTruthy();
    // Back on General, Fonts stays drawn, hidden, so what it holds stays.
    await userEvent.click(screen.getByRole("tab", { name: "General" }));
    expect(screen.queryByRole("region", { name: "Site fonts" })).toBeNull();
    expect(
      screen.getByRole("region", { name: "Site fonts", hidden: true })
    ).toBeTruthy();
  });

  it("shows someone who may change only the design just Fonts, open on it", async () => {
    read = { ...READ, mayManageSite: false, breakpoints: null };
    render(<Tabs />);
    const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent)).toEqual(["Fonts"]);
    expect(screen.getByRole("tab", { name: "Fonts" })).toHaveProperty(
      "ariaSelected",
      "true"
    );
    // Waited for: Fonts is loaded when first opened.
    expect(
      await screen.findByRole("region", { name: "Site fonts" })
    ).toBeTruthy();
    expect(screen.queryByText("General's choices")).toBeNull();
    expect(screen.queryByRole("region", { name: "Site code" })).toBeNull();
  });

  it("shows someone who may manage the site but not its design every tab but Fonts", () => {
    mayChangeDesign = false;
    render(<Tabs />);
    const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent)).toEqual([
      "General",
      "Screen sizes",
      "Code",
    ]);
    expect(screen.queryByRole("region", { name: "Site fonts" })).toBeNull();
  });

  it("never shows a tab its address names to someone it isn't for, and opens on the first they see", async () => {
    const shownAt = (search: string) => {
      const { unmount } = render(<Tabs search={search} />);
      const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
      const answer = {
        tabs: tabs.map(tab => tab.textContent),
        open: tabs
          .filter(tab => tab.getAttribute("aria-selected") === "true")
          .map(tab => tab.textContent),
        fonts: screen.queryByRole("region", { name: "Site fonts" }) !== null,
        code: screen.queryByRole("region", { name: "Site code" }) !== null,
      };
      unmount();
      return answer;
    };
    // The control: someone they are for lands on each.
    // Waited for, as Code and Fonts are loaded when first opened; loaded, they
    // would draw at once below if they were shown.
    for (const [tab, name] of [
      ["code", "Site code"],
      ["fonts", "Site fonts"],
    ]) {
      render(<Tabs search={`?tab=${tab}`} />);
      expect(await screen.findByRole("region", { name })).toBeTruthy();
      cleanup();
    }
    expect(shownAt("?tab=code")).toMatchObject({ open: ["Code"], code: true });

    read = { ...READ, mayManageSite: false, breakpoints: null };
    expect(shownAt("?tab=code")).toEqual({
      tabs: ["Fonts"],
      open: ["Fonts"],
      fonts: true,
      code: false,
    });

    mayChangeDesign = false;
    read = READ;
    expect(shownAt("?tab=fonts")).toEqual({
      tabs: ["General", "Screen sizes", "Code"],
      open: ["General"],
      fonts: false,
      code: false,
    });
  });

  it("tells someone who may change neither that the settings aren't theirs", () => {
    mayChangeDesign = false;
    read = { ...READ, mayManageSite: false, breakpoints: null };
    render(<Tabs />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      screen.getByText(
        "Only people who manage the site can change its settings."
      )
    ).toBeTruthy();
  });

  it("marks as selected only the tab that is open, by click and by arrow key alike", async () => {
    render(<Tabs />);
    // The selected underline is the trigger's `data-state="active"` style,
    // so the tab that is open carries it and aria-selected, and no other.
    const selected = (): string[] =>
      within(screen.getByRole("tablist"))
        .getAllByRole("tab")
        .filter(
          tab =>
            tab.getAttribute("aria-selected") === "true" &&
            tab.getAttribute("data-state") === "active"
        )
        .map(tab => tab.textContent ?? "");
    const inactive = (): number =>
      within(screen.getByRole("tablist"))
        .getAllByRole("tab")
        .filter(tab => tab.getAttribute("data-state") === "inactive").length;
    expect(selected()).toEqual(["General"]);
    await userEvent.click(screen.getByRole("tab", { name: "Screen sizes" }));
    expect(selected()).toEqual(["Screen sizes"]);
    expect(inactive()).toBe(3);
    expect(screen.getByRole("tabpanel", { name: "Screen sizes" })).toBeTruthy();
    await userEvent.keyboard("{ArrowRight}");
    expect(selected()).toEqual(["Code"]);
    expect(inactive()).toBe(3);
    expect(screen.getByRole("tabpanel", { name: "Code" })).toBeTruthy();
  });

  it("keeps the screen sizes on their own tab, saved with the editor's own Save", async () => {
    render(<Tabs />);
    expect(
      screen.queryByRole("button", { name: "Edit screen sizes" })
    ).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Screen sizes" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Edit screen sizes" })
    );
    expect(
      screen.getByRole("button", { name: "Save screen sizes" })
    ).toBeTruthy();
  });

  it("describes each screen size as the device buttons do, under one sentence", async () => {
    render(<Tabs />);
    await userEvent.click(screen.getByRole("tab", { name: "Screen sizes" }));
    const tab = screen.getByRole("tabpanel", { name: "Screen sizes" });
    expect(
      within(tab).getByText("The widths at which your styles can change.")
    ).toBeTruthy();
    expect(
      within(tab)
        .getAllByRole("listitem")
        .map(row => row.textContent)
    ).toEqual(["Desktop · 1025px and wider", "Tablet · up to 1024px"]);
  });

  it("keeps the CSS variable prefix in a closed For developers part of Code", async () => {
    render(<Tabs />);
    await userEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect(
      await screen.findByRole("region", { name: "Site code" })
    ).toBeTruthy();
    const summary = screen.getByText("For developers");
    const part = summary.closest("details");
    expect(part).not.toBeNull();
    // Closed: the prefix is inside it, out of sight until it is opened.
    expect(part?.open).toBe(false);
    const prefix = screen.getByText("--site-", { exact: false });
    expect(part?.contains(prefix)).toBe(true);

    await userEvent.click(summary);
    expect(part?.open).toBe(true);
  });
});

describe("Settings in the builder", () => {
  it("is titled Settings and asks before closing over General's draft", async () => {
    generalEditing = true;
    const onOpenChange = vi.fn();
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={onOpenChange}
          site={site}
          breakpoints={breakpoints}
        />
      );
    }
    render(<Host />);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    await userEvent.keyboard("{Escape}");
    expect(
      await screen.findByRole("alertdialog", { name: "Discard your changes?" })
    ).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(dialog).toBeTruthy();
  });

  it("closes again once the tabs are gone, even if a save was in flight when they went", async () => {
    generalSaving = true;
    const onOpenChange = vi.fn();
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={onOpenChange}
          site={site}
          breakpoints={breakpoints}
        />
      );
    }
    const { rerender } = render(<Host />);
    // The permissions go away while General saves: the tabs give way to
    // the line saying so, and their save can no longer say it ended.
    mayChangeDesign = false;
    read = { ...READ, mayManageSite: false };
    rerender(<Host />);
    expect(
      screen.getByText(
        "Only people who manage the site can change its settings."
      )
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("closes again once General is gone mid-save, though Fonts stays", async () => {
    generalSaving = true;
    const onOpenChange = vi.fn();
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={onOpenChange}
          site={site}
          breakpoints={breakpoints}
        />
      );
    }
    const { rerender } = render(<Host />);
    // The site permission goes; the design one stays, so Fonts is left.
    read = { ...READ, mayManageSite: false, breakpoints: null };
    rerender(<Host />);
    expect(
      within(screen.getByRole("tablist"))
        .getAllByRole("tab")
        .map(tab => tab.textContent)
    ).toEqual(["Fonts"]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("opens on Fonts when asked, and on the first tab shown when the one asked for isn't", () => {
    function Host({ tab }: { tab: "fonts" | "screenSizes" }): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={() => {}}
          site={site}
          breakpoints={breakpoints}
          initialTab={tab}
        />
      );
    }
    const { unmount } = render(<Host tab="fonts" />);
    expect(screen.getByRole("tab", { name: "Fonts" })).toHaveProperty(
      "ariaSelected",
      "true"
    );
    unmount();
    read = { ...READ, mayManageSite: false, breakpoints: null };
    render(<Host tab="screenSizes" />);
    expect(screen.getByRole("tab", { name: "Fonts" })).toHaveProperty(
      "ariaSelected",
      "true"
    );
  });

  it("says when a change reaches the live site, by the tab shown", async () => {
    const SAVED = /Changes apply to the live site when you save them\./;
    const PUBLISHED = /Font changes wait until you publish design changes\./;
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={() => {}}
          site={site}
          breakpoints={breakpoints}
        />
      );
    }
    const user = userEvent.setup();
    const { unmount } = render(<Host />);
    expect(screen.getByText(SAVED)).toBeTruthy();
    expect(screen.queryByText(PUBLISHED)).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Fonts" }));
    expect(screen.getByText(PUBLISHED)).toBeTruthy();
    expect(screen.queryByText(SAVED)).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Code" }));
    expect(screen.getByText(SAVED)).toBeTruthy();
    unmount();
    // Someone shown only Fonts, though General was asked for.
    read = { ...READ, mayManageSite: false, breakpoints: null };
    render(<Host />);
    expect(screen.getByText(PUBLISHED)).toBeTruthy();
  });

  it("draws the editor's own preferences apart from the site's, on every tab and for anyone", async () => {
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={() => {}}
          site={site}
          breakpoints={breakpoints}
          preferences={<p>The shortcuts switch</p>}
        />
      );
    }
    const { rerender } = render(<Host />);
    const mine = (): HTMLElement =>
      screen.getByRole("region", { name: "Only for you" });
    expect(within(mine()).getByText("The shortcuts switch")).toBeTruthy();
    // Not inside a tab: the same on Screen sizes as on General.
    expect(screen.getByRole("tabpanel").contains(mine())).toBe(false);
    await userEvent.click(screen.getByRole("tab", { name: "Screen sizes" }));
    expect(within(mine()).getByText("The shortcuts switch")).toBeTruthy();
    // Someone who may not change the site still has their own preferences.
    read = { ...READ, mayManageSite: false };
    rerender(<Host />);
    expect(within(mine()).getByText("The shortcuts switch")).toBeTruthy();
  });

  it("draws no preferences part where the host hands none", () => {
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={() => {}}
          site={site}
          breakpoints={breakpoints}
        />
      );
    }
    render(<Host />);
    expect(screen.queryByRole("region", { name: "Only for you" })).toBeNull();
  });

  it("draws a menu a tab opens on a layer of its own beside the dialog, so it is not behind it", async () => {
    fontsTabOpensMenu = true;
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={() => {}}
          site={site}
          breakpoints={breakpoints}
          initialTab="fonts"
        />
      );
    }
    render(<Host />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add font" })
    );
    const item = await screen.findByRole("menuitem", {
      name: "Upload a font file",
    });
    const layer = document.querySelector("[data-settings-overlays]");
    expect(layer).not.toBeNull();
    expect(layer?.contains(item)).toBe(true);
    // Beside the dialog, not inside it: the layer's own place is above it.
    expect(screen.getByRole("dialog").contains(layer)).toBe(false);
    // Escape closes the menu and hands focus back to its button, inside
    // the dialog, which stays open.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    const button = screen.getByRole("button", { name: "Add font" });
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(screen.getByRole("dialog").contains(button)).toBe(true);
  });

  it("stays open when a toast's button is pressed, and closes for a press elsewhere outside it", async () => {
    const onOpenChange = vi.fn();
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <>
          <SiteSettingsDialog
            open
            onOpenChange={onOpenChange}
            site={site}
            breakpoints={breakpoints}
          />
          {/* A toast's Undo, beside the dialog as the admin draws toasts. */}
          <section data-sonner-toaster="">
            <button type="button">Undo</button>
          </section>
          <p data-testid="elsewhere">Elsewhere</p>
        </>
      );
    }
    render(<Host />);
    // The dialog listens for presses outside it from the next tick on.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    // The open dialog turns pointer events off around it; a press is made
    // as a pointer makes one all the same.
    const press = userEvent.setup({ pointerEventsCheck: 0 });
    await press.click(screen.getByText("Undo"));
    expect(onOpenChange).not.toHaveBeenCalled();
    await press.click(screen.getByTestId("elsewhere"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("opens on the tab it is asked for", () => {
    function Host(): JSX.Element {
      const site = usePluginRoute<SiteSettingsRead>({
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/settings",
      });
      return (
        <SiteSettingsDialog
          open
          onOpenChange={() => {}}
          site={site}
          breakpoints={breakpoints}
          initialTab="screenSizes"
        />
      );
    }
    render(<Host />);
    expect(screen.getByRole("tab", { name: "Screen sizes" })).toHaveProperty(
      "ariaSelected",
      "true"
    );
    expect(
      screen.getByRole("button", { name: "Edit screen sizes" })
    ).toBeTruthy();
  });
});

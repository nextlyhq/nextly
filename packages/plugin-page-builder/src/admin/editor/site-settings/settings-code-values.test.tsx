// @vitest-environment jsdom
/**
 * Settings marks a setting the site's code sets: where an admin's change is
 * in use, "Changed here", the code's value and "Use the code value", which
 * saves the code's value back; where the code locks it, the value shown
 * read-only with "Set by your developer". Screen sizes and the CSS variable
 * prefix, from what the settings read says of each.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SiteSettingsRead } from "../../../library-contract";

const CODE_SET = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};
const CHANGED_SET = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1000 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};

/** What the site's settings read answers. */
let read: SiteSettingsRead;

vi.mock("../../settings/general-tab", () => ({
  GeneralTab: (): JSX.Element => <p>General's choices</p>,
}));
vi.mock("./site-code-settings", () => ({
  SiteCodeSection: (): JSX.Element => <section aria-label="Site code" />,
}));
// Settings' Fonts tab reads the site's style, and nobody here may change
// the site's design: who sees which tab is tested with the tabs themselves.
vi.mock("../../fonts/fonts-tab", () => ({ SiteFontsTab: () => null }));
vi.mock("@nextlyhq/plugin-sdk/client", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/client")>()),
  useCan: () => false,
}));
const writePluginRoute = vi.fn(async () => ({
  message: "",
  item: {
    dryRun: true,
    prefix: "--brand-",
    oldPrefixUses: 0,
    usesComplete: true,
  },
}));
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: () => ({
    data: read,
    pending: false,
    error: null,
    fetching: false,
    refetch: () => {},
  }),
  readPluginRoute: async () => undefined,
  writePluginRoute,
}));

const { SiteSettingsTabs } = await import("./settings-site");

const NO_GUARD = {
  setEditing: () => {},
  setSaving: () => {},
  setEditingCode: () => {},
  setSavingCode: () => {},
  setEditingGeneral: () => {},
  setSavingGeneral: () => {},
};

const onSave = vi.fn(async () => undefined);

function draw(tab: "screenSizes" | "code"): void {
  render(
    <SiteSettingsTabs
      site={
        {
          data: read,
          pending: false,
          error: null,
          fetching: false,
          refetch: () => {},
        } as never
      }
      breakpoints={{
        value: read.breakpoints ?? CODE_SET,
        onSave,
        status: "ready",
        refresh: () => {},
      }}
      initialTab={tab}
      onShown={() => {}}
      guard={NO_GUARD}
      onClose={() => {}}
    />
  );
}

afterEach(() => {
  cleanup();
  onSave.mockClear();
  writePluginRoute.mockClear();
});

function readWith(over: Partial<SiteSettingsRead>): SiteSettingsRead {
  return {
    mayManageSite: true,
    mayChooseDefaultLayout: false,
    defaultLayout: null,
    breakpoints: CODE_SET,
    layouts: [],
    prefix: { current: "--site-" },
    ...over,
  };
}

describe("a screen size changed here over the code's", () => {
  it("says so beside it, with the code's sizes and the way back", async () => {
    read = readWith({
      breakpoints: CHANGED_SET,
      breakpointsFromCode: { code: CODE_SET, changed: true, locked: false },
    });
    draw("screenSizes");
    const tablet = screen.getByText("Tablet").closest("li");
    expect(tablet).not.toBeNull();
    const tag = within(tablet as HTMLElement).getByText("Changed here");
    // The agreed design's tinted tag, not the list's quiet grey one.
    expect(tag.className).toContain("text-primary");
    // Mobile is as the code says: no mark.
    const mobile = screen.getByText("Mobile").closest("li");
    expect(
      within(mobile as HTMLElement).queryByText("Changed here")
    ).toBeNull();
    expect(
      screen.getByText(
        "Your code says Tablet · up to 1024px, Mobile · up to 640px"
      )
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Use the code value" })
    );
    // The code's own set, saved as an edit is.
    expect(onSave).toHaveBeenCalledWith(CODE_SET);
  });

  it("says why when going back to the code's sizes is refused", async () => {
    read = readWith({
      breakpoints: CHANGED_SET,
      breakpointsFromCode: { code: CODE_SET, changed: true, locked: false },
    });
    onSave.mockImplementationOnce(
      async () => "The site's screen sizes could not be saved." as never
    );
    draw("screenSizes");
    await userEvent.click(
      screen.getByRole("button", { name: "Use the code value" })
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The site's screen sizes could not be saved."
    );
  });

  it("says nothing where the screen sizes are the code's", () => {
    read = readWith({
      breakpointsFromCode: { code: CODE_SET, changed: false, locked: false },
    });
    draw("screenSizes");
    expect(screen.queryByText("Changed here")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Use the code value" })
    ).toBeNull();
  });
});

describe("screen sizes the site's code locks", () => {
  it("are shown read-only, set by the developer", () => {
    read = readWith({
      breakpointsFromCode: { code: CODE_SET, changed: false, locked: true },
    });
    draw("screenSizes");
    expect(screen.getByText("Set by your developer")).toBeTruthy();
    const edit = screen.getByRole("button", { name: "Edit screen sizes" });
    expect((edit as HTMLButtonElement).disabled).toBe(true);
    expect(edit.getAttribute("title")).toBe("Set by your developer");
  });
});

describe("the CSS variable prefix", () => {
  it("changed here says so, and asks before going back to the code's", async () => {
    read = readWith({
      prefix: {
        current: "--acme-",
        code: "--brand-",
        stored: "--acme-",
        changed: true,
      },
    });
    draw("code");
    await userEvent.click(screen.getByText("For developers"));
    expect(screen.getByText("Changed here")).toBeTruthy();
    expect(screen.getByText("Your code says --brand-")).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Use the code value" })
    );
    // The dry run first, for the code's prefix, as any change asks.
    expect(writePluginRoute).toHaveBeenCalledWith(
      expect.objectContaining({ body: { prefix: "--brand-", dryRun: true } })
    );
  });

  it("goes back to the prefix the site would use where the code's own is refused", async () => {
    read = readWith({
      prefix: {
        current: "--acme-",
        code: "--nx-",
        stored: "--acme-",
        changed: true,
      },
    });
    draw("code");
    await userEvent.click(screen.getByText("For developers"));
    await userEvent.click(
      screen.getByRole("button", { name: "Use the code value" })
    );
    // --nx- is the admin's own: the pages are written under --site- instead.
    expect(writePluginRoute).toHaveBeenCalledWith(
      expect.objectContaining({ body: { prefix: "--site-", dryRun: true } })
    );
  });

  it("locked by the code is read-only, with no change offered", async () => {
    read = readWith({
      prefix: { current: "--brand-", code: "--brand-", locked: true },
    });
    draw("code");
    await userEvent.click(screen.getByText("For developers"));
    expect(screen.getByText("Set by your developer")).toBeTruthy();
    const field = screen.getByLabelText("CSS variable prefix");
    expect((field as HTMLInputElement).readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Change prefix" })).toBeNull();
    // Nothing to change, so nothing is asked of the site's own CSS.
    expect(screen.queryByText(/names must change too/)).toBeNull();
  });
});

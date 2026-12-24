/**
 * Settings › Plugin emails as an owner sees it: one card per plugin, each
 * email with its words, its daily limit and a switch named for it; a switch
 * that turns its email off or on at once, says so, and says why in place when
 * the change was not saved; the empty, loading and failed states; and nothing
 * asked for a reader who is not an owner.
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listSpy, setSpy, toastSuccess, permissions } = vi.hoisted(() => ({
  listSpy: vi.fn(),
  setSpy: vi.fn(),
  toastSuccess: vi.fn(),
  permissions: { isSuperAdmin: true },
}));

vi.mock("@admin/services/pluginSuperAdminEmailsApi", () => ({
  listPluginSuperAdminEmails: listSpy,
  setPluginSuperAdminEmail: setSpy,
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => permissions,
}));
vi.mock("@admin/components/ui/toaster", () => ({
  toast: { success: toastSuccess, error: vi.fn() },
}));

import {
  PLUGIN_EMAILS_WORDS,
  PluginEmailsSettings,
} from "../PluginEmailsSettings";

const AI_CHANGED = {
  plugin: "@nextlyhq/plugin-ai",
  pluginLabel: "AI",
  event: "providers-changed",
  label: "AI providers changed in the config",
  why: "Content may now be sent to an AI provider or address it was not sent to before.",
  perDay: 3,
  enabled: true,
};
const ACME_ONE = {
  plugin: "@acme/backup",
  pluginLabel: "@acme/backup",
  event: "backup-failed",
  label: "A backup failed",
  why: "The site may not be restorable.",
  perDay: 1,
  enabled: false,
};
const ACME_TWO = {
  ...ACME_ONE,
  event: "backup-restored",
  label: "A backup was restored",
  why: "Content was replaced.",
  enabled: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  permissions.isSuperAdmin = true;
});

/** The card a plugin's emails are in, found by its label as a region. */
const card = (label: string) => screen.getByRole("region", { name: label });

describe("Plugin emails, as an owner sees them", () => {
  it("draws one card per plugin, each email with its words, its limit and a switch named for it", async () => {
    listSpy.mockResolvedValue([AI_CHANGED, ACME_ONE, ACME_TWO]);
    render(<PluginEmailsSettings />);

    const ai = await screen.findByRole("region", { name: "AI" });
    // The package, which the plugin can't change, beside a label it chose.
    expect(within(ai).getByText("@nextlyhq/plugin-ai").tagName).toBe("CODE");
    expect(within(ai).getByText(AI_CHANGED.label)).toBeTruthy();
    expect(within(ai).getByText(AI_CHANGED.why)).toBeTruthy();
    expect(within(ai).getByText("Up to 3 a day")).toBeTruthy();
    expect(
      within(ai).getByRole("switch", { name: `Send: ${AI_CHANGED.label}` })
    ).toHaveProperty("ariaChecked", "true");

    // A plugin with no label of its own is named by its package, and the
    // package is still given as it is spelt, in mono, under the label.
    const acme = card("@acme/backup");
    const acmeNames = within(acme).getAllByText("@acme/backup");
    expect(acmeNames.map(name => name.tagName)).toEqual(["P", "CODE"]);
    expect(within(acme).getAllByRole("switch")).toHaveLength(2);
    expect(
      within(acme).getByRole("switch", { name: `Send: ${ACME_ONE.label}` })
    ).toHaveProperty("ariaChecked", "false");
    expect(within(acme).getAllByText("Up to 1 a day")).toHaveLength(2);
  });

  it("says no plugin emails the owners when none declares one", async () => {
    listSpy.mockResolvedValue([]);
    render(<PluginEmailsSettings />);
    expect(await screen.findByText(PLUGIN_EMAILS_WORDS.empty)).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("says it is loading, then, when the list fails, why, with a way to ask again", async () => {
    let fail: (error: Error) => void = () => undefined;
    listSpy.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    render(<PluginEmailsSettings />);
    expect(screen.getByRole("status").textContent).toBe(
      PLUGIN_EMAILS_WORDS.loading
    );
    fail(new Error("down"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(PLUGIN_EMAILS_WORDS.loadFailed);

    listSpy.mockResolvedValueOnce([AI_CHANGED]);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "AI" })).toBeTruthy();
  });

  it("asks nothing for a reader who is not an owner", () => {
    permissions.isSuperAdmin = false;
    render(<PluginEmailsSettings />);
    expect(listSpy).not.toHaveBeenCalled();
  });
});

describe("turning an email off or on", () => {
  it("turns it off at once, from the keyboard, saying so, for exactly that plugin and event", async () => {
    listSpy.mockResolvedValue([AI_CHANGED, ACME_ONE, ACME_TWO]);
    let answer: (value: unknown) => void = () => undefined;
    setSpy.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const user = userEvent.setup();
    render(<PluginEmailsSettings />);
    const toggle = await screen.findByRole("switch", {
      name: `Send: ${AI_CHANGED.label}`,
    });

    toggle.focus();
    await user.keyboard(" ");
    expect(setSpy).toHaveBeenCalledWith({
      plugin: AI_CHANGED.plugin,
      event: AI_CHANGED.event,
      enabled: false,
    });
    // Shown off while it saves, and it keeps focus.
    expect(toggle).toHaveProperty("ariaChecked", "false");
    expect(document.activeElement).toBe(toggle);
    // A second press while it saves sends nothing more.
    await user.keyboard(" ");
    expect(setSpy).toHaveBeenCalledTimes(1);

    answer({ ...AI_CHANGED, enabled: false });
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(PLUGIN_EMAILS_WORDS.turnedOff, {
        description: AI_CHANGED.label,
      })
    );
    expect(toggle).toHaveProperty("ariaChecked", "false");
    // The other plugin's emails are as they were.
    expect(
      screen.getByRole("switch", { name: `Send: ${ACME_TWO.label}` })
    ).toHaveProperty("ariaChecked", "true");
  });

  it("turns one back on, saying so", async () => {
    listSpy.mockResolvedValue([ACME_ONE]);
    setSpy.mockResolvedValue({ ...ACME_ONE, enabled: true });
    render(<PluginEmailsSettings />);
    fireEvent.click(
      await screen.findByRole("switch", { name: `Send: ${ACME_ONE.label}` })
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(PLUGIN_EMAILS_WORDS.turnedOn, {
        description: ACME_ONE.label,
      })
    );
  });

  it("goes back and says why under the row when the change was not saved", async () => {
    listSpy.mockResolvedValue([AI_CHANGED]);
    setSpy.mockRejectedValue(new Error("Only the site's owners can do this."));
    render(<PluginEmailsSettings />);
    const toggle = await screen.findByRole("switch", {
      name: `Send: ${AI_CHANGED.label}`,
    });
    fireEvent.click(toggle);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      `${PLUGIN_EMAILS_WORDS.notSaved} Only the site's owners can do this.`
    );
    expect(toggle).toHaveProperty("ariaChecked", "true");
    // The switch names the reason, so a screen reader hears it there.
    expect(toggle.getAttribute("aria-describedby")).toBe(alert.id);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("ties each refused switch to its own reason, even where plugin and event names run together alike", async () => {
    // "@acme/a" with "b-c" and "@acme/a-b" with "c" join into one string.
    const first = {
      ...ACME_ONE,
      plugin: "@acme/a",
      event: "b-c",
      label: "First",
    };
    const second = {
      ...ACME_ONE,
      plugin: "@acme/a-b",
      event: "c",
      label: "Second",
    };
    listSpy.mockResolvedValue([first, second]);
    setSpy.mockImplementation((choice: { plugin: string }) =>
      Promise.reject(new Error(`Refused for ${choice.plugin}.`))
    );
    render(<PluginEmailsSettings />);
    const firstSwitch = await screen.findByRole("switch", {
      name: "Send: First",
    });
    const secondSwitch = screen.getByRole("switch", { name: "Send: Second" });
    fireEvent.click(firstSwitch);
    fireEvent.click(secondSwitch);
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));

    const reasonOf = (toggle: HTMLElement) =>
      document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
        ?.textContent;
    expect(reasonOf(firstSwitch)).toBe(
      `${PLUGIN_EMAILS_WORDS.notSaved} Refused for @acme/a.`
    );
    expect(reasonOf(secondSwitch)).toBe(
      `${PLUGIN_EMAILS_WORDS.notSaved} Refused for @acme/a-b.`
    );
  });
});

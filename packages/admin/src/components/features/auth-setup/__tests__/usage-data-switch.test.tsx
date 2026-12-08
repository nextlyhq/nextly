/**
 * The "Share anonymous usage data" switch on the first-admin screen: ticked
 * by default, with one line on what is sent and the docs link; unticked where
 * the installer wrote the person's "no", and tickable again, since that answer
 * never locks it; off and locked, naming the variable, where the server sets
 * one. The choice goes with the account's own request.
 *
 * The screen reads where the switch starts from the shared setup-status
 * answer, served here as the server would send it, and what it posts is the
 * setup request the server receives.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSetupStatusCache } from "@admin/lib/auth/setup-status";

import { Setup } from "../index";

const server = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  posts: [] as Array<{ path: string; body: Record<string, unknown> }>,
}));
vi.mock("@admin/lib/api/publicApi", () => ({
  publicApi: { get: async () => server.status },
}));
vi.mock("@admin/hooks/useApi", () => ({
  useApi: () => ({
    api: {
      public: {
        post: async (path: string, body: Record<string, unknown>) => {
          server.posts.push({ path, body });
          return { message: "Setup complete." };
        },
      },
    },
  }),
}));
vi.mock("@admin/lib/api/csrf", () => ({
  getCsrfToken: async () => "csrf-token",
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useAppName: () => "Nextly",
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));

const originalLocation = window.location;
beforeEach(() => {
  resetSetupStatusCache();
  server.posts = [];
  server.status = setupStatus({ startsOn: true, lockedBy: null });
  // Setup sends the browser to the dashboard once the account exists.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, href: "" },
  });
});
afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
});

function setupStatus(usageData: unknown): Record<string, unknown> {
  return {
    isSetup: false,
    requiresInitialUser: true,
    requiresSetupToken: false,
    allowRegistration: false,
    usageData,
  };
}

const theSwitch = () =>
  screen.findByRole("switch", { name: "Share anonymous usage data" });

/** Fill the account fields and create it, answering what was posted. */
async function createAccount(
  user: ReturnType<typeof userEvent.setup>
): Promise<Record<string, unknown>> {
  await user.type(screen.getByLabelText("Full Name"), "Ada Lovelace");
  await user.type(screen.getByLabelText("Email Address"), "ada@example.com");
  await user.type(screen.getByLabelText("Password"), "Str0ng-P@ssw0rd!");
  await user.type(
    screen.getByLabelText("Confirm Password"),
    "Str0ng-P@ssw0rd!"
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /Create Admin Account/ })
    ).toBeEnabled()
  );
  await user.click(
    screen.getByRole("button", { name: /Create Admin Account/ })
  );
  await waitFor(() => expect(server.posts).toHaveLength(1));
  expect(server.posts[0].path).toBe("/auth/setup");
  return server.posts[0].body;
}

describe("the first-admin screen's usage data switch", () => {
  it("is ticked by default, with its line and the docs link", async () => {
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).toBeChecked());
    expect(control).toBeEnabled();
    expect(control).toHaveAccessibleDescription(
      /^Counts like how many collections you have, never your content, users or emails\. You can turn this off in Settings\. What we collect/
    );
    expect(
      screen.getByRole("link", { name: /What we collect/ })
    ).toHaveAttribute(
      "href",
      "https://nextlyhq.com/docs/telemetry#a-running-nextly-site"
    );
  });

  it("sends a tick left alone with the account", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    await waitFor(async () => expect(await theSwitch()).toBeChecked());
    expect(await createAccount(user)).toMatchObject({ shareUsageData: true });
  });

  it("sends an untick with the account", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).toBeChecked());
    await user.click(control);
    expect(control).not.toBeChecked();
    expect(await createAccount(user)).toMatchObject({ shareUsageData: false });
  });

  it("starts unticked where the installer wrote the person's no, and can be ticked again", async () => {
    const user = userEvent.setup();
    server.status = setupStatus({ startsOn: false, lockedBy: null });
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).not.toBeChecked());
    expect(control).toBeEnabled();
    await user.click(control);
    expect(control).toBeChecked();
    expect(await createAccount(user)).toMatchObject({ shareUsageData: true });
  });

  it.each(["NEXTLY_TELEMETRY_DISABLED", "DO_NOT_TRACK"] as const)(
    "shows off and locked while %s is set, naming it, and sends no choice",
    async variable => {
      const user = userEvent.setup();
      server.status = setupStatus({ startsOn: true, lockedBy: variable });
      render(<Setup />);
      const control = await theSwitch();
      await waitFor(() => expect(control).toBeDisabled());
      expect(control).not.toBeChecked();
      const why = `Off because ${variable} is set on the server.`;
      expect(screen.getByText(variable).closest("p")).toHaveTextContent(why);
      expect(control).toHaveAccessibleDescription(expect.stringContaining(why));
      const body = await createAccount(user);
      expect(body).not.toHaveProperty("shareUsageData");
    }
  );

  it("reads as ticked and unlocked from a server that does not say", async () => {
    server.status = setupStatus(undefined);
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).toBeChecked());
    expect(control).toBeEnabled();
  });
});

describe("the switch by keyboard", () => {
  /** Tab until `target` has focus, or the form's last control is passed. */
  async function tabTo(
    user: ReturnType<typeof userEvent.setup>,
    target: HTMLElement
  ): Promise<boolean> {
    for (let i = 0; i < 20; i++) {
      await user.tab();
      if (document.activeElement === target) return true;
    }
    return false;
  }

  it("is reached by Tab, and Space turns it off and on, focus staying on it", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).toBeChecked());
    expect(await tabTo(user, control)).toBe(true);
    await user.keyboard(" ");
    expect(control).not.toBeChecked();
    expect(control).toHaveFocus();
    await user.keyboard(" ");
    expect(control).toBeChecked();
  });

  it("while locked, Tab passes over it", async () => {
    const user = userEvent.setup();
    server.status = setupStatus({
      startsOn: true,
      lockedBy: "NEXTLY_TELEMETRY_DISABLED",
    });
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).toBeDisabled());
    expect(await tabTo(user, control)).toBe(false);
    // The control: Tab does reach the docs link beside it.
    expect(
      await tabTo(user, screen.getByRole("link", { name: /What we collect/ }))
    ).toBe(true);
  });
});

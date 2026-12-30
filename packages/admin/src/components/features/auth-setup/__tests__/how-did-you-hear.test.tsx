/**
 * "How did you hear about Nextly?" on the first-admin screen: ten answers,
 * none chosen, under the usage data switch. It is optional, shown only while
 * usage data is shared, and its answer goes only with the setup request,
 * where the server hands it to the first-admin usage event. Left empty it is
 * sent as skipped; hidden, it is not sent, and the server records not asked.
 *
 * The screen reads where the switch starts from the shared setup-status
 * answer, served here as the server would send it, and what it posts is the
 * setup request the server receives.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSetupStatusCache } from "@admin/lib/auth/setup-status";

import { Setup } from "../index";

/**
 * The usage-data catalog's own list, read at run time from its source: the
 * admin does not depend on that package, and a list copied here would drift.
 */
const CATALOG_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../../telemetry/src/usage/catalog.ts"
);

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

const ANSWERS = [
  "Search",
  "A friend",
  "YouTube",
  "X",
  "Reddit",
  "LinkedIn",
  "GitHub",
  "Hacker News",
  "An AI assistant suggested it",
  "Other",
];

const question = () =>
  screen.queryByRole("group", { name: /How did you hear about Nextly\?/ });

/** Wait until the switch reads as setup-status starts it. */
async function ready(checked: boolean): Promise<HTMLElement> {
  const control = await theSwitch();
  await waitFor(() =>
    checked ? expect(control).toBeChecked() : expect(control).not.toBeChecked()
  );
  return control;
}

describe("the first-admin screen's how did you hear question", () => {
  it("asks, optionally, with ten answers and none chosen", async () => {
    render(<Setup />);
    await ready(true);
    const group = question();
    expect(group).not.toBeNull();
    expect(group).toHaveAccessibleName(
      "How did you hear about Nextly? (optional)"
    );
    const answers = within(group as HTMLElement).getAllByRole("radio");
    expect(answers).toEqual(
      ANSWERS.map(name =>
        within(group as HTMLElement).getByRole("radio", { name })
      )
    );
    for (const answer of answers) expect(answer).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Clear answer" })).toBeNull();
  });

  it("sends the chosen answer with the account", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    await ready(true);
    await user.click(screen.getByRole("radio", { name: "A friend" }));
    expect(await createAccount(user)).toMatchObject({
      shareUsageData: true,
      heardFrom: "friend",
    });
  });

  it.each([
    ["Search", "search"],
    ["YouTube", "youtube"],
    ["X", "x"],
    ["Reddit", "reddit"],
    ["LinkedIn", "linkedin"],
    ["GitHub", "github"],
    ["Hacker News", "hacker_news"],
    ["An AI assistant suggested it", "ai_assistant"],
    ["Other", "other"],
  ])("sends %s as %s", async (label, value) => {
    const user = userEvent.setup();
    render(<Setup />);
    await ready(true);
    await user.click(screen.getByRole("radio", { name: label }));
    expect(await createAccount(user)).toMatchObject({ heardFrom: value });
  });

  it("offers every answer the server takes, and none it would refuse", async () => {
    const { HEARD_FROM } = (await import(/* @vite-ignore */ CATALOG_FILE)) as {
      HEARD_FROM: readonly string[];
    };
    render(<Setup />);
    await ready(true);
    const offered = within(question() as HTMLElement)
      .getAllByRole<HTMLInputElement>("radio")
      .map(answer => answer.value);
    // What the screen sends for no answer, and what the server records where
    // nothing asked, are the catalog's too, and no one's to choose.
    expect([...offered, "skipped", "not_asked"]).toEqual(HEARD_FROM);
  }, 60_000);

  it("creates the account unanswered, sending it as skipped", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    await ready(true);
    expect(await createAccount(user)).toMatchObject({
      shareUsageData: true,
      heardFrom: "skipped",
    });
  });

  it("unchooses an answer by Clear answer, and by choosing it again", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    await ready(true);
    const friend = screen.getByRole("radio", { name: "A friend" });
    await user.click(friend);
    expect(friend).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Clear answer" }));
    expect(friend).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Clear answer" })).toBeNull();
    // Focus returns to the first answer, not to the page.
    expect(screen.getByRole("radio", { name: "Search" })).toHaveFocus();
    await user.click(friend);
    await user.click(friend);
    expect(friend).not.toBeChecked();
    expect(await createAccount(user)).toMatchObject({ heardFrom: "skipped" });
  });

  it("hides while the switch is off, drops its answer, and sends none", async () => {
    const user = userEvent.setup();
    render(<Setup />);
    const control = await ready(true);
    await user.click(screen.getByRole("radio", { name: "YouTube" }));
    await user.click(control);
    expect(question()).toBeNull();
    // Turned on again, it comes back unanswered.
    await user.click(control);
    expect(question()).not.toBeNull();
    expect(screen.getByRole("radio", { name: "YouTube" })).not.toBeChecked();
    await user.click(control);
    const body = await createAccount(user);
    expect(body).toMatchObject({ shareUsageData: false });
    expect(body).not.toHaveProperty("heardFrom");
  });

  it("is not asked where the installer wrote no to usage data, until the switch is turned on", async () => {
    const user = userEvent.setup();
    server.status = setupStatus({ startsOn: false, lockedBy: null });
    render(<Setup />);
    const control = await ready(false);
    expect(question()).toBeNull();
    await user.click(control);
    expect(question()).not.toBeNull();
  });

  it("is not asked while a server variable locks usage data off", async () => {
    const user = userEvent.setup();
    server.status = setupStatus({ startsOn: true, lockedBy: "DO_NOT_TRACK" });
    render(<Setup />);
    const control = await theSwitch();
    await waitFor(() => expect(control).toBeDisabled());
    expect(question()).toBeNull();
    expect(await createAccount(user)).not.toHaveProperty("heardFrom");
  });
});

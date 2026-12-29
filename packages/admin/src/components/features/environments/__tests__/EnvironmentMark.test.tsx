/**
 * The environment mark, as every page draws it from the held route's answer:
 *
 * - local: a blue strip, "Local" in words; staging: an amber strip,
 *   "Staging" in words; neither draws the top bar's label;
 * - production: no strip, a calm "Live" label with no colour;
 * - held, in any environment: the strip is red with "HELD" in words, the
 *   held banner comes under it from the same mount, and on production the
 *   Live label says HELD too;
 * - the config's label beside the name, the colour from the environment
 *   whatever `tone` the config set;
 * - a bad `NEXTLY_ENV`: "No environment", held;
 * - each is a button named by the words it shows (WCAG 2.5.3), after
 *   "Environment:", which opens the details.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const fetched = vi.hoisted(() => ({ answer: undefined as unknown }));
const reader = vi.hoisted(() => ({ known: true, maySettings: true }));

vi.mock("@admin/lib/api/fetcher", async () => {
  const actual = await vi.importActual<typeof import("@admin/lib/api/fetcher")>(
    "@admin/lib/api/fetcher"
  );
  return { ...actual, fetcher: async () => fetched.answer };
});
// The details read who may see settings and the site's name; neither is
// what these tests are about.
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasAnswer: reader.known,
    hasPermission: () => reader.maySettings,
  }),
}));
vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: { applicationName: "Harbor Café" } }),
}));

import {
  recallLayout,
  rememberLayout,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

import { EnvironmentMark } from "../EnvironmentMark";
import { BAR_LABEL_PART } from "../useHeldSite";

// The drawn mark is its own lazily loaded module: loaded once here, so the
// first test's wait is for the answer, not for the module's first transform.
beforeAll(async () => {
  await import("../EnvironmentMarkView");
});

/** The site's facts, as the held route answers them. */
function site(
  environment: "local" | "staging" | "production",
  label: string | null = null,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    environment,
    source: "config",
    hostSetting: null,
    databaseOnThisMachine: null,
    runMode: "next start",
    label,
    stamp: { environment, stampedAt: "2026-11-14T10:02:00.000Z" },
    defaults: { email: "log", webhooks: "off", search: "noindex" },
    changedDefaults: [],
    sends: { email: "log", emailNeedsTestInbox: false, webhooks: "off" },
    ...extra,
  };
}

/** The answer for a site that is not held. */
const calm = (
  environment: "local" | "staging" | "production",
  label: string | null = null
) => ({ held: false, site: site(environment, label) });

/** The answer for a site held because its stamp disagrees with the deploy. */
const held = (environment: "staging" | "production") => ({
  held: true,
  environment,
  source: "config",
  reason: {
    kind: "differs-from-stamp",
    stamped: environment === "staging" ? "production" : "local",
    environment,
  },
  sameDatabase: false,
  waiting: [{ kind: "email", count: 3 }],
  adopt: { may: false, ask: [] },
  site: site(environment),
});

/** The strip and the top bar's label, as the layout and the bar mount them. */
function drawMark(answer: unknown): QueryClient {
  fetched.answer = answer;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <EnvironmentMark place="strip" />
      <header>
        <EnvironmentMark place="bar" asked={false} />
      </header>
    </QueryClientProvider>
  );
  return client;
}

const strip = () => document.querySelector("[data-environment-strip]");
const barLabel = () => document.querySelector("[data-environment-label]");

/** The colour utilities an element and its children carry. */
function colourClasses(element: Element): string {
  return [element, ...Array.from(element.querySelectorAll("*"))]
    .map(each => each.getAttribute("class") ?? "")
    .join(" ");
}

beforeEach(() => {
  fetched.answer = undefined;
  reader.known = true;
  reader.maySettings = true;
});

describe("the environment mark", () => {
  it("draws local as a blue strip, named Local in words, and no Live label", async () => {
    drawMark(calm("local"));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()?.getAttribute("data-environment-strip")).toBe("local");
    const button = screen.getByRole("button", {
      name: "Environment: Local. Open details",
    });
    expect(button).toHaveTextContent("Local");
    expect(colourClasses(strip()!)).toContain("bg-environment-local-surface");
    expect(colourClasses(strip()!)).toContain("text-environment-local");
    expect(colourClasses(strip()!)).not.toMatch(/danger|staging/);
    expect(barLabel()).toBeNull();
  });

  it("draws staging as an amber strip, named Staging in words", async () => {
    drawMark(calm("staging"));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()?.getAttribute("data-environment-strip")).toBe("staging");
    expect(
      screen.getByRole("button", { name: "Environment: Staging. Open details" })
    ).toHaveTextContent("Staging");
    expect(colourClasses(strip()!)).toContain("bg-environment-staging-surface");
    expect(colourClasses(strip()!)).not.toMatch(/danger|environment-local/);
    expect(barLabel()).toBeNull();
  });

  it("draws production as a calm Live label in the bar, with no strip and no colour", async () => {
    drawMark(calm("production"));
    await waitFor(() => expect(barLabel()).not.toBeNull());
    expect(strip()).toBeNull();
    expect(barLabel()).toHaveTextContent("Live");
    expect(barLabel()).toHaveAccessibleName("Environment: Live. Open details");
    expect(colourClasses(barLabel()!)).not.toMatch(
      /environment-|danger|held-solid/
    );
  });

  it("draws a held staging site's strip red, with HELD in words beside Staging", async () => {
    drawMark(held("staging"));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()?.getAttribute("data-environment-strip")).toBe("held");
    const button = within(strip() as HTMLElement).getByRole("button");
    expect(button).toHaveTextContent("Staging");
    expect(button).toHaveTextContent("HELD");
    expect(button).toHaveAccessibleName(
      "Environment: Staging HELD. Open details"
    );
    expect(colourClasses(strip()!)).toContain("bg-danger-surface");
    expect(colourClasses(strip()!)).not.toMatch(/environment-staging/);
    expect(barLabel()).toBeNull();
    // The held banner comes with the strip, from the same mount, under it.
    await waitFor(() =>
      expect(document.querySelector("[data-held-banner]")).not.toBeNull()
    );
    expect(
      strip()!.compareDocumentPosition(
        document.querySelector("[data-held-banner]")!
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("draws no held banner while the site is not held", async () => {
    const client = drawMark(calm("staging"));
    await waitFor(() => expect(strip()).not.toBeNull());
    await waitFor(() =>
      expect(client.getQueryState(["environment", "held"])?.status).toBe(
        "success"
      )
    );
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(document.querySelector("[data-held-banner]")).toBeNull();
  });

  it("draws a held production site's strip red too, and HELD on its Live label", async () => {
    drawMark(held("production"));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()?.getAttribute("data-environment-strip")).toBe("held");
    expect(
      within(strip() as HTMLElement).getByRole("button")
    ).toHaveTextContent("Live HELD");
    expect(barLabel()).toHaveTextContent("Live HELD");
    expect(colourClasses(strip()!)).toContain("bg-danger-surface");
  });

  it("shows the config's label beside the name, coloured by the environment and never by its tone", async () => {
    // A tone in the answer, as a config that still sets one might send it:
    // nothing reads it, so staging stays amber, not red.
    drawMark({
      held: false,
      tone: "critical",
      site: site("staging", "QA box", { tone: "critical" }),
    });
    await waitFor(() => expect(strip()).not.toBeNull());
    const button = within(strip() as HTMLElement).getByRole("button");
    expect(button).toHaveTextContent("Staging · QA box");
    expect(button).toHaveAccessibleName(
      "Environment: Staging · QA box. Open details"
    );
    expect(strip()?.getAttribute("data-environment-strip")).toBe("staging");
    expect(colourClasses(strip()!)).toContain("bg-environment-staging-surface");
    expect(colourClasses(strip()!)).not.toMatch(/danger|held/);
  });

  it("names no environment where NEXTLY_ENV holds a value that isn't one, held", async () => {
    drawMark({
      held: true,
      environment: "production",
      source: "database-location",
      reason: {
        kind: "unknown-environment-value",
        value: "prod",
        allowed: ["local", "staging", "production"],
      },
      sameDatabase: false,
      waiting: [],
      adopt: { may: false, ask: [] },
      site: site("production"),
    });
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(
      within(strip() as HTMLElement).getByRole("button")
    ).toHaveTextContent("No environment HELD");
    expect(barLabel()).toHaveTextContent("No environment HELD");
  });

  it("draws nothing from an answer it can't read", async () => {
    const client = drawMark({ held: false });
    // The answer has arrived, and the observers have drawn from it.
    await waitFor(() =>
      expect(client.getQueryState(["environment", "held"])?.status).toBe(
        "success"
      )
    );
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(strip()).toBeNull();
    expect(barLabel()).toBeNull();
  });

  it("opens its details when pressed: which copy this is, and what it does", async () => {
    drawMark(calm("staging", "QA"));
    await waitFor(() => expect(strip()).not.toBeNull());
    await userEvent.click(within(strip() as HTMLElement).getByRole("button"));
    const details = await screen.findByRole("dialog", {
      name: "This site's environment",
    });
    expect(details).toHaveTextContent(
      "This is the staging copy of Harbor Café"
    );
    expect(details).toHaveTextContent(
      "Staging · Set by NEXTLY_ENV=staging on the server"
    );
    expect(details).toHaveTextContent("Stamp");
    expect(details).toHaveTextContent("Staging · 14 Nov 2026");
    expect(details).toHaveTextContent("Email is written to the log.");
    expect(
      within(details).getByRole("link", { name: "Settings › Environments" })
    ).toBeVisible();
  });

  it("names the details it controls while they are open, and none before or after", async () => {
    drawMark(calm("staging", "QA"));
    await waitFor(() => expect(strip()).not.toBeNull());
    const button = within(strip() as HTMLElement).getByRole("button");
    expect(button).not.toHaveAttribute("aria-controls");

    await userEvent.click(button);
    const details = await screen.findByRole("dialog", {
      name: "This site's environment",
    });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAttribute("aria-controls", details.id);

    await userEvent.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).not.toHaveAttribute("aria-controls");
  });

  it.each([
    [
      "with a test inbox",
      {
        email: "catch-all",
        emailNeedsTestInbox: false,
        webhooks: "one-by-one",
      },
      "All email, staff email included, goes to the test inbox.",
    ],
    [
      "with no test inbox",
      { email: "log", emailNeedsTestInbox: true, webhooks: "one-by-one" },
      "Email is written to the log until a test inbox is set in Settings › Environments.",
    ],
  ])(
    "says where a staging site %s sends its email, by the rule it follows",
    async (_, sends, said) => {
      drawMark({
        held: false,
        site: site("staging", null, {
          defaults: {
            email: "catch-all",
            webhooks: "one-by-one",
            search: "noindex",
          },
          sends,
        }),
      });
      await waitFor(() => expect(strip()).not.toBeNull());
      await userEvent.click(within(strip() as HTMLElement).getByRole("button"));
      const details = await screen.findByRole("dialog", {
        name: "This site's environment",
      });
      expect(details).toHaveTextContent(said);
      expect(details).toHaveTextContent(
        "Webhooks are off unless switched on here."
      );
      if (sends.email === "log") {
        expect(details).not.toHaveTextContent("goes to the test inbox");
      }
    }
  );

  it.each([
    [
      "may not read settings",
      true,
      false,
      "Only people who may read settings see the rest.",
    ],
    ["may read settings", true, true, "Settings › Environments"],
    ["is not known yet", false, false, null],
  ] as const)(
    "tells a reader who %s what else there is",
    async (_, known, maySettings, said) => {
      reader.known = known;
      reader.maySettings = maySettings;
      drawMark(calm("production"));
      await waitFor(() => expect(barLabel()).not.toBeNull());
      await userEvent.click(barLabel() as HTMLElement);
      const details = await screen.findByRole("dialog", {
        name: "This site's environment",
      });
      expect(details).toHaveTextContent("This is the live site, Harbor Café");
      if (said === null) {
        expect(details).not.toHaveTextContent(
          "Only people who may read settings"
        );
        expect(within(details).queryByRole("link")).toBeNull();
      } else {
        expect(details).toHaveTextContent(said);
      }
    }
  );
});

describe("the Live label's room in the bar, before it is drawn", () => {
  /** An answer that has not come. */
  const waiting = new Promise<never>(() => {});
  const room = () => document.querySelector<HTMLElement>("header > span");

  // What the tests before drew is forgotten.
  beforeEach(() => {
    window.localStorage.clear();
    resetDeviceMemoryForTests();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is held for a plain Live label on a production build never opened here", () => {
    vi.stubEnv("NODE_ENV", "production");
    drawMark(waiting);
    expect(room()?.style.minWidth).toBe("61px");
  });

  it("is not held on a development server, which is local", () => {
    vi.stubEnv("NODE_ENV", "development");
    drawMark(waiting);
    expect(room()).toBeNull();
  });

  it("is as wide as the label was last drawn here, and none where none showed", () => {
    vi.stubEnv("NODE_ENV", "production");
    rememberLayout(BAR_LABEL_PART, 118);
    drawMark(waiting);
    expect(room()?.style.minWidth).toBe("118px");
    cleanup();

    rememberLayout(BAR_LABEL_PART, 0);
    drawMark(waiting);
    expect(room()).toBeNull();
  });

  it("is gone once the label is drawn, and the label's width is kept", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const measured = vi
      .spyOn(HTMLButtonElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 97.6, 26));
    drawMark(calm("production", "Main"));
    expect(
      await screen.findByRole("button", {
        name: "Environment: Live Main. Open details",
      })
    ).toBeVisible();
    expect(room()).toBeNull();
    await waitFor(() => expect(recallLayout(BAR_LABEL_PART)).toBe(98));
    measured.mockRestore();
  });

  it("is gone on staging, which shows no label, and none is kept for next time", async () => {
    vi.stubEnv("NODE_ENV", "production");
    drawMark(calm("staging"));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(room()).toBeNull();
    await waitFor(() => expect(recallLayout(BAR_LABEL_PART)).toBe(0));
  });

  it("keeps the width it has while the label's bar is hidden", async () => {
    rememberLayout(BAR_LABEL_PART, 118);
    // Nothing has a size in this environment, as in a bar that isn't shown.
    drawMark(calm("production"));
    await screen.findByRole("button", {
      name: "Environment: Live. Open details",
    });
    expect(recallLayout(BAR_LABEL_PART)).toBe(118);
  });

  it("is let go when the answer can't be had", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const refused = Promise.reject(new Error("no answer"));
    refused.catch(() => {});
    drawMark(refused);
    expect(room()).not.toBeNull();
    await waitFor(() => expect(room()).toBeNull());
  });
});

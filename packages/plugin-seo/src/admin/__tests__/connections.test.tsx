// @vitest-environment jsdom

/**
 * The Settings screen's optional outputs and connections as a person uses
 * them: llms.txt and plain-text copies, on Search engines and AI, and
 * IndexNow, on Connections, are off until switched on, each switch saves
 * with the rest of the settings, and switching one off again saves it off;
 * Search Console is connected and disconnected through its own routes, and
 * each connection's last failure is said in plain words. What each save
 * sends is read from the save itself.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  useSingleDocument: vi.fn(),
  useUpdateSingleDocument: vi.fn(),
  usePluginRoute: vi.fn(),
  useMediaItem: vi.fn(() => ({ data: undefined })),
  MediaPickerDialog: () => null,
  toastMutationResult: vi.fn(),
  usePluginClientConfig: vi.fn(() => undefined),
  writePluginRoute: vi.fn(),
  // A move within the admin, as the admin makes it: the address changes and
  // the move is announced.
  navigateTo: vi.fn((href: string) => {
    window.history.pushState(null, "", href);
    window.dispatchEvent(new Event("locationchange"));
  }),
}));

import {
  usePluginRoute,
  useSingleDocument,
  useUpdateSingleDocument,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

import {
  INDEXNOW_KEY_CHECK_PATH,
  type ConnectionsBody,
  type IndexNowKeyCheck,
  type SearchConsoleReportBody,
} from "../../connections/contract";

import { SeoSettingsPage } from "../SeoSettingsPage";

/** The stored Single, as the fake server holds it between saves. */
let stored: Record<string, unknown>;
/** Every body a save sent, in order. */
let sent: Record<string, unknown>[];

/** What the connections route answers, unless a test says otherwise. */
let connections: ConnectionsBody;
/** What the report route answers. */
let report: SearchConsoleReportBody | undefined;
/** How often the connections were read again. */
let rereads: number;

function serving(
  document: Record<string, unknown>,
  state: ConnectionsBody = {
    searchPings: "sent",
    searchConsole: { configured: true },
    indexNow: {},
  }
): void {
  connections = state;
  report = undefined;
  rereads = 0;
  stored = { id: "s1", updatedAt: "", setupStep: 3, ...document };
  sent = [];
  const refetch = vi.fn(async () => ({ data: stored }));
  vi.mocked(useSingleDocument).mockImplementation(
    () =>
      ({ data: stored, error: null, refetch }) as unknown as ReturnType<
        typeof useSingleDocument
      >
  );
  vi.mocked(useUpdateSingleDocument).mockImplementation(
    () =>
      ({
        mutateAsync: vi.fn(async (body: Record<string, unknown>) => {
          sent.push(body);
          const { _rev: _read, _overwrite: _replace, ...values } = body;
          const revision = Number(stored._rev ?? 0) + 1;
          stored = { ...stored, ...values, _rev: String(revision) };
          return stored;
        }),
      }) as unknown as ReturnType<typeof useUpdateSingleDocument>
  );
  vi.mocked(usePluginRoute).mockImplementation(
    request =>
      ({
        data: request.path.endsWith("/document")
          ? { single: "seo-settings" }
          : request.path === "/connections"
            ? connections
            : request.path.endsWith("/report")
              ? report
              : { items: [] },
        pending: false,
        error: null,
        refetch: () => {
          rereads += 1;
        },
        fetching: false,
      }) as ReturnType<typeof usePluginRoute>
  );
}

/** Waits for every pending save and the re-read after it. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  window.history.replaceState(
    null,
    "",
    "/admin/plugins/nextlyhq-plugin-seo/settings"
  );
  // The AI files rows ask for their preview once llms.txt is on: answered
  // with nothing, so the rows draw without it.
  vi.mocked(writePluginRoute).mockResolvedValue(undefined);
});

const switchNamed = (name: string) => screen.getByRole("switch", { name });

/** Opens one of the screen's tabs by its link. */
const openTab = (name: string) =>
  fireEvent.click(screen.getByRole("link", { name }));

describe("the outputs for AI tools", () => {
  it("keeps plain-text copies off while the site's Proxy has never run, and says why", async () => {
    serving({ _rev: "1", productionAddresses: ["https://rext.ai"] });
    const answered = vi.mocked(usePluginRoute).getMockImplementation();
    vi.mocked(usePluginRoute).mockImplementation(request =>
      request.path === "/proxy-status"
        ? ({
            data: { state: "not-wired", lastSeen: null },
            pending: false,
            error: null,
            refetch: () => undefined,
            fetching: false,
          } as ReturnType<typeof usePluginRoute>)
        : (answered?.(request) as ReturnType<typeof usePluginRoute>)
    );
    window.history.replaceState(
      null,
      "",
      "/admin/plugins/nextlyhq-plugin-seo/settings?tab=crawlers"
    );
    render(<SeoSettingsPage />);

    fireEvent.click(switchNamed("Plain-text copies"));
    await settle();

    expect(switchNamed("Plain-text copies").getAttribute("aria-checked")).toBe(
      "false"
    );
    expect(
      screen.getByText(
        /answered by the site's Proxy, which hasn't handled a request yet/
      )
    ).toBeTruthy();
  });

  it("shows llms.txt and plain-text copies off by default, at the site's own address", () => {
    serving({ _rev: "1", productionAddresses: ["https://rext.ai"] });
    // A link can land on the tab.
    window.history.replaceState(
      null,
      "",
      "/admin/plugins/nextlyhq-plugin-seo/settings?tab=crawlers"
    );
    render(<SeoSettingsPage />);

    expect(
      screen
        .getByRole("link", { name: "Search engines and AI" })
        .getAttribute("aria-current")
    ).toBe("page");
    expect(switchNamed("llms.txt").getAttribute("aria-checked")).toBe("false");
    expect(switchNamed("Plain-text copies").getAttribute("aria-checked")).toBe(
      "false"
    );
    expect(
      screen.getByText(/A plain list of your pages at rext\.ai\/llms\.txt/)
    ).toBeTruthy();
  });

  it("saves each switch turned on, and turned off again", async () => {
    serving({ _rev: "4" });
    render(<SeoSettingsPage />);
    openTab("Search engines and AI");

    fireEvent.click(switchNamed("llms.txt"));
    fireEvent.click(switchNamed("Plain-text copies"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await settle();
    expect(sent).toEqual([{ llmsTxt: true, plainTextCopies: true, _rev: "4" }]);

    fireEvent.click(switchNamed("llms.txt"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await settle();
    expect(sent[1]).toEqual({ llmsTxt: false, _rev: "5" });
  });

  it("shows a switch already on as on", () => {
    serving({ _rev: "1", llmsTxt: true });
    render(<SeoSettingsPage />);
    openTab("Search engines and AI");

    expect(switchNamed("llms.txt").getAttribute("aria-checked")).toBe("true");
  });
});

describe("Search Console on the Connections tab", () => {
  const open = () => openTab("Connections");

  it("can't be connected until the site names a Google sign-in, and says so", () => {
    serving(
      { _rev: "1" },
      {
        searchPings: "sent",
        searchConsole: { configured: false },
        indexNow: {},
      }
    );
    render(<SeoSettingsPage />);
    open();
    const button = screen.getByRole("button", {
      name: "Connect Search Console",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Needs a Google sign-in/)).toBeTruthy();
  });

  it("sends the person to Google to approve read-only access", async () => {
    serving({ _rev: "1" });
    vi.mocked(writePluginRoute).mockResolvedValue({
      url: "https://accounts.google.com/o/oauth2/v2/auth?state=s",
    });
    render(<SeoSettingsPage />);
    open();
    // Watched only once the tab is open, which reads the real address.
    const assign = vi.fn();
    const location = vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      assign,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Connect Search Console" })
    );
    await settle();
    expect(vi.mocked(writePluginRoute)).toHaveBeenCalledWith({
      plugin: "@nextlyhq/plugin-seo",
      path: "/connections/search-console/connect",
    });
    expect(assign).toHaveBeenCalledWith(
      "https://accounts.google.com/o/oauth2/v2/auth?state=s"
    );
    location.mockRestore();
  });

  it("names who is connected, shows what Google says, and disconnects", async () => {
    serving(
      { _rev: "1" },
      {
        searchPings: "sent",
        searchConsole: {
          configured: true,
          connected: { email: "sara@rext.ai", property: "sc-domain:rext.ai" },
        },
        indexNow: {},
      }
    );
    report = {
      from: "2026-10-13",
      to: "2026-11-09",
      clicks: 1234,
      pages: [],
      queries: [{ query: "ai article writer", clicks: 80, impressions: 900 }],
      otherAddress: [
        {
          page: "https://rext.ai/about",
          declared: "https://rext.ai/about",
          chosen: "https://rext.ai/company",
        },
      ],
      checked: 10,
      readAt: "2026-11-15T08:12:00.000Z",
    };
    vi.mocked(writePluginRoute).mockResolvedValue(undefined);
    render(<SeoSettingsPage />);
    open();
    expect(
      screen.getByText(/Connected as sara@rext\.ai · rext\.ai/)
    ).toBeTruthy();
    expect(screen.getByText("1,234")).toBeTruthy();
    expect(screen.getByText("ai article writer")).toBeTruthy();
    expect(screen.getByText("Google uses /company")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(vi.mocked(writePluginRoute)).toHaveBeenCalledWith({
      plugin: "@nextlyhq/plugin-seo",
      path: "/connections/search-console/disconnect",
    });
    expect(rereads).toBe(1);
  });

  it("counts one click as one click, and says when Search Console was read", () => {
    serving(
      { _rev: "1" },
      {
        searchPings: "sent",
        searchConsole: {
          configured: true,
          connected: {
            email: "sara@acme.example",
            property: "sc-domain:acme.example",
          },
        },
        indexNow: {},
      }
    );
    report = {
      from: "2026-10-16",
      to: "2026-11-12",
      clicks: 1,
      pages: [{ page: "https://acme.example/", clicks: 1, impressions: 40 }],
      queries: [
        { query: "acme", clicks: 1, impressions: 30 },
        { query: "acme rockets", clicks: 2, impressions: 10 },
      ],
      otherAddress: [],
      checked: 1,
      readAt: "2026-11-15T08:12:00.000Z",
    };
    render(<SeoSettingsPage />);
    openTab("Connections");
    const summary = screen.getByText(/from Google in the last 28 days/);
    expect(summary.textContent).toBe(
      "1 click from Google in the last 28 days."
    );
    expect(screen.getByText("1 click")).toBeTruthy();
    expect(screen.getByText("2 clicks")).toBeTruthy();
    expect(screen.queryByText(/1 clicks/)).toBeNull();
    expect(screen.getByText("Not the most visited page.")).toBeTruthy();
    expect(
      screen.getByText(
        /^Last read from Search Console .+, and read again once it is six hours old\.$/
      )
    ).toBeTruthy();
  });

  it("says the last failure in plain words", () => {
    serving(
      { _rev: "1" },
      {
        searchPings: "sent",
        searchConsole: {
          configured: true,
          failed: {
            at: "2026-11-11T10:00:00.000Z",
            result: "failed",
            message: "Google no longer accepts this connection.",
          },
        },
        indexNow: {},
      }
    );
    render(<SeoSettingsPage />);
    open();
    expect(
      screen.getByText("Google no longer accepts this connection.")
    ).toBeTruthy();
  });
});

/** The key check's answers, in order, as the stand-in server gives them. */
function keyChecks(...results: IndexNowKeyCheck["result"][]): string[] {
  const asked: string[] = [];
  vi.mocked(writePluginRoute).mockImplementation(async request => {
    // The tab's other checks (the verification codes) answer nothing here.
    if (request.path !== INDEXNOW_KEY_CHECK_PATH) return undefined;
    asked.push(request.path);
    const result = results.shift() ?? "answering";
    return {
      at: new Date().toISOString(),
      result,
      origin: "https://acme.example",
    } as never;
  });
  return asked;
}

describe("IndexNow on the Connections tab", () => {
  it("is off by default, saves switched on, and says when search engines refused its key", async () => {
    serving({ _rev: "2" });
    const asked = keyChecks("answering");
    const { unmount } = render(<SeoSettingsPage />);
    openTab("Connections");
    expect(switchNamed("IndexNow").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(switchNamed("IndexNow"));
    await settle();
    expect(asked).toEqual([INDEXNOW_KEY_CHECK_PATH]);
    expect(screen.getByText("Key file: answering ✓")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await settle();
    expect(sent).toEqual([{ indexNow: true, _rev: "2" }]);
    unmount();

    serving(
      { _rev: "3", indexNow: true },
      {
        searchPings: "sent",
        searchConsole: { configured: true },
        indexNow: {
          last: {
            at: "2026-11-11T10:00:00.000Z",
            result: "refused-key",
            urls: 2,
          },
        },
      }
    );
    render(<SeoSettingsPage />);
    openTab("Connections");
    const row = switchNamed("IndexNow").closest(
      '[role="group"]'
    ) as HTMLElement;
    expect(
      within(row).getByText(/Search engines refused the site's IndexNow key/)
    ).toBeTruthy();
  });

  it("refuses to switch on while the key file doesn't answer, and switches on once a check again finds it", async () => {
    serving({ _rev: "2", productionAddresses: ["https://acme.example"] });
    const asked = keyChecks("not-answering", "answering");
    render(<SeoSettingsPage />);
    openTab("Connections");

    fireEvent.click(switchNamed("IndexNow"));
    await settle();
    expect(switchNamed("IndexNow").getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByText(
        "Bing can't read your key at https://acme.example/[key].txt, so it would refuse every notice. Add withNextly() to next.config, then check again."
      )
    ).toBeTruthy();
    // Nothing to save: the switch stayed off.
    expect(
      (
        screen.getByRole("button", {
          name: "Save changes",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await settle();
    expect(asked).toHaveLength(2);
    expect(switchNamed("IndexNow").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Key file: answering ✓")).toBeTruthy();
  });

  it("checks the key file again once a day while IndexNow is on", async () => {
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    serving(
      { _rev: "3", indexNow: true },
      {
        searchPings: "sent",
        searchConsole: { configured: true },
        indexNow: { keyCheck: { at: dayAgo, result: "answering" } },
      }
    );
    const asked = keyChecks("not-answering");
    render(<SeoSettingsPage />);
    openTab("Connections");
    await settle();

    expect(asked).toEqual([INDEXNOW_KEY_CHECK_PATH]);
    expect(screen.getByText(/Bing can't read your key/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("asks nothing while the last check is under a day old", async () => {
    serving(
      { _rev: "3", indexNow: true },
      {
        searchPings: "sent",
        searchConsole: { configured: true },
        indexNow: {
          keyCheck: { at: new Date().toISOString(), result: "answering" },
        },
      }
    );
    const asked = keyChecks();
    render(<SeoSettingsPage />);
    openTab("Connections");
    await settle();

    expect(asked).toEqual([]);
    expect(screen.getByText("Key file: answering ✓")).toBeTruthy();
  });
});

/**
 * "Connected apps and devices" on Settings › AI › Access: whose connections a
 * row names and what it may do; one part that can't be loaded beside others
 * that are; what revoking one ends, and what "revoke all" ends, counted when
 * it is asked and asked again when it changed; no confirm for a double click;
 * and nothing at all for somebody the server answers nothing.
 */
import {
  act,
  createTestQueryClient,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  Connection,
  ConnectionsEnding,
} from "@admin/services/connectedApi";

const {
  menu,
  zone,
  sources,
  list,
  ending,
  end,
  endAll,
  toastSuccess,
  toastError,
} = vi.hoisted(() => ({
  menu: vi.fn(),
  /** The site's own time zone, as its settings have it. */
  zone: { current: "UTC" },
  sources: vi.fn(),
  list: vi.fn(),
  ending: vi.fn(),
  end: vi.fn(),
  endAll: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@admin/services/connectedApi", () => ({
  getConnectionSources: sources,
  getConnections: list,
  getConnectionsEnding: ending,
  endConnection: end,
  endAllConnections: endAll,
}));
vi.mock("@admin/services/collectionApi", async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchContentMenu: menu,
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: { timezone: zone.current } }),
}));
vi.mock("@admin/components/ui/toaster", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

import { apiKeyKeys } from "@admin/hooks/queries/useApiKeys";

import { CONFIRM_ANSWERS_AFTER_MS } from "../../ai-access/useAnswersAfterAMoment";
import * as CONNECTED_WORDS from "../connected-words";
import { ConnectedSection } from "../ConnectedSection";

const SIGN_INS = {
  source: "core:sign-ins",
  title: "Signed in from a computer",
  about: "Command-line sign-ins made with nextly login.",
  kinds: {
    "sign-in": { one: "command-line sign-in", many: "command-line sign-ins" },
    "agent-pass": { one: "agent pass", many: "agent passes" },
  },
};
const KEYS = {
  source: "core:agent-keys",
  title: "API keys made for agents",
  about: "API keys marked as an agent's.",
  kinds: {
    "agent-key": {
      one: "API key made for an agent",
      many: "API keys made for agents",
    },
  },
};
const APPS = {
  source: "mcp:apps",
  title: "Connected by web address",
  about: "AI apps you approved on the consent page.",
  kinds: { app: { one: "AI app", many: "AI apps" } },
};

const row = (given: Partial<Connection> & { id: string }): Connection => ({
  kind: "sign-in",
  source: SIGN_INS.source,
  person: { id: "sara", name: "Sara Malik", you: false },
  name: "Sara's MacBook",
  address: null,
  may: { level: "person", collections: null },
  madeAt: "2026-12-12T09:00:00.000Z",
  lastUsedAt: "2026-12-20T09:00:00.000Z",
  endsAt: null,
  canEnd: true,
  ...given,
});
const PASS = row({
  id: "pass",
  kind: "agent-pass",
  name: "Claude Code",
  may: { level: "site", collections: null },
  lastUsedAt: null,
});
const KEY = row({
  id: "key",
  kind: "agent-key",
  source: KEYS.source,
  person: { id: "ada", name: "Ada Lovelace", you: true },
  name: "Menu sync",
  may: { level: "read", collections: null },
  lastUsedAt: null,
});

const pageOf = (
  items: Connection[],
  more: { page: number; hasNext: boolean }
) => ({
  items,
  meta: {
    total: 30,
    limit: 20,
    totalPages: 2,
    hasPrev: more.page > 1,
    ...more,
  },
});
const all = (items: Connection[]) => ({
  items,
  meta: {
    total: items.length,
    page: 1,
    limit: 20,
    totalPages: 1,
    hasNext: false,
    hasPrev: false,
  },
});
const counted = (
  given: Partial<ConnectionsEnding> = {}
): ConnectionsEnding => ({
  of: "everybody",
  version: "v1",
  ends: [
    { source: SIGN_INS.source, kind: "sign-in", count: 1 },
    { source: SIGN_INS.source, kind: "agent-pass", count: 1 },
    { source: KEYS.source, kind: "agent-key", count: 2 },
  ],
  people: 3,
  you: true,
  leaves: [],
  overLimit: [],
  failed: [],
  ...given,
});
const refusal = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

let rows: Record<string, Connection[]>;
beforeEach(() => {
  rows = {
    [SIGN_INS.source]: [row({ id: "mac", through: [PASS] })],
    [KEYS.source]: [KEY],
  };
  sources.mockResolvedValue({ everybody: true, sources: [SIGN_INS, KEYS] });
  list.mockImplementation(async (source: string) => all(rows[source] ?? []));
  ending.mockResolvedValue(counted());
  menu.mockResolvedValue({ collections: [], singles: [], groups: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  zone.current = "UTC";
});

const show = (accessOff = false, queryClient = createTestQueryClient()) =>
  render(<ConnectedSection accessOff={accessOff} />, { queryClient });
/** The moment the page is read at; the timers stay real. */
const at = (now: string) =>
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
const button = (name: string | RegExp) => screen.findByRole("button", { name });
/** Waits until the open question may be answered, then presses its confirm. */
async function confirm(name: string): Promise<HTMLElement> {
  const asked = await screen.findByRole("alertdialog");
  const press = within(asked).getByRole("button", { name });
  await waitFor(() => expect(press).toBeEnabled());
  await act(async () => {
    await new Promise(done => setTimeout(done, CONFIRM_ANSWERS_AFTER_MS + 50));
  });
  fireEvent.click(press);
  return asked;
}

describe("the list", () => {
  it("names whose each is, since when, what it may do and when it was used", async () => {
    at("2026-12-29T11:30:00.000Z");
    show();
    const mac = (await screen.findByText("Sara's MacBook")).closest("li");
    expect(mac).toHaveTextContent("Sara Malik · signed in");
    expect(mac).toHaveTextContent("As Sara Malik");
    expect(mac).toHaveTextContent(/Used .*20/);
    expect(mac).toHaveTextContent("Claude Code");
    expect(mac).toHaveTextContent(CONNECTED_WORDS.through);
    const key = (await screen.findByText("Menu sync")).closest("li");
    expect(key).toHaveTextContent("You · API key, made");
    expect(key).toHaveTextContent("Read only");
    expect(key).toHaveTextContent(CONNECTED_WORDS.unused);
  });

  it("says yesterday of the day before, by the calendar of the site's own zone", async () => {
    // Half past midnight in New York, a day after its clocks went forward: a
    // day before that is 23 hours long.
    at("2026-03-09T04:30:00.000Z");
    zone.current = "America/New_York";
    sources.mockResolvedValue({ everybody: true, sources: [SIGN_INS] });
    const used = (id: string, lastUsedAt: string) =>
      row({ id, name: id, lastUsedAt });
    rows = {
      [SIGN_INS.source]: [
        used("today", "2026-03-09T04:10:00.000Z"),
        used("the 8th", "2026-03-08T12:00:00.000Z"),
        used("the 7th", "2026-03-07T20:00:00.000Z"),
      ],
    };
    show();
    const of = async (name: string) =>
      (await screen.findByText(name)).closest("li");
    expect(await of("today")).toHaveTextContent("Used today");
    expect(await of("the 8th")).toHaveTextContent("Used yesterday");
    expect(await of("the 7th")).not.toHaveTextContent(/yesterday|today,/);
  });

  it("says nothing of a pass's use, of which none is kept", async () => {
    show();
    const pass = (await screen.findByText("Claude Code")).closest("li");
    expect(pass).not.toHaveTextContent(/Used|Not used/);
  });

  it("holds one's own alone for anyone else, and doesn't say whose", async () => {
    sources.mockResolvedValue({ everybody: false, sources: [SIGN_INS, KEYS] });
    rows = { [KEYS.source]: [KEY] };
    show();
    const key = (await screen.findByText("Menu sync")).closest("li");
    expect(key).not.toHaveTextContent("You ·");
    expect(await button(CONNECTED_WORDS.revokeAllMine)).toBeVisible();
    expect(screen.queryByText(/everybody|other people/i)).toBeNull();
  });

  it("says that nobody is connected yet, and how that changes", async () => {
    rows = {};
    show();
    expect(
      await screen.findByText(/None yet\. They appear here once someone runs/)
    ).toHaveTextContent("nextly login against this site.");
    // Nothing to revoke, so nothing offers it.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Revoke/ })).toBeNull()
    );
  });

  it("still offers to revoke all where a part that can't be loaded may hold some", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [SIGN_INS, APPS] });
    list.mockImplementation(async (source: string) => {
      if (source === APPS.source) throw refusal(503, "down");
      return all([]);
    });
    show();
    await screen.findByText(CONNECTED_WORDS.failed);
    expect(await button(CONNECTED_WORDS.revokeAll)).toBeVisible();
  });

  it("gives what has no name one, and a row nobody may end no button", async () => {
    rows = {
      [SIGN_INS.source]: [row({ id: "mac", name: null })],
      [KEYS.source]: [{ ...KEY, canEnd: false }],
    };
    show();
    expect(await button("Revoke Unnamed computer")).toBeVisible();
    await screen.findByText("Menu sync");
    expect(
      screen.queryByRole("button", { name: "Revoke Menu sync" })
    ).toBeNull();
  });

  it("shows a name with the address it was given, or says that there is none", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [APPS] });
    const app = { kind: "app", source: APPS.source };
    const may = { level: "draft" as const, collections: ["posts", "pages"] };
    rows = {
      [APPS.source]: [
        row({ ...app, id: "a", name: "Claude", address: "claude.ai", may }),
        row({ ...app, id: "b", name: "Menu bot", address: null, may }),
      ],
    };
    show();
    const claude = (await screen.findByText("Claude")).closest("li");
    expect(claude).toHaveTextContent("claude.ai · Sara Malik · connected");
    expect(claude).toHaveTextContent("Read, and write drafts");
    expect(claude).toHaveTextContent("posts, pages");
    const bot = screen.getByText("Menu bot").closest("li");
    expect(bot).toHaveTextContent("No address given · Sara Malik · connected");
  });

  it("names collections and Singles as the reader's own menu does, and one it lacks by its address", async () => {
    menu.mockResolvedValue({
      collections: [
        { name: "posts", label: "Blog post", labels: { plural: "Blog posts" } },
      ],
      singles: [{ slug: "hours", label: "Opening hours" }],
      groups: [],
    });
    sources.mockResolvedValue({ everybody: true, sources: [APPS] });
    rows = {
      [APPS.source]: [
        row({
          id: "a",
          kind: "app",
          source: APPS.source,
          name: "Menu bot",
          may: { level: "read", collections: ["posts", "hours", "secret-one"] },
        }),
      ],
    };
    show();
    const bot = (await screen.findByText("Menu bot")).closest("li");
    await waitFor(() =>
      expect(bot).toHaveTextContent("Blog posts, Opening hours, secret-one")
    );
  });

  it("keeps core's words for core's own, whatever a plugin calls its kinds", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [APPS] });
    rows = {
      [APPS.source]: [
        row({ id: "a", kind: "sign-in", source: APPS.source, name: null }),
      ],
    };
    show();
    const line = (await screen.findByText("Unnamed connection")).closest("li");
    expect(line).toHaveTextContent("No address given · Sara Malik · connected");
    fireEvent.click(await button("Revoke Unnamed connection"));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "Unnamed connection is refused from its next call. This person can connect it again."
    );
  });

  it("says so when it may work in no collection", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [APPS] });
    rows = {
      [APPS.source]: [
        row({
          id: "a",
          kind: "app",
          source: APPS.source,
          name: "Menu bot",
          may: { level: "read", collections: [] },
        }),
      ],
    };
    show();
    const bot = (await screen.findByText("Menu bot")).closest("li");
    expect(bot).toHaveTextContent("Read onlyNo collections");
  });

  it("keeps two parts of one title apart, whatever the title", async () => {
    const wrong = vi.spyOn(console, "error").mockImplementation(() => {});
    const twin = (source: string) => ({
      ...APPS,
      source,
      title: CONNECTED_WORDS.computers,
      about: null,
    });
    sources.mockResolvedValue({
      everybody: true,
      sources: [twin("@acme/one:apps"), twin("@acme/two:apps")],
    });
    rows = {
      "@acme/one:apps": [
        row({ id: "a", kind: "app", source: "@acme/one:apps", name: "First" }),
      ],
    };
    show();
    expect(await screen.findByText("First")).toBeVisible();
    expect(
      screen.getAllByRole("heading", { name: CONNECTED_WORDS.computers })
    ).toHaveLength(2);
    // The empty one is a plugin's, so it doesn't speak of signing in.
    expect(await screen.findByText(CONNECTED_WORDS.none)).toBeVisible();
    expect(wrong).not.toHaveBeenCalled();
    wrong.mockRestore();
  });

  it("shows a plugin's own line under its heading, and none where it gives none", async () => {
    sources.mockResolvedValue({
      everybody: true,
      sources: [
        APPS,
        { ...APPS, source: "other:apps", title: "Other apps", about: null },
      ],
    });
    show();
    const part = await screen.findByRole("region", { name: APPS.title });
    expect(within(part).getByText(APPS.about)).toBeInTheDocument();
    const other = screen.getByRole("region", { name: "Other apps" });
    await within(other).findByText(CONNECTED_WORDS.none);
    expect(within(other).getAllByText(/./)).toHaveLength(2);
  });

  it("shows the other parts when one can't be loaded, and asks it again", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [SIGN_INS, APPS] });
    list.mockImplementation(async (source: string) => {
      if (source === APPS.source) throw refusal(503, "down");
      return all(rows[source] ?? []);
    });
    show();
    expect(await screen.findByText("Sara's MacBook")).toBeVisible();
    const failed = await screen.findByText(CONNECTED_WORDS.failed);
    list.mockImplementation(async () => all([]));
    fireEvent.click(
      within(failed.parentElement as HTMLElement).getByRole("button")
    );
    await waitFor(() =>
      expect(screen.queryByText(CONNECTED_WORDS.failed)).toBeNull()
    );
  });

  it("shows more when asked, and keeps what it showed", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [KEYS] });
    list.mockImplementation(async (_source: string, page: number) =>
      page === 1
        ? pageOf([KEY], { page: 1, hasNext: true })
        : pageOf([{ ...KEY, id: "second", name: "Stock sync" }], {
            page: 2,
            hasNext: false,
          })
    );
    show();
    fireEvent.click(await button(CONNECTED_WORDS.more));
    expect(await screen.findByText("Stock sync")).toBeVisible();
    expect(screen.getByText("Menu sync")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: CONNECTED_WORDS.more })
    ).toBeNull();
  });

  it("says that what is connected waits while AI access is Off", async () => {
    show(true);
    expect(await screen.findByText(CONNECTED_WORDS.whileOff)).toBeVisible();
  });

  it("isn't there for somebody the server refuses, and says so of a fault", async () => {
    sources.mockRejectedValue(refusal(403, "no"));
    const { unmount } = show();
    await waitFor(() =>
      expect(screen.queryByText(CONNECTED_WORDS.title)).toBeNull()
    );
    unmount();
    sources.mockRejectedValue(refusal(500, "down"));
    show();
    expect(await screen.findByText(CONNECTED_WORDS.allFailed)).toBeVisible();
  });
});

describe("revoking one", () => {
  it("names what ends with it, ends it, says so, and leaves the focus on the list", async () => {
    end.mockResolvedValue("Revoked. It is refused from its next call.");
    show();
    fireEvent.click(await button("Revoke Sara's MacBook"));
    const asked = await confirm(CONNECTED_WORDS.revoke);
    expect(asked).toHaveTextContent(
      "Sara's MacBook and the agent working through it (Claude Code) are signed out at once."
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        "Revoked. It is refused from its next call."
      )
    );
    expect(end.mock.calls[0]?.[0]).toMatchObject({
      source: SIGN_INS.source,
      id: "mac",
    });
    expect(
      await screen.findByRole("heading", { name: CONNECTED_WORDS.title })
    ).toHaveFocus();
  });

  it("isn't confirmed by the second click of a double click", async () => {
    show();
    fireEvent.click(await button("Revoke Menu sync"));
    const asked = await screen.findByRole("alertdialog");
    fireEvent.click(within(asked).getByRole("button", { name: "Revoke" }));
    expect(end).not.toHaveBeenCalled();
    expect(asked).toHaveTextContent("An API key has to be made new.");
  });

  it("stays open and says why when it is refused", async () => {
    end.mockRejectedValue(refusal(503, "This could not be revoked now."));
    show();
    fireEvent.click(await button("Revoke Menu sync"));
    const asked = await confirm(CONNECTED_WORDS.revoke);
    expect(await within(asked).findByRole("alert")).toHaveTextContent(
      CONNECTED_WORDS.notRevoked
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("revoking all", () => {
  it("says how many of each it ends, of how many people, and that a key must be made new", async () => {
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    const asked = await screen.findByRole("alertdialog", {
      name: CONNECTED_WORDS.askAllTitle,
    });
    await waitFor(() =>
      expect(asked).toHaveTextContent(
        "1 command-line sign-in, 1 agent pass, and 2 API keys made for agents, of 3 people, are ended at once, your own included."
      )
    );
    expect(asked).toHaveTextContent(
      "People can sign in and connect again; an API key has to be made new."
    );
  });

  it("ends exactly what it counted", async () => {
    endAll.mockResolvedValue("Revoked: 4.");
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    await confirm(CONNECTED_WORDS.revokeAll);
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Revoked: 4.")
    );
    expect(endAll.mock.calls[0]?.[0]).toMatchObject({
      of: "everybody",
      version: "v1",
    });
  });

  it("asks again with the new numbers when something changed meanwhile", async () => {
    endAll.mockRejectedValue(refusal(409, "What is connected has changed."));
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    const asked = await screen.findByRole("alertdialog");
    await waitFor(() => expect(asked).toHaveTextContent("of 3 people"));
    ending.mockResolvedValue(counted({ version: "v2", people: 4 }));
    await confirm(CONNECTED_WORDS.revokeAll);
    await waitFor(() => expect(asked).toHaveTextContent("of 4 people"));
    expect(within(asked).getByRole("alert")).toHaveTextContent(
      "What is connected has changed."
    );
    endAll.mockResolvedValue("Revoked: 4.");
    await confirm(CONNECTED_WORDS.revokeAll);
    await waitFor(() => expect(endAll).toHaveBeenCalledTimes(2));
    expect(endAll.mock.calls[1]?.[0]).toMatchObject({ version: "v2" });
  });

  it("says what stays, what is over the limit and what can't be read", async () => {
    ending.mockResolvedValue(
      counted({
        leaves: [
          {
            source: KEYS.source,
            kind: "agent-key",
            count: 2,
            why: "not-allowed",
          },
        ],
        overLimit: [{ source: SIGN_INS.source, count: 7 }],
        failed: [KEYS.source],
      })
    );
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    const asked = await screen.findByRole("alertdialog");
    await waitFor(() =>
      expect(asked).toHaveTextContent(
        "2 API keys made for agents stay: you may not revoke them."
      )
    );
    expect(asked).toHaveTextContent("7 will be left");
    expect(asked).toHaveTextContent(
      "Can't be read now, so nothing of it is revoked: API keys made for agents."
    );
  });

  it.each([
    [
      "what stays is not this person's to end",
      {
        leaves: [
          {
            source: KEYS.source,
            kind: "agent-key",
            count: 2,
            why: "not-allowed" as const,
          },
        ],
      },
    ],
    ["a part can't be read", { failed: [KEYS.source] }],
  ])("doesn't say that nothing is connected where %s", async (_, rest) => {
    ending.mockResolvedValue(
      counted({ ends: [], people: 0, you: false, ...rest })
    );
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    const asked = await screen.findByRole("alertdialog");
    expect(
      await within(asked).findByText(CONNECTED_WORDS.nothingToRevoke)
    ).toBeVisible();
    expect(asked).not.toHaveTextContent(CONNECTED_WORDS.nothing);
    expect(
      within(asked).getByRole("button", { name: CONNECTED_WORDS.revokeAll })
    ).toBeDisabled();
  });

  it("has nothing to confirm when nothing is connected", async () => {
    ending.mockResolvedValue(counted({ ends: [], people: 0, you: false }));
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    const asked = await screen.findByRole("alertdialog");
    expect(
      await within(asked).findByText(CONNECTED_WORDS.nothing)
    ).toBeVisible();
    expect(
      within(asked).getByRole("button", { name: CONNECTED_WORDS.revokeAll })
    ).toBeDisabled();
  });
});

describe("the API keys' own page", () => {
  it.each([
    ["one was", "Revoke Menu sync", CONNECTED_WORDS.revoke],
    ["all were", CONNECTED_WORDS.revokeAll, CONNECTED_WORDS.revokeAll],
  ])("reads its keys again once %s revoked here", async (_, ask, answer) => {
    end.mockResolvedValue("Revoked.");
    endAll.mockResolvedValue("Revoked: 4.");
    const queryClient = createTestQueryClient();
    // Kept while no page shows it, as after a visit to that page.
    queryClient.setQueryDefaults(apiKeyKeys.all(), { gcTime: Infinity });
    queryClient.setQueryData(apiKeyKeys.lists(), { items: [] });
    show(false, queryClient);
    const outdated = () =>
      queryClient.getQueryState(apiKeyKeys.lists())?.isInvalidated;
    const asks = await button(ask);
    expect(outdated()).toBe(false);
    fireEvent.click(asks);
    await confirm(answer);
    await waitFor(() => expect(outdated()).toBe(true));
  });
});

describe("when the list can't be read again", () => {
  const down = () => refusal(503, "down");
  const retry = async (words: string) => {
    const failed = await screen.findByText(words);
    fireEvent.click(
      within(failed.parentElement as HTMLElement).getByRole("button", {
        name: CONNECTED_WORDS.retry,
      })
    );
  };
  /** Revokes the API key of a page that has more, after which nothing can be read. */
  async function revokeTheKey(): Promise<void> {
    sources.mockResolvedValue({ everybody: true, sources: [KEYS] });
    const other = { ...KEY, id: "other", name: "Stock sync" };
    list.mockResolvedValue(pageOf([KEY, other], { page: 1, hasNext: true }));
    end.mockImplementation(async () => {
      list.mockRejectedValue(down());
      return "Revoked.";
    });
    show();
    fireEvent.click(await button("Revoke Menu sync"));
    await confirm(CONNECTED_WORDS.revoke);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  }

  it("doesn't show the one just revoked, and asks for all it shows, not for the next page", async () => {
    await revokeTheKey();
    await screen.findByText(CONNECTED_WORDS.failed);
    expect(screen.queryByText("Menu sync")).toBeNull();
    expect(screen.getByText("Stock sync")).toBeVisible();

    list.mockClear();
    list.mockResolvedValue(all([{ ...KEY, id: "new", name: "Read anew" }]));
    await retry(CONNECTED_WORDS.failed);
    expect(await screen.findByText("Read anew")).toBeVisible();
    expect(screen.queryByText("Stock sync")).toBeNull();
    expect(list.mock.calls.map(call => call[1])).toEqual([1]);
  });

  it("asks for the next page again where that is what failed", async () => {
    sources.mockResolvedValue({ everybody: true, sources: [KEYS] });
    list.mockImplementation(async (_source: string, page: number) => {
      if (page === 2) throw down();
      return pageOf([KEY], { page: 1, hasNext: true });
    });
    show();
    fireEvent.click(await button(CONNECTED_WORDS.more));
    await screen.findByText(CONNECTED_WORDS.failed);
    list.mockClear();
    list.mockResolvedValue(
      pageOf([{ ...KEY, id: "second", name: "Stock sync" }], {
        page: 2,
        hasNext: false,
      })
    );
    await retry(CONNECTED_WORDS.failed);
    expect(await screen.findByText("Stock sync")).toBeVisible();
    expect(screen.getByText("Menu sync")).toBeVisible();
    expect(list.mock.calls.map(call => call[1])).toEqual([2]);
  });

  it("doesn't take a part that was empty for empty once it can't be read", async () => {
    rows = { [KEYS.source]: [KEY] };
    end.mockImplementation(async () => {
      list.mockRejectedValue(down());
      return "Revoked.";
    });
    show();
    fireEvent.click(await button("Revoke Menu sync"));
    await confirm(CONNECTED_WORDS.revoke);
    await waitFor(() =>
      expect(screen.getAllByText(CONNECTED_WORDS.failed)).toHaveLength(2)
    );
    expect(await button(CONNECTED_WORDS.revokeAll)).toBeVisible();
  });

  it("shows nobody else's to a person who may no longer see everybody's", async () => {
    end.mockImplementation(async () => {
      sources.mockResolvedValue({
        everybody: false,
        sources: [SIGN_INS, KEYS],
      });
      list.mockRejectedValue(down());
      return "Revoked.";
    });
    show();
    fireEvent.click(await button("Revoke Menu sync"));
    await confirm(CONNECTED_WORDS.revoke);
    expect(await button(CONNECTED_WORDS.revokeAllMine)).toBeVisible();
    await waitFor(() =>
      expect(screen.getAllByText(CONNECTED_WORDS.failed)).toHaveLength(2)
    );
    expect(screen.queryByText("Sara's MacBook")).toBeNull();
  });

  it("takes an agent just revoked from under its sign-in, which stands", async () => {
    end.mockImplementation(async () => {
      list.mockRejectedValue(down());
      return "Revoked.";
    });
    show();
    fireEvent.click(await button("Revoke Claude Code"));
    await confirm(CONNECTED_WORDS.revoke);
    await waitFor(() => expect(screen.queryByText("Claude Code")).toBeNull());
    expect(screen.getByText("Sara's MacBook")).toBeVisible();
  });

  it("keeps the list that is there when its parts can't be read again", async () => {
    end.mockImplementation(async () => {
      sources.mockRejectedValue(down());
      return "Revoked.";
    });
    show();
    fireEvent.click(await button("Revoke Claude Code"));
    await confirm(CONNECTED_WORDS.revoke);
    expect(await screen.findByText(CONNECTED_WORDS.allFailed)).toBeVisible();
    expect(screen.getByText("Sara's MacBook")).toBeVisible();
    sources.mockResolvedValue({ everybody: true, sources: [SIGN_INS, KEYS] });
    await retry(CONNECTED_WORDS.allFailed);
    await waitFor(() =>
      expect(screen.queryByText(CONNECTED_WORDS.allFailed)).toBeNull()
    );
  });

  it("shows nothing it read before everything was revoked", async () => {
    endAll.mockImplementation(async () => {
      list.mockRejectedValue(down());
      return "Revoked: 4.";
    });
    show();
    await screen.findByText("Menu sync");
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    await confirm(CONNECTED_WORDS.revokeAll);
    await waitFor(() =>
      expect(screen.getAllByText(CONNECTED_WORDS.failed)).toHaveLength(2)
    );
    expect(screen.queryByText("Menu sync")).toBeNull();
    expect(screen.queryByText("Sara's MacBook")).toBeNull();
  });

  it("shows no old number when counting again fails, and confirms none", async () => {
    endAll.mockImplementation(async () => {
      ending.mockRejectedValue(refusal(503, "It can't be counted now."));
      throw refusal(409, "What is connected has changed.");
    });
    show();
    fireEvent.click(await button(CONNECTED_WORDS.revokeAll));
    const asked = await screen.findByRole("alertdialog");
    await waitFor(() => expect(asked).toHaveTextContent("of 3 people"));
    await confirm(CONNECTED_WORDS.revokeAll);
    expect(
      await within(asked).findByText(/It can't be counted now\./)
    ).toBeVisible();
    expect(asked).not.toHaveTextContent("of 3 people");
    expect(
      within(asked).getByRole("button", { name: CONNECTED_WORDS.revokeAll })
    ).toBeDisabled();

    ending.mockResolvedValue(counted({ version: "v3", people: 4 }));
    fireEvent.click(
      within(asked).getByRole("button", { name: CONNECTED_WORDS.retry })
    );
    await waitFor(() => expect(asked).toHaveTextContent("of 4 people"));
    expect(
      within(asked).getByRole("button", { name: CONNECTED_WORDS.revokeAll })
    ).toBeEnabled();
  });
});

describe("whose connections a question is about", () => {
  const mineOnly = { everybody: false, sources: [SIGN_INS, KEYS] };
  const everybodys = { everybody: true, sources: [SIGN_INS, KEYS] };
  const askAll = async (label: string): Promise<HTMLElement> => {
    fireEvent.click(await button(label));
    return screen.findByRole("alertdialog");
  };
  beforeEach(() => {
    // As the server answers: whose it is asked for, or, asked for nobody's in
    // particular, everybody's to a person who may see them.
    ending.mockImplementation(async (of: "mine" | "everybody" = "everybody") =>
      counted({ of, version: of, people: of === "mine" ? 1 : 3 })
    );
    endAll.mockResolvedValue("Revoked.");
  });

  it("asks for, counts and ends one's own where the page shows one's own, though the person may see everybody's by now", async () => {
    sources.mockResolvedValue(mineOnly);
    show();
    const asked = await askAll(CONNECTED_WORDS.revokeAllMine);
    expect(asked).toHaveTextContent(CONNECTED_WORDS.askMineTitle);
    await confirm(CONNECTED_WORDS.revokeAllMine);
    await waitFor(() => expect(endAll).toHaveBeenCalledTimes(1));
    expect(endAll.mock.calls[0]?.[0]).toEqual({ of: "mine", version: "mine" });
    expect(list.mock.calls.map(call => call[2])).not.toContain("everybody");
    expect(list.mock.calls.map(call => call[2])).toContain("mine");
  });

  it("confirms no count of anybody else's than it asks about", async () => {
    sources.mockResolvedValue(mineOnly);
    ending.mockResolvedValue(counted({ of: "everybody" }));
    show();
    const asked = await askAll(CONNECTED_WORDS.revokeAllMine);
    expect(
      await within(asked).findByRole("button", { name: CONNECTED_WORDS.retry })
    ).toBeVisible();
    expect(asked).not.toHaveTextContent("of 3 people");
    expect(
      within(asked).getByRole("button", { name: CONNECTED_WORDS.revokeAllMine })
    ).toBeDisabled();
  });

  it.each([
    [
      "loses the right to everybody's",
      everybodys,
      mineOnly,
      CONNECTED_WORDS.revokeAll,
      CONNECTED_WORDS.revokeAllMine,
      refusal(403, "You may not do this."),
    ],
    [
      "gains the right to everybody's",
      mineOnly,
      everybodys,
      CONNECTED_WORDS.revokeAllMine,
      CONNECTED_WORDS.revokeAll,
      refusal(409, "What is connected has changed."),
    ],
  ])(
    "closes, and says so, when the person %s while it is open",
    async (_, before, after, label, then, refused) => {
      sources.mockResolvedValue(before);
      endAll.mockImplementation(async () => {
        sources.mockResolvedValue(after);
        throw refused;
      });
      show();
      await askAll(label);
      await confirm(label);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(toastError).toHaveBeenCalledWith(CONNECTED_WORDS.scopeChanged);
      expect(await button(then)).toBeVisible();
      expect(endAll).toHaveBeenCalledTimes(1);
      expect(endAll.mock.calls[0]?.[0]).toMatchObject({
        of: before.everybody ? "everybody" : "mine",
      });
    }
  );

  it("says what was revoked, and nothing else, when the right changed as it was", async () => {
    sources.mockResolvedValue(everybodys);
    endAll.mockImplementation(async () => {
      sources.mockResolvedValue(mineOnly);
      return "Revoked: 4.";
    });
    show();
    await askAll(CONNECTED_WORDS.revokeAll);
    await confirm(CONNECTED_WORDS.revokeAll);
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Revoked: 4.")
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("follows the person's own right once everybody's is refused", async () => {
    sources.mockResolvedValueOnce(everybodys).mockResolvedValue(mineOnly);
    list.mockImplementation(
      async (source: string, _page: number, of: "mine" | "everybody") => {
        if (of !== "mine") throw refusal(403, "You may not do this.");
        return all(rows[source] ?? []);
      }
    );
    show();
    expect(await button(CONNECTED_WORDS.revokeAllMine)).toBeVisible();
    expect(await screen.findByText("Menu sync")).toBeVisible();
  });
});

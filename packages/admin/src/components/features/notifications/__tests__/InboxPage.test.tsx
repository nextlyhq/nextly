/**
 * The Inbox page: its rules line, its views, the kind filter's choices, what
 * opening the page and opening an item read, a fixed alert, a collapsed row
 * opened in place, and choosing items for the bar's actions.
 *
 * The admin's API client is replaced by a small server that holds the
 * person's items, their read and Done state, and the kinds the person may
 * receive, and records every request. So "opening the page marks nothing
 * read" is asked of the server's state, not of which function was called.
 *
 * @module components/features/notifications/__tests__/InboxPage.test
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Notice, ReceivableKind } from "../notices-api";

type Item = Notice;

const server = vi.hoisted(() => ({
  /** Every item the person has, newest first. */
  items: [] as Item[],
  /** The kinds the person may receive, as `/notices/kinds` answers. */
  kinds: [] as ReceivableKind[],
  /** Every request, as `GET /path` or `POST /path`. */
  asked: [] as string[],
}));

vi.mock("@admin/lib/api/protectedApi", () => {
  const named = (body: Record<string, unknown>, id: string) =>
    Array.isArray(body.ids) && body.ids.includes(id);
  /** The items a view lists: its tab's, not Done; or the Done ones. */
  const inView = (view: string | null) =>
    server.items.filter(item =>
      view === "done"
        ? item.doneAt !== null
        : item.doneAt === null &&
          (view === null ||
            (view === "alerts") === (item.intent === "operational"))
    );
  const mark = (
    body: Record<string, unknown>,
    change: (item: Item) => boolean
  ): number =>
    server.items.filter(item => named(body, item.id) && change(item)).length;
  return {
    protectedApi: {
      get: vi.fn(async (path: string) => {
        server.asked.push(`GET ${path}`);
        const url = new URL(path, "https://admin.test");
        if (url.pathname === "/notices/kinds") {
          return { items: server.kinds.map(kind => ({ ...kind })) };
        }
        if (url.pathname === "/notices/count") {
          const live = server.items.filter(item => item.doneAt === null);
          const open = live.filter(
            item => item.intent === "operational" && item.resolvedAt === null
          );
          const forYou = live.filter(
            item => item.intent === "activity" && item.readAt === null
          ).length;
          return {
            total: forYou + open.filter(item => item.readAt === null).length,
            forYou,
            alerts: open.length,
            critical: open.filter(item => item.critical).length,
          };
        }
        if (url.pathname === "/notices") {
          const kind = url.searchParams.get("kind");
          const group = url.searchParams.get("group");
          let items = inView(url.searchParams.get("tab"));
          if (kind !== null) items = items.filter(item => item.kind === kind);
          if (url.searchParams.get("unread") === "true") {
            items = items.filter(item => item.readAt === null);
          }
          if (group !== null) {
            items = (groupMembers[group] ?? []).map(
              id => server.items.find(item => item.id === id)!
            );
          }
          const limit = Number(url.searchParams.get("limit") ?? 20);
          const page = Number(url.searchParams.get("page") ?? 1);
          const shown = items.slice((page - 1) * limit, page * limit);
          return {
            items: shown.map(item => ({ ...item })),
            meta: {
              total: items.length,
              page,
              limit,
              totalPages: Math.ceil(items.length / limit),
              hasNext: page * limit < items.length,
            },
          };
        }
        throw new Error(`no such route: ${path}`);
      }),
      post: vi.fn(async (path: string, body: Record<string, unknown>) => {
        server.asked.push(`POST ${path}`);
        const now = new Date().toISOString();
        if (path === "/notices/read") {
          return {
            marked: mark(body, item => {
              if (item.readAt !== null) return false;
              item.readAt = now;
              return true;
            }),
          };
        }
        if (path === "/notices/unread") {
          return {
            marked: mark(body, item => {
              if (item.readAt === null) return false;
              item.readAt = null;
              return true;
            }),
          };
        }
        if (path === "/notices/done") {
          return {
            marked: mark(body, item => {
              item.doneAt = now;
              return true;
            }),
          };
        }
        if (path === "/notices/undone") {
          return {
            marked: mark(body, item => {
              item.doneAt = null;
              return true;
            }),
          };
        }
        throw new Error(`no such route: ${path}`);
      }),
    },
  };
});

vi.mock("@admin/components/ui/toaster", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/components/ui/toaster")
  >("@admin/components/ui/toaster");
  return { ...actual, toast: { ...actual.toast, error: vi.fn() } };
});
vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));
vi.mock("@admin/lib/route-preload", () => ({ preloadRoute: vi.fn() }));

/** Each group's members, by the group key the list gives the row. */
const groupMembers: Record<string, string[]> = {};

import { INBOX_RULES, InboxPage } from "../InboxPage";

const HOUR = 60 * 60 * 1000;

function item(
  id: string,
  title: string,
  options: {
    kind?: string;
    read?: boolean;
    link?: string | null;
    hoursAgo?: number;
    alert?: boolean;
    fixedHoursAgo?: number;
    group?: { key: string; count: number };
    body?: string;
  } = {}
): Item {
  const at = new Date(
    Date.now() - (options.hoursAgo ?? 2) * HOUR
  ).toISOString();
  return {
    id,
    kind: options.kind ?? "workflows.assigned",
    title,
    ...(options.body === undefined ? {} : { body: options.body }),
    subject: {
      type: "thing",
      id: `s-${id}`,
      link: options.link === undefined ? `/admin/things/${id}` : options.link,
      gone: false,
    },
    createdAt: at,
    updatedAt: at,
    readAt: options.read ? new Date().toISOString() : null,
    intent: options.alert ? "operational" : "activity",
    critical: false,
    resolvedAt:
      options.fixedHoursAgo === undefined
        ? null
        : new Date(Date.now() - options.fixedHoursAgo * HOUR).toISOString(),
    doneAt: null,
    group: options.group ?? null,
  };
}

function wrapper(): (props: { children: ReactNode }) => ReactElement {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
    },
  });
  return ({ children }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function renderPage(): void {
  render(<InboxPage />, { wrapper: wrapper() });
}

/** The list a view shows, once it is in. */
async function list(name: string): Promise<HTMLElement> {
  return screen.findByRole("list", { name });
}

const unreadOnServer = (): number =>
  server.items.filter(entry => entry.readAt === null).length;

const EDITOR_KINDS: ReceivableKind[] = [
  { key: "workflows.assigned", label: "Assigned to you", tab: "for-you" },
  { key: "releases.stopped", label: "Release stopped", tab: "alerts" },
];

const SUPER_ADMIN_KINDS: ReceivableKind[] = [
  ...EDITOR_KINDS,
  { key: "webhooks.failed", label: "Webhook delivery failed", tab: "alerts" },
  { key: "forms.submitted", label: "New submissions", tab: "for-you" },
];

beforeAll(() => {
  // Radix's select reads these, which jsdom does not draw.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  server.items = [];
  server.kinds = EDITOR_KINDS;
  server.asked = [];
  for (const key of Object.keys(groupMembers)) delete groupMembers[key];
});

describe("the Inbox page", () => {
  it("states its rules in one line", async () => {
    renderPage();
    expect(
      screen.getByText("Read when you open an item · Kept 90 days")
    ).toBeVisible();
    expect(INBOX_RULES).toBe("Read when you open an item · Kept 90 days");
  });

  it("opens over three unread items and leaves all three unread on the server", async () => {
    server.items = [
      item("a", "Spring launch was assigned to you"),
      item("b", "About us was assigned to you"),
      item("c", "Pricing was assigned to you"),
    ];
    renderPage();
    const shown = await list("For you");
    expect(within(shown).getAllByRole("listitem")).toHaveLength(3);
    await waitFor(() => expect(server.asked.length).toBeGreaterThan(2));
    expect(unreadOnServer()).toBe(3);
    expect(server.asked.filter(entry => entry.startsWith("POST"))).toEqual([]);
  });

  it("has three views, For you, Alerts and Done", async () => {
    server.items = [
      item("a", "Spring launch was assigned to you"),
      item("b", "Email isn't sending", { alert: true }),
    ];
    renderPage();
    await list("For you");
    const tabs = within(
      screen.getByRole("tablist", { name: "Inbox views" })
    ).getAllByRole("tab");
    await waitFor(() =>
      expect(tabs.map(tab => tab.textContent)).toEqual([
        "For you1 unread",
        "Alerts1 open",
        "Done",
      ])
    );
    fireEvent.mouseDown(tabs[1]!);
    expect(
      within(await list("Alerts")).getByText("Email isn't sending")
    ).toBeVisible();
    fireEvent.mouseDown(tabs[2]!);
    expect(
      await screen.findByText(
        "Nothing is marked Done. Items you mark Done are kept here."
      )
    ).toBeVisible();
  });

  it.each([
    ["an editor", EDITOR_KINDS, ["All kinds", "Assigned to you"]],
    [
      "a super admin",
      SUPER_ADMIN_KINDS,
      ["All kinds", "Assigned to you", "New submissions"],
    ],
  ])(
    "offers %s only the kinds they may receive, of the view shown",
    async (_, kinds, choices) => {
      server.kinds = kinds;
      server.items = [item("a", "Spring launch was assigned to you")];
      renderPage();
      await list("For you");
      await waitFor(() => expect(server.asked).toContain("GET /notices/kinds"));
      await userEvent.click(screen.getByRole("combobox", { name: "Kind" }));
      const options = await screen.findAllByRole("option");
      expect(options.map(option => option.textContent)).toEqual(choices);
    }
  );

  it("asks for one kind's items, and unread ones only, from the first page", async () => {
    server.kinds = SUPER_ADMIN_KINDS;
    server.items = [
      item("a", "Spring launch was assigned to you", { read: true }),
      item("b", "3 new submissions on Contact", { kind: "forms.submitted" }),
    ];
    renderPage();
    await list("For you");
    await userEvent.click(screen.getByRole("combobox", { name: "Kind" }));
    await userEvent.click(
      await screen.findByRole("option", { name: "New submissions" })
    );
    await waitFor(() =>
      expect(server.asked).toContain(
        "GET /notices?tab=for-you&kind=forms.submitted&page=1&limit=10"
      )
    );
    await userEvent.click(screen.getByRole("switch", { name: "Unread only" }));
    await waitFor(() =>
      expect(server.asked).toContain(
        "GET /notices?tab=for-you&kind=forms.submitted&unread=true&page=1&limit=10"
      )
    );
    expect(
      within(await list("For you")).getByText("3 new submissions on Contact")
    ).toBeVisible();
  });

  it("opens an item with no link in place, and reads it", async () => {
    server.items = [
      item("a", "Your export is ready", {
        link: null,
        body: "Posts, 120 rows.",
      }),
      item("b", "Spring launch was assigned to you"),
    ];
    renderPage();
    const shown = await list("For you");
    const open = within(shown).getByRole("button", {
      name: /^(?!More actions).*Your export is ready/,
    });
    expect(open).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
    const opened = await screen.findByTestId("inbox-opened-in-place");
    expect(within(opened).getByText("Posts, 120 rows.")).toBeVisible();
    await waitFor(() =>
      expect(server.items.find(entry => entry.id === "a")?.readAt).not.toBe(
        null
      )
    );
    expect(server.items.find(entry => entry.id === "b")?.readAt).toBe(null);
  });

  it("keeps a fixed alert in Alerts, marked Fixed with when, after the open ones", async () => {
    server.items = [
      item("open", "Email isn't sending", { alert: true, hoursAgo: 5 }),
      item("fixed", "3 webhook deliveries failed", {
        alert: true,
        hoursAgo: 1,
        fixedHoursAgo: 2,
      }),
    ];
    renderPage();
    // For you holds nothing here, which it says.
    await screen.findByText("Nothing for you right now.");
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Alerts/ }));
    const shown = await list("Alerts");
    const fixedRow = within(shown).getByText("3 webhook deliveries failed")
      .parentElement!.parentElement!;
    expect(fixedRow.textContent).toContain("Fixed 2h ago");
    const openRow = within(shown).getByText("Email isn't sending")
      .parentElement!.parentElement!;
    expect(openRow.textContent).toContain("stays until fixed");
    expect(openRow.textContent).not.toContain("Fixed");
  });

  it("opens a collapsed row to the items it holds, reading none of them", async () => {
    server.kinds = SUPER_ADMIN_KINDS;
    const members = [
      item("m1", "A new submission on Contact", { kind: "forms.submitted" }),
      item("m2", "A new submission on Contact", { kind: "forms.submitted" }),
    ];
    const head = {
      ...members[0]!,
      id: "m1",
      title: "2 new submissions on Contact",
      group: { key: "g1", count: 2 },
    };
    server.items = [head, members[1]!];
    groupMembers.g1 = ["m1", "m2"];
    renderPage();
    const shown = await list("For you");
    const row = within(shown).getByRole("button", {
      name: /^(?!More actions).*2 new submissions on Contact/,
    });
    await userEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    const held = await screen.findByRole("list", {
      name: "Items in 2 new submissions on Contact",
    });
    expect(within(held).getAllByRole("listitem")).toHaveLength(2);
    expect(server.asked).toContain(
      "GET /notices?tab=for-you&kind=forms.submitted&group=g1&page=1&limit=100"
    );
    expect(unreadOnServer()).toBe(2);
  });

  it("marks the chosen items Done from the bar, and Done is refused with a reason for an open alert", async () => {
    server.items = [
      item("a", "Spring launch was assigned to you"),
      item("b", "About us was assigned to you"),
      item("c", "Pricing was assigned to you"),
    ];
    renderPage();
    const shown = await list("For you");
    await userEvent.click(
      within(shown).getByRole("checkbox", {
        name: "Select Spring launch was assigned to you",
      })
    );
    await userEvent.click(
      within(shown).getByRole("checkbox", {
        name: "Select Pricing was assigned to you",
      })
    );
    const bar = screen.getByRole("region", { name: "Selected items" });
    expect(within(bar).getByText("2 selected")).toBeVisible();
    await userEvent.click(within(bar).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        server.items.filter(entry => entry.doneAt !== null).map(e => e.id)
      ).toEqual(["a", "c"])
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Selected items" })
      ).toBeNull()
    );

    // An open alert chosen: Done says why it is not offered.
    server.items.push(
      item("x", "Email isn't sending", { alert: true, hoursAgo: 1 })
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Alerts/ }));
    const alerts = await list("Alerts");
    await userEvent.click(
      within(alerts).getByRole("checkbox", {
        name: "Select Email isn't sending",
      })
    );
    const done = within(
      screen.getByRole("region", { name: "Selected items" })
    ).getByRole("button", { name: "Done" });
    expect(done).toHaveAttribute("aria-disabled", "true");
    expect(done).toHaveAccessibleDescription(
      "An open alert can be marked Done once it is fixed."
    );
    await userEvent.click(done);
    expect(server.asked.filter(e => e === "POST /notices/done")).toHaveLength(
      1
    );
  });

  it("moves an item back to the Inbox from Done, by keyboard through its menu", async () => {
    server.items = [
      { ...item("a", "Spring launch was assigned to you"), doneAt: "x" },
    ];
    renderPage();
    await screen.findByText("Nothing for you right now.");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Done" }));
    const done = await list("Done");
    const menu = within(done).getByRole("button", {
      name: "More actions for Spring launch was assigned to you",
    });
    menu.focus();
    await userEvent.keyboard("{Enter}");
    const back = await screen.findByRole("menuitem", {
      name: "Move back to Inbox",
    });
    expect(back).toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(server.items.find(entry => entry.id === "a")?.doneAt).toBe(null)
    );
  });
});

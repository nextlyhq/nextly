/**
 * What the "Scheduled work isn't running" and "Webhook disabled" alerts
 * offer in an Inbox row: Run now in the alert itself, shown only to someone
 * who may run background jobs, which sends one pass and has the Inbox asked
 * again; Enable, or the endpoint while it is only failing; and how each
 * clears itself. A fixed alert, or any other kind, offers nothing.
 *
 * Only the network and who may run jobs are answered here; the row, Run now
 * and its request are the real ones.
 *
 * @module components/features/notifications/__tests__/AlertActions.test
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestQueryClient,
  render,
  screen,
  waitFor,
} from "@admin/__tests__/utils";

import { InboxRow } from "../InboxRow";
import type { Notice } from "../notices-api";
import { NOTICES_KEY } from "../useNotices";

const { fetcher, canFor, toast } = vi.hoisted(() => ({
  fetcher: vi.fn(),
  canFor: vi.fn((_slug: string) => true),
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock("@admin/lib/api/fetcher", () => ({
  fetcher: (path: string, init?: RequestInit, isProtected?: boolean) =>
    fetcher(path, init, isProtected),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: (s: string) => canFor(s) }));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<object>()),
  toast,
}));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

const SINCE = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

/** An open alert of `kind`, as the notices route answers it. */
function alert(
  kind: string,
  title: string,
  options: { link?: string; fixed?: boolean } = {}
): Notice {
  return {
    id: `n-${kind}`,
    kind,
    title,
    body: "Its words.",
    subject: {
      type: "thing",
      id: "s1",
      link: options.link ?? "/admin/settings/background-jobs",
      gone: false,
    },
    createdAt: SINCE,
    updatedAt: SINCE,
    readAt: null,
    intent: "operational",
    critical: false,
    resolvedAt: options.fixed ? new Date().toISOString() : null,
    doneAt: null,
    group: null,
  };
}

const RUNNER = alert("jobs.not-running", "Scheduled work is late");
const DISABLED = alert("webhooks.disabled", "Webhook disabled: Orders", {
  link: "/admin/settings/webhooks/edit/ep-1",
});
const FAILING = alert("webhooks.disabled", "Webhook failing: Orders", {
  link: "/admin/settings/webhooks/edit/ep-1",
});

/** One row, and the client it reads through, watched for what it asks again. */
function renderRow(notice: Notice) {
  const client = createTestQueryClient();
  const askedAgain = vi.spyOn(client, "invalidateQueries");
  render(<InboxRow notice={notice} onFollowLink={() => {}} />, {
    queryClient: client,
  });
  return { askedAgain };
}

beforeEach(() => {
  fetcher.mockReset();
  canFor.mockImplementation(() => true);
  fetcher.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/jobs/run" && init?.method === "POST") {
      // A pass takes a moment, as a request over the network always does.
      await new Promise(resolve => setTimeout(resolve, 20));
      return {
        message: "Background job pass completed.",
        item: { claimed: 1, done: 1, failed: 0, retried: 0, unrecorded: 0 },
      };
    }
    throw new Error(`unexpected request ${path}`);
  });
});

describe("the scheduled work alert in the Inbox", () => {
  it("offers Run now in the alert itself, which sends one pass and has the Inbox asked again", async () => {
    const { askedAgain } = renderRow(RUNNER);
    const run = await screen.findByRole(
      "button",
      { name: "Run now" },
      { timeout: 5000 }
    );
    expect(
      screen.getByRole("link", { name: /Setup guide for scheduled work/ })
    ).toBeVisible();
    expect(
      screen.getByText(
        "Can't be dismissed. Clears itself when scheduled work runs."
      )
    ).toBeVisible();

    await userEvent.click(run);
    // Once the pass has answered, the Inbox's reads are asked again.
    await waitFor(
      () => expect(askedAgain).toHaveBeenCalledWith({ queryKey: NOTICES_KEY }),
      { timeout: 5000 }
    );
    expect(
      fetcher.mock.calls.filter(([path]) => path === "/jobs/run")
    ).toHaveLength(1);
  });

  it("has the Inbox asked again when the pass answers after the alert has gone", async () => {
    let answer: () => void = () => {};
    fetcher.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/jobs/run" && init?.method === "POST") {
        // Held until the row has gone, as a popover closed mid-pass is.
        await new Promise<void>(resolve => {
          answer = resolve;
        });
        return {
          message: "Background job pass completed.",
          item: { claimed: 1, done: 1, failed: 0, retried: 0, unrecorded: 0 },
        };
      }
      throw new Error(`unexpected request ${path}`);
    });
    const client = createTestQueryClient();
    const askedAgain = vi.spyOn(client, "invalidateQueries");
    const { unmount } = render(
      <InboxRow notice={RUNNER} onFollowLink={() => {}} />,
      { queryClient: client }
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Run now" }, { timeout: 5000 })
    );
    await waitFor(() =>
      expect(
        fetcher.mock.calls.filter(([path]) => path === "/jobs/run")
      ).toHaveLength(1)
    );
    unmount();
    // The control: nothing has asked the Inbox again before the pass answers.
    expect(askedAgain).not.toHaveBeenCalledWith({ queryKey: NOTICES_KEY });

    answer();
    await waitFor(
      () => expect(askedAgain).toHaveBeenCalledWith({ queryKey: NOTICES_KEY }),
      { timeout: 5000 }
    );
  });

  it("shows no Run now to someone who may not run background jobs", async () => {
    canFor.mockImplementation(slug => slug !== "manage-background-jobs");
    renderRow(RUNNER);
    expect(
      await screen.findByText(
        "Ask someone who manages background jobs to run it."
      )
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
  });
});

describe("the webhook disabled alert in the Inbox", () => {
  it("offers Enable, opening the endpoint, and says it can't be dismissed", () => {
    renderRow(DISABLED);
    expect(
      screen.getByRole("link", { name: "Enable: open Orders" })
    ).toHaveAttribute("href", expect.stringContaining("/webhooks/edit/ep-1"));
    expect(
      screen.getByText(
        "Can't be dismissed. Clears itself when the endpoint is enabled or deleted."
      )
    ).toBeVisible();
  });

  it("offers the endpoint while it is only failing, in the app only", () => {
    renderRow(FAILING);
    expect(
      screen.getByRole("link", { name: "Open the endpoint Orders" })
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: /^Enable/ })).toBeNull();
    expect(
      screen.getByText(
        "In the app only. Clears itself when a delivery succeeds."
      )
    ).toBeVisible();
  });
});

describe("alerts with nothing to offer", () => {
  it.each([
    ["a fixed scheduled work alert", { ...RUNNER, resolvedAt: SINCE }],
    ["a fixed webhook alert", { ...DISABLED, resolvedAt: SINCE }],
    ["another kind of alert", alert("jobs.failed", "A job failed")],
  ])("draws nothing beside %s", (_what, notice) => {
    renderRow(notice);
    expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
    expect(screen.queryByText(/Clears itself/)).toBeNull();
  });
});

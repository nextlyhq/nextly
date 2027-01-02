/**
 * The approval page in each state it draws: the request read and waiting
 * with its two answers, approved and done, refused, running and then done,
 * stopped part-way with which ran, withdrawn, expired, an approval the
 * server can't take now, a tap answered by a decision made already, a
 * request that couldn't be read, one not found and one that isn't the
 * person's. The service is a stand-in recording what the page asked.
 *
 * What separates a correct page from a plausible broken one: answers offered
 * before the request's words are on screen, Approve first or focused as the
 * page opens, a second tap that sends a second decision, a decided-already
 * answer shown as an error, a refused approval that takes "Don't allow"
 * away too, and focus left on a button that is gone.
 */
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, render, screen, waitFor, within } from "@admin/__tests__/utils";
import { request } from "@admin/components/features/approvals/__tests__/approval-request.fixture";
import { parseApiError } from "@admin/lib/api/parseApiError";
import type {
  ApprovalDecided,
  ApprovalPageView,
  ApprovalRead,
} from "@admin/services/approvalsApi";

const calls: string[] = [];
/** What a read of the request answers. */
let read: () => Promise<ApprovalRead>;
/** What a decision answers. */
let decision: (approve: boolean) => Promise<ApprovalDecided>;

vi.mock("@admin/services/approvalsApi", () => ({
  readApproval: (id: string) => {
    calls.push(`read ${id}`);
    return read();
  },
  decideApproval: (id: string, approve: boolean) => {
    calls.push(`${approve ? "approve" : "refuse"} ${id}`);
    return decision(approve);
  },
}));

// Times in UTC hours and minutes, so the words are the same on any machine.
vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  useAdminDateFormatter: () => ({
    formatDate: (value: string) => new Date(value).toISOString().slice(11, 16),
  }),
}));

vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({
    user: { id: "sara", name: "Sara Malik", email: "sara@example.test" },
    isLoading: false,
    error: null,
  }),
}));

// These cases are about what a taken press does. Which presses are taken is
// `approve-press.test.tsx`'s.
vi.mock("@admin/hooks/usePersonsPress", () => ({
  usePersonsPress: (_name: string, onPress: () => void) => ({
    buttonRef: { current: null },
    onClick: () => onPress(),
    note: null,
  }),
}));

import ApprovalPage from "../[id]";

/** An error as the server's envelope answers it. */
function refusal(status: number, code: string, data?: object): Error {
  return parseApiError(
    { error: { code, message: `${code} said`, requestId: "r", data } },
    status
  );
}

/** A promise settled only when `settle` is called. */
function later<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>(resolve => {
    settle = resolve;
  });
  return { promise, settle };
}

const DECIDED = {
  decidedAt: "2026-12-21T10:51:00.000Z",
  decidedVia: "phone",
};

function open(): void {
  render(<ApprovalPage params={{ id: "req-1" }} />);
}

/**
 * The page's result box once the request is drawn. The loading line is a
 * status too, and it is on screen from the first render, so waiting for any
 * status would read "Loading the request…" instead of the answer.
 */
async function resultBox(): Promise<HTMLElement> {
  return waitFor(() => {
    const box = screen.getByRole("status");
    expect(box).not.toHaveTextContent("Loading the request…");
    return box;
  });
}

beforeEach(() => {
  read = () => Promise.resolve(request());
  decision = approve =>
    Promise.resolve(
      approve
        ? request({ state: "ran", ...DECIDED })
        : request({ state: "refused", ...DECIDED })
    );
});

afterEach(() => {
  calls.length = 0;
});

describe("while the request is read", () => {
  it("shows a line and no answers until the request's words are on screen", async () => {
    const pending = later<ApprovalRead>();
    read = () => pending.promise;
    open();
    expect(screen.getByText("Loading the request…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Don’t allow" })).toBeNull();

    await act(async () => pending.settle(request()));
    expect(
      screen.getByRole("heading", {
        name: "Build agent wants to permanently delete 40 form submissions",
      })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("says it couldn't be read, decides nothing, and tries again", async () => {
    read = () => Promise.reject(new TypeError("Failed to fetch"));
    open();
    expect(
      await screen.findByRole("heading", { name: "Couldn’t load this request" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Check your connection, then try again. Nothing has been decided."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    read = () => Promise.resolve(request());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Approve" })
    ).toBeInTheDocument();
    expect(calls).toEqual(["read req-1", "read req-1"]);
  });
});

describe("a request waiting for its person", () => {
  it("shows the site, who asks and what, its facts and when it ends", async () => {
    open();
    await screen.findByRole("heading", {
      name: "Build agent wants to permanently delete 40 form submissions",
    });
    expect(screen.getByText("LIVE")).toBeInTheDocument();
    expect(screen.getByText("harborcafe.com")).toBeInTheDocument();
    expect(
      screen.getByText("From “Contact”, older than 2025-01-01")
    ).toBeInTheDocument();
    expect(
      screen.getByText("For Sara Malik · requested 10:42")
    ).toBeInTheDocument();
    expect(screen.getByText("This can’t be undone")).toBeInTheDocument();
    expect(
      screen.getByText("Asked from Sara’s MacBook Pro · ends 11:42")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Signed in as Sara Malik" })
    ).toBeInTheDocument();
    // No box: nothing is decided yet.
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("opens the full list one tap away", async () => {
    open();
    const show = await screen.findByRole("button", { name: "Show all 2" });
    expect(show).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(show);
    const list = screen.getByRole("region", { name: "All 2" });
    expect(within(list).getByText("Liam Byrne · Contact")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Hide the list" })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("puts Don't allow before Approve, focuses neither, and reaches every action by Tab in order", async () => {
    open();
    const approve = await screen.findByRole("button", { name: "Approve" });
    const refuse = screen.getByRole("button", { name: "Don’t allow" });
    expect(document.activeElement).toBe(document.body);
    expect(
      refuse.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Go to the admin" })
    );
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show all 2" })
    );
    await user.tab();
    expect(document.activeElement).toBe(refuse);
    await user.tab();
    expect(document.activeElement).toBe(approve);
  });
});

describe("a decision", () => {
  it("approves, shows it done, and moves focus to the result", async () => {
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    const done = await resultBox();
    expect(done).toHaveTextContent("Done");
    expect(done).toHaveTextContent(
      "40 form submissions were permanently deleted. Build agent has been told and can go on."
    );
    expect(done).toHaveTextContent(
      "Approved by you on phone at 10:51. It’s in the Activity log."
    );
    expect(document.activeElement).toBe(done);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(calls).toEqual(["read req-1", "approve req-1"]);
  });

  it("refuses, and says nothing was changed", async () => {
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Don’t allow" })
    );
    const refused = await resultBox();
    expect(refused).toHaveTextContent("Not allowed");
    expect(refused).toHaveTextContent(
      "Nothing was changed. Build agent has been told."
    );
    expect(document.activeElement).toBe(refused);
    expect(calls).toEqual(["read req-1", "refuse req-1"]);
  });

  it("sends one decision however often it is tapped while one is in flight", async () => {
    const pending = later<ApprovalPageView>();
    decision = () => pending.promise;
    open();
    const approve = await screen.findByRole("button", { name: "Approve" });
    const refuse = screen.getByRole("button", { name: "Don’t allow" });
    await userEvent.click(approve);
    expect(approve).toBeDisabled();
    expect(refuse).toBeDisabled();
    await userEvent.click(approve);
    await userEvent.click(refuse);
    await act(async () =>
      pending.settle(request({ state: "ran", ...DECIDED }))
    );
    expect(calls).toEqual(["read req-1", "approve req-1"]);
  });

  it("reads a long plan again while it runs, and shows it done when it ends", async () => {
    decision = () =>
      Promise.resolve(
        request({ state: "approved", running: true, ...DECIDED })
      );
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    const running = await resultBox();
    expect(running).toHaveTextContent("Running");
    expect(running).toHaveTextContent(
      "You approved this on phone at 10:51. The 40 form submissions are being permanently deleted now."
    );
    expect(running).toHaveTextContent(
      "You can close this page. It carries on, and Build agent will be told when it’s done."
    );

    read = () => Promise.resolve(request({ state: "ran", ...DECIDED }));
    expect(
      await screen.findByText("Done", {}, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(calls).toEqual(["read req-1", "approve req-1", "read req-1"]);
  }, 10_000);
});

/**
 * A request for an API key an agent asked for. What separates a correct page from a plausible
 * broken one: the key shown once beside a request that ran, with its copy button and its warning,
 * from the decision's answer alone, so a read of the request afterwards (which never holds it)
 * can't bring it back, and a lost hand-over says the key may have been made and shows none.
 */
describe("a request for an API key", () => {
  const SECRET = "nx_live_abcdefgh_ThisIsTheSecretPartOfTheKey000000000";
  const KEY_UNIT = { one: "API key", other: "API keys" };
  function keyRequest(more: Partial<ApprovalPageView> = {}): ApprovalPageView {
    return request({
      summary: {
        title: "Make 1 API key",
        detail: "“Deploy bot”",
        counts: [{ action: "Make", count: 1, unit: KEY_UNIT }],
        cannotBeUndone: false,
      },
      operations: [
        {
          operation: "api-keys.request",
          command: ["api-keys", "request"],
          level: "critical",
          steps: ['Make an API key "Deploy bot" for Sara Malik'],
          summary: { action: "Make", count: 1, unit: KEY_UNIT },
          handsOver: true,
        },
      ],
      environment: "staging",
      ...more,
    });
  }

  it("shows the key once, with a copy button and a warning that it won't be shown again", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    // The browser's clipboard has only a getter, so the stand-in is defined over it.
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    read = () => Promise.resolve(keyRequest());
    decision = () =>
      Promise.resolve({
        ...keyRequest({ state: "ran", ...DECIDED }),
        handOver: { key: SECRET },
      });
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );

    const done = await resultBox();
    expect(done).toHaveTextContent("1 API key was made.");
    const panel = screen.getByRole("region", { name: "Your new API key" });
    expect(within(panel).getByText(SECRET)).toBeInTheDocument();
    expect(panel).toHaveTextContent("Copy it now. It won’t be shown again.");
    expect(screen.getAllByText(SECRET)).toHaveLength(1);
    // The key is beside the box, so the box says nothing of a key not copied.
    expect(done).not.toHaveTextContent("If it wasn’t copied");

    await userEvent.click(
      within(panel).getByRole("button", { name: "Copy the key" })
    );
    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(
      await within(panel).findByRole("button", { name: "Copied" })
    ).toBeInTheDocument();
  });

  it("shows no key once the request is read again, as a reload does", async () => {
    read = () => Promise.resolve(keyRequest({ state: "ran", ...DECIDED }));
    open();

    const done = await resultBox();
    expect(done).toHaveTextContent(
      "The key is shown only once, when you approve. If it wasn’t copied, revoke it in API keys and ask again."
    );
    expect(
      screen.queryByRole("region", { name: "Your new API key" })
    ).toBeNull();
    expect(screen.queryByText(SECRET)).toBeNull();
  });

  it("says a lost hand-over's key may have been made, points at API keys, and shows no key", async () => {
    read = () =>
      Promise.resolve(
        keyRequest({
          state: "failed",
          ...DECIDED,
          result: [],
          errorCode: "APPROVAL_RUN_INTERRUPTED",
        })
      );
    open();

    const lost = await resultBox();
    expect(lost).toHaveTextContent("The key may have been made");
    expect(lost).toHaveTextContent(
      "The site stopped before it could show you the key. The key may have been made: check API keys and revoke it."
    );
    expect(
      screen.queryByRole("region", { name: "Your new API key" })
    ).toBeNull();
    expect(screen.queryByText(SECRET)).toBeNull();
  });

  /**
   * Where the key shown once may go, besides the screen. It lives in the page's own state: never in
   * the page's title or address, never in the admin's query client (whose cache outlives the page),
   * and never on screen once the page moves to another request or is opened again.
   *
   * What separates a correct page from a plausible broken one: a page keeping each request's state
   * by its id would show the key again as soon as its address came back to that request, before the
   * request is read again; a key kept anywhere outside the page (a module, a query, the address)
   * would come back on a page opened again. Each assertion of absence below is made while the key is
   * on screen, or just after it was, so it is not satisfied merely by a page that never showed one.
   */
  describe("the key shown once, kept to the page", () => {
    /** The part of the key no encoding or truncation of it would leave out. */
    const SECRET_PART = "ThisIsTheSecretPartOfTheKey";

    /** A client that keeps every answer for as long as it lives, as the admin's own does. */
    function keepingClient(): QueryClient {
      return new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: Infinity },
          mutations: { retry: false, gcTime: Infinity },
        },
      });
    }

    /** The page for `id`, drawn with `client`, approved: answers once the key is on screen. */
    async function approvedWithKey(
      client: QueryClient,
      id = "req-1"
    ): Promise<ReturnType<typeof render>> {
      read = () => Promise.resolve(keyRequest({ id }));
      decision = () =>
        Promise.resolve({
          ...keyRequest({ id, state: "ran", ...DECIDED }),
          handOver: { key: SECRET },
        });
      const page = render(<ApprovalPage params={{ id }} />, {
        queryClient: client,
      });
      await userEvent.click(
        await screen.findByRole("button", { name: "Approve" })
      );
      expect(await screen.findByText(SECRET)).toBeInTheDocument();
      return page;
    }

    /** Everything `client` holds: each query's key and state, and each mutation's. */
    function heldBy(client: QueryClient): string {
      return JSON.stringify({
        queries: client
          .getQueryCache()
          .getAll()
          .map(query => ({ key: query.queryKey, state: query.state })),
        mutations: client
          .getMutationCache()
          .getAll()
          .map(mutation => ({
            key: mutation.options.mutationKey ?? null,
            state: mutation.state,
          })),
      });
    }

    it("drops the key the moment the page moves to another request, and shows none on coming back", async () => {
      const page = await approvedWithKey(keepingClient());

      // Another request, not yet read: nothing of the first is left on screen.
      const other = later<ApprovalRead>();
      read = () => other.promise;
      page.rerender(<ApprovalPage params={{ id: "req-2" }} />);
      expect(screen.queryByText(SECRET)).toBeNull();
      expect(screen.getByText("Loading the request…")).toBeInTheDocument();

      // Back to the first before the other was read: its key is not brought back.
      const again = later<ApprovalRead>();
      read = () => again.promise;
      page.rerender(<ApprovalPage params={{ id: "req-1" }} />);
      expect(screen.queryByText(SECRET)).toBeNull();
      expect(screen.getByText("Loading the request…")).toBeInTheDocument();

      await act(async () => {
        other.settle(keyRequest({ id: "req-2" }));
        again.settle(keyRequest({ id: "req-1", state: "ran", ...DECIDED }));
      });
      expect(await resultBox()).toHaveTextContent(
        "The key is shown only once, when you approve."
      );
      expect(screen.queryByText(SECRET)).toBeNull();
      expect(document.body.textContent).not.toContain(SECRET_PART);
    });

    it("shows no key on a page opened again for the same request, the admin's client kept", async () => {
      const client = keepingClient();
      const page = await approvedWithKey(client);

      page.unmount();
      expect(document.body.textContent).not.toContain(SECRET_PART);

      read = () => Promise.resolve(keyRequest({ state: "ran", ...DECIDED }));
      render(<ApprovalPage params={{ id: "req-1" }} />, {
        queryClient: client,
      });
      expect(await resultBox()).toHaveTextContent(
        "The key is shown only once, when you approve."
      );
      expect(
        screen.queryByRole("region", { name: "Your new API key" })
      ).toBeNull();
      expect(document.body.textContent).not.toContain(SECRET_PART);
    });

    it("never puts the key in the page's title or address, shown or copied", async () => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: () => Promise.resolve() },
        configurable: true,
      });
      await approvedWithKey(keepingClient());

      const where = () =>
        [
          document.title,
          window.location.href,
          decodeURIComponent(window.location.href),
          JSON.stringify(window.history.state ?? null),
        ].join("\n");
      expect(where()).not.toContain(SECRET_PART);

      await userEvent.click(
        screen.getByRole("button", { name: "Copy the key" })
      );
      expect(
        await screen.findByRole("button", { name: "Copied" })
      ).toBeInTheDocument();
      expect(where()).not.toContain(SECRET_PART);
    });

    it("keeps the key out of every query and mutation the admin's client holds", async () => {
      const client = keepingClient();
      await approvedWithKey(client);

      expect(heldBy(client)).not.toContain(SECRET_PART);
    });
  });
});

describe("an approval whose run never started", () => {
  it("offers to start it, reads it no more while it waits, and starts it with one approval", async () => {
    read = () =>
      Promise.resolve(
        request({ state: "approved", running: false, ...DECIDED })
      );
    open();
    const box = await resultBox();
    expect(box).toHaveTextContent("It hasn’t started");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Don’t allow" })).toBeNull();
    // Nothing is running, so the page doesn't read it again on its own.
    await act(() => new Promise(resolve => setTimeout(resolve, 3_300)));
    expect(calls).toEqual(["read req-1"]);

    await userEvent.click(screen.getByRole("button", { name: "Start it now" }));
    expect(await screen.findByText("Done")).toBeInTheDocument();
    expect(calls).toEqual(["read req-1", "approve req-1"]);
  }, 10_000);
});

describe("starting an approval that a permission change now blocks", () => {
  it("says why and stops offering to start it", async () => {
    read = () =>
      Promise.resolve(
        request({ state: "approved", running: false, ...DECIDED })
      );
    decision = () =>
      Promise.reject(
        refusal(403, "FORBIDDEN", { approvalBlocked: "permission" })
      );
    open();
    await resultBox();
    await userEvent.click(screen.getByRole("button", { name: "Start it now" }));
    expect(
      await screen.findByText("You can’t start this now")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start it now" })).toBeNull();
    expect(calls).toEqual(["read req-1", "approve req-1", "read req-1"]);
  });
});

describe("a refusal answered for a page that went stale", () => {
  it("reads the request again and shows how it stands, not the refusal", async () => {
    open();
    const approve = await screen.findByRole("button", { name: "Approve" });
    // Meanwhile it ran from another device, then the permission was removed.
    decision = () =>
      Promise.reject(
        refusal(403, "FORBIDDEN", { approvalBlocked: "permission" })
      );
    read = () => Promise.resolve(request({ state: "ran", ...DECIDED }));
    await userEvent.click(approve);
    expect(await screen.findByText("Done")).toBeInTheDocument();
    expect(calls).toEqual(["read req-1", "approve req-1", "read req-1"]);
    expect(screen.queryByText("You can’t approve this now")).toBeNull();
  });
});

describe("a decision made already", () => {
  it("shows the request as it stands, never an error, and says when the tap didn't count", async () => {
    decision = () => Promise.reject(refusal(409, "CONFLICT"));
    open();
    read = () =>
      Promise.resolve(
        request({
          state: "refused",
          decidedAt: "2026-12-21T10:50:00.000Z",
          decidedVia: "browser",
        })
      );
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    const box = await resultBox();
    expect(box).toHaveTextContent("Not allowed");
    expect(box).toHaveTextContent(
      "Your Approve wasn’t used. You had already said no in browser at 10:50."
    );
    expect(screen.queryByText(/CONFLICT/)).toBeNull();
  });

  it("adds no line when the tap agreed with it", async () => {
    decision = () => Promise.reject(refusal(409, "CONFLICT"));
    open();
    read = () => Promise.resolve(request({ state: "ran", ...DECIDED }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    const box = await resultBox();
    expect(box).toHaveTextContent("Done");
    expect(box).not.toHaveTextContent("wasn’t used");
  });
});

describe("an approval the server can't take now", () => {
  it("says the permission was removed, leaves only Don't allow, and still refuses", async () => {
    decision = approve =>
      approve
        ? Promise.reject(
            refusal(403, "FORBIDDEN", { approvalBlocked: "permission" })
          )
        : Promise.resolve(request({ state: "refused", ...DECIDED }));
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    const box = await resultBox();
    expect(box).toHaveTextContent("You can’t approve this now");
    expect(box).toHaveTextContent(
      "Your permissions changed after Build agent asked. You can no longer permanently delete form submissions. Nothing was changed."
    );
    expect(document.activeElement).toBe(box);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Don’t allow" }));
    expect(await screen.findByText("Not allowed")).toBeInTheDocument();
    // The refusal reads the request again, to show it against how it stands.
    expect(calls).toEqual([
      "read req-1",
      "approve req-1",
      "read req-1",
      "refuse req-1",
    ]);
  });

  it.each([
    ["ai-access-off", "AI access is Off on this site"],
    ["ai-access-locked", "AI access is off where this site is deployed"],
  ])("says why for %s", async (reason, title) => {
    decision = () =>
      Promise.reject(
        refusal(403, "RUN_REFUSED_AI_ACCESS_OFF", { approvalBlocked: reason })
      );
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    expect(await resultBox()).toHaveTextContent(title);
    expect(screen.getByRole("button", { name: "Don’t allow" })).toBeEnabled();
  });

  it("says an answer may not have been sent when the request still waits, and keeps both answers", async () => {
    decision = () => Promise.reject(new TypeError("Failed to fetch"));
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your answer may not have been sent. Check your connection, then try again."
    );
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    // The request is read again before the answers are offered again.
    expect(calls).toEqual(["read req-1", "approve req-1", "read req-1"]);
  });

  it("shows the request as it stands when the answer reached the site but its reply was lost", async () => {
    open();
    const approve = await screen.findByRole("button", { name: "Approve" });
    decision = () => Promise.reject(new TypeError("Failed to fetch"));
    read = () => Promise.resolve(request({ state: "ran", ...DECIDED }));
    await userEvent.click(approve);
    expect(await screen.findByText("Done")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Don’t allow" })).toBeNull();
  });
});

describe("a request that ended", () => {
  it("shows a part-way run's words, and which ran behind Show which ran", async () => {
    const unit = { one: "form submission", other: "form submissions" };
    const part = (count: number) => ({
      operation: "forms.purge",
      command: ["forms", "purge"],
      level: "critical",
      steps: null,
      summary: { action: "Delete", count, unit },
    });
    read = () =>
      Promise.resolve(
        request({
          state: "failed",
          ...DECIDED,
          summary: {
            title: "Delete 40 form submissions",
            detail: null,
            counts: [{ action: "Delete", count: 40, unit }],
            cannotBeUndone: true,
          },
          operations: [part(18), part(22)],
          result: [
            { operation: "forms.purge", status: "done", exitCode: 0 },
            {
              operation: "forms.purge",
              status: "failed",
              exitCode: 1,
              error: { code: "X", message: "The database went away." },
            },
          ],
        })
      );
    open();
    const box = await resultBox();
    expect(box).toHaveTextContent("It stopped part-way");
    expect(box).toHaveTextContent(
      "18 of 40 form submissions were deleted, then it stopped: the database went away. The other 22 weren’t changed."
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show which ran" })
    );
    const list = screen.getByRole("region", { name: "Which ran" });
    expect(
      within(list).getByText("Delete 18 form submissions")
    ).toBeInTheDocument();
    expect(within(list).getByText(/Deleted/)).toBeInTheDocument();
    expect(within(list).getByText(/Not changed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it.each([
    ["withdrawn", "Build agent took this request back"],
    ["expired", "This request has ended"],
  ] as const)(
    "dims a request %s and offers no answer",
    async (state, title) => {
      read = () =>
        Promise.resolve(
          request({
            state,
            withdrawnAt:
              state === "withdrawn" ? "2026-12-21T10:47:00.000Z" : null,
            operations: request().operations.map(operation => ({
              ...operation,
              steps: null,
            })),
          })
        );
      open();
      expect(await resultBox()).toHaveTextContent(title);
      // Quietened in the muted text colour, which keeps its contrast, rather
      // than faded with opacity, which took the red warning below AA.
      const heading = screen.getByRole("heading", { level: 1 });
      expect(heading).toHaveClass("text-muted-foreground");
      expect(heading).not.toHaveClass("opacity-60");
      const warning = screen.getByText("This can’t be undone").closest("li");
      expect(warning).toHaveClass("text-muted-foreground");
      expect(warning).not.toHaveClass("text-danger-text");
      expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Don’t allow" })).toBeNull();
      // Its list was cleared with its inputs.
      expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
    }
  );
});

describe("a request that isn't the person's", () => {
  it("says it isn't for them, naming who is signed in and nothing of the request", async () => {
    read = () =>
      Promise.resolve({ view: "not-you", signedInAs: "Omar Haddad" });
    open();
    expect(
      await screen.findByRole("heading", { name: "This request isn’t for you" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Only the person it was made for can answer it. You’re signed in as Omar Haddad."
      )
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "Go to the admin" })
    ).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("says a request not found can't be found, naming nothing of it", async () => {
    read = () => Promise.reject(refusal(404, "NOT_FOUND"));
    open();
    expect(
      await screen.findByRole("heading", {
        name: "This request can’t be found",
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(/form submissions/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

// @vitest-environment jsdom
/**
 * The Export button and dialog: when Export is offered, what the dialog says
 * of the view and of the owners' columns, the format chosen, progress while
 * it runs, Cancel stopping the request, a failure with Try again, a refusal,
 * and the confirmation naming the rows and the file once it is saved.
 *
 * @module components/features/activity-log/__tests__/ExportDialog.test
 */
import { act, render, screen, waitFor } from "@testing-library/react";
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

import { NO_FILTERS, type FilterNames } from "../activity-log-address";
import type { ActivityLogView } from "../ActivityLogScreen";
import { ActivityLogExport } from "../ExportDialog";

const fetches = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@admin/lib/api/refreshInterceptor", () => fetches);

const toasts = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast: toasts,
}));

const access = vi.hoisted(() => ({ owner: false }));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({ isSuperAdmin: access.owner }),
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

const saved = vi.hoisted(() => ({ urls: [] as string[] }));
beforeEach(() => {
  access.owner = false;
  fetches.authFetch.mockReset();
  toasts.success.mockReset();
  saved.urls = [];
  URL.createObjectURL = vi.fn(() => {
    saved.urls.push("blob:export");
    return "blob:export";
  });
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
});

const NAMES: FilterNames = {
  type: id => (id === "security" ? "Sign-ins and security" : id),
  source: id => id,
  action: id => id,
  who: () => undefined,
  target: () => undefined,
  entry: () => undefined,
  collection: slug => slug,
  person: () => undefined,
  plugin: (label, value) => ({ label, value }),
  session: () => undefined,
  day: day => day,
};

/** The view as the page hands it to its header, with what a case changes. */
function viewOf(o: Partial<ActivityLogView> = {}): ActivityLogView {
  return {
    filters: NO_FILTERS,
    readParams: () => new URLSearchParams(),
    loading: false,
    failed: false,
    empty: false,
    filtered: false,
    names: NAMES,
    refresh: vi.fn(),
    ...o,
  };
}

/** A streamed export answer the case writes to, and its request's signal. */
function liveExport(contentType = "text/csv; charset=utf-8") {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  fetches.authFetch.mockImplementation((_url: string, init: RequestInit) => {
    init.signal?.addEventListener("abort", () => {
      controller.error(new DOMException("Aborted", "AbortError"));
    });
    return Promise.resolve(
      new Response(body, {
        status: 200,
        headers: {
          "content-type": contentType,
          "content-disposition":
            'attachment; filename="activity-log-2026-12-07.csv"',
        },
      })
    );
  });
  return {
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
    fail: () => controller.error(new TypeError("network error")),
    signal: () =>
      (fetches.authFetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal,
  };
}

const HEADER = '"When","Who"\r\n';
const record = (n: number) => `"2026-12-07T11:20:5${n}+05:00","Ada ${n}"\r\n`;

async function openDialog(view = viewOf()) {
  const user = userEvent.setup();
  render(<ActivityLogExport view={view} />);
  await user.click(screen.getByRole("button", { name: "Export" }));
  return { user, dialog: await screen.findByRole("dialog") };
}

describe("the Export button", () => {
  it.each([
    ["loading", { loading: true }],
    ["failed", { failed: true }],
    ["empty with no filters", { empty: true }],
  ])("is unavailable while the list is %s", (_state, o) => {
    render(<ActivityLogExport view={viewOf(o)} />);
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
  });

  it("is offered for rows in view", () => {
    render(<ActivityLogExport view={viewOf()} />);
    expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
  });
});

describe("the Export dialog", () => {
  it("names the view, starts on its title, and offers CSV first", async () => {
    const { dialog } = await openDialog();
    const title = screen.getByRole("heading", { name: "Export this view" });
    expect(title).toHaveFocus();
    expect(dialog).toHaveTextContent("No filters: everything you can see");
    expect(dialog).toHaveTextContent(
      "Every row in this view that you can see, newest first, however many there are."
    );
    expect(screen.getByRole("radio", { name: "CSV" })).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Export CSV" })
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      "The export itself is recorded in the Activity log."
    );
  });

  it("names the view's filters when it has some", async () => {
    const { dialog } = await openDialog(
      viewOf({
        filtered: true,
        filters: { ...NO_FILTERS, types: ["security"] },
      })
    );
    expect(dialog).toHaveTextContent("Sign-ins and security");
    expect(dialog).not.toHaveTextContent("No filters");
  });

  it("tells an owner the file has IP addresses and browsers, and anyone else it hasn't", async () => {
    access.owner = true;
    const { dialog } = await openDialog();
    expect(dialog).toHaveTextContent(
      "It includes IP addresses and browsers, because you’re an owner."
    );
    expect(dialog).not.toHaveTextContent("Only owners’ exports include them.");
  });

  it("tells someone who is not an owner the file has no IP addresses", async () => {
    const { dialog } = await openDialog();
    expect(dialog).toHaveTextContent(
      "It has no IP addresses or browsers. Only owners’ exports include them."
    );
  });

  it("exports the format chosen, saying how many rows so far, then saves and confirms", async () => {
    const view = viewOf({
      readParams: () => new URLSearchParams({ type: "security" }),
    });
    const { user } = await openDialog(view);
    const live = liveExport("application/json; charset=utf-8");
    await user.click(screen.getByRole("radio", { name: "JSON" }));
    await user.click(screen.getByRole("button", { name: "Export JSON" }));
    const [url, init] = fetches.authFetch.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toMatch(/\/activity-log\/export$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      format: "json",
      filters: { type: "security" },
    });
    expect(screen.getByRole("button", { name: "Exporting…" })).toBeDisabled();
    // The button that started it can't be used while it runs: focus is on
    // Cancel, which stops it.
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    await act(async () => {
      live.write(
        '{"format":"nextly-activity/1","rows":[\n{"id":"a"},\n{"id":"b"}'
      );
    });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("2 rows so far")
    );
    await act(async () => {
      live.write(',\n{"id":"c"}\n],"incomplete":false,"complete":true}\n');
      live.end();
    });

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success).toHaveBeenCalledWith("Exported 3 rows as JSON", {
      description:
        "activity-log-2026-12-07.csv · The export is recorded in the log.",
    });
    expect(saved.urls).toEqual(["blob:export"]);
    expect(view.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Focus back on Export.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Export" })).toHaveFocus()
    );
  });

  it("says when some rows may be missing", async () => {
    const { user } = await openDialog();
    const live = liveExport("application/json");
    await user.click(screen.getByRole("radio", { name: "JSON" }));
    await user.click(screen.getByRole("button", { name: "Export JSON" }));
    await act(async () => {
      live.write(
        '{"rows":[\n{"id":"a"}\n],"incomplete":true,"complete":true}\n'
      );
      live.end();
    });
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0][1]).toEqual({
      description: expect.stringContaining(
        "Some rows may be missing, because a permission check couldn’t be answered."
      ),
    });
  });

  it("says a CSV can't show missing rows or a cut, and JSON can", async () => {
    const { user, dialog } = await openDialog();
    const note =
      "CSV can’t show if rows were left out or the file was cut short. Use JSON for a file you can verify.";
    expect(dialog).toHaveTextContent(note);
    await user.click(screen.getByRole("radio", { name: "JSON" }));
    expect(dialog).not.toHaveTextContent(note);
  });

  it("stops the request on Cancel, saves nothing, says so, then closes", async () => {
    const view = viewOf();
    const { user } = await openDialog(view);
    const live = liveExport();
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await act(async () => {
      live.write(HEADER + record(1));
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(live.signal()?.aborted).toBe(true);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Export stopped. No file was saved; the export is still recorded in the log."
      )
    );
    // Both buttons are unavailable now: focus is on the line that says so.
    expect(screen.getByRole("status")).toHaveFocus();
    expect(saved.urls).toEqual([]);
    expect(toasts.success).not.toHaveBeenCalled();
    // Its record was written when it began: the list is read again.
    await waitFor(() => expect(view.refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 3000,
    });
  });

  it("says a cut-off export saved nothing, and tries again", async () => {
    const view = viewOf();
    const { user } = await openDialog(view);
    const live = liveExport();
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await act(async () => {
      live.write(HEADER + record(1));
      live.fail();
    });
    expect(
      await screen.findByText(
        "The export stopped before it finished, so no file was saved; the export is still recorded in the log. Try again, or narrow the dates."
      )
    ).toBeInTheDocument();
    expect(saved.urls).toEqual([]);
    // Its record was written when it began: the list is read again.
    expect(view.refresh).toHaveBeenCalledTimes(1);
    const again = liveExport();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {
      again.write(HEADER + record(1) + record(2));
      again.end();
    });
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith(
        "Exported 2 rows as CSV",
        expect.anything()
      )
    );
  });

  it("says why an export was refused before it began", async () => {
    fetches.authFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "FORBIDDEN",
            message: "Only a signed-in person can export the activity log.",
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } }
      )
    );
    const { user } = await openDialog();
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(
      await screen.findByText(
        "The export couldn’t start: Only a signed-in person can export the activity log."
      )
    ).toBeInTheDocument();
  });
});

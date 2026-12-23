/**
 * Background Jobs' "Email system alerts" switch, driven through the real read
 * and the real change request, with only the network answered here.
 *
 * What separates a correct section from a plausible broken one: it is shown
 * only to someone who receives system alerts (and asks nothing of the server
 * for anyone else), it shows the stored setting and saves a change through
 * the setting's own route, showing what the server stored; and while the
 * environment holds the emails off it reads off, cannot be changed, and names
 * the variable.
 *
 * @module components/features/background-jobs/__tests__/SystemAlertEmailsSection.test
 */
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";

import { SystemAlertEmailsSection } from "../SystemAlertEmailsSection";

const { fetcher, canFor, toast } = vi.hoisted(() => ({
  fetcher: vi.fn(),
  canFor: vi.fn((_slug: string) => true),
  toast: { success: vi.fn(), error: vi.fn() },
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

/** The server's read of the setting. */
function record(fields: Partial<Record<string, unknown>> = {}) {
  return {
    enabled: true,
    setting: true,
    lockedBy: null,
    changedAt: null,
    ...fields,
  };
}

afterEach(() => {
  fetcher.mockReset();
  canFor.mockReset();
  canFor.mockImplementation(() => true);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("the Email system alerts switch", () => {
  it("is not shown, and asks nothing, for someone who doesn't receive system alerts", () => {
    canFor.mockImplementation(slug => slug !== "receive-system-alerts");
    render(<SystemAlertEmailsSection />);
    expect(screen.queryByText("Email system alerts")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("shows the stored setting in plain words, and saves turning it off through its own route", async () => {
    fetcher.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path !== "/jobs/alert-emails") throw new Error(`unexpected ${path}`);
      if (init?.method === "PATCH") {
        return {
          message: "System alert emails turned off.",
          item: record({ enabled: false, setting: false }),
        };
      }
      return record();
    });
    render(<SystemAlertEmailsSection />);

    const control = await screen.findByRole("switch", {
      name: "Email system alerts",
    });
    expect(control).toBeChecked();
    expect(
      screen.getByText(
        /get an hourly summary by email when background work fails/
      )
    ).toBeInTheDocument();

    await userEvent.click(control);
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "/jobs/alert-emails",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ enabled: false }),
        }),
        true
      )
    );
    // What the server stored is shown, not only what was asked.
    await waitFor(() => expect(control).not.toBeChecked());
    expect(
      screen.getByText("Off. Alerts still show in the Inbox.")
    ).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(
      "System alert emails turned off",
      { description: "Alerts still show in the Inbox." }
    );
  });

  it("reads off and cannot be changed while the environment holds the emails off, naming the variable", async () => {
    fetcher.mockResolvedValue(
      record({
        enabled: false,
        setting: true,
        lockedBy: "NEXTLY_SYSTEM_ALERT_EMAILS",
      })
    );
    render(<SystemAlertEmailsSection />);
    const control = await screen.findByRole("switch", {
      name: "Email system alerts",
    });
    expect(control).not.toBeChecked();
    expect(control).toBeDisabled();
    expect(
      screen.getByText("NEXTLY_SYSTEM_ALERT_EMAILS=off")
    ).toBeInTheDocument();
    expect(
      screen.getByText(/is set where this site is deployed/)
    ).toBeInTheDocument();
  });
});

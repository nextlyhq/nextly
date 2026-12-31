// The leave guard a plugin's own page wears: the admin's unsaved-changes
// question, asked when a link inside the admin would move away from unsaved
// work, and never when there is none.
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import { useLeaveWithoutWarning } from "@admin/components/features/entries/EntryForm/UnsavedChangesGuard";
import { navigateWithinAdmin } from "@admin/lib/navigation";

import { LeaveGuard } from "../LeaveGuard";

/** A plugin page's address, under the plugin's admin namespace. */
const PAGE = "/admin/plugins/acme-forms/words";

/** A move the admin's own links make: a pushed history entry. */
function SidebarLink() {
  return (
    <button
      type="button"
      onClick={() => navigateWithinAdmin("/admin/collections/posts")}
    >
      Posts
    </button>
  );
}

/** A control that has already asked the question itself. */
function DeliberateLeave() {
  const leaveWithoutWarning = useLeaveWithoutWarning();
  return (
    <button
      type="button"
      onClick={() => {
        leaveWithoutWarning();
        navigateWithinAdmin("/admin/collections/posts");
      }}
    >
      Leave anyway
    </button>
  );
}

describe("a plugin page's leave guard", () => {
  beforeEach(() => {
    window.history.pushState(null, "", PAGE);
  });

  it("lets a page with nothing unsaved leave without a word", async () => {
    render(
      <LeaveGuard isDirty={false}>
        <SidebarLink />
      </LeaveGuard>
    );
    await userEvent.click(screen.getByRole("button", { name: "Posts" }));
    expect(window.location.pathname).toBe("/admin/collections/posts");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before a link leaves unsaved work, and stays when told to", async () => {
    render(
      <LeaveGuard isDirty>
        <SidebarLink />
      </LeaveGuard>
    );
    await userEvent.click(screen.getByRole("button", { name: "Posts" }));
    expect(window.location.pathname).toBe(PAGE);
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /keep editing/i })
    );
    expect(window.location.pathname).toBe(PAGE);
  });

  it("leaves once the author discards, and says so", async () => {
    const onDiscard = vi.fn();
    render(
      <LeaveGuard isDirty onDiscard={onDiscard}>
        <SidebarLink />
      </LeaveGuard>
    );
    await userEvent.click(screen.getByRole("button", { name: "Posts" }));
    await userEvent.click(
      await screen.findByRole("button", { name: /discard changes/i })
    );
    expect(window.location.pathname).toBe("/admin/collections/posts");
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while switched off, or after the page asked itself", async () => {
    const { unmount } = render(
      <LeaveGuard isDirty disabled>
        <SidebarLink />
      </LeaveGuard>
    );
    await userEvent.click(screen.getByRole("button", { name: "Posts" }));
    expect(window.location.pathname).toBe("/admin/collections/posts");
    unmount();

    window.history.pushState(null, "", PAGE);
    render(
      <LeaveGuard isDirty>
        <DeliberateLeave />
      </LeaveGuard>
    );
    await userEvent.click(screen.getByRole("button", { name: "Leave anyway" }));
    expect(window.location.pathname).toBe("/admin/collections/posts");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

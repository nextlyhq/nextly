/**
 * "Check image storage" on the setup card: the check run from its line, a success asking for the
 * card again, a failure naming what is missing (never a value) with where to add it, and the
 * warning for images kept in the project's folder on Vercel.
 */
import { talliedSetup, type SetupStep } from "nextly/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";

const { put } = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: { put } }));
vi.mock("@admin/services/seedApi", () => ({
  seedApi: { probe: async () => ({ available: false }), start: vi.fn() },
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useSingles: () => ({ data: { items: [] } }),
}));

import { SetupCard } from "../SetupCard";

import { STORAGE_GUIDE_URL } from "./StorageCheckStep";

const retry = vi.fn();

/** The card over the account, email and `storage`, as the dashboard draws it. */
function cardOf(storage: Extract<SetupStep, { kind: "storage" }>) {
  const steps: SetupStep[] = [
    { kind: "account", status: "done" },
    { kind: "email", status: "open" },
    storage,
  ];
  return inFrame(
    <SetupCard
      widgetId="core/setup"
      placementId="core/setup"
      settings={{}}
      size={{ w: 6, h: 4, tier: "medium" }}
      data={{ setup: talliedSetup(steps), collapsed: false, allSet: false }}
      refreshing={false}
      retry={retry}
    />,
    "Set up your project"
  );
}

function draw(storage: Extract<SetupStep, { kind: "storage" }>) {
  return render(cardOf(storage));
}

const line = () =>
  document.querySelector<HTMLElement>('[data-setup-step="storage"]')!;
const hint = () => line().querySelector("[data-checklist-hint]")!.textContent;
const VERCEL_BLOB = {
  kind: "storage",
  status: "open",
  storage: "Vercel Blob",
} as const;

beforeEach(() => {
  put.mockReset();
  retry.mockClear();
});

describe("checking image storage", () => {
  it("names the storage in use, and offers Check and Skip", () => {
    draw(VERCEL_BLOB);
    expect(hint()).toBe("Images are stored in Vercel Blob");
    expect(
      within(line())
        .getAllByRole("button")
        .map(button => button.getAttribute("aria-label"))
    ).toEqual(["Check: Check image storage", "Skip: Check image storage"]);
  });

  it("runs the check through the route, says Checking… with no Skip meanwhile, and asks for the card again on success", async () => {
    let land: (answer: unknown) => void = () => undefined;
    put.mockReturnValueOnce(
      new Promise(resolve => {
        land = resolve;
      })
    );
    draw(VERCEL_BLOB);
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    expect(put).toHaveBeenCalledWith("/dashboard/setup", { check: "storage" });
    expect(hint()).toBe("Checking…");
    // Kept focusable while it runs, so focus is not dropped.
    expect(
      within(line()).getByRole("button", {
        name: "Checking…: Check image storage",
      })
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Checking image storage…"
    );
    expect(within(line()).queryByRole("button", { name: /^Skip/ })).toBeNull();
    await act(async () => land({ item: { check: { ok: true } } }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("says what is missing by name only, where to add it, with Copy name, Storage guide and Check again", async () => {
    put.mockResolvedValueOnce({
      item: {
        check: {
          ok: false,
          stage: "write",
          missing: ["BLOB_READ_WRITE_TOKEN"],
        },
      },
    });
    draw(VERCEL_BLOB);
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() =>
      expect(hint()).toBe("BLOB_READ_WRITE_TOKEN is not set")
    );
    expect(line().querySelector("[data-checklist-hint]")).toHaveClass(
      "text-danger-text"
    );
    const panel = line().querySelector<HTMLElement>(
      '[data-setup-storage-panel="fix"]'
    )!;
    expect(panel).toHaveTextContent(
      "Add it in your Vercel project under Settings → Environment Variables, then redeploy. Its value is never shown here."
    );
    expect(
      within(panel).getByRole("button", {
        name: "Copy name: Check image storage",
      })
    ).toBeVisible();
    expect(
      within(panel).getByRole("link", {
        name: "Storage guide: Check image storage",
      })
    ).toHaveAttribute("href", STORAGE_GUIDE_URL);
    expect(
      within(line()).getByRole("button", {
        name: "Check again: Check image storage",
      })
    ).toBeVisible();
    expect(retry).not.toHaveBeenCalled();
  });

  it("says the name could not be copied when the clipboard refuses, never Copied", async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    put.mockResolvedValueOnce({
      item: {
        check: {
          ok: false,
          stage: "write",
          missing: ["BLOB_READ_WRITE_TOKEN"],
        },
      },
    });
    draw(VERCEL_BLOB);
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    const copy = await within(line()).findByRole("button", {
      name: "Copy name: Check image storage",
    });
    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("BLOB_READ_WRITE_TOKEN");
    expect(
      await within(line()).findByRole("button", {
        name: "Couldn't copy: Check image storage",
      })
    ).toBeVisible();
    expect(
      within(line()).queryByRole("button", { name: /^Copied/ })
    ).toBeNull();
  });

  it("says the name could not be copied when there is no clipboard, as on a page served without https", async () => {
    // No clipboard at all: the button must say so rather than stay "Copy name" with nothing done.
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    put.mockResolvedValueOnce({
      item: {
        check: {
          ok: false,
          stage: "write",
          missing: ["BLOB_READ_WRITE_TOKEN"],
        },
      },
    });
    draw(VERCEL_BLOB);
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    fireEvent.click(
      await within(line()).findByRole("button", {
        name: "Copy name: Check image storage",
      })
    );
    expect(
      await within(line()).findByRole("button", {
        name: "Couldn't copy: Check image storage",
      })
    ).toBeVisible();
  });

  it("names no variable for S3, whose keys each project names, and says what to check with the storage guide", async () => {
    put.mockResolvedValueOnce({
      item: { check: { ok: false, stage: "write", missing: [] } },
    });
    const { unmount } = draw({ ...VERCEL_BLOB, storage: "S3" });
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() => expect(hint()).toBe("Couldn't write a test file"));
    const panel = line().querySelector<HTMLElement>(
      '[data-setup-storage-panel="fix"]'
    )!;
    expect(panel).toHaveTextContent(
      "Check the storage's keys and access in the site's settings, then check again. The reason is in the server log."
    );
    expect(
      within(panel).getByRole("link", {
        name: "Storage guide: Check image storage",
      })
    ).toHaveAttribute("href", STORAGE_GUIDE_URL);
    expect(within(panel).queryByRole("button", { name: /^Copy/ })).toBeNull();
    // Said as an alert, as the hint shows it.
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Check image storage: Couldn't write a test file"
    );
    unmount();

    // Any storage but Vercel Blob that names a variable, here a plugin's own,
    // is told the site's environment rather than the Vercel project.
    put.mockResolvedValueOnce({
      item: {
        check: { ok: false, stage: "write", missing: ["R2_ACCESS_KEY_ID"] },
      },
    });
    draw({ ...VERCEL_BLOB, storage: "Cloudflare R2" });
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() => expect(hint()).toBe("R2_ACCESS_KEY_ID is not set"));
    expect(line()).toHaveTextContent(
      "Add it to the site's environment variables, then restart or redeploy the site. Its value is never shown here."
    );
  });

  it("says when the check could not be run at all, with Check again", async () => {
    put.mockRejectedValueOnce(new Error("offline"));
    draw(VERCEL_BLOB);
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() =>
      expect(hint()).toBe("The check could not be run. Try again.")
    );
    expect(
      within(line()).getByRole("button", {
        name: "Check again: Check image storage",
      })
    ).toBeVisible();
    expect(retry).not.toHaveBeenCalled();
  });

  it("warns that images in the project folder are lost on every Vercel deploy, links the storage guide, and offers no check", () => {
    draw({
      kind: "storage",
      status: "open",
      storage: "the project folder",
      lostOnDeploy: true,
    });
    // No folder named: a site may keep its uploads elsewhere (`storage.local.uploadDir`).
    expect(hint()).toBe("Images are stored in the project folder");
    const warning = line().querySelector<HTMLElement>(
      '[data-setup-storage-panel="warning"]'
    )!;
    expect(warning).toHaveTextContent(
      "On Vercel, images in the project folder are lost on every deploy. Use Vercel Blob or another storage that keeps files."
    );
    expect(
      within(warning).getByRole("link", {
        name: "Storage guide: Check image storage",
      })
    ).toHaveAttribute("href", STORAGE_GUIDE_URL);
    expect(within(line()).queryByRole("button", { name: /^Check/ })).toBeNull();
    expect(
      within(line()).getByRole("button", { name: "Skip: Check image storage" })
    ).toBeVisible();
  });

  it("says the storage works once the card reads the step ticked, and moves focus to the next open step", async () => {
    put.mockResolvedValueOnce({ item: { check: { ok: true } } });
    const { rerender } = draw(VERCEL_BLOB);
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    rerender(cardOf({ ...VERCEL_BLOB, status: "done" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Image storage works. Next: Set up email."
      )
    );
    expect(document.activeElement).toHaveAccessibleName(
      "Open email settings: Set up email"
    );
  });

  it("keeps a passed check's focus and words when a skip sent before it fails", async () => {
    let refuseSkip: (error: Error) => void = () => undefined;
    put.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuseSkip = reject;
        })
    );
    put.mockResolvedValueOnce({ item: { check: { ok: true } } });
    const { rerender } = draw(VERCEL_BLOB);
    fireEvent.click(screen.getByRole("button", { name: "Skip: Set up email" }));
    // The skip's request is on its way first.
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind: "email", skipped: true },
      })
    );
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    await act(async () =>
      refuseSkip(Object.assign(new Error("Nope"), { status: 500 }))
    );
    rerender(cardOf({ ...VERCEL_BLOB, status: "done" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Image storage works."
      )
    );
  });

  it("says Done once a check through the storage in use succeeded", () => {
    draw({ ...VERCEL_BLOB, status: "done" });
    expect(hint()).toBe("Done");
    expect(within(line()).queryAllByRole("button")).toEqual([]);
  });
});

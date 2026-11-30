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

function draw(storage: Extract<SetupStep, { kind: "storage" }>) {
  const steps: SetupStep[] = [
    { kind: "account", status: "done" },
    { kind: "email", status: "open" },
    storage,
  ];
  return render(
    inFrame(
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
    )
  );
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
    expect(
      within(line()).getByRole("button", {
        name: "Checking…: Check image storage",
      })
    ).toBeDisabled();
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

  it("names every variable missing, and where the check stopped when none is", async () => {
    put.mockResolvedValueOnce({
      item: {
        check: {
          ok: false,
          stage: "write",
          missing: ["S3_REGION", "AWS_SECRET_ACCESS_KEY"],
        },
      },
    });
    const { unmount } = draw({ ...VERCEL_BLOB, storage: "S3" });
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() =>
      expect(hint()).toBe("S3_REGION and AWS_SECRET_ACCESS_KEY are not set")
    );
    expect(line()).toHaveTextContent(
      "Add them to the site's environment variables, then restart or redeploy the site. Their values are never shown here."
    );
    unmount();

    put.mockResolvedValueOnce({
      item: { check: { ok: false, stage: "read", missing: [] } },
    });
    draw({ ...VERCEL_BLOB, storage: "S3" });
    fireEvent.click(
      within(line()).getByRole("button", { name: "Check: Check image storage" })
    );
    await waitFor(() =>
      expect(hint()).toBe("Couldn't read the test file back")
    );
    expect(line().querySelector("[data-setup-storage-panel]")).toBeNull();
  });

  it("warns that images in the project folder are lost on every Vercel deploy, links the storage guide, and offers no check", () => {
    draw({
      kind: "storage",
      status: "open",
      storage: "the project folder",
      lostOnDeploy: true,
    });
    expect(hint()).toBe(
      "Images are stored in the project folder (public/uploads)"
    );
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

  it("says Done once a check through the storage in use succeeded", () => {
    draw({ ...VERCEL_BLOB, status: "done" });
    expect(hint()).toBe("Done");
    expect(within(line()).queryAllByRole("button")).toEqual([]);
  });
});

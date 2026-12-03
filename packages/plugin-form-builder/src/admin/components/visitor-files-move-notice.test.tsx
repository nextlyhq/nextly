// @vitest-environment jsdom
/**
 * The notice about visitors' files sent before files were private says what
 * moves, what stays and why, and what the owner can do; it offers "Move now"
 * only where the move can run and the person may run it, and says nothing
 * once there is nothing left to say.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VisitorFilesMoveNotice } from "./visitor-files-move-notice";

const DOCS =
  "https://nextlyhq.com/docs/plugins/form-builder#where-visitors-files-are-kept";

const NOTHING = {
  willMove: 0,
  willMoveKeepOriginal: 0,
  originalsInUse: 0,
  stay: { type: 0, size: 0, missing: 0 },
  complete: true,
  canMove: true,
  mayMove: true,
  docs: DOCS,
};

function answering(...reports: Array<Record<string, unknown>>) {
  const fetch = vi.fn(async () =>
    Response.json({ ...NOTHING, ...reports.shift() })
  );
  vi.stubGlobal("fetch", fetch);
  render(<VisitorFilesMoveNotice />);
  return fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the notice about files sent before files were private", () => {
  it("says what moves, what stays and what to do, and moves now on request", async () => {
    const fetch = answering(
      {
        willMove: 3,
        willMoveKeepOriginal: 1,
        stay: { type: 1, size: 2, missing: 0 },
      },
      { stay: { type: 1, size: 2, missing: 0 } }
    );
    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("4 files visitors sent");
    expect(notice.textContent).toContain(
      "1 file will also stay in the media library, because your site uses them"
    );
    expect(notice.textContent).toContain("1 file can't be kept privately");
    expect(notice.textContent).toContain(
      "2 files are larger than the size limit"
    );

    await userEvent.click(screen.getByRole("button", { name: "Move now" }));
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringContaining("/visitor-files-move"),
      expect.objectContaining({ method: "POST" })
    );
    // What is left after the move: only what stays, and no Move now.
    expect(await screen.findByText(/can't be kept privately/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Move now" })).toBeNull();
  });

  it("offers no Move now to a person who may not change forms, or where files cannot be kept", async () => {
    answering({ willMove: 2, mayMove: false });
    await screen.findByRole("status");
    expect(screen.queryByRole("button", { name: "Move now" })).toBeNull();
    cleanup();

    answering({ willMove: 2, canMove: false });
    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain(
      "will move into private storage once your site can keep files privately"
    );
    expect(
      screen.getByRole("link", { name: "How to set up private storage" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Move now" })).toBeNull();
  });

  it("says nothing once nothing is left in the media library", async () => {
    const fetch = answering({});
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });
});

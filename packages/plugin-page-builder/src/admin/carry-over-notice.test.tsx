// @vitest-environment jsdom

/**
 * The notice that the header & footer conversion has not finished: shown,
 * with its reason in plain words, while the site's settings read names a
 * reason; nothing while it names none, which is also what a caller without
 * the site permission is answered; and raised once in the builder, withdrawn
 * when the builder closes or the reason goes.
 *
 * @module admin/carry-over-notice.test
 */
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SiteSettingsRead } from "../library-contract";

let answer: Partial<SiteSettingsRead> | undefined;
const asked: string[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: ({ path }: { path: string }) => {
    asked.push(path);
    return {
      data: answer,
      pending: answer === undefined,
      error: null,
      refetch: () => {},
    };
  },
}));

const { CarryOverNotice, useCarryOverBuilderNotice } = await import(
  "./carry-over-notice"
);

afterEach(() => {
  cleanup();
  answer = undefined;
  asked.length = 0;
});

/** What a caller with the site permission is answered, with `extra`. */
function manager(extra: Partial<SiteSettingsRead> = {}) {
  return {
    mayManageSite: true,
    mayChooseDefaultLayout: false,
    defaultLayout: null,
    breakpoints: null,
    layouts: [],
    ...extra,
  } satisfies SiteSettingsRead;
}

/** What a caller without the site permission is answered: nothing about it. */
const NOT_A_MANAGER: SiteSettingsRead = {
  mayManageSite: false,
  mayChooseDefaultLayout: false,
  defaultLayout: null,
  breakpoints: null,
  layouts: [],
};

describe("the overview's notice", () => {
  it("names the reason in plain words while the conversion has not finished", () => {
    answer = manager({ carryOverProblem: "database-behind" });
    render(<CarryOverNotice />);
    expect(screen.getByTestId("overview-carry-over").textContent).toBe(
      "Header and footer conversion didn't finish: the database hasn't been updated for this release yet. Pages keep their current header and footer. It retries at the next start."
    );
    expect(asked).toEqual(["/site/settings"]);
  });

  it("says each reason in its own fixed words", () => {
    answer = manager({ carryOverProblem: "changed-meanwhile" });
    render(<CarryOverNotice />);
    expect(screen.getByRole("status").textContent).toContain(
      "some pages or settings were being changed while it ran."
    );
    cleanup();
    answer = manager({ carryOverProblem: "failed" });
    render(<CarryOverNotice />);
    expect(screen.getByRole("status").textContent).toContain(
      "an unexpected error stopped it (the server log has the details)."
    );
  });

  it("shows nothing while no reason is recorded, which is once the conversion finishes", () => {
    answer = manager();
    render(<CarryOverNotice />);
    expect(screen.queryByTestId("overview-carry-over")).toBeNull();
  });

  it("shows nothing to someone without the site permission", () => {
    answer = NOT_A_MANAGER;
    render(<CarryOverNotice />);
    expect(screen.queryByTestId("overview-carry-over")).toBeNull();
  });

  it("shows nothing before the read answers, or for a reason it has no words for", () => {
    render(<CarryOverNotice />);
    expect(screen.queryByTestId("overview-carry-over")).toBeNull();
    cleanup();
    answer = {
      ...manager(),
      carryOverProblem: "SQLITE_ERROR: no such column: header",
    } as unknown as SiteSettingsRead;
    render(<CarryOverNotice />);
    expect(screen.queryByTestId("overview-carry-over")).toBeNull();
  });
});

describe("the builder's notice", () => {
  it("is raised once, under one key, and withdrawn when the builder closes", () => {
    answer = manager({ carryOverProblem: "database-behind" });
    const raise = vi.fn();
    const { rerender, unmount } = renderHook(() =>
      useCarryOverBuilderNotice(raise)
    );
    rerender();
    expect(raise).toHaveBeenCalledTimes(1);
    const [message, options] = raise.mock.calls[0] as [
      string,
      { key: string; signal: AbortSignal },
    ];
    expect(message).toMatch(/^Header and footer conversion didn't finish: /);
    expect(options.key).toBe("header-footer-carry-over");
    expect(options.signal.aborted).toBe(false);
    unmount();
    expect(options.signal.aborted).toBe(true);
  });

  it("is withdrawn once the conversion finishes", () => {
    answer = manager({ carryOverProblem: "changed-meanwhile" });
    const raise = vi.fn();
    const { rerender } = renderHook(() => useCarryOverBuilderNotice(raise));
    const [, options] = raise.mock.calls[0] as [
      string,
      { signal: AbortSignal },
    ];
    answer = manager();
    rerender();
    expect(options.signal.aborted).toBe(true);
    expect(raise).toHaveBeenCalledTimes(1);
  });

  it("is never raised for someone without the site permission", () => {
    answer = NOT_A_MANAGER;
    const raise = vi.fn();
    renderHook(() => useCarryOverBuilderNotice(raise));
    expect(raise).not.toHaveBeenCalled();
  });
});

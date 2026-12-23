// @vitest-environment jsdom
/**
 * The ways into the Activity log from elsewhere: what each opens the page
 * with, read back the way the page reads its own address, and that each is
 * offered only to a reader who may open the page.
 *
 * @module components/features/activity-log/__tests__/activity-log-shortcuts.test
 */
import { render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseActivityLogAddress } from "../activity-log-address";
import {
  apiKeyFilters,
  documentFilters,
  personFilters,
  teamActivityFilters,
  useActivityLogShortcut,
  type ShortcutFilters,
} from "../activity-log-shortcuts";
import { TeamActivityViewAll } from "../TeamActivityViewAll";

// The grants the reader holds and the AI status, set per case: the status
// is asked for (`asked`), answered with a reason, or failed.
const reader = vi.hoisted(() => ({
  held: [] as string[],
  ai: { kind: "pending" } as
    | { kind: "pending" }
    | { kind: "answered"; reason?: string }
    | { kind: "failed" },
  asked: 0,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => reader.held.includes(slug),
  }),
}));
vi.mock("@admin/hooks/queries/useAIStatus", () => ({
  useAIStatus: () => {
    reader.asked += 1;
    const { ai } = reader;
    return {
      data: ai.kind === "answered" ? { reason: ai.reason } : undefined,
      isError: ai.kind === "failed",
    };
  },
}));
beforeEach(() => {
  reader.held = [];
  reader.ai = { kind: "pending" };
  reader.asked = 0;
});

/** The card's View all as `TeamActivityViewAll` hands it over. */
function viewAll(): string | undefined {
  render(
    <TeamActivityViewAll>
      {href => <span data-testid="view-all">{href ?? "none"}</span>}
    </TeamActivityViewAll>
  );
  const href = screen.getByTestId("view-all").textContent;
  return href === "none" ? undefined : (href ?? undefined);
}

/** What the page opens with at `href`, read as the page reads its address. */
function opened(href: string | undefined) {
  const url = new URL(href ?? "", "http://x");
  expect(url.pathname).toBe("/admin/settings/activity-log");
  return parseActivityLogAddress(url.searchParams);
}

/** The shortcut's address for a holder of the page's grant. */
function hrefFor(filters: ShortcutFilters) {
  reader.held = ["read-activity-log"];
  return renderHook(() => useActivityLogShortcut(filters)).result.current;
}

describe("what each shortcut opens the page with", () => {
  it("the Team activity card: content and settings by people and their agents", () => {
    expect(opened(hrefFor(teamActivityFilters(false)))).toMatchObject({
      types: ["content", "settings"],
      sources: ["people", "agents"],
    });
  });

  it("the Team activity card while AI is off: people alone, with no agent filter", () => {
    const filters = opened(hrefFor(teamActivityFilters(true)));
    expect(filters).toMatchObject({
      types: ["content", "settings"],
      sources: ["people"],
    });
  });

  it("a person: that person in “Who”, which counts the agents acting for them", () => {
    expect(opened(hrefFor(personFilters("u-sara"))).who).toBe("user:u-sara");
  });

  it("an API key: that key in “Who”", () => {
    expect(opened(hrefFor(apiKeyFilters("k-till"))).who).toBe("key:k-till");
  });

  it("a History: the entry it is about, or the Single", () => {
    expect(
      opened(
        hrefFor(
          documentFilters({ kind: "collection", slug: "posts", entryId: "e1" })
        )
      ).target
    ).toBe("entry:posts:e1");
    expect(
      opened(hrefFor(documentFilters({ kind: "single", slug: "homepage" })))
        .target
    ).toBe("single:homepage");
  });
});

describe("who is offered a shortcut", () => {
  it("only a reader who may open the page", () => {
    reader.held = ["read-users", "read-api-keys"];
    expect(
      renderHook(() => useActivityLogShortcut(personFilters("u-sara"))).result
        .current
    ).toBeUndefined();
    reader.held = ["read-activity-log"];
    expect(
      renderHook(() => useActivityLogShortcut(personFilters("u-sara"))).result
        .current
    ).toBeDefined();
  });
});

describe("the Team activity card's View all", () => {
  it("asks for the AI status only for a reader who may open the log, and offers them nothing", () => {
    reader.held = ["read-posts"];
    reader.ai = { kind: "answered" };
    expect(viewAll()).toBeUndefined();
    expect(reader.asked).toBe(0);
  });

  it("offers nothing until the AI status has answered, so it never names the agents early", () => {
    reader.held = ["read-activity-log"];
    expect(viewAll()).toBeUndefined();
    expect(reader.asked).toBeGreaterThan(0);
  });

  it("names people and their agents once AI is known to be on, or not installed", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "answered" };
    expect(opened(viewAll()).sources).toEqual(["people", "agents"]);
  });

  it("names people alone while AI is turned off", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "answered", reason: "turned-off" };
    expect(opened(viewAll())).toMatchObject({
      types: ["content", "settings"],
      sources: ["people"],
    });
  });

  it("names people alone when the AI status can't be read, the side that is right either way", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "failed" };
    expect(opened(viewAll()).sources).toEqual(["people"]);
  });

  it("keeps the agents where AI isn't installed, which is not AI turned off", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "answered", reason: "no-ai-package" };
    expect(opened(viewAll()).sources).toEqual(["people", "agents"]);
  });
});

// @vitest-environment jsdom
/**
 * The ways into the Activity log from elsewhere: what each opens the page
 * with, read back the way the page reads its own address, and that each is
 * offered only to a reader who may open the page.
 *
 * @module components/features/activity-log/__tests__/activity-log-shortcuts.test
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseActivityLogAddress } from "../activity-log-address";
import {
  apiKeyFilters,
  documentFilters,
  personFilters,
  teamActivityFilters,
  useActivityLogShortcut,
  useTeamActivityShortcut,
  type ShortcutFilters,
} from "../activity-log-shortcuts";

// The grants the reader holds and the AI status, set per case.
const reader = vi.hoisted(() => ({
  held: [] as string[],
  aiReason: undefined as string | undefined,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => reader.held.includes(slug),
  }),
}));
vi.mock("@admin/hooks/queries/useAIStatus", () => ({
  useAIStatus: () => ({
    data:
      reader.aiReason === undefined ? undefined : { reason: reader.aiReason },
  }),
}));
beforeEach(() => {
  reader.held = [];
  reader.aiReason = undefined;
});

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

  it("View all asks whether AI is off, and leaves the agents out when it is", () => {
    reader.held = ["read-activity-log"];
    expect(
      opened(renderHook(() => useTeamActivityShortcut()).result.current).sources
    ).toEqual(["people", "agents"]);
    reader.aiReason = "turned-off";
    expect(
      opened(renderHook(() => useTeamActivityShortcut()).result.current).sources
    ).toEqual(["people"]);
    // AI that isn't installed is not AI turned off: agents may still act.
    reader.aiReason = "no-ai-package";
    expect(
      opened(renderHook(() => useTeamActivityShortcut()).result.current).sources
    ).toEqual(["people", "agents"]);
  });
});

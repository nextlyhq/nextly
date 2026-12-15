/**
 * `useContentLanding`: the answers it gathers for `contentLanding`, and the
 * one it refuses to trust, a last list the server has not answered for this
 * session (the device's copy of the person last confirmed in this browser).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

const state = vi.hoisted(() => ({
  answered: true,
  preferences: {
    isPending: false,
    isError: false,
    isSuccess: true,
    data: {
      contentFolds: [] as string[],
      contentLastList: null as string | null,
      editorPanel: "open",
    },
  },
  access: { hasAnswer: true, isLoading: false, error: null as Error | null },
}));

const GROUPS: ContentMenuGroup[] = [
  {
    kind: "group",
    key: "blog",
    name: "Blog",
    items: [
      { kind: "collection", slug: "pages" },
      { kind: "collection", slug: "posts" },
    ],
  },
  {
    kind: "group",
    key: "site",
    name: "Site",
    items: [{ kind: "single", slug: "homepage" }],
  },
];

vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuGroups: () => ({
    data: GROUPS,
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useEveryListedCollection: () => ({
    items: [
      { id: "1", name: "pages", label: "Pages" },
      { id: "2", name: "posts", label: "Posts" },
    ] as unknown as ApiCollection[],
    isLoading: false,
    error: null,
    retry: () => {},
  }),
  useSidebarSingleList: () => ({
    items: [
      { id: "3", slug: "homepage", label: "Homepage" },
    ] as unknown as ApiSingle[],
    isComplete: true,
    error: null,
    retry: () => {},
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({ content: state.access, retry: () => {} }),
}));
vi.mock("@admin/hooks/queries/useMyPreferences", () => ({
  useMyPreferences: () => state.preferences,
  hasDrawnAnAnswer: () => state.answered,
}));
vi.mock("@admin/hooks/queries/useWaitingForMe", () => ({
  useWaitingScope: () => ({
    isPending: false,
    isError: false,
    data: { reviews: false, stages: 0 },
  }),
}));

import { useContentLanding } from "../useContentLanding";

function landing() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useContentLanding(), { wrapper }).result.current;
}

beforeEach(() => {
  state.answered = true;
  state.preferences = {
    isPending: false,
    isError: false,
    isSuccess: true,
    data: { contentFolds: [], contentLastList: null, editorPanel: "open" },
  };
  state.access = { hasAnswer: true, isLoading: false, error: null };
});

describe("where a click on Content lands, as the page has it", () => {
  it("opens the kept list the server answered for this session", () => {
    state.preferences.data.contentLastList = "collection:posts";
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/posts" },
    });
  });

  it("does not open a kept list the server has not answered for this session", () => {
    // The device's copy of the person last confirmed here, drawn before the
    // server answered: after another person signed in, it is theirs.
    state.preferences.data.contentLastList = "collection:posts";
    state.answered = false;
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("finds the first item whatever the person folded, every group included", () => {
    state.preferences.data.contentFolds = ["group:blog", "group:site"];
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("waits for the person's preferences, and does not wait on one that failed", () => {
    state.preferences = {
      ...state.preferences,
      isPending: true,
      isSuccess: false,
    };
    expect(landing()).toEqual({ status: "pending" });
    state.preferences = {
      ...state.preferences,
      isPending: false,
      isError: true,
    };
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("says it cannot tell when the answer about access failed, rather than that there is nothing", () => {
    state.access = {
      hasAnswer: false,
      isLoading: false,
      error: new Error("down"),
    };
    expect(landing()).toMatchObject({
      status: "failed",
      failure: { title: "Couldn't check your access" },
    });
  });
});

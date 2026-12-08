// @vitest-environment jsdom
/**
 * What a shortcut costs the server: nothing, once the screen has the reader's
 * permissions. A shortcut mounted late (the dashboard's Team activity card,
 * an entry's History panel) reads the answer the screen already holds, by the
 * route guard's own hook, rather than asking for it again.
 *
 * @module components/features/activity-log/__tests__/activity-log-shortcuts.requests.test
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { QUERY_GC_TIME, QUERY_STALE_TIME } from "@admin/constants/query";
import {
  CURRENT_USER_PERMISSIONS_KEY,
  currentUserCapabilitiesKey,
} from "@admin/hooks/current-user-access";

import {
  personFilters,
  useActivityLogShortcut,
} from "../activity-log-shortcuts";

// Every request the admin makes, counted; none is expected.
const { get } = vi.hoisted(() => ({
  get: vi.fn((): Promise<unknown> => new Promise(() => undefined)),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { get },
}));
// A private screen, as every shortcut sits on, in the default language.
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ route: { routeType: "private" }, pathname: "/admin" }),
}));
vi.mock("@admin/hooks/useLocaleParam", () => ({
  useLocaleParam: () => undefined,
}));

function Shortcut() {
  const href = useActivityLogShortcut(personFilters("u-sara"));
  return <span data-testid="shortcut">{href ?? "none"}</span>;
}

describe("a shortcut mounted after the screen has the reader's permissions", () => {
  it("asks the server nothing, and is offered from the answer already held", () => {
    // The admin's own cache settings, holding the answers the screen read.
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: QUERY_STALE_TIME,
          gcTime: QUERY_GC_TIME,
          refetchOnWindowFocus: false,
        },
      },
    });
    const askedAt = Date.now();
    client.setQueryData(CURRENT_USER_PERMISSIONS_KEY, {
      permissions: ["read-activity-log"],
      isSuperAdmin: false,
      roles: ["auditor"],
      validUntil: null,
      askedAt,
    });
    client.setQueryData(currentUserCapabilitiesKey(undefined), {
      isSuperAdmin: false,
      validUntil: null,
      entities: {},
      askedAt,
    });
    render(
      <QueryClientProvider client={client}>
        <Shortcut />
      </QueryClientProvider>
    );
    expect(screen.getByTestId("shortcut").textContent).toBe(
      "/admin/settings/activity-log?who=user%3Au-sara"
    );
    expect(get).not.toHaveBeenCalled();
  });
});

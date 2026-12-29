/**
 * The owners' list of plugin emails: read only for a signed-in owner, and a
 * change puts the server's answer in place of exactly the row it names, by
 * plugin AND event, since two plugins may declare the same event name.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listSpy, setSpy } = vi.hoisted(() => ({
  listSpy: vi.fn(),
  setSpy: vi.fn(),
}));

vi.mock("@admin/services/pluginSuperAdminEmailsApi", () => ({
  listPluginSuperAdminEmails: listSpy,
  setPluginSuperAdminEmail: setSpy,
}));

vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));

import {
  usePluginSuperAdminEmails,
  useSetPluginSuperAdminEmail,
} from "../usePluginSuperAdminEmails";

const row = (plugin: string, event: string, enabled = true) => ({
  plugin,
  pluginLabel: plugin,
  event,
  label: `${event} happened`,
  why: "Owners must know.",
  perDay: 1,
  enabled,
});

function wrapperWith(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

const newClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

describe("usePluginSuperAdminEmails", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks nothing of a reader who is not an owner", () => {
    renderHook(() => usePluginSuperAdminEmails(false), {
      wrapper: wrapperWith(newClient()),
    });
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("reads the list for an owner", async () => {
    listSpy.mockResolvedValue([row("@acme/a", "changed")]);
    const { result } = renderHook(() => usePluginSuperAdminEmails(true), {
      wrapper: wrapperWith(newClient()),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([row("@acme/a", "changed")]);
  });
});

describe("useSetPluginSuperAdminEmail", () => {
  beforeEach(() => vi.clearAllMocks());

  it("puts the answer in place of the one row it names, by plugin and event", async () => {
    const client = newClient();
    const listed = [
      row("@acme/a", "changed"),
      row("@acme/b", "changed"),
      row("@acme/a", "other"),
    ];
    listSpy.mockResolvedValue(listed);
    setSpy.mockResolvedValue(row("@acme/b", "changed", false));
    const { result } = renderHook(
      () => ({
        list: usePluginSuperAdminEmails(true),
        set: useSetPluginSuperAdminEmail(),
      }),
      { wrapper: wrapperWith(client) }
    );
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    await act(() =>
      result.current.set.mutateAsync({
        plugin: "@acme/b",
        event: "changed",
        enabled: false,
      })
    );
    expect(setSpy).toHaveBeenCalledWith({
      plugin: "@acme/b",
      event: "changed",
      enabled: false,
    });
    await waitFor(() =>
      expect(result.current.list.data).toEqual([
        row("@acme/a", "changed"),
        row("@acme/b", "changed", false),
        row("@acme/a", "other"),
      ])
    );
  });

  it("keeps the saved answer when an older read of the list comes back after it", async () => {
    const client = newClient();
    // A list cached earlier, read again in the background as the page opens.
    client.setQueryData(
      ["pluginSuperAdminEmails"],
      [row("@acme/a", "changed")]
    );
    let answerOlderRead: (rows: unknown) => void = () => undefined;
    listSpy.mockReturnValue(
      new Promise(resolve => {
        answerOlderRead = resolve;
      })
    );
    setSpy.mockResolvedValue(row("@acme/a", "changed", false));
    const { result } = renderHook(
      () => ({
        list: usePluginSuperAdminEmails(true),
        set: useSetPluginSuperAdminEmail(),
      }),
      { wrapper: wrapperWith(client) }
    );
    await waitFor(() => expect(listSpy).toHaveBeenCalled());

    await act(() =>
      result.current.set.mutateAsync({
        plugin: "@acme/a",
        event: "changed",
        enabled: false,
      })
    );
    // The read sent before the change answers with the list as it was.
    await act(async () => {
      answerOlderRead([row("@acme/a", "changed")]);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.list.isFetching).toBe(false));

    expect(result.current.list.data).toEqual([
      row("@acme/a", "changed", false),
    ]);
  });
});

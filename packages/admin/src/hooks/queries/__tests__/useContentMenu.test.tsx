/**
 * The content menu is one server answer holding both halves, so a screen that reads its
 * collections and its Singles asks for it once, and both halves come from the same answer.
 * A Single's update asks it again, as it asks every Single read again.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

const fetchContentMenu = vi.hoisted(() => vi.fn());
vi.mock("@admin/services/collectionApi", () => ({ fetchContentMenu }));
const singleApi = vi.hoisted(() => ({
  update: vi.fn(),
  create: vi.fn(),
  deleteSingle: vi.fn(),
}));
vi.mock("@admin/services/singleApi", () => ({ singleApi }));

import {
  useContentMenuCollections,
  useContentMenuSingles,
} from "../useContentMenu";
import {
  useCreateSingle,
  useDeleteSingle,
  useUpdateSingle,
} from "../useSingles";

function clientAndWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

describe("the content menu's cache", () => {
  it("asks once for a screen that reads both halves, and answers each from that one answer", async () => {
    fetchContentMenu.mockResolvedValue({
      collections: [{ id: "posts", name: "posts", label: "Posts" }],
      singles: [{ id: "home", slug: "home", label: "Home" }],
    });
    const { wrapper } = clientAndWrapper();
    const { result } = renderHook(
      () => ({
        collections: useContentMenuCollections(),
        singles: useContentMenuSingles(),
      }),
      { wrapper }
    );
    await waitFor(() => {
      expect(result.current.collections.data).toBeDefined();
      expect(result.current.singles.data).toBeDefined();
    });
    expect(fetchContentMenu).toHaveBeenCalledTimes(1);
    expect(result.current.collections.data?.map(c => c.name)).toEqual([
      "posts",
    ]);
    expect(result.current.singles.data?.map(s => s.slug)).toEqual(["home"]);
  });

  it("is asked again when a Single is updated", async () => {
    fetchContentMenu.mockReset();
    fetchContentMenu.mockResolvedValue({ collections: [], singles: [] });
    singleApi.update.mockResolvedValue({ message: "ok" });
    const { wrapper } = clientAndWrapper();
    const { result } = renderHook(
      () => ({ singles: useContentMenuSingles(), update: useUpdateSingle() }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.singles.data).toBeDefined());
    await act(async () => {
      await result.current.update.mutateAsync({ slug: "home", updates: {} });
    });
    await waitFor(() => expect(fetchContentMenu).toHaveBeenCalledTimes(2));
  });

  it("is asked again when a Single is created", async () => {
    fetchContentMenu.mockReset();
    fetchContentMenu.mockResolvedValue({ collections: [], singles: [] });
    singleApi.create.mockResolvedValue({
      message: "ok",
      data: { slug: "faq" },
    });
    const { wrapper } = clientAndWrapper();
    const { result } = renderHook(
      () => ({ singles: useContentMenuSingles(), create: useCreateSingle() }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.singles.data).toBeDefined());
    await act(async () => {
      await result.current.create.mutateAsync({ slug: "faq" } as never);
    });
    await waitFor(() => expect(fetchContentMenu).toHaveBeenCalledTimes(2));
  });

  it("is asked again when a Single is deleted", async () => {
    fetchContentMenu.mockReset();
    fetchContentMenu.mockResolvedValue({ collections: [], singles: [] });
    singleApi.deleteSingle.mockResolvedValue(undefined);
    const { wrapper } = clientAndWrapper();
    const { result } = renderHook(
      () => ({ singles: useContentMenuSingles(), remove: useDeleteSingle() }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.singles.data).toBeDefined());
    await act(async () => {
      await result.current.remove.mutateAsync("faq");
    });
    await waitFor(() => expect(fetchContentMenu).toHaveBeenCalledTimes(2));
  });
});

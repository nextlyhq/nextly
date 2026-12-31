// @vitest-environment jsdom

/**
 * What the builder's Components panel's ⋯ menu calls: each component's page
 * count from the Components list's own read, Rename and Duplicate through
 * their routes with the library read again after, and Where it's used and
 * Delete through the delete dialog, which checks again.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComponentsPanelProps } from "@nextlyhq/builder/shell";

import type { ComponentDeleteResult } from "../../../component-delete/contract";

const writes: { path: string; body: unknown }[] = [];
const reads: string[] = [];
let usedOn: Record<string, { pages: number; floor: boolean }> = {};
let dryRun: ComponentDeleteResult;

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  writePluginRoute: (args: { path: string; body: unknown }) => {
    writes.push({ path: args.path, body: args.body });
    if (args.path.endsWith("/delete")) {
      return Promise.resolve({ message: "", item: dryRun });
    }
    return Promise.resolve({
      message: "",
      item: { component: { id: "copy", title: "Copy" } },
    });
  },
  readPluginRoute: (args: { path: string }) => {
    reads.push(args.path);
    return Promise.resolve(usedOn);
  },
  isApiError: () => false,
  validationIssues: () => [],
  usePluginRouteMutation: () => ({}),
  usePluginRoute: () => ({}),
}));

const { useComponentRowActions } = await import("./component-row-actions");

/** The hook's actions, handed out, and its dialogs drawn. */
let actions: ComponentsPanelProps["componentActions"];

function Harness({
  retry,
  ids,
}: {
  retry: () => void;
  ids: readonly string[];
}): JSX.Element {
  const held = useComponentRowActions({
    componentIds: ids,
    titleOf: id => (id === "promo" ? "Promo header" : "CTA band"),
    retry,
    mayRename: true,
    mayDuplicate: true,
  });
  actions = held.actions;
  return <>{held.dialogs}</>;
}

function show(retry = vi.fn()): { retry: ReturnType<typeof vi.fn> } {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness retry={retry} ids={["promo", "band"]} />
    </QueryClientProvider>
  );
  return { retry };
}

beforeEach(() => {
  writes.length = 0;
  reads.length = 0;
  usedOn = {
    promo: { pages: 2, floor: false },
    band: { pages: 0, floor: false },
  };
  dryRun = {
    componentId: "promo",
    status: "used",
    mayDelete: true,
    run: null,
    pages: { count: 2, complete: true },
    plan: {
      complete: true,
      next: null,
      using: {
        named: [{ kind: "collection", slug: "pages", id: "p1", title: "Home" }],
        unreadable: 0,
        more: 0,
      },
    },
  };
});

afterEach(() => {
  cleanup();
  actions = undefined;
});

describe("the Components panel's row actions", () => {
  it("counts each component's pages by the Components list's read, asked once for all", async () => {
    show();

    await waitFor(() =>
      expect(actions?.pagesUsing?.("promo")).toEqual({
        count: 2,
        complete: true,
      })
    );
    expect(actions?.pagesUsing?.("band")).toEqual({
      count: 0,
      complete: true,
    });
    expect(reads).toEqual(["/components/used-on?ids=promo%2Cband"]);
  });

  it("renames through its route and reads the library again", async () => {
    const { retry } = show();

    act(() => actions?.onRename?.("promo"));
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect((name as HTMLInputElement).value).toBe("Promo header");
    fireEvent.change(name, { target: { value: "Site header" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => expect(retry).toHaveBeenCalled());
    expect(writes).toEqual([
      { path: "/components/promo/rename", body: { title: "Site header" } },
    ]);
  });

  it("duplicates through its route and reads the library again", async () => {
    const { retry } = show();

    await act(async () => actions?.onDuplicate?.("band"));

    await waitFor(() => expect(retry).toHaveBeenCalled());
    expect(writes).toEqual([{ path: "/components/band/duplicate", body: {} }]);
  });

  it("opens where it is used, listing the pages, with no delete", async () => {
    show();

    act(() => actions?.onWhereUsed?.("promo"));

    expect(
      await screen.findByRole("heading", { name: "Where it's used" })
    ).toBeTruthy();
    expect(await screen.findByRole("link", { name: /^Home\b/ })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
  });

  it("deletes through the delete dialog, which refuses a used one and deletes nothing", async () => {
    show();

    act(() => actions?.onDelete?.("promo"));

    expect(
      await screen.findByRole("heading", {
        name: "This component can't be deleted",
      })
    ).toBeTruthy();
    expect(writes).toEqual([
      { path: "/components/promo/delete", body: { dryRun: true } },
    ]);
  });
});

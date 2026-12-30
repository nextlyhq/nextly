/**
 * The comparison page while the list of another language arrives: a choice
 * writes the chosen version's language to the address, and the versions are
 * listed per language. Until that list is here the two choices keep the ones
 * they had, so the control just used stays usable and keeps the focus.
 */
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, render, screen, waitFor } from "@admin/__tests__/utils";

const { listMock, address } = vi.hoisted(() => ({
  listMock: vi.fn(),
  address: { go: (_path: string): void => undefined },
}));

vi.mock("@admin/services/versionApi", async importOriginal => {
  const real =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...real,
    versionApi: {
      ...real.versionApi,
      list: listMock,
      // The server refuses every baseline: nothing is published.
      diffFromBaseline: () => Promise.reject(refusal()),
      get: () => new Promise(() => undefined),
    },
  };
});

vi.mock("../diff/VersionDiffView", () => ({
  VersionDiffView: ({ from, to }: { from: number; to: number }) => (
    <div data-testid="diff-view">{`${from}-${to}`}</div>
  ),
}));

vi.mock("../useMarkVersionSeen", () => ({ useMarkVersionSeen: vi.fn() }));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/lib/navigation", () => ({
  navigateTo: (path: string) => address.go(path),
}));

import { VersionComparePage } from "../VersionComparePage";

import { choose, picker, pickedValue, pickerOptions } from "./version-picker";

/** What the server answers for a baseline it has nothing for. */
const refusal = () =>
  Object.assign(new Error("Validation failed."), {
    status: 400,
    code: "VALIDATION_ERROR",
    data: {
      errors: [
        {
          path: "baseline",
          code: "NO_BASELINE",
          message: "Nothing is published.",
        },
      ],
    },
  });

const row = (versionNo: number, locale: string) => ({
  id: `v${versionNo}`,
  versionNo,
  status: "draft" as const,
  isAutosave: false,
  label: null,
  locale,
  sourceVersionNo: null,
  createdBy: "u1",
  author: { id: "u1", name: "Ada Lovelace" },
  createdAt: "2026-01-01T10:00:00.000Z",
  updatedAt: "2026-01-01T10:00:00.000Z",
});
type Row = ReturnType<typeof row>;

const answer = (items: Row[]) => ({
  items,
  meta: { total: items.length, hasNext: false },
});

/** The page at an address its own choices move, as the router does it. */
function Addressed() {
  const [search, setSearch] = useState("from=1&to=2");
  address.go = path => setSearch(path.split("?")[1] ?? "");
  const query = new URLSearchParams(search);
  const version = (name: string) =>
    query.has(name) ? Number(query.get(name)) : undefined;
  return (
    <VersionComparePage
      scope={{ kind: "collection", slug: "posts", entryId: "e1" }}
      documentHref="/admin/collections/posts/e1"
      readOnlyHref="/admin/collections/posts"
      entityLocalized
      from={version("from")}
      to={version("to")}
      locale={query.get("locale") ?? undefined}
    />
  );
}

/** Lists `all` at once, and one language's versions only once `arrive` is called. */
function listing(all: Row[]): { arrive: () => Promise<void> } {
  const waiting: Array<() => void> = [];
  listMock.mockImplementation(
    (_scope: unknown, options: { locale?: string }) =>
      options.locale === undefined
        ? Promise.resolve(answer(all))
        : new Promise(resolve => {
            waiting.push(() =>
              resolve(answer(all.filter(v => v.locale === options.locale)))
            );
          })
  );
  return {
    arrive: async () => {
      expect(waiting).not.toHaveLength(0);
      await act(async () => {
        waiting.splice(0).forEach(done => done());
        await Promise.resolve();
      });
    },
  };
}

describe("VersionComparePage, while another language's list arrives", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the focus on the choice just made, and its options", async () => {
    const list = listing([
      row(4, "fr"),
      row(3, "en"),
      row(2, "en"),
      row(1, "en"),
    ]);
    render(<Addressed />);
    await waitFor(() => expect(picker("with")).toBeEnabled());

    await choose("with", 3);
    await waitFor(() => expect(pickedValue("with")).toBe("3"));
    // The list in English is still on its way.
    expect(picker("with")).toBeEnabled();
    expect(picker("with")).toHaveFocus();
    expect(await pickerOptions("with")).toHaveLength(4);

    await list.arrive();
    // Now the English versions alone, and the focus where it was.
    expect(await pickerOptions("with")).toHaveLength(3);
    expect(picker("with")).toHaveFocus();
  });

  it("keeps a searchable choice, and the focus on it, where the language holds few versions", async () => {
    const french = Array.from({ length: 9 }, (_, i) => row(12 - i, "fr"));
    const list = listing([...french, row(3, "en"), row(2, "en"), row(1, "en")]);
    render(<Addressed />);
    await waitFor(() => expect(picker("with")).toBeEnabled());
    const control = picker("with");

    await choose("with", 3);
    await waitFor(() => expect(pickedValue("with")).toBe("3"));
    await list.arrive();
    expect(await pickerOptions("with")).toHaveLength(3);
    // The same control, not another kind drawn in its place.
    expect(picker("with")).toBe(control);
    expect(control).toHaveFocus();
  });

  it("draws no pair from the other language's versions", async () => {
    // The Languages choice names no versions, so the page opens on the
    // language's own, never on a pair of the list it had before.
    const list = listing([
      row(4, "fr"),
      row(3, "fr"),
      row(2, "en"),
      row(1, "en"),
    ]);
    render(<Addressed />);
    expect(await screen.findByTestId("diff-view")).toHaveTextContent("1-2");
    act(() => address.go("/versions?locale=en"));
    expect(screen.queryByTestId("diff-view")).toBeNull();
    expect(screen.getByText("Loading history…")).toBeInTheDocument();
    await list.arrive();
    // Nothing is published here, so the newest English change is drawn.
    expect(await screen.findByTestId("diff-view")).toHaveTextContent("1-2");
  });
});

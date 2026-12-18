/**
 * A past version's "Compared with" picker: what it offers for the document,
 * and choosing another baseline, which compares again in place and is kept in
 * the address.
 *
 * Driven through the body the editors mount, with the history's reads stubbed
 * at the API and the address real, as a reader meets it: version 4 is on
 * screen; the version before it in its language is 2; version 1 is what is
 * published, 6 the current draft, and 3 the version this reader last looked at.
 */
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import type { FieldConfig } from "nextly/config";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { FieldDiff, VersionDiff } from "@admin/services/versionApi";

import {
  DocumentHistoryContext,
  type RestoreAffordance,
  type ViewedVersion,
} from "../document-history-context";

const { diffMock, baselineMock, listMock, navigateMock } = vi.hoisted(() => ({
  diffMock: vi.fn(),
  baselineMock: vi.fn(),
  listMock: vi.fn(),
  navigateMock: vi.fn(),
}));

// The address the picker keeps is the real one; leaving for another page is
// recorded instead.
vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo: (...a: unknown[]) => navigateMock(...a),
}));

vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...actual,
    versionApi: {
      ...actual.versionApi,
      diff: diffMock,
      diffFromBaseline: baselineMock,
      list: listMock,
    },
  };
});

vi.mock(
  "@admin/components/features/entries/EntryForm/ReadOnlyDocumentForm",
  () => ({ ReadOnlyDocumentForm: () => <div data-testid="read-only-fields" /> })
);

import { useViewedVersion, ViewedVersionBody } from "../viewed-version-host";
import { versionsHref } from "../versions-href";

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };

const node = (name: string, changed: boolean): FieldDiff => ({
  kind: "text",
  name,
  label: name[0]!.toUpperCase() + name.slice(1),
  type: "text",
  status: changed ? "changed" : "unchanged",
  segments: changed
    ? [
        { op: -1, text: "before" },
        { op: 1, text: "after" },
      ]
    : [{ op: 0, text: "same" }],
});

/** A comparison of `from` and `to` in which `changed` fields differ. */
function comparison(from: number, to: number, changed: string[]): VersionDiff {
  return {
    from,
    to,
    locale: null,
    hasChanges: changed.length > 0,
    fields: ["title", "excerpt", "body", "slug"].map(name =>
      node(name, changed.includes(name))
    ),
  };
}

/** What each pair changed, by "from-to". */
const PAIRS: Record<string, VersionDiff> = {
  // The version before it: the title and the body.
  "2-4": comparison(2, 4, ["title", "body"]),
  // What is published: everything but the excerpt.
  "1-4": comparison(1, 4, ["title", "body", "slug"]),
  // The current draft, newer than the version shown: the slug alone.
  "4-6": comparison(4, 6, ["slug"]),
  // The version last looked at.
  "3-4": comparison(3, 4, ["body"]),
};

/** The version each baseline resolves to, for version 4. */
const BASELINES: Record<string, number> = {
  published: 1,
  draft: 6,
  "last-viewed": 3,
};

const refusal = (message: string) =>
  Object.assign(new Error("Validation failed."), {
    status: 400,
    code: "VALIDATION_ERROR",
    data: { errors: [{ path: "baseline", code: "NO_BASELINE", message }] },
  });

/** The server for a document holding `baselines`; any other is refused. */
function serve(baselines: Record<string, number> = BASELINES) {
  diffMock.mockImplementation((_scope: unknown, from: number, to: number) => {
    const pair = PAIRS[`${from}-${to}`];
    return pair
      ? Promise.resolve(pair)
      : Promise.reject(Object.assign(new Error("Not found"), { status: 404 }));
  });
  baselineMock.mockImplementation(
    (_scope: unknown, baseline: string, opts: { to?: number }) => {
      const from = baselines[baseline];
      if (from === undefined) {
        return Promise.reject(
          refusal("There is nothing to compare this version with.")
        );
      }
      // The answer names the pair as the server chose it: the baseline first.
      const pair = PAIRS[`${Math.min(from, 4)}-${Math.max(from, 4)}`]!;
      return Promise.resolve({
        ...pair,
        from,
        to: opts.to ?? 4,
        baseline: { name: baseline, versionNo: from },
      });
    }
  );
}

const row = (versionNo: number) => ({
  id: `v${versionNo}`,
  versionNo,
  status: "draft",
  isAutosave: false,
  label: null,
  locale: null,
  sourceVersionNo: null,
  createdBy: "u1",
  author: { id: "u1", name: "Ada Lovelace" },
  createdAt: new Date("2026-01-01").toISOString(),
  updatedAt: new Date("2026-01-01").toISOString(),
});

const fields: FieldConfig[] = [
  { name: "excerpt", type: "text" },
  { name: "body", type: "text" },
  { name: "slug", type: "text" },
];

const viewing: ViewedVersion = {
  versionNo: 4,
  snapshot: { title: "after", excerpt: "same", body: "after", slug: "same" },
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope,
  comparedWith: { kind: "version", versionNo: 2 },
  about: null,
};

/** The editor's address, as a page load leaves it. */
function at(address: string) {
  window.history.replaceState(null, "", address);
}
const search = () => new URLSearchParams(window.location.search);

function renderVersion(restore: RestoreAffordance | null = null) {
  return render(
    <DocumentHistoryContext.Provider
      value={{
        viewing,
        setViewing: () => {},
        restore,
        setRestore: () => {},
      }}
    >
      <ViewedVersionBody
        fields={fields}
        values={viewing.snapshot as Record<string, unknown>}
        actionsDisabled={false}
      >
        <input aria-label="Live field" />
      </ViewedVersionBody>
    </DocumentHistoryContext.Provider>
  );
}

const picker = () => screen.getByRole("combobox", { name: "Compared with" });
/** The bar above the version; the phone's bottom bar has moves of its own. */
const comparisonBar = () => screen.getByRole("region", { name: "Comparison" });

/**
 * Opens the picker and waits for `settled`, a choice the server's answers
 * put there; then its choices, by name.
 */
async function openChoices(settled?: string | RegExp): Promise<string[]> {
  await userEvent.click(picker());
  const list = await screen.findByRole("listbox");
  if (settled !== undefined) {
    await within(list).findByRole("option", { name: settled });
  }
  return within(list)
    .getAllByRole("option")
    .map(option => option.textContent ?? "");
}

const changedCards = () =>
  screen
    .getAllByRole("region")
    .map(region => region.getAttribute("aria-label"))
    .filter(label => label?.endsWith(", changed"));

beforeEach(() => {
  navigateMock.mockReset();
  diffMock.mockReset();
  baselineMock.mockReset();
  listMock.mockReset();
  listMock.mockResolvedValue({
    items: [6, 4, 3, 2, 1].map(row),
    meta: { hasNext: false },
  });
  serve();
  at("/admin/collections/posts/e1?history=1&version=4");
});

afterEach(() => at("/"));

describe("a past version's Compared with picker", () => {
  it("opens on the version before it, the default", async () => {
    renderVersion();

    expect(
      await screen.findByText("2 of 4 fields changed")
    ).toBeInTheDocument();
    expect(picker()).toHaveTextContent("The version before it (default)");
  });

  it("offers the version before it, what is published, the current draft, the version last looked at, and any other version", async () => {
    renderVersion();
    await screen.findByText("2 of 4 fields changed");
    // Each baseline is asked about for the version on screen.
    for (const baseline of ["published", "draft", "last-viewed"]) {
      expect(baselineMock).toHaveBeenCalledWith(scope, baseline, { to: 4 });
    }

    // The last of them answered, so every answer is in.
    await waitFor(() => expect(baselineMock).toHaveBeenCalledTimes(5));
    const choices = await openChoices("The version you last looked at");
    expect(choices.slice(0, 4)).toEqual([
      "The version before it (default)",
      "Currently published",
      "Current draft",
      "The version you last looked at",
    ]);
    // Every other version of its language, never the one on screen.
    expect(choices.filter(c => c.startsWith("Version "))).toEqual([
      expect.stringMatching(/^Version 6 · /),
      expect.stringMatching(/^Version 3 · /),
      expect.stringMatching(/^Version 2 · /),
      expect.stringMatching(/^Version 1 · /),
    ]);
    expect(screen.getByText("Pick a version")).toBeInTheDocument();
  });

  it.each([
    [
      "no published version",
      "published",
      "Currently published",
      "Current draft",
    ],
    ["no current draft", "draft", "Current draft", "Currently published"],
    [
      "a reader who never looked at it before",
      "last-viewed",
      "The version you last looked at",
      "Current draft",
    ],
  ])(
    "offers nothing it cannot compare with: %s",
    async (_case, missing, label, present) => {
      const { [missing]: _gone, ...rest } = BASELINES;
      serve(rest);
      renderVersion();
      await screen.findByText("2 of 4 fields changed");
      await waitFor(() => expect(baselineMock).toHaveBeenCalledTimes(5));

      const choices = await openChoices(present);
      expect(choices).not.toContain(label);
      expect(choices).toContain("The version before it (default)");
    }
  );

  it("compares in place with the baseline chosen: the marks, the count, the moves and the address follow", async () => {
    renderVersion();
    await screen.findByText("2 of 4 fields changed");
    // On the second change of the default comparison.
    await userEvent.click(
      within(comparisonBar()).getByRole("button", { name: "Next change" })
    );
    expect(screen.getByText("Change 2 of 2")).toBeInTheDocument();
    await openChoices("Currently published");

    await userEvent.click(
      screen.getByRole("option", { name: "Currently published" })
    );

    expect(
      await screen.findByText("3 of 4 fields changed")
    ).toBeInTheDocument();
    expect(changedCards()).toEqual([
      "Title, changed",
      "Body, changed",
      "Slug, changed",
    ]);
    expect(search().get("compare")).toBe("published");
    expect(search().get("version")).toBe("4");
    expect(picker()).toHaveTextContent("Currently published");
    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === "P" &&
          el.textContent === "Changes from Version 1 to Version 4."
      )
    ).toBeInTheDocument();

    // Previous and Next walk the new comparison's changes, from its first.
    expect(screen.getByText("Change 1 of 3")).toBeInTheDocument();
    await userEvent.click(
      within(comparisonBar()).getByRole("button", { name: "Next change" })
    );
    expect(screen.getByText("Change 2 of 3")).toBeInTheDocument();
  });

  it("reads a newer baseline from the version on screen forward", async () => {
    renderVersion();
    await screen.findByText("2 of 4 fields changed");
    await openChoices("Current draft");

    await userEvent.click(
      screen.getByRole("option", { name: "Current draft" })
    );

    expect(
      await screen.findByText("1 of 4 fields changed")
    ).toBeInTheDocument();
    // Oldest first, as the comparison page reads a change.
    expect(diffMock).toHaveBeenCalledWith(scope, 4, 6, { modifiedOnly: false });
    expect(changedCards()).toEqual(["Slug, changed"]);
    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === "P" &&
          el.textContent ===
            "Changes from Version 4 to Version 6. Read it as what happened since this version."
      )
    ).toBeInTheDocument();
  });

  it("compares with any other version chosen by number", async () => {
    renderVersion();
    await screen.findByText("2 of 4 fields changed");
    await openChoices();

    await userEvent.click(
      screen.getByRole("option", { name: /^Version 3 · / })
    );

    expect(
      await screen.findByText("1 of 4 fields changed")
    ).toBeInTheDocument();
    expect(search().get("compare")).toBe("3");
    expect(changedCards()).toEqual(["Body, changed"]);
  });

  it("says what it compared with when nothing changed", async () => {
    // The current draft holds exactly what version 4 does.
    PAIRS["4-6"] = comparison(4, 6, []);
    try {
      at("/admin/collections/posts/e1?history=1&version=4&compare=draft");
      renderVersion();

      expect(
        await screen.findByText("No changes from the current draft.")
      ).toBeInTheDocument();
      expect(screen.getByText("0 of 4 fields changed")).toBeInTheDocument();
    } finally {
      PAIRS["4-6"] = comparison(4, 6, ["slug"]);
    }
  });

  it("offers its language's versions when the version shown lies beyond the loaded history, and loads older ones on request", async () => {
    // A long history: the first page holds versions 9 to 6, version 4 (the
    // one on screen) is on the next.
    listMock.mockImplementation(
      (_scope: unknown, params: { cursor?: number } = {}) =>
        Promise.resolve(
          params.cursor === undefined
            ? { items: [9, 8, 7, 6].map(row), meta: { hasNext: true } }
            : { items: [4, 3, 2, 1].map(row), meta: { hasNext: false } }
        )
    );
    renderVersion();
    await screen.findByText("2 of 4 fields changed");
    await waitFor(() => expect(baselineMock).toHaveBeenCalledTimes(5));

    const first = await openChoices(/^Version 6 · /);
    expect(first.filter(c => c.startsWith("Version "))).toEqual([
      expect.stringMatching(/^Version 9 · /),
      expect.stringMatching(/^Version 8 · /),
      expect.stringMatching(/^Version 7 · /),
      expect.stringMatching(/^Version 6 · /),
    ]);

    await userEvent.click(
      screen.getByRole("option", { name: "Load older versions" })
    );
    // Loading keeps the choice the bar holds.
    expect(picker()).toHaveTextContent("The version before it (default)");
    await waitFor(() =>
      expect(listMock).toHaveBeenCalledWith(
        scope,
        expect.objectContaining({ cursor: 6 })
      )
    );

    const all = await openChoices(/^Version 3 · /);
    expect(all.filter(c => c.startsWith("Version "))).toEqual([
      expect.stringMatching(/^Version 9 · /),
      expect.stringMatching(/^Version 8 · /),
      expect.stringMatching(/^Version 7 · /),
      expect.stringMatching(/^Version 6 · /),
      expect.stringMatching(/^Version 3 · /),
      expect.stringMatching(/^Version 2 · /),
      expect.stringMatching(/^Version 1 · /),
    ]);
    expect(all).not.toContain("Load older versions");
  });

  it("opens the full comparison of the pair on screen, the chosen baseline's included", async () => {
    // Where the history steps aside, the bar carries its links; its own one
    // knows the version before.
    const historyLink = vi.fn();
    renderVersion({
      canRestore: false,
      request: () => {},
      returnToCurrent: () => {},
      backToHistory: () => {},
      compare: historyLink,
    });
    await screen.findByText("2 of 4 fields changed");
    const open = () =>
      within(comparisonBar()).getByRole("button", {
        name: "Open full comparison",
      });

    await userEvent.click(open());
    expect(historyLink).toHaveBeenCalledTimes(1);
    expect(navigateMock).not.toHaveBeenCalled();

    await openChoices("Currently published");
    await userEvent.click(
      screen.getByRole("option", { name: "Currently published" })
    );
    await screen.findByText("3 of 4 fields changed");
    await userEvent.click(open());
    expect(navigateMock).toHaveBeenLastCalledWith(
      versionsHref(scope, { from: 1, to: 4 }, null)
    );

    // A newer baseline: oldest first, as the bar reads it.
    await openChoices("Current draft");
    await userEvent.click(
      screen.getByRole("option", { name: "Current draft" })
    );
    await screen.findByText("1 of 4 fields changed");
    await userEvent.click(open());
    expect(navigateMock).toHaveBeenLastCalledWith(
      versionsHref(scope, { from: 4, to: 6 }, null)
    );
    expect(historyLink).toHaveBeenCalledTimes(1);
  });

  it("reads an address naming the version shown as the default, in the picker too", async () => {
    at("/admin/collections/posts/e1?history=1&version=4&compare=4");
    renderVersion();

    expect(
      await screen.findByText("2 of 4 fields changed")
    ).toBeInTheDocument();
    expect(picker()).toHaveTextContent("The version before it (default)");
  });

  it("keeps the baseline across a reload: the address names it", async () => {
    at("/admin/collections/posts/e1?history=1&version=4&compare=draft");
    renderVersion();

    expect(
      await screen.findByText("1 of 4 fields changed")
    ).toBeInTheDocument();
    expect(picker()).toHaveTextContent("Current draft");
  });

  it("says why, in the server's words, when a baseline a link names has nothing to compare with", async () => {
    serve({ published: 1 });
    at("/admin/collections/posts/e1?history=1&version=4&compare=draft");
    renderVersion();

    expect(
      await screen.findByText("There is nothing to compare this version with.")
    ).toBeInTheDocument();
    // Still named as itself, so the picker says what the bar compares with.
    expect(picker()).toHaveTextContent("Current draft");
    expect(screen.queryByText("What changed could not be read.")).toBeNull();
  });

  it("offers the same choices on a phone, in the bar above the version", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      value: 390,
      configurable: true,
    });
    window.dispatchEvent(new Event("resize"));
    try {
      renderVersion();
      await screen.findByText("2 of 4 fields changed");
      await waitFor(() => expect(baselineMock).toHaveBeenCalledTimes(5));

      expect(
        (await openChoices("The version you last looked at")).slice(0, 4)
      ).toEqual([
        "The version before it (default)",
        "Currently published",
        "Current draft",
        "The version you last looked at",
      ]);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        value: width,
        configurable: true,
      });
    }
  });
});

describe("the version you last looked at, across closing and reopening a version", () => {
  /**
   * A client that keeps an answer as the app's does, long after its reader
   * stops asking: what the suite's own client forgets at once.
   */
  const keepingClient = () =>
    new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });

  /** The editor's own host, as the Entry and Single editors hold it. */
  function EditorHost({ open }: { open: boolean }) {
    const host = useViewedVersion(fields, []);
    const { setViewing } = host.documentHistory;
    useEffect(() => setViewing(open ? viewing : null), [open, setViewing]);
    return (
      <DocumentHistoryContext.Provider value={host.documentHistory}>
        <ViewedVersionBody
          fields={fields}
          values={viewing.snapshot as Record<string, unknown>}
          actionsDisabled={false}
          {...(host.compared === null ? {} : { compared: host.compared })}
        >
          <input aria-label="Live field" />
        </ViewedVersionBody>
      </DocumentHistoryContext.Provider>
    );
  }

  /** The body alone, answering the comparison itself (the fallback). */
  function BodyAlone({ open }: { open: boolean }) {
    return (
      <DocumentHistoryContext.Provider
        value={{
          viewing: open ? viewing : null,
          setViewing: () => {},
          restore: null,
          setRestore: () => {},
        }}
      >
        <ViewedVersionBody
          fields={fields}
          values={viewing.snapshot as Record<string, unknown>}
          actionsDisabled={false}
        >
          <input aria-label="Live field" />
        </ViewedVersionBody>
      </DocumentHistoryContext.Provider>
    );
  }

  it.each([
    ["the editor's host", EditorHost],
    ["the body's own reading", BodyAlone],
  ])(
    "asks again when the version is opened again: %s",
    async (_path, Editor) => {
      at("/admin/collections/posts/e1?history=1&version=4&compare=last-viewed");
      const { rerender } = render(<Editor open />, {
        queryClient: keepingClient(),
      });
      // Version 3 was the one last looked at.
      expect(
        await screen.findByText("1 of 4 fields changed")
      ).toBeInTheDocument();

      // The version is closed, and meanwhile version 2 is marked seen.
      rerender(<Editor open={false} />);
      await waitFor(() =>
        expect(screen.queryByText("1 of 4 fields changed")).toBeNull()
      );
      serve({ ...BASELINES, "last-viewed": 2 });

      // Opened again: a new visit, compared with the version seen since.
      rerender(<Editor open />);
      expect(
        await screen.findByText("2 of 4 fields changed")
      ).toBeInTheDocument();
      expect(
        baselineMock.mock.calls.filter(([, name]) => name === "last-viewed")
      ).toHaveLength(2);
    }
  );
});

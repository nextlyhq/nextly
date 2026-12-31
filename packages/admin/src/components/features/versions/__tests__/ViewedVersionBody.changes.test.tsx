/**
 * A past version in the editor's own layout, each changed field marked.
 *
 * Driven through the body the editors mount, with the comparison read stubbed
 * at the API: the pairing (which version it is compared with), the marks, the
 * fold and the moves between changes are all observed as a reader meets them.
 */
import userEvent from "@testing-library/user-event";
import type { FieldConfig } from "nextly/config";
import { describe, expect, it, vi, beforeEach } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { FieldDiff, VersionDiff } from "@admin/services/versionApi";

import {
  DocumentHistoryContext,
  type ViewedVersion,
} from "../document-history-context";

const { diffMock, unchangedShown } = vi.hoisted(() => ({
  diffMock: vi.fn(),
  unchangedShown: { current: [] as string[][] },
}));

vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  // The "Compared with" choices read the history and ask about each baseline;
  // none has anything to compare with here, so only the version before it
  // is offered, as these tests compare.
  return {
    ...actual,
    versionApi: {
      ...actual.versionApi,
      diff: diffMock,
      list: () => Promise.resolve({ items: [], meta: { hasNext: false } }),
      diffFromBaseline: () =>
        Promise.reject(
          Object.assign(new Error("Validation failed."), {
            status: 400,
            data: {
              errors: [
                { path: "baseline", code: "NO_BASELINE", message: "None." },
              ],
            },
          })
        ),
    },
  };
});

// Stands in for the editor's read-only renderer, recording which fields it
// was handed: the unchanged ones, once the reader asks for them.
vi.mock(
  "@admin/components/features/entries/EntryForm/ReadOnlyDocumentForm",
  () => ({
    ReadOnlyDocumentForm: ({ fields }: { fields: FieldConfig[] }) => {
      unchangedShown.current.push(
        fields.map(field => ("name" in field ? String(field.name) : ""))
      );
      return <div data-testid="read-only-fields" />;
    },
  })
);

import { ViewedVersionBody } from "../viewed-version-host";

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };

const node = (name: string, status: FieldDiff["status"]): FieldDiff => ({
  kind: "text",
  name,
  label: name[0]!.toUpperCase() + name.slice(1),
  type: "text",
  status,
  segments:
    status === "unchanged"
      ? [{ op: 0, text: "same" }]
      : [
          { op: -1, text: "before" },
          { op: 1, text: "after" },
        ],
});

// The title changed but is drawn in the header, not the form; the form lays
// out excerpt, body and slug, in that order.
const diff: VersionDiff = {
  from: 2,
  to: 4,
  locale: null,
  hasChanges: true,
  fields: [
    node("title", "changed"),
    node("excerpt", "unchanged"),
    node("body", "changed"),
    node("slug", "unchanged"),
  ],
};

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
  // Version 3 was pruned: the version before it in its language is 2, which
  // arithmetic on the number would not find.
  comparedWith: { kind: "version", versionNo: 2 },
  about: null,
};

function renderVersion(
  override: {
    withheld?: readonly string[];
    fields?: FieldConfig[];
  } = {}
) {
  const shown = { ...viewing, withheld: override.withheld ?? viewing.withheld };
  return render(
    <DocumentHistoryContext.Provider
      value={{
        viewing: shown,
        setViewing: () => {},
        restore: null,
        setRestore: () => {},
      }}
    >
      <ViewedVersionBody
        fields={override.fields ?? fields}
        values={viewing.snapshot as Record<string, unknown>}
        actionsDisabled={false}
      >
        <input aria-label="Live field" />
      </ViewedVersionBody>
    </DocumentHistoryContext.Provider>
  );
}

const changedCards = () =>
  screen
    .getAllByRole("region")
    .map(region => region.getAttribute("aria-label"))
    .filter(label => label?.endsWith(", changed"));

beforeEach(() => {
  diffMock.mockReset();
  diffMock.mockResolvedValue(diff);
  unchangedShown.current = [];
});

describe("ViewedVersionBody — a past version with its changes marked", () => {
  it("compares the version with the one before it, and says how much changed", async () => {
    renderVersion();

    expect(
      await screen.findByText("2 of 4 fields changed")
    ).toBeInTheDocument();
    expect(diffMock).toHaveBeenCalledWith(scope, 2, 4, {
      modifiedOnly: false,
    });
  });

  it("marks each changed field, leading with the one the form does not lay out", async () => {
    renderVersion();

    await waitFor(() =>
      expect(changedCards()).toEqual(["Title, changed", "Body, changed"])
    );
    // Unchanged fields are folded, not drawn.
    expect(screen.queryByTestId("read-only-fields")).toBeNull();
  });

  it("shows the unchanged fields on request, through the editor's own renderer", async () => {
    renderVersion();

    await userEvent.click(
      await screen.findByRole("button", { name: "Show 2 unchanged fields" })
    );

    // Each run of unchanged fields between changes, in the form's order.
    expect(unchangedShown.current.at(-2)).toEqual(["excerpt"]);
    expect(unchangedShown.current.at(-1)).toEqual(["slug"]);
    expect(
      screen.getByRole("button", { name: "Hide 2 unchanged fields" })
    ).toHaveAttribute("aria-expanded", "true");
  });

  // A held-back field, in each shape a document can hold it, and where the
  // read names it. An unnamed group lays its fields out on the document
  // itself, so the read and the comparison name them without it; the group
  // is drawn whole, as the editor draws it, its heading and rules intact.
  const secret: FieldConfig = { name: "secret", type: "text" };
  const hiddenSecret: FieldDiff = {
    kind: "hidden",
    reason: "no-access",
    name: "secret",
    label: "Secret",
    type: "text",
    status: "unchanged",
  };
  const groupHolding = (name: string): FieldDiff =>
    ({
      kind: "group",
      name,
      label: name,
      type: "group",
      status: "unchanged",
      fields: [hiddenSecret],
    }) as FieldDiff;
  const unnamed = (...inner: FieldConfig[]): FieldConfig =>
    ({ type: "group", label: "Private", fields: inner }) as FieldConfig;
  const named = (name: string, ...inner: FieldConfig[]): FieldConfig =>
    ({ name, type: "group", fields: inner }) as FieldConfig;

  it.each([
    {
      shape: "a field of the document",
      withheld: ["secret"],
      laidOut: secret,
      drawn: ["secret"],
      held: hiddenSecret,
      readable: 2,
    },
    {
      shape: "a field inside a named group",
      withheld: ["meta.secret"],
      laidOut: named("meta", secret),
      drawn: ["meta"],
      held: groupHolding("meta"),
      readable: 3,
    },
    {
      shape: "a field inside an unnamed group",
      withheld: ["secret"],
      laidOut: unnamed(secret),
      drawn: [""],
      held: hiddenSecret,
      readable: 2,
    },
    {
      shape: "a field inside an unnamed group inside another",
      withheld: ["secret"],
      laidOut: unnamed(unnamed(secret)),
      drawn: [""],
      held: hiddenSecret,
      readable: 2,
    },
    {
      shape: "a field inside a named group inside an unnamed one",
      withheld: ["inner.secret"],
      laidOut: unnamed(named("inner", secret)),
      drawn: [""],
      held: groupHolding("inner"),
      readable: 3,
    },
  ])(
    "keeps $shape in view when held back, out of the fold and its count",
    async ({ withheld, laidOut, drawn, held, readable }) => {
      // The comparison names the held-back field hidden, neither changed nor
      // unchanged; folded with the unchanged fields it would read as one.
      diffMock.mockResolvedValue({
        ...diff,
        incomplete: true,
        fields: [node("excerpt", "unchanged"), node("body", "changed"), held],
      } satisfies VersionDiff);
      renderVersion({
        withheld,
        fields: [
          { name: "excerpt", type: "text" },
          { name: "body", type: "text" },
          laidOut,
        ],
      });

      // Counted out of the fold: only the excerpt is unchanged.
      expect(
        await screen.findByRole("button", { name: "Show 1 unchanged field" })
      ).toBeInTheDocument();
      // Drawn without asking, through the editor's own renderer, which says
      // in its place that it is hidden (an unnamed group, nameless, whole);
      // the unchanged excerpt stays folded.
      // (The whole form is drawn once while the comparison loads.)
      expect(unchangedShown.current.at(-1)).toEqual(drawn);
      expect(unchangedShown.current).not.toContainEqual(["excerpt"]);
      // And the count says what the reader can read, nothing more.
      expect(
        screen.getByText(
          `1 of the ${String(readable)} fields you can read changed`
        )
      ).toBeInTheDocument();
    }
  );

  it("folds and counts an unnamed group like any other field when nothing in it is held back", async () => {
    // The plausible break: treating every unnamed group as held back. Nothing
    // is withheld here, so the group folds with the excerpt and is counted.
    diffMock.mockResolvedValue({
      ...diff,
      fields: [
        node("excerpt", "unchanged"),
        node("body", "changed"),
        node("note", "unchanged"),
        node("extra", "unchanged"),
      ],
    } satisfies VersionDiff);
    renderVersion({
      fields: [
        { name: "excerpt", type: "text" },
        { name: "body", type: "text" },
        unnamed(
          { name: "note", type: "text" },
          { name: "extra", type: "text" }
        ),
      ],
    });

    expect(
      await screen.findByRole("button", { name: "Show 2 unchanged fields" })
    ).toBeInTheDocument();
    // Not drawn on its own: only the whole form, while the comparison loads.
    expect(unchangedShown.current).not.toContainEqual([""]);
  });

  it("moves to the next change in reading order, and puts focus there", async () => {
    renderVersion();
    await screen.findByText("2 of 4 fields changed");

    // The phone's bar and the comparison bar both offer the move; either
    // moves the one position.
    await userEvent.click(
      screen.getAllByRole("button", { name: "Next change" })[0]!
    );

    expect(document.activeElement).toHaveAttribute(
      "aria-label",
      "Body, changed"
    );
    expect(screen.getByText("Change 2 of 2")).toBeInTheDocument();
  });

  it("says only system fields changed, never no changes, when that is all the server found", async () => {
    diffMock.mockResolvedValue({
      ...diff,
      fields: [
        node("excerpt", "unchanged"),
        {
          kind: "unknown",
          name: "firstPublishedAt",
          status: "changed",
          reason: "system",
        },
      ],
    });
    renderVersion();

    expect(
      await screen.findByText("Only system fields changed.")
    ).toBeInTheDocument();
    const bar = screen.getByRole("toolbar", { name: "Version actions" });
    expect(bar).toHaveTextContent("System fields only");
    expect(screen.queryByText(/No changes/)).toBeNull();
  });

  it("says it is still reading, never that nothing changed, until the comparison answers", async () => {
    // A comparison that has not answered yet.
    diffMock.mockReturnValue(new Promise(() => {}));
    renderVersion();

    const bar = screen.getByRole("toolbar", { name: "Version actions" });
    expect(bar).toHaveTextContent("Reading…");
    expect(bar).not.toHaveTextContent("No changes");
  });

  it("names the language a version of a localized document reads in", () => {
    render(
      <DocumentHistoryContext.Provider
        value={{
          viewing: {
            ...viewing,
            comparedWith: { kind: "first" },
            about: {
              id: "v4",
              versionNo: 4,
              status: "draft",
              isAutosave: false,
              label: null,
              locale: "es",
              sourceVersionNo: null,
              createdBy: "u1",
              author: { id: "u1", name: "Ana" },
              createdAt: "2026-10-14T16:40:00.000Z",
              updatedAt: "2026-10-14T16:40:00.000Z",
            },
          },
          setViewing: () => {},
          restore: null,
          setRestore: () => {},
        }}
      >
        <ViewedVersionBody
          fields={fields}
          values={viewing.snapshot as Record<string, unknown>}
          actionsDisabled={false}
        />
      </DocumentHistoryContext.Provider>
    );

    expect(
      screen.getByRole("region", { name: "Comparison" })
    ).toHaveTextContent(/ES · .*Ana/);
  });

  it("reads the first version whole, with nothing to mark", () => {
    render(
      <DocumentHistoryContext.Provider
        value={{
          viewing: { ...viewing, comparedWith: { kind: "first" } },
          setViewing: () => {},
          restore: null,
          setRestore: () => {},
        }}
      >
        <ViewedVersionBody
          fields={fields}
          values={viewing.snapshot as Record<string, unknown>}
          actionsDisabled={false}
        />
      </DocumentHistoryContext.Provider>
    );

    expect(
      screen.getByText("The first version, shown on its own.")
    ).toBeInTheDocument();
    expect(unchangedShown.current.at(-1)).toEqual(["excerpt", "body", "slug"]);
    expect(diffMock).not.toHaveBeenCalled();
  });
});

describe("ViewedVersionBody — the phone's bar of version actions", () => {
  function renderWithRestore(comparedWith: ViewedVersion["comparedWith"]) {
    return render(
      <DocumentHistoryContext.Provider
        value={{
          viewing: { ...viewing, comparedWith },
          setViewing: () => {},
          restore: {
            canRestore: true,
            request: vi.fn(),
            returnToCurrent: vi.fn(),
          },
          setRestore: () => {},
        }}
      >
        <ViewedVersionBody
          fields={fields}
          values={viewing.snapshot as Record<string, unknown>}
          actionsDisabled={false}
        />
      </DocumentHistoryContext.Provider>
    );
  }

  it("draws no moves through the changes where there are none to move between", () => {
    // The first version has nothing to compare with, so there is no change to
    // move to; dead arrows would only take the width the actions need.
    renderWithRestore({ kind: "first" });
    const bar = screen.getByRole("toolbar", { name: "Version actions" });
    expect(bar).toHaveTextContent("First version");
    expect(
      within(bar).queryByRole("button", { name: "Previous change" })
    ).not.toBeInTheDocument();
    expect(
      within(bar).queryByRole("button", { name: "Next change" })
    ).not.toBeInTheDocument();
  });

  it("offers the moves once there are changes to move between", async () => {
    renderWithRestore({ kind: "version", versionNo: 2 });
    const bar = screen.getByRole("toolbar", { name: "Version actions" });
    await waitFor(() => expect(bar).toHaveTextContent("1 of 2"));
    expect(
      within(bar).getByRole("button", { name: "Previous change" })
    ).toBeEnabled();
    expect(
      within(bar).getByRole("button", { name: "Next change" })
    ).toBeEnabled();
  });

  it("names Restore this version in full while showing the short word", () => {
    // The visible word is short so the bar fits a phone's width; the name a
    // screen reader speaks is the one the document bar uses.
    renderWithRestore({ kind: "first" });
    const bar = screen.getByRole("toolbar", { name: "Version actions" });
    const restore = within(bar).getByRole("button", {
      name: "Restore this version",
    });
    const shown = [...restore.querySelectorAll("*")]
      .filter(element => element.classList.contains("sr-only"))
      .map(element => element.textContent);
    expect(shown).toEqual(["this version"]);
    expect(restore.textContent).toBe("Restore this version");
  });
});

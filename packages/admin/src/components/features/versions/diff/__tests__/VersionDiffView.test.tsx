/**
 * The compare panel. Each state must read true: a real diff shows its fields,
 * an identical pair says so rather than looking empty, and a failed comparison
 * (a locale mismatch, say) offers a way to retry.
 */
import { describe, it, expect, vi } from "vitest";

import userEvent from "@testing-library/user-event";

import { render, screen, within } from "@admin/__tests__/utils";
import type { VersionScope } from "@admin/services/versionApi";

const { useVersionDiffMock } = vi.hoisted(() => ({
  useVersionDiffMock: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useVersionDiff: (...a: unknown[]) => useVersionDiffMock(...a),
}));

import { VersionDiffView } from "../VersionDiffView";

const scope: VersionScope = {
  kind: "collection",
  slug: "posts",
  entryId: "e1",
};

describe("VersionDiffView", () => {
  it("renders the diff nodes and names the pair", () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "value",
            name: "views",
            label: "Views",
            type: "number",
            status: "changed",
            before: 1,
            after: 2,
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText("Views")).toBeInTheDocument();
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" &&
          (element.textContent ?? "").startsWith(
            "Changes from Version 1 to Version 2."
          )
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/1 of 1 fields changed/)).toBeInTheDocument();
    // Every field is read, so the count and the fold cover the whole document.
    expect(useVersionDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({ modifiedOnly: false })
    );
  });

  it("says the versions are identical when nothing changed", () => {
    useVersionDiffMock.mockReturnValue({
      data: { from: 1, to: 2, locale: null, hasChanges: false, fields: [] },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText(/identical/)).toBeInTheDocument();
  });

  it("never calls versions identical when fields were withheld from the reader", () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: false,
        incomplete: true,
        fields: [],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(
      screen.getByText("No changes in the fields you can read.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/identical/)).not.toBeInTheDocument();
  });

  it("names a hidden field and says why, without claiming no change overall", () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: false,
        incomplete: true,
        fields: [
          {
            kind: "hidden",
            reason: "no-access",
            name: "notes",
            label: "Internal notes",
            declaredLabel: "Internal notes",
            type: "textarea",
            status: "unchanged",
            path: [],
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText("Internal notes")).toBeInTheDocument();
    expect(
      screen.getByText("Hidden: you can't see this field in this version.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("No changes in the fields you can read.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No changes between these versions.")
    ).not.toBeInTheDocument();
  });

  it("says how many fields changed, and folds the unchanged ones until asked", async () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "value",
            name: "views",
            label: "Views",
            type: "number",
            status: "changed",
            before: 1,
            after: 2,
          },
          {
            kind: "value",
            name: "title",
            label: "Title",
            type: "text",
            status: "unchanged",
            before: "same",
            after: "same",
          },
          {
            kind: "value",
            name: "slug",
            label: "Slug",
            type: "text",
            status: "unchanged",
            before: "s",
            after: "s",
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText(/1 of 3 fields changed/)).toBeInTheDocument();
    expect(screen.queryByText("Title")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Show 2 unchanged fields" })
    );
    expect(screen.getByText("Title")).toBeInTheDocument();
    expect(screen.getByText("Slug")).toBeInTheDocument();
    // Each unfolded field shows its value, read-only, as a changed one does.
    expect(screen.getByText("same")).toBeInTheDocument();
    expect(screen.getByText("s")).toBeInTheDocument();
  });

  it("says two versions are identical, with their fields folded", async () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: false,
        fields: [
          {
            kind: "value",
            name: "title",
            label: "Title",
            type: "text",
            status: "unchanged",
            before: "same",
            after: "same",
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText(/identical/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 1 fields changed/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Show 1 unchanged field" })
    ).toBeInTheDocument();
  });

  it("keeps system fields out of the count and behind Show system fields", async () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "value",
            name: "views",
            label: "Views",
            type: "number",
            status: "changed",
            before: 1,
            after: 2,
          },
          {
            kind: "unknown",
            name: "firstPublishedAt",
            status: "changed",
            reason: "system",
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText(/1 of 1 fields changed/)).toBeInTheDocument();
    expect(screen.queryByText("First Published At")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Show system fields" })
    );
    expect(screen.getByText("First Published At")).toBeInTheDocument();
  });

  it("offers Previous and Next change once there is more than one", () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: ["a", "b"].map(name => ({
          kind: "value",
          name,
          label: name,
          type: "text",
          status: "changed",
          before: "x",
          after: "y",
        })),
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(
      screen.getByRole("button", { name: "Previous change" })
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next change" })).toBeEnabled();
  });

  it("offers a retry when the comparison fails", () => {
    useVersionDiffMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("boom"),
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(
      screen.getByRole("button", { name: /Try again/ })
    ).toBeInTheDocument();
  });

  it("renders a relationship by its resolved label, not its id", () => {
    // The server resolves the id to the value kit's { id, label } shape, so the
    // one kit shows the title rather than the bare id it used to leak.
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "value",
            name: "author",
            label: "Author",
            type: "relationship",
            status: "changed",
            before: { id: "a1", label: "Ada" },
            after: { id: "a2", label: "Grace" },
            display: { relationTo: "authors" },
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("Grace")).toBeInTheDocument();
    expect(screen.queryByText("a1")).not.toBeInTheDocument();
  });

  it("renders many-relationship targets by their resolved labels", () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "set",
            name: "tags",
            label: "Tags",
            type: "relationship",
            status: "changed",
            added: [{ id: "t2", label: "Engineering" }],
            removed: [{ id: "t1", label: "Design" }],
            display: { relationTo: "tags", hasMany: true },
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText("Engineering")).toBeInTheDocument();
    expect(screen.getByText("Design")).toBeInTheDocument();
  });

  it("renders an upload by its filename", () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "value",
            name: "cover",
            label: "Cover",
            type: "upload",
            status: "added",
            before: null,
            after: {
              id: "m1",
              originalFilename: "hero.png",
              filename: "abc.png",
              url: "/u",
              thumbnailUrl: "/t",
              mimeType: "image/png",
            },
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByText("hero.png")).toBeInTheDocument();
  });

  it("offers no side-by-side view of a comparison that has none", () => {
    // A relationship's change is its added and removed targets, drawn one way
    // only: a toggle here would change nothing on screen.
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "set",
            name: "tags",
            label: "Tags",
            type: "relationship",
            status: "changed",
            added: [{ id: "c", label: "C" }],
            removed: [{ id: "a", label: "A" }],
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.getByRole("radio", { name: "Side by side" })).toBeDisabled();
  });

  it("says only system fields changed, never identical, with the control to show them", async () => {
    useVersionDiffMock.mockReturnValue({
      data: {
        from: 1,
        to: 2,
        locale: null,
        hasChanges: true,
        fields: [
          {
            kind: "value",
            name: "views",
            label: "Views",
            type: "number",
            status: "unchanged",
            before: 1,
            after: 1,
          },
          {
            kind: "unknown",
            name: "firstPublishedAt",
            status: "changed",
            reason: "system",
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.queryByText(/identical/)).toBeNull();
    const note = screen.getByText("Only system fields changed.");
    await userEvent.click(
      within(note.parentElement!).getByRole("button", {
        name: "Show system fields",
      })
    );
    expect(screen.getByText("First Published At")).toBeInTheDocument();
  });

  it("never calls versions identical when the server reports a difference", () => {
    // A difference the reader is not shown, such as a removed column the
    // server compared, is still a difference.
    useVersionDiffMock.mockReturnValue({
      data: { from: 1, to: 2, locale: null, hasChanges: true, fields: [] },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<VersionDiffView scope={scope} from={1} to={2} />);

    expect(screen.queryByText(/identical/)).toBeNull();
    expect(
      screen.getByText("No changes in the fields you can read.")
    ).toBeInTheDocument();
  });
});

describe("VersionDiffView, drawn as the comparison page draws it", () => {
  const text = (
    name: string,
    label: string,
    status: "changed" | "unchanged"
  ) => ({
    kind: "text" as const,
    name,
    label,
    type: "text",
    status,
    segments:
      status === "changed"
        ? [
            { op: -1 as const, text: "then" },
            { op: 1 as const, text: "now" },
          ]
        : [{ op: 0 as const, text: "same" }],
  });
  const answer = (fields: ReturnType<typeof text>[]) => ({
    data: { from: 4, to: 7, locale: null, hasChanges: true, fields },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });

  it("says which two versions it compares, by the names the host gives them", () => {
    useVersionDiffMock.mockReturnValue(
      answer([text("title", "Title", "changed")])
    );

    render(
      <VersionDiffView
        scope={scope}
        from={4}
        to={7}
        fromLabel="24 Nov, 11:22"
        toLabel="Current draft"
      />
    );

    expect(
      screen.getByText((_, element) =>
        element?.tagName === "P"
          ? element.textContent?.startsWith(
              "Changes from 24 Nov, 11:22 to Current draft."
            ) === true
          : false
      )
    ).toBeInTheDocument();
  });

  it("shows unchanged fields among the changed ones, in the form's order", async () => {
    useVersionDiffMock.mockReturnValue(
      answer([
        text("title", "Title", "changed"),
        text("excerpt", "Excerpt", "unchanged"),
        text("body", "Body", "changed"),
      ])
    );

    render(<VersionDiffView scope={scope} from={4} to={7} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Show 1 unchanged field" })
    );

    expect(
      screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent)
    ).toEqual(["Title", "Excerpt", "Body"]);
  });

  it("splits each changed field in place, naming each side over it", () => {
    useVersionDiffMock.mockReturnValue(
      answer([
        text("title", "Title", "changed"),
        text("body", "Body", "changed"),
      ])
    );

    render(
      <VersionDiffView
        scope={scope}
        from={4}
        to={7}
        view="side"
        fromLabel="24 Nov, 11:22"
        toLabel="Current draft"
      />
    );

    // Over each field's own two columns, not once over the page: a field far
    // down a long document still says which side is which.
    for (const name of ["Title", "Body"]) {
      const field = screen
        .getByRole("heading", { name })
        .closest("[data-field-change]") as HTMLElement;
      expect(within(field).getByText("24 Nov, 11:22")).toBeVisible();
      expect(within(field).getByText("Current draft")).toBeVisible();
    }
  });

  it("offers the host's action in each field's heading row", () => {
    useVersionDiffMock.mockReturnValue(
      answer([
        text("title", "Title", "changed"),
        text("excerpt", "Excerpt", "unchanged"),
      ])
    );

    render(
      <VersionDiffView
        scope={scope}
        from={4}
        to={7}
        fieldAction={node =>
          node.status === "unchanged" ? null : (
            <button type="button">{`Restore this field: ${node.name}`}</button>
          )
        }
      />
    );

    const heading = screen.getByRole("heading", { name: "Title" });
    expect(heading.parentElement).toContainElement(
      screen.getByRole("button", { name: "Restore this field: title" })
    );
    expect(
      screen.queryByRole("button", { name: /Restore this field: excerpt/ })
    ).toBeNull();
  });
});

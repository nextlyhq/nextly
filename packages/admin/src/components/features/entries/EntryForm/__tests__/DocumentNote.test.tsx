/**
 * A note above the editor's form: a region named by its own heading, so it is
 * listed and reached as a landmark; its mark and heading say what it is, so
 * its tone never rests on the edge's colour; and its actions sit under its
 * words. One drawing for every note of the kind.
 *
 * @module components/features/entries/EntryForm/__tests__/DocumentNote.test
 */
import { describe, expect, it } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import { DocumentNote } from "../DocumentNote";

describe("DocumentNote", () => {
  it("is a region named by its heading, with its words and actions inside", () => {
    render(
      <DocumentNote
        tone="danger"
        mark={<svg data-testid="mark" aria-hidden="true" />}
        heading="Stage “Fact check” no longer exists"
        actions={<button type="button">Submit for review</button>}
      >
        <p>This post is treated as Drafting.</p>
      </DocumentNote>
    );

    const note = screen.getByRole("region", {
      name: "Stage “Fact check” no longer exists",
    });
    expect(
      within(note).getByRole("heading", {
        level: 2,
        name: "Stage “Fact check” no longer exists",
      })
    ).toBeInTheDocument();
    expect(note).toHaveTextContent("This post is treated as Drafting.");
    expect(
      within(note).getByRole("button", { name: "Submit for review" })
    ).toBeInTheDocument();
    // Not a live region: it says how the document stands, not an event.
    expect(note).not.toHaveAttribute("role", "status");
    expect(note).not.toHaveAttribute("aria-live");
  });

  it.each([
    ["danger", "border-l-danger-solid", "text-danger-text"],
    ["warning", "border-l-warning-solid", "text-warning-text"],
  ] as const)(
    "draws the %s tone from tokens, its mark beside the words",
    (tone, edge, mark) => {
      render(
        <DocumentNote
          tone={tone}
          mark={<svg data-testid="mark" aria-hidden="true" />}
          heading="A note"
        />
      );
      const note = screen.getByRole("region", { name: "A note" });
      expect(note).toHaveAttribute("data-document-note", tone);
      expect(note).toHaveClass(edge);
      expect(screen.getByTestId("mark").parentElement).toHaveClass(mark);
    }
  );

  it("draws no empty rows where it has no words or actions", () => {
    render(<DocumentNote tone="warning" mark={null} heading="Heading only" />);
    const note = screen.getByRole("region", { name: "Heading only" });
    expect(note).toHaveTextContent(/^Heading only$/);
    expect(within(note).queryByRole("button")).toBeNull();
  });
});

/**
 * Where focus goes after a restore made beside the document: to the first
 * restored field's control the person can edit. A copy of that field in a
 * read-only pane, drawn earlier on the page (translation mode's source), is
 * passed over; with no editable copy, focus goes to the notice's Undo.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type JSX } from "react";
import { describe, expect, it } from "vitest";

import { RestoreNoticeFoot, useRestoreNotice } from "../panel-restore";
import type { RestoreNotice } from "../restore-into-editor";

const notice: RestoreNotice = {
  names: ["excerpt"],
  message: "1 field restored from “Launch copy”. Not saved yet.",
  lead: "1 field restored",
  rest: " from “Launch copy”. Not saved yet.",
  undo: () => undefined,
};

// The restore names the title first, as the restore list counts it; the
// document never marks the title, wherever it draws it.
const titleFirst: RestoreNotice = {
  names: ["title", "excerpt"],
  message: "2 fields restored from “Launch copy”. Not saved yet.",
  lead: "2 fields restored",
  rest: " from “Launch copy”. Not saved yet.",
  undo: () => undefined,
};

/** The page: a read-only copy of the field first, then the editor's own. */
function Page({
  editable,
  shown = notice,
}: {
  editable: boolean;
  shown?: RestoreNotice;
}): JSX.Element {
  const { show, foot } = useRestoreNotice(undefined);
  useEffect(() => show(shown), [show, shown]);
  return (
    <>
      {/* The document's title, drawn unmarked, as the editors draw it. */}
      {shown.names[0] === "title" ? <input aria-label="Title" /> : null}
      <div data-restored-field="excerpt">
        <input aria-label="Source excerpt" disabled readOnly />
      </div>
      {editable ? (
        <div data-restored-field="excerpt">
          <input aria-label="Excerpt" />
        </div>
      ) : null}
      <RestoreNoticeFoot {...foot} />
    </>
  );
}

describe("focus after a restore beside the document", () => {
  it("moves to the marked field restored after the title", async () => {
    act(() => {
      render(<Page editable shown={titleFirst} />);
    });

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Excerpt" })).toHaveFocus()
    );
  });

  it("passes over a read-only copy of the field to the editor's own", async () => {
    act(() => {
      render(<Page editable />);
    });

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Excerpt" })).toHaveFocus()
    );
  });

  it("goes to the notice's Undo when no copy of the field can be edited", async () => {
    act(() => {
      render(<Page editable={false} />);
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Undo" })).toHaveFocus()
    );
  });
});

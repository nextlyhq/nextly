/**
 * "Restore…": the fields a version would put back into the editor. Every
 * changed field is listed and chosen, and the person may unchoose any. A field
 * they may not read or change, or one no longer in the content type, is shown
 * unchosen and disabled with its reason. A field with an unsaved edit says the
 * restore replaces it. On a translated document the dialog names the language
 * it changes and each shared field that changes every language. Nothing is
 * stored: confirming hands the chosen fields to the editor.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";

import { versionTime } from "../history-story-text";
import {
  RestoreFieldsDialog,
  RestoreInDocumentContext,
} from "../RestoreFieldsDialog";
import type { RestoreRow } from "../restore-plan";

const rows: RestoreRow[] = [
  {
    name: "title",
    label: "Title",
    chosen: true,
    replacesUnsaved: false,
    shared: false,
    value: "Old",
  },
  {
    name: "views",
    label: "Views",
    chosen: true,
    replacesUnsaved: true,
    shared: false,
    value: 1,
  },
  {
    name: "secret",
    label: "Secret",
    chosen: false,
    disabled: "hidden",
    reason: "Hidden: you can't see this field in this version",
    replacesUnsaved: false,
    shared: false,
  },
  {
    name: "subtitle",
    label: "subtitle",
    chosen: false,
    disabled: "removed",
    reason: "No longer in this content type",
    replacesUnsaved: false,
    shared: false,
  },
];

function renderDialog(
  props: Partial<Parameters<typeof RestoreFieldsDialog>[0]> = {}
) {
  const onConfirm = vi.fn();
  render(
    <RestoreFieldsDialog
      open
      onOpenChange={vi.fn()}
      versionNo={3}
      rows={rows}
      onConfirm={onConfirm}
      {...props}
    />
  );
  return { onConfirm };
}

describe("RestoreFieldsDialog", () => {
  it("lists every changed field, chosen", () => {
    renderDialog();

    expect(screen.getByRole("checkbox", { name: /Title/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Views/ })).toBeChecked();
  });

  it("shows a field that cannot be restored unchosen and disabled, with its reason", () => {
    renderDialog();

    const secret = screen.getByRole("checkbox", { name: /Secret/ });
    expect(secret).not.toBeChecked();
    expect(secret).toBeDisabled();
    expect(
      screen.getByText("Hidden: you can't see this field in this version")
    ).toBeInTheDocument();
    const removed = screen.getByRole("checkbox", { name: /subtitle/ });
    expect(removed).toBeDisabled();
    expect(
      screen.getByText("No longer in this content type")
    ).toBeInTheDocument();
  });

  it("marks a field whose unsaved edit the restore replaces", () => {
    renderDialog();

    const views = screen.getByRole("checkbox", { name: /Views/ });
    const row = views.closest("li");
    expect(row).not.toBeNull();
    expect(
      within(row as HTMLElement).getByText("Replaces your unsaved edit")
    ).toBeInTheDocument();
    const title = screen.getByRole("checkbox", { name: /Title/ }).closest("li");
    expect(
      within(title as HTMLElement).queryByText("Replaces your unsaved edit")
    ).toBeNull();
  });

  it("hands the editor only the fields still chosen", async () => {
    const { onConfirm } = renderDialog();

    await userEvent.click(screen.getByRole("checkbox", { name: /Views/ }));
    await userEvent.click(
      screen.getByRole("button", { name: /Restore 1 field/ })
    );

    expect(onConfirm).toHaveBeenCalledWith(["title"]);
  });

  it("keeps the person's choices when the list refreshes while it is open", async () => {
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      versionNo: 3,
      onConfirm: vi.fn(),
    };
    const { rerender } = render(<RestoreFieldsDialog {...props} rows={rows} />);
    await userEvent.click(screen.getByRole("checkbox", { name: /Views/ }));

    // The same list read again, with a field it did not list before.
    rerender(
      <RestoreFieldsDialog
        {...props}
        rows={[
          ...rows.map(row => ({ ...row })),
          {
            name: "body",
            label: "Body",
            chosen: true,
            replacesUnsaved: false,
            shared: false,
            value: "Then",
          },
        ]}
      />
    );

    expect(screen.getByRole("checkbox", { name: /Views/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Title/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Body/ })).toBeChecked();
  });

  it("offers no restore once every field is unchosen", async () => {
    renderDialog();

    await userEvent.click(screen.getByRole("checkbox", { name: /Title/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Views/ }));

    expect(screen.getByRole("button", { name: /Restore/ })).toBeDisabled();
  });

  it("names the language it changes, and each shared field as changing every language", () => {
    renderDialog({
      language: "Spanish",
      rows: [
        { ...rows[0]!, shared: false },
        { ...rows[1]!, shared: true },
      ],
    });

    const views = screen.getByRole("checkbox", { name: /Views/ }).closest("li");
    expect(
      within(views as HTMLElement).getByText("Shared · every language")
    ).toBeInTheDocument();
    const title = screen.getByRole("checkbox", { name: /Title/ }).closest("li");
    expect(
      within(title as HTMLElement).queryByText("Shared · every language")
    ).toBeNull();
    // Under the list, what the restore changes, counted from what is chosen.
    expect(
      screen.getByText(
        "Changes Spanish and 1 shared field, which changes every language."
      )
    ).toBeInTheDocument();
  });

  it("says a restore of translated fields alone leaves the other languages as they are", async () => {
    renderDialog({
      language: "Spanish",
      rows: [
        { ...rows[0]!, shared: false },
        { ...rows[1]!, shared: true },
      ],
    });
    // Unchoosing the shared field changes what the restore reaches.
    await userEvent.click(screen.getByRole("checkbox", { name: /Views/ }));

    expect(
      screen.getByText(
        "Changes Spanish only. Other languages and shared fields stay as they are."
      )
    ).toBeInTheDocument();
  });

  it("says a restore of shared fields alone changes no language's own fields", () => {
    renderDialog({
      language: "Spanish",
      rows: [{ ...rows[1]!, shared: true }],
    });

    expect(
      screen.getByText(
        "Changes 1 shared field, which changes every language. Spanish's own fields stay as they are."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Changes Spanish/)).toBeNull();
  });

  it("says what a restore does and does not do, under the list", () => {
    renderDialog();

    expect(
      screen.getByText("Readers see nothing change until you publish.")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your other unsaved edits stay, and every version stays in History."
      )
    ).toBeInTheDocument();
    // An untranslated document has no language to name.
    expect(screen.queryByText(/^Changes /)).toBeNull();
  });

  it("names each field as the editor lays it out, and the value it puts back", () => {
    renderDialog({
      rows: [{ ...rows[0]!, place: ["Content"] }, rows[1]!, rows[2]!],
    });

    const title = screen.getByRole("checkbox", { name: /Title/ }).closest("li");
    expect(
      within(title as HTMLElement).getByText("Content › Title")
    ).toBeInTheDocument();
    expect(
      within(title as HTMLElement).getByText("Puts back “Old”")
    ).toBeInTheDocument();
    const views = screen.getByRole("checkbox", { name: /Views/ }).closest("li");
    expect(
      within(views as HTMLElement).getByText("Puts back “1”")
    ).toBeInTheDocument();
    // A hidden field's value never reaches the dialog, so nothing is quoted.
    const secret = screen
      .getByRole("checkbox", { name: /Secret/ })
      .closest("li");
    expect(within(secret as HTMLElement).queryByText(/Puts back/)).toBeNull();
  });

  it("shortens a long value to one line's worth", () => {
    renderDialog({
      rows: [{ ...rows[0]!, value: "word ".repeat(60).trim() }],
    });

    const line = screen.getByText(/^Puts back “/);
    expect(line.textContent).toMatch(/…”$/);
    expect(line.textContent!.length).toBeLessThan(110);
  });

  it("chooses one field alone when it was asked for by name", () => {
    renderDialog({ only: "views" });

    expect(screen.getByRole("checkbox", { name: /Views/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Title/ })).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Restore 1 field" })
    ).toBeEnabled();
  });

  it("tells a screen reader that the one field asked for is chosen alone", async () => {
    renderDialog({ only: "views" });

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    // Said into the region after it is there, so it is read.
    await waitFor(() =>
      expect(status).toHaveTextContent("Views. Only this field is chosen.")
    );
  });

  it("says nothing of one field where none, or one that can't be chosen, was asked for", async () => {
    renderDialog({ only: "secret" });
    // Longer than the message waits, so a late one would have arrived.
    await new Promise(resolve => setTimeout(resolve, 300));

    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("never calls putting back a structure it cannot quote a clearing", () => {
    renderDialog({
      rows: [
        { ...rows[0]!, value: { foo: "bar" } },
        { ...rows[1]!, value: null },
      ],
    });

    const title = screen.getByRole("checkbox", { name: /Title/ }).closest("li");
    expect(
      within(title as HTMLElement).getByText("Puts back the version's value")
    ).toBeInTheDocument();
    const views = screen.getByRole("checkbox", { name: /Views/ }).closest("li");
    expect(
      within(views as HTMLElement).getByText("Clears the field")
    ).toBeInTheDocument();
  });

  it("chooses nothing when the one field asked for cannot be restored", () => {
    // Asked for the hidden field: choosing every other field instead would
    // restore what the person did not ask for.
    renderDialog({ only: "secret" });

    for (const box of screen.getAllByRole("checkbox")) {
      expect(box).not.toBeChecked();
    }
    expect(
      screen.getByRole("button", { name: "Restore 0 fields" })
    ).toBeDisabled();
  });

  it("says a save is what readers see, where there is no publish step", () => {
    renderDialog({ lifecycle: false });

    expect(
      screen.getByText("Readers see nothing change until you save.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/until you publish/)).toBeNull();
  });

  it("says the editor already holds the version when there is nothing to put back", () => {
    renderDialog({ rows: [] });

    expect(
      screen.getByText(
        "The editor already holds every value this version would put back."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Changed fields" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Restore 0 fields" })
    ).toBeDisabled();
  });

  it("says nothing changes while no field is chosen", async () => {
    renderDialog({
      language: "Spanish",
      rows: [{ ...rows[0]!, shared: false }],
    });
    await userEvent.click(screen.getByRole("checkbox", { name: /Title/ }));

    expect(
      screen.getByText("No field is chosen, so nothing changes.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Changes Spanish/)).toBeNull();
  });

  it("names a version whose record has not arrived by its number", () => {
    renderDialog();

    expect(
      screen.getByRole("alertdialog", { name: "Restore from version 3?" })
    ).toBeInTheDocument();
  });

  it("names a named version by its name, its number secondary", () => {
    renderDialog({
      version: { label: "Launch copy", createdAt: "2026-10-02T14:02:00" },
    });

    const dialog = screen.getByRole("alertdialog", {
      name: "Restore from “Launch copy”?",
    });
    // The number is said after the name, never in its place.
    expect(within(dialog).getByText("Version 3")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Restore 2 fields" })
    ).toHaveAccessibleDescription("From “Launch copy”, version 3");
  });

  it("names an unnamed version by its day and time, its number secondary", () => {
    const at = "2026-10-02T14:02:00";
    renderDialog({ version: { label: null, createdAt: at } });

    const dialog = screen.getByRole("alertdialog", {
      name: `Restore from ${versionTime(at)}?`,
    });
    expect(screen.queryByText(/Restore from version/)).toBeNull();
    expect(within(dialog).getByText("Version 3")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Restore 2 fields" })
    ).toHaveAccessibleDescription(`From ${versionTime(at)}, version 3`);
  });
});

describe("RestoreFieldsDialog, a shared field restored in the document", () => {
  /** A shared field the page can't restore, as the translation page lists it. */
  const price: RestoreRow = {
    name: "price",
    label: "Price",
    chosen: false,
    disabled: "read-only",
    reason: "You can't edit this field",
    replacesUnsaved: false,
    shared: true,
    value: 5,
  };
  const sharedHidden: RestoreRow = {
    ...rows[2]!,
    name: "cost",
    label: "Cost",
    shared: true,
  };

  function renderInPage(
    inDocument: (field: string, versionNo: number) => string | undefined
  ) {
    render(
      <RestoreInDocumentContext.Provider value={inDocument}>
        <RestoreFieldsDialog
          open
          onOpenChange={vi.fn()}
          versionNo={3}
          rows={[rows[0]!, price, sharedHidden]}
          language="Spanish"
          onConfirm={vi.fn()}
        />
      </RestoreInDocumentContext.Provider>
    );
  }

  it("says why, and links to the document's own restore of that field", () => {
    const inDocument = vi.fn((field: string, versionNo: number) =>
      field === "cost"
        ? "/admin/never"
        : `/admin/collections/posts/e1?history=1&version=${versionNo}&restore=${field}`
    );
    renderInPage(inDocument);

    const box = screen.getByRole("checkbox", { name: /Price/ });
    expect(box).toBeDisabled();
    expect(box).not.toBeChecked();
    const row = box.closest("li") as HTMLElement;
    expect(
      within(row).getByText(
        "Shared field: it changes every language, so it is restored in the document."
      )
    ).toBeInTheDocument();
    expect(within(row).queryByText("You can't edit this field")).toBeNull();
    // In a new tab, so the page's unsaved work stays where it is.
    const link = within(row).getByRole("link", {
      name: "Restore in the document (opens in a new tab)",
    });
    expect(link).toHaveAttribute(
      "href",
      "/admin/collections/posts/e1?history=1&version=3&restore=price"
    );
    expect(link).toHaveAttribute("target", "_blank");
    // Only for a field the page can't take: a hidden one keeps its reason and
    // gets no link, and a chosen one is restored right here.
    const cost = screen
      .getByRole("checkbox", { name: /Cost/ })
      .closest("li") as HTMLElement;
    expect(within(cost).queryByRole("link")).toBeNull();
    expect(
      within(cost).getByText("Hidden: you can't see this field in this version")
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("says the fields go back into the translation page, not the language's editor", () => {
    renderInPage(() => undefined);

    expect(
      screen.getByText(
        /^Choose the fields to put back into the translation page\. They arrive as unsaved changes/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Spanish editor/)).toBeNull();
  });

  it("still names the language's editor where no page provides a way to the document", () => {
    renderDialog({ language: "Spanish" });

    expect(
      screen.getByText(
        /^Choose the fields to put back into the Spanish editor\. They arrive as unsaved changes/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/translation page/)).toBeNull();
  });

  it("keeps the field's own reason where the editor would not let them change it", () => {
    renderInPage(() => undefined);

    const row = screen
      .getByRole("checkbox", { name: /Price/ })
      .closest("li") as HTMLElement;
    expect(
      within(row).getByText("You can't edit this field")
    ).toBeInTheDocument();
    expect(within(row).queryByRole("link")).toBeNull();
  });

  it("offers nothing more where no page provides a way to the document", () => {
    renderDialog({ rows: [rows[0]!, price] });

    expect(screen.getByText("You can't edit this field")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

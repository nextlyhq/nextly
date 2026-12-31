/**
 * A field restored from a version says so beside its label, "Restored from
 * <version> · not saved", the version named by its name or else its time,
 * until the field is saved, its restore is undone, or it is edited. The mark
 * stays out of the field's accessible name, and a past version on screen in
 * place of the document carries none. The document's title is never marked;
 * the restore's notice counts it.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FieldConfig } from "nextly/config";
import { FormProvider, useForm, type Control } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DocumentHistoryContext,
  type EditorRestoreSurface,
  type ViewedVersion,
} from "@admin/components/features/versions/document-history-context";
import type { EditorRestore } from "@admin/components/features/versions/editor-restore";
import { versionTime } from "@admin/components/features/versions/history-story-text";
import { restoreIntoEditor } from "@admin/components/features/versions/restore-into-editor";
import { useFormRestore } from "@admin/components/features/versions/useEditorRestoreSurface";

import { EntryTitleInput } from "../EntryTitleInput";
import { FieldRow } from "../FieldRow";
import { ReadOnlyDocumentForm } from "../ReadOnlyDocumentForm";

vi.mock("@admin/components/ui", async importActual => ({
  ...(await importActual<typeof import("@admin/components/ui")>()),
  toast: { success: vi.fn() },
}));

const fields = [
  { name: "title", type: "text", label: "Title" },
  { name: "excerpt", type: "text", label: "Excerpt" },
  { name: "body", type: "text", label: "Body" },
  // A field group, which draws its own heading rather than a label.
  {
    name: "seo",
    type: "component",
    label: "SEO",
    component: "seo",
    repeatable: false,
    componentFields: [{ type: "text", name: "metaTitle", label: "Meta title" }],
  },
] as FieldConfig[];

const LAUNCH_COPY = "Restored from “Launch copy” · not saved";

afterEach(cleanup);

/**
 * The document's form, its restore, and its fields drawn in one row; with
 * `sourcePane`, a read-only copy of the document drawn first under the same
 * history, as translation mode draws its source.
 */
function renderForm(
  viewing: ViewedVersion | null = null,
  {
    sourcePane = false,
    titleBlock = false,
  }: { sourcePane?: boolean; titleBlock?: boolean } = {}
) {
  const handle: { restore?: EditorRestore } = {};
  function Harness() {
    const form = useForm({
      defaultValues: {
        title: "Now",
        excerpt: "Now",
        body: "Now",
        seo: { metaTitle: "Now" },
      },
    });
    const restore = useFormRestore(form);
    handle.restore = restore;
    const editor: EditorRestoreSurface = {
      restore,
      fields,
      currentValues: () => form.getValues(),
      dirtyFields: () => new Set(Object.keys(form.formState.dirtyFields)),
      canEdit: () => true,
    };
    return (
      <DocumentHistoryContext.Provider
        value={{
          viewing,
          setViewing: () => {},
          restore: null,
          setRestore: () => {},
          editor,
        }}
      >
        {sourcePane ? (
          <div data-testid="source-pane">
            <ReadOnlyDocumentForm
              fields={fields}
              values={{ title: "Then", excerpt: "Then", body: "Now" }}
            />
          </div>
        ) : null}
        <div data-testid="editor">
          <FormProvider {...form}>
            {titleBlock ? (
              // The entry editor's title block, which draws the title.
              <div data-testid="title-block">
                <EntryTitleInput
                  name="title"
                  control={
                    form.control as unknown as Control<Record<string, unknown>>
                  }
                  label="Entry title"
                  required={false}
                  locked={false}
                  submitting={false}
                  rtl={false}
                />
              </div>
            ) : null}
            <FieldRow fields={fields} />
          </FormProvider>
        </div>
      </DocumentHistoryContext.Provider>
    );
  }
  render(<Harness />);
  const restore = () => {
    if (!handle.restore) throw new Error("the form has not rendered");
    return handle.restore;
  };
  return { restore };
}

/** Restores the excerpt and body from the version named "Launch copy". */
function restoreLaunchCopy(restore: EditorRestore) {
  let applied: { undo: () => void } | undefined;
  act(() => {
    applied = restore.apply(
      { excerpt: "Then", body: "Then" },
      3,
      undefined,
      "“Launch copy”"
    );
  });
  return applied!;
}

describe("a restored field's mark", () => {
  it("leaves the entry's title block unmarked, and the notice counts the title", () => {
    const { restore } = renderForm(null, { titleBlock: true });
    const row = (name: string, label: string) => ({
      name,
      label,
      chosen: true,
      replacesUnsaved: false,
      shared: false,
      value: "Then",
    });

    const handed: { notice?: ReturnType<typeof restoreIntoEditor> } = {};
    act(() => {
      handed.notice = restoreIntoEditor({
        editor: {
          restore: restore(),
          fields,
          currentValues: () => ({}),
          dirtyFields: () => new Set<string>(),
          canEdit: () => true,
        },
        rows: [row("title", "Title"), row("excerpt", "Excerpt")],
        names: ["title", "excerpt"],
        versionNo: 3,
        label: "Launch copy",
        notice: "caller",
      });
    });

    // The title is put back and counted, though not marked.
    expect(handed.notice?.message).toBe(
      "2 fields restored from “Launch copy”. Not saved yet."
    );
    expect(screen.getByRole("textbox", { name: "Entry title" })).toHaveValue(
      "Then"
    );
    const block = screen.getByTestId("title-block");
    expect(block).not.toHaveTextContent(/Restored from/);
    expect(document.querySelector('[data-restored-field="title"]')).toBeNull();
    // Only the excerpt carries a mark.
    expect(screen.getAllByText(LAUNCH_COPY)).toHaveLength(1);
    expect(
      document.querySelector('[data-restored-field="excerpt"]')
    ).toHaveTextContent(LAUNCH_COPY);
  });

  it("never marks the document's title, drawn as a field as a Single draws a title that is not plain text", () => {
    const { restore } = renderForm();

    act(() => {
      restore().apply(
        { title: "Then", excerpt: "Then" },
        3,
        undefined,
        "“Launch copy”"
      );
    });

    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Then");
    expect(document.querySelector('[data-restored-field="title"]')).toBeNull();
    expect(
      screen.getByText("Title", { selector: "label" }).parentElement
    ).not.toHaveTextContent(/Restored from/);
    // The field beside it is marked.
    expect(screen.getAllByText(LAUNCH_COPY)).toHaveLength(1);
  });

  it("is drawn only in the editor's own form, never in a read-only source pane", () => {
    const { restore } = renderForm(null, { sourcePane: true });

    restoreLaunchCopy(restore());

    const source = screen.getByTestId("source-pane");
    expect(source).not.toHaveTextContent(/Restored from/);
    expect(source.querySelector("[data-restored-field]")).toBeNull();
    // The editor's own fields carry their marks.
    expect(
      screen
        .getByTestId("editor")
        .querySelector('[data-restored-field="excerpt"]')
    ).toHaveTextContent(LAUNCH_COPY);
  });

  it("keeps a restored field group's editors through the keystroke that clears its mark", async () => {
    const { restore } = renderForm();
    act(() => {
      restore().apply(
        { seo: { metaTitle: "Then" } },
        3,
        undefined,
        "“Launch copy”"
      );
    });
    expect(screen.getByText(LAUNCH_COPY)).toBeInTheDocument();

    const input = screen.getByRole("textbox", { name: "Meta title" });
    await userEvent.type(input, " again");

    // Every character arrived, in the same input, which kept focus.
    const now = screen.getByRole("textbox", { name: "Meta title" });
    expect(now).toBe(input);
    expect(now).toHaveValue("Then again");
    expect(now).toHaveFocus();
    expect(screen.queryByText(LAUNCH_COPY)).toBeNull();
  });

  it("marks a restored field group too, by its heading and outside it", () => {
    const { restore } = renderForm();

    act(() => {
      restore().apply(
        { seo: { metaTitle: "Then" } },
        3,
        undefined,
        "“Launch copy”"
      );
    });

    const group = document.querySelector('[data-restored-field="seo"]');
    expect(group).toHaveTextContent(LAUNCH_COPY);
    expect(screen.getAllByText(LAUNCH_COPY)).toHaveLength(1);
    // The group's heading is still called by its own name.
    expect(screen.getByRole("button", { name: "SEO" })).toBeInTheDocument();
  });

  it("marks each restored field beside its label, with the version's name", () => {
    const { restore } = renderForm();

    restoreLaunchCopy(restore());

    expect(screen.getAllByText(LAUNCH_COPY)).toHaveLength(2);
    // Beside the restored fields, not the one left as it was.
    for (const name of ["excerpt", "body"]) {
      const field = document.querySelector(`[data-restored-field="${name}"]`);
      expect(field).toHaveTextContent(LAUNCH_COPY);
    }
    expect(document.querySelector('[data-restored-field="title"]')).toBeNull();
    // Right after the label, beside it: the label and the mark share a row.
    const label = screen.getByText("Excerpt", { selector: "label" });
    expect(label.parentElement).toHaveTextContent(`Excerpt${LAUNCH_COPY}`);
    // Outside the label: the field is still called by its own name.
    expect(label).not.toHaveTextContent(/Restored/);
    expect(screen.getByRole("textbox", { name: "Excerpt" })).toHaveValue(
      "Then"
    );
  });

  it("names an unnamed version by its time", () => {
    const { restore } = renderForm();
    const at = "2026-10-02T14:02:00";

    act(() => {
      restoreIntoEditor({
        editor: {
          restore: restore(),
          fields,
          currentValues: () => ({}),
          dirtyFields: () => new Set<string>(),
          canEdit: () => true,
        },
        rows: [
          {
            name: "excerpt",
            label: "Excerpt",
            chosen: true,
            replacesUnsaved: false,
            shared: false,
            value: "Then",
          },
        ],
        names: ["excerpt"],
        versionNo: 3,
        savedAt: at,
        notice: "caller",
      });
    });

    expect(
      screen.getByText(`Restored from ${versionTime(at)} · not saved`)
    ).toBeInTheDocument();
    expect(screen.queryByText(/version 3/)).toBeNull();
  });

  it("goes from every field once they are saved", () => {
    const { restore } = renderForm();
    restoreLaunchCopy(restore());

    act(() => restore().saved());

    expect(screen.queryByText(LAUNCH_COPY)).toBeNull();
  });

  it("goes from every field once the restore is undone", () => {
    const { restore } = renderForm();
    const applied = restoreLaunchCopy(restore());

    act(() => applied.undo());

    expect(screen.queryByText(LAUNCH_COPY)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Excerpt" })).toHaveValue("Now");
  });

  it("goes from a field once it is edited, and stays on the others", async () => {
    const { restore } = renderForm();
    restoreLaunchCopy(restore());

    await userEvent.type(screen.getByRole("textbox", { name: "Excerpt" }), "!");

    expect(
      document.querySelector('[data-restored-field="excerpt"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-restored-field="body"]')
    ).toHaveTextContent(LAUNCH_COPY);
  });

  it("keeps the field under the author's hands while the mark clears, so typing never drops focus", async () => {
    const { restore } = renderForm();
    restoreLaunchCopy(restore());

    await userEvent.type(
      screen.getByRole("textbox", { name: "Excerpt" }),
      "!!"
    );

    // Both characters landed, on top of what the restore put in.
    expect(screen.getByRole("textbox", { name: "Excerpt" })).toHaveValue(
      "Then!!"
    );
    // The first one cleared the mark, and the field did not come back a
    // different element: focus never left it.
    expect(screen.getByRole("textbox", { name: "Excerpt" })).toHaveFocus();
    expect(
      document.querySelector('[data-restored-field="excerpt"]')
    ).toBeNull();
  });

  it("is not drawn while a past version is on screen in place of the document", () => {
    const viewing = { versionNo: 2 } as ViewedVersion;
    const { restore } = renderForm(viewing);

    restoreLaunchCopy(restore());

    expect(screen.queryByText(LAUNCH_COPY)).toBeNull();
  });
});

/**
 * What would hold publishing back is judged by the very rules the form's
 * Publish refuses with: a required field a draft left empty is listed as a
 * hold, in the words Publish then gives, and goes once it is filled. A form
 * that recorded no rules answers "not known" rather than "nothing holds".
 */
import { render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import { act } from "@admin/__tests__/utils";

vi.mock("@admin/hooks/queries/useCreateEntry", () => ({
  useCreateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/useCanRequest", () => ({
  useAsksTranslationStatus: () => false,
}));
vi.mock("@admin/hooks/queries/useDeleteEntry", () => ({
  useDeleteEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useDiscardWorkingDraft", () => ({
  useDiscardWorkingDraft: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import {
  useDocumentPublishHolds,
  type DocumentPublishHold,
} from "../publish-holds";
import { useEntryForm, type UseEntryFormReturn } from "../useEntryForm";

const collection = {
  name: "guides",
  label: "Guides",
  status: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "text", label: "Summary", required: true },
  ],
} as never;

/** One saved draft, the same object every render, as the query cache hands it. */
const draft = { id: "g1", title: "Draft", status: "draft" };

let holds: readonly DocumentPublishHold[] | null | undefined;
let entryForm: UseEntryFormReturn | undefined;

function Holds(): null {
  holds = useDocumentPublishHolds();
  return null;
}

function EntryFormWithHolds(): ReactElement {
  entryForm = useEntryForm({
    collection,
    mode: "edit",
    entry: draft,
  });
  return (
    <FormProvider {...entryForm.form}>
      <Holds />
    </FormProvider>
  );
}

afterEach(() => {
  holds = undefined;
  entryForm = undefined;
});

describe("useDocumentPublishHolds", () => {
  it("lists a required field a draft left empty, in the words Publish refuses it with", async () => {
    render(<EntryFormWithHolds />);
    await waitFor(() => expect(holds?.length).toBe(1));
    expect(holds?.[0]).toMatchObject({ path: "summary", label: "Summary" });

    // Publish refuses the same field for the same reason.
    let outcome: unknown;
    await act(async () => {
      outcome = await entryForm?.handleSubmit(undefined, "publish");
    });
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
    expect(entryForm?.form.getFieldState("summary").error?.message).toBe(
      holds?.[0]?.message
    );
  });

  it("lets the field go once it is filled", async () => {
    render(<EntryFormWithHolds />);
    await waitFor(() => expect(holds?.length).toBe(1));
    act(() => {
      entryForm?.form.setValue("summary", "A short summary");
    });
    await waitFor(() => expect(holds).toEqual([]));
  });

  it("is not known for a form that recorded no publish rules", () => {
    function OtherForm(): ReactElement {
      const form = useForm();
      return (
        <FormProvider {...form}>
          <Holds />
        </FormProvider>
      );
    }
    render(<OtherForm />);
    expect(holds).toBeNull();
  });

  it("is not known on a collection that doesn't publish, whose rules hold Save instead", async () => {
    const notes = {
      name: "notes",
      label: "Notes",
      fields: [
        { name: "summary", type: "text", label: "Summary", required: true },
      ],
    } as never;
    function NotesForm(): ReactElement {
      const made = useEntryForm({
        collection: notes,
        mode: "edit",
        entry: draft,
      });
      return (
        <FormProvider {...made.form}>
          <Holds />
        </FormProvider>
      );
    }
    render(<NotesForm />);
    await waitFor(() => expect(holds).toBeNull());
  });

  it("is not known outside a form", () => {
    render(<Holds />);
    expect(holds).toBeNull();
  });
});

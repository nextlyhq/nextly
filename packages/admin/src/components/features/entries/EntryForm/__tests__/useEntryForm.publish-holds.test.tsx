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

import { EntryFormContextProvider } from "../EntryFormContext";
import {
  recordPublishRules,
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
const draft = { id: "g1", title: "Draft", summary: null, status: "draft" };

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

  it("names a field inside a group or a row by each step's declared label", () => {
    // What the rules refuse, by path: a group's field, and a field in a
    // repeater's second row.
    const refusing = {
      safeParse: () => ({
        success: false,
        error: {
          issues: [
            { path: ["seo", "title"], message: "Required." },
            { path: ["links", 1, "url"], message: "Required." },
          ],
        },
      }),
    };
    const fields = [
      {
        name: "seo",
        type: "group",
        label: "SEO",
        fields: [{ name: "title", type: "text", label: "Search headline" }],
      },
      {
        name: "links",
        type: "repeater",
        label: "Links",
        fields: [{ name: "url", type: "text", label: "Address" }],
      },
    ] as never;
    function Named(): ReactElement {
      const form = useForm();
      recordPublishRules(form.control, refusing, { status: true });
      return (
        <FormProvider {...form}>
          <EntryFormContextProvider collectionSlug="guides" fields={fields}>
            <Holds />
          </EntryFormContextProvider>
        </FormProvider>
      );
    }
    render(<Named />);
    expect(holds?.map(hold => hold.label)).toEqual([
      "SEO → Search headline",
      "Links → Item 2 → Address",
    ]);
  });

  it("forgets the rules once the collection stops publishing", () => {
    /** Rules that refuse an empty summary, whatever the form holds. */
    const refusing = {
      safeParse: () => ({
        success: false,
        error: { issues: [{ path: ["summary"], message: "Required." }] },
      }),
    };
    function Recorded({ publishes }: { publishes: boolean[] }): ReactElement {
      const form = useForm();
      // Recorded as the editor does on each render, its collection read in
      // turn as it came.
      for (const status of publishes) {
        recordPublishRules(form.control, refusing, { status });
      }
      return (
        <FormProvider {...form}>
          <Holds />
        </FormProvider>
      );
    }
    // CONTROL: the rules recorded, the hold listed.
    const kept = render(<Recorded publishes={[true]} />);
    expect(holds?.map(hold => hold.path)).toEqual(["summary"]);
    kept.unmount();
    // Read again as no longer publishing: nothing is said to hold it.
    render(<Recorded publishes={[true, false]} />);
    expect(holds).toBeNull();
  });

  it("is not known outside a form", () => {
    render(<Holds />);
    expect(holds).toBeNull();
  });
});

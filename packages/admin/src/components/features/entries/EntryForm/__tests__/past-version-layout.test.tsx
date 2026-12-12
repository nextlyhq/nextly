/**
 * A past version leads with its own changes: nothing of the live document
 * sits above them. The title heading, the address, the id line and the live
 * status badge step aside while a version is on screen, and stay exactly as
 * they are while History is open with no version chosen.
 */
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import {
  DocumentHistoryContext,
  type ViewedVersion,
} from "@admin/components/features/versions/document-history-context";

import { DocumentStatusPill } from "../DocumentStatusPill";
import { DocumentTitleBlock } from "../DocumentTitleBlock";
import { EntryMetaStrip } from "../EntryMetaStrip";

const PAST_VERSION: ViewedVersion = {
  versionNo: 2,
  snapshot: { title: "An older title", slug: "older" },
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope: { kind: "collection", slug: "posts", entryId: "e1" },
  comparedWith: { kind: "version", versionNo: 1 },
  about: null,
};

/** The pieces the editor draws above its fields, for a "Changed" document. */
function AboveTheFields() {
  const methods = useForm({ defaultValues: { title: "The live title" } });
  return (
    <FormProvider {...methods}>
      <DocumentTitleBlock
        mode="edit"
        status={{ status: "published", hasWorkingDraft: true }}
      />
      <EntryMetaStrip panelCarriesId={false} documentId="e1" />
      {/* The bar's own copy of the badge. */}
      <DocumentStatusPill status="published" hasWorkingDraft />
    </FormProvider>
  );
}

function renderWith(viewing: ViewedVersion | null) {
  return render(
    <DocumentHistoryContext.Provider
      value={{
        viewing,
        setViewing: () => {},
        restore: null,
        setRestore: () => {},
      }}
    >
      <AboveTheFields />
    </DocumentHistoryContext.Provider>
  );
}

describe("what sits above a past version's changes", () => {
  it("draws no title heading, id line or live status badge while a past version is on screen", () => {
    renderWith(PAST_VERSION);

    expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();
    expect(screen.queryByText("ID:")).not.toBeInTheDocument();
    // The live document reads "Changed"; beside a version it would read as
    // that version's.
    expect(screen.queryByText("Changed")).not.toBeInTheDocument();
  });

  it("draws them as before for the live document, History open or not", () => {
    // History open with no version chosen publishes no version: the form is
    // exactly as with History closed.
    renderWith(null);

    expect(screen.getByLabelText("Title")).toHaveValue("The live title");
    expect(screen.getByText("ID:")).toBeInTheDocument();
    expect(screen.getAllByText("Changed").length).toBeGreaterThan(0);
  });
});

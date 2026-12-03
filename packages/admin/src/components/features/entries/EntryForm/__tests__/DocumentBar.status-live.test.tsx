/**
 * What the document bar's spoken status says about languages. On a site with
 * three languages, an entry of a collection that is not translated (Posts)
 * announces its save state and no language count; one of a translated
 * collection (Authors) announces how many of the three are translated.
 *
 * Each case reads the same polite region and finds the save state in it
 * first, so "no language count" cannot pass because the region said nothing.
 */
import { useForm, FormProvider } from "react-hook-form";
import { describe, it, expect, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import { BarUnderTest as DocumentBar } from "./bar-under-test";

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => true,
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: true,
    locales: [
      { code: "en", label: "English" },
      { code: "fr", label: "French" },
      { code: "de", label: "German" },
    ],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));

/** One of the three languages translated, as the entry's metadata says. */
const ONE_OF_THREE = {
  en: { translated: true, status: "draft" },
  fr: { translated: false },
  de: { translated: false },
};

function Bar({
  collectionSlug,
  localized,
}: {
  collectionSlug: string;
  localized: boolean;
}) {
  const methods = useForm({ defaultValues: { title: "" } });
  return (
    <FormProvider {...methods}>
      <DocumentBar
        mode="edit"
        hasStatus
        // Edits not yet stored: a save state the region always announces.
        isDirty
        isSubmitting={false}
        entry={{ id: "e1", status: "draft", _translations: ONE_OF_THREE }}
        collectionSlug={collectionSlug}
        localized={localized}
        historyFields={[]}
        onSaveDraft={vi.fn()}
        onPublish={vi.fn()}
        onSaveChanges={vi.fn()}
        onSaveWorkingDraft={vi.fn()}
        onUnpublish={vi.fn()}
        onDiscardWorkingDraft={vi.fn()}
      />
    </FormProvider>
  );
}

function spoken() {
  return screen.getByTestId("document-status-live");
}

describe("DocumentBar spoken status, on a three-language site", () => {
  it("announces a post's save state and no language count: Posts is not translated", () => {
    render(<Bar collectionSlug="posts" localized={false} />);
    expect(spoken()).toHaveTextContent(
      "You have edits that are not yet stored"
    );
    expect(spoken().textContent).not.toMatch(/languages? translated/);
  });

  it("announces how many languages an author has: Authors is translated", () => {
    render(<Bar collectionSlug="authors" localized />);
    expect(spoken()).toHaveTextContent(
      "You have edits that are not yet stored"
    );
    expect(spoken()).toHaveTextContent("1 of 3 languages translated");
  });
});

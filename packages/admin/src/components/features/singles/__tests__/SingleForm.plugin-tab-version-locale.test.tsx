/**
 * A plugin's tab panel while a past version is on screen is drawn in the
 * version's own language, as the version's content view is: an editor in
 * English reading a version captured in Spanish must not have its tab
 * previews (a resolver's localized rules and served address among them)
 * describe the English live document.
 */
import { useEffect, type JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import userEvent from "@testing-library/user-event";

import { render, screen } from "@admin/__tests__/utils";
import type { AdminContributionsMeta } from "nextly/config";
import { useDocumentHistory } from "@admin/components/features/versions/document-history-context";
import type { ViewedVersion } from "@admin/components/features/versions/document-history-context";
import { useDocumentLocale } from "@admin/components/features/entries/EntryForm/EntryFormContext";
import { useDocumentFieldsOfType } from "@admin/components/features/entries/EntryForm/document-values";
import {
  registerComponent,
  unregisterComponent,
  type DocumentTabProps,
} from "@admin/lib/plugins/component-registry";

const { viewed, meta } = vi.hoisted(() => ({
  viewed: { current: null as ViewedVersion | null },
  meta: { contributions: undefined as AdminContributionsMeta | undefined },
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ contributions: meta.contributions }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({
    user: { id: "11111111-1111-4111-8111-111111111111" },
  }),
}));
vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: true,
    locales: [
      { code: "en", label: "English" },
      { code: "es", label: "Spanish" },
    ],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => ({ rtl: false }),
  }),
}));
vi.mock(
  "@admin/components/features/entries/EntryForm/EntryFormSidebar",
  () => ({ EntryFormSidebar: () => null })
);
// The header is where the history panel normally publishes the chosen
// version. Standing in for it lets the test name the arrival state directly.
vi.mock("@admin/components/features/entries/EntryForm/DocumentBar", () => ({
  DocumentBar: () => {
    const { setViewing, setRestore } = useDocumentHistory();
    useEffect(() => {
      setViewing(viewed.current);
      setRestore({
        canRestore: true,
        request: vi.fn(),
        returnToCurrent: vi.fn(),
      });
    }, [setViewing, setRestore]);
    return null;
  },
}));

import {
  SingleForm,
  type SingleDocumentData,
  type SingleSchema,
} from "../SingleForm";

const SEO = "@acme/seo/admin#SingleSeoTab";

/** The language the tab's panel is drawn in, as the panel itself reads it. */
function LocaleSeoTab(props: DocumentTabProps): JSX.Element {
  const locale = useDocumentLocale();
  const textFieldsOf = useDocumentFieldsOfType("text");
  return "pastVersion" in props ? (
    <>
      <p data-testid="tab-locale">{locale === null ? "none" : locale.code}</p>
      {/* The version's text fields, as the tab finds them: each one's path,
          value and whether it keeps a value per language. */}
      <p data-testid="tab-text-fields">
        {JSON.stringify(textFieldsOf?.() ?? null)}
      </p>
    </>
  ) : (
    <></>
  );
}

const schema = {
  slug: "homepage",
  label: "Homepage",
  localized: true,
  fields: [
    { type: "text", name: "title", label: "Title" },
    { type: "text", name: "heroTitle", label: "Hero Title" },
  ],
} as unknown as SingleSchema;

const single = {
  id: "s1",
  updatedAt: "2026-01-01T00:00:00.000Z",
  title: "Homepage",
  heroTitle: "",
} as unknown as SingleDocumentData;

beforeEach(() => {
  vi.clearAllMocks();
  viewed.current = null;
  meta.contributions = {
    "single.edit": {
      tab: [
        {
          plugin: "@acme/seo",
          id: "acme-seo.seo",
          kind: "tab",
          label: "SEO",
          component: SEO,
        },
      ],
    },
  } as AdminContributionsMeta;
  window.history.replaceState(null, "", "/admin/singles/homepage");
  registerComponent(SEO, LocaleSeoTab as never);
});

afterEach(() => {
  unregisterComponent(SEO);
  window.history.replaceState(null, "", "/");
});

describe("a plugin's tab panel on a past version", () => {
  it("is drawn in the version's language, not the live editor's", async () => {
    viewed.current = {
      versionNo: 3,
      snapshot: { heroTitle: "as it was" },
      // A version captured in Spanish, read from an editor in English.
      locale: "es",
      withheld: [],
      isLoading: false,
      error: null,
      scope: { kind: "single", slug: "homepage", documentId: "s1" },
      comparedWith: { kind: "first" },
      about: null,
    };
    const user = userEvent.setup();
    render(
      <SingleForm
        schema={schema}
        document={single}
        onSubmit={vi.fn()}
        locale="en"
      />
    );

    await user.click(screen.getByRole("tab", { name: "SEO" }));

    expect(screen.getByTestId("tab-locale")).toHaveTextContent("es");
  });

  it("finds the version's fields of a type, each per language as the translated Single keeps it", async () => {
    viewed.current = {
      versionNo: 3,
      snapshot: { title: "Old home", heroTitle: "as it was" },
      locale: "es",
      withheld: [],
      isLoading: false,
      error: null,
      scope: { kind: "single", slug: "homepage", documentId: "s1" },
      comparedWith: { kind: "first" },
      about: null,
    };
    const user = userEvent.setup();
    render(
      <SingleForm
        schema={schema}
        document={single}
        onSubmit={vi.fn()}
        locale="en"
      />
    );

    await user.click(screen.getByRole("tab", { name: "SEO" }));

    expect(
      JSON.parse(screen.getByTestId("tab-text-fields").textContent ?? "null")
    ).toEqual([
      { path: "title", value: "Old home", perLanguage: true },
      { path: "heroTitle", value: "as it was", perLanguage: true },
    ]);
  });
});

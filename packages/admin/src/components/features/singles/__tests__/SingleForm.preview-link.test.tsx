/**
 * The join between `SingleForm` and its header for the shareable link.
 *
 * The halves are covered elsewhere — `entry-address.test.tsx` pins the locale
 * outcomes and `DocumentBar.preview.test.tsx` pins what the header
 * renders given props — and neither sees the conjunction that consumes them.
 * The collection form has the same seam and the same tests, for the reason
 * recorded there: removing the `unresolved` guard leaves every test around the
 * helper green, because a helper is unchanged when its caller stops consulting
 * it.
 *
 * The Single case is the sharper one. A Single is addressed by slug, so there
 * is no unsaved state to withhold the control for, and the locale is the ONLY
 * thing that can make a link wrong: on a localized Single opened in its default
 * language the editor's active locale is `undefined`, and a token minted with
 * no locale claim covers every translation — including the unpublished ones.
 *
 * So these assert the PROPS the header actually receives and the ARGS the mint
 * hook is actually called with, rather than reconstructing either decision
 * here: a hand-copied condition keeps passing after someone edits the line it
 * exists to watch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { render } from "@admin/__tests__/utils";

const { headerProps, contextProps, localization, reader } = vi.hoisted(() => ({
  headerProps: vi.fn(),
  /** What the form hands the context a document view reads. */
  contextProps: vi.fn(),
  localization: { current: { defaultLocale: "en" } },
  /** Whether the signed-in user may only read the Single. */
  reader: { current: false },
}));

vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => (reader.current ? "refused" : "allowed"),
}));

vi.mock("@admin/components/features/entries/EntryForm/DocumentBar", () => ({
  DocumentBar: (props: Record<string, unknown>) => {
    headerProps(props);
    return null;
  },
}));

vi.mock(
  "@admin/components/features/entries/EntryForm/EntryFormContext",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("@admin/components/features/entries/EntryForm/EntryFormContext")
      >();
    return {
      ...real,
      EntryFormContextProvider: (
        props: Parameters<typeof real.EntryFormContextProvider>[0]
      ) => {
        contextProps(props);
        return real.EntryFormContextProvider(props);
      },
    };
  }
);

vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: true,
    locales: [],
    defaultLocale: localization.current.defaultLocale,
    fallback: true,
    getLocale: () => undefined,
  }),
}));

import { SingleForm } from "../SingleForm";

/**
 * A localized Single with a publish lifecycle — the combination that makes a
 * preview link both available and locale-sensitive.
 */
const schema = {
  slug: "landing-page",
  label: { singular: "Landing Page" },
  localized: true,
  status: true,
  fields: [{ name: "title", type: "text", label: "Title" }],
} as never;

const document = { id: "s1", title: "Hello" } as never;

function renderForm(props: Record<string, unknown> = {}) {
  return render(
    <SingleForm
      schema={schema}
      document={document}
      onSubmit={vi.fn()}
      {...props}
    />
  );
}

/** The most recent props the header was rendered with. */
function lastHeaderProps(): Record<string, unknown> {
  const calls = headerProps.mock.calls;
  expect(calls.length, "the header was never rendered").toBeGreaterThan(0);
  return calls[calls.length - 1]?.[0] as Record<string, unknown>;
}

describe("SingleForm wires the shareable link into its header", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localization.current = { defaultLocale: "en" };
    reader.current = false;
  });

  it("offers a user who may only read the Single neither the link nor the preview", () => {
    // Both mint a credential the server grants only to a user who may change
    // the Single.
    reader.current = true;
    renderForm();

    expect(lastHeaderProps().isLinkAvailable).toBe(false);
    expect(lastHeaderProps().onTogglePreviewPane).toBeUndefined();
    // No document to share either, so no share popover can stay mounted.
    expect(lastHeaderProps()).not.toHaveProperty("shareDocument");
    // POPULATION CONTROL: the same Single offers both to one who may change it.
    reader.current = false;
    renderForm();
    expect(lastHeaderProps().isLinkAvailable).toBe(true);
    expect(lastHeaderProps().onTogglePreviewPane).toEqual(expect.any(Function));
    expect(lastHeaderProps()).toHaveProperty("shareDocument");
  });

  it("hands a document view the same document to share, as its header has", () => {
    renderForm();
    const calls = contextProps.mock.calls;
    const handed = calls[calls.length - 1]?.[0] as { share?: unknown };
    expect(handed.share).toEqual(lastHeaderProps().shareDocument);
    expect(handed.share).toEqual({ single: "landing-page", locale: "en" });
  });

  it("withholds the document from a view for a user who may only read the Single, as from its header", () => {
    reader.current = true;
    renderForm();
    const calls = contextProps.mock.calls;
    const handed = calls[calls.length - 1]?.[0] as { share?: unknown };
    expect(handed.share).toBeUndefined();
    expect(lastHeaderProps()).not.toHaveProperty("shareDocument");
  });

  it("offers the link once the language resolves", () => {
    renderForm();

    expect(lastHeaderProps().isLinkAvailable).toBe(true);
  });

  // The defect this covers. The editor represents the default language as
  // `undefined`, and an absent locale claim is not "the default language" —
  // it authorizes EVERY locale, so the recipient could open translations that
  // have never been published.
  it("mints against the resolved language, never the editor's sentinel", () => {
    renderForm();

    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
      locale: "en",
    });
  });

  it("withholds the link while the default locale is still blank", () => {
    // `useLocalization` reports `""` until the config loads. Minting then is a
    // 400, and dropping the claim to avoid that is a token covering every
    // translation — so the control is not offered at all.
    localization.current = { defaultLocale: "" };
    renderForm();

    expect(lastHeaderProps().isLinkAvailable).toBe(false);
    expect(lastHeaderProps().shareDocument).toBeUndefined();
  });

  it("scopes to the language being edited, not the default one", () => {
    renderForm({ locale: "fr" });

    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
      locale: "fr",
    });
  });

  // The negative control for the claim above: absent IS correct here, and a
  // rule that always scoped would refuse a link for every unlocalized Single.
  it("sends no locale claim for a Single that is not localized", () => {
    render(
      <SingleForm
        schema={{ ...(schema as object), localized: false } as never}
        document={document}
        onSubmit={vi.fn()}
      />
    );

    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
    });
  });
});

/**
 * Whether a link names a language is the server's answer, carried on the
 * schema read (`previewLinkLanguage`), not the Single's `localized` flag: every
 * installation keeps a translatable field's values per language, so an
 * untranslated Single with a text field holds one value per language too, and
 * the mint refuses a link to it that names none. Asked of the flag, the form
 * minted with no language there and every such link was refused.
 */
describe("SingleForm names the language the server says a link needs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localization.current = { defaultLocale: "en" };
    reader.current = false;
  });

  function renderWith(
    linkLanguage: { required: boolean; defaultLocale: string | null },
    props: Record<string, unknown> = {}
  ) {
    return render(
      <SingleForm
        schema={
          {
            ...(schema as object),
            localized: false,
            previewLinkLanguage: linkLanguage,
          } as never
        }
        document={document}
        onSubmit={vi.fn()}
        {...props}
      />
    );
  }

  it("names the default language for an untranslated Single whose text is kept per language", () => {
    renderWith({ required: true, defaultLocale: "en" });

    expect(lastHeaderProps().isLinkAvailable).toBe(true);
    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
      locale: "en",
    });
  });

  it("names the language being edited over the default one", () => {
    renderWith({ required: true, defaultLocale: "en" }, { locale: "es" });

    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
      locale: "es",
    });
  });

  // A site that declares no languages: the admin knows no default code, and
  // the server's own default is the one its values are kept under.
  it("names the server's default where the admin knows none", () => {
    localization.current = { defaultLocale: "" };
    renderWith({ required: true, defaultLocale: "en" });

    expect(lastHeaderProps().isLinkAvailable).toBe(true);
    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
      locale: "en",
    });
  });

  it("withholds the link where a language is needed and none can be named", () => {
    localization.current = { defaultLocale: "" };
    renderWith({ required: true, defaultLocale: null });

    expect(lastHeaderProps().isLinkAvailable).toBe(false);
    expect(lastHeaderProps().shareDocument).toBeUndefined();
  });

  // The negative control: where the server says the Single is the same in
  // every language, the link names none, whatever the flag says.
  it("names no language where the server says none is needed", () => {
    render(
      <SingleForm
        schema={
          {
            ...(schema as object),
            localized: true,
            previewLinkLanguage: { required: false, defaultLocale: null },
          } as never
        }
        document={document}
        onSubmit={vi.fn()}
      />
    );

    expect(lastHeaderProps().shareDocument).toEqual({
      single: "landing-page",
    });
  });
});

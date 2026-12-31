/**
 * A comparison page has to say which document it belongs to.
 *
 * The URL carries an opaque id and the dashboard header shows no breadcrumbs,
 * so a page that cannot name its document leaves a reader unable to tell what
 * the snapshots are of without navigating away.
 *
 * The fallback cases matter as much as the happy one: a title that silently
 * becomes empty is worse than an ugly one, because the heading then reads the
 * same as a page that failed to load.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { renderHook } from "@admin/__tests__/utils";

const { collectionMock, entryMock, singleSchemaMock } = vi.hoisted(() => ({
  collectionMock: vi.fn(),
  entryMock: vi.fn(),
  singleSchemaMock: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useCollections", () => ({
  useCollection: (...a: unknown[]) => collectionMock(...a),
}));
vi.mock("@admin/hooks/queries/useEntry", () => ({
  useEntry: (...a: unknown[]) => entryMock(...a),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useSingleSchema: (...a: unknown[]) => singleSchemaMock(...a),
}));

import { useVersionDocumentTitle } from "../useVersionDocumentTitle";

const field = (name: string) => ({ name, type: "text" });

beforeEach(() => {
  vi.clearAllMocks();
  collectionMock.mockReturnValue({ data: undefined });
  entryMock.mockReturnValue({ data: undefined });
  singleSchemaMock.mockReturnValue({ data: undefined });
});

const forEntry = () =>
  renderHook(() =>
    useVersionDocumentTitle({
      kind: "collection",
      slug: "posts",
      entryId: "e1",
    })
  );

describe("useVersionDocumentTitle — a collection entry", () => {
  it("uses the field the collection nominates as its title", () => {
    collectionMock.mockReturnValue({
      data: {
        admin: { useAsTitle: "headline" },
        fields: [field("headline"), field("title")],
      },
    });
    entryMock.mockReturnValue({
      data: { headline: "Ada writes a compiler", title: "ignored" },
    });

    // `useAsTitle` wins over the conventional `title`, which is the author's
    // decision and the reason the setting exists.
    expect(forEntry().result.current.title).toBe("Ada writes a compiler");
  });

  it("falls back to a conventional field when none is nominated", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({ data: { title: "Untitled draft" } });

    expect(forEntry().result.current.title).toBe("Untitled draft");
  });

  /**
   * The heading has to say something. An entry whose title field is blank, or
   * whose data has not arrived, would otherwise render an empty heading — which
   * reads as a page that failed rather than one still loading.
   */
  it('calls a loaded entry whose title is empty "Untitled", as its editor does', () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({
      data: { title: "   ", slug: "entry-1797311722158-4hehf5" },
    });

    expect(forEntry().result.current.title).toBe("Untitled");
  });

  it("names the entry by slug and id when its read failed", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({ data: undefined, isError: true });

    expect(forEntry().result.current.title).toBe("posts · e1");
  });

  it("names the entry by slug and id before anything has loaded", () => {
    expect(forEntry().result.current.title).toBe("posts · e1");
  });

  /**
   * The fallback carries the ID, not the slug alone. Every entry in a
   * collection shares its slug, so a slug-only heading would name them all the
   * same and tell a reader nothing about which one is on screen.
   */
  it("distinguishes two entries of the same collection", () => {
    const other = renderHook(() =>
      useVersionDocumentTitle({
        kind: "collection",
        slug: "posts",
        entryId: "e2",
      })
    );
    expect(forEntry().result.current.title).not.toBe(
      other.result.current.title
    );
  });
});

/**
 * Whether the name is final. The stand-in always says something, but a
 * surface laid out around the name (the comparison's trail) has to know when
 * it will stop changing, or the real name arriving moves what follows it.
 */
describe("useVersionDocumentTitle — whether the name is final", () => {
  it("is not final before anything has loaded", () => {
    expect(forEntry().result.current).toEqual({
      title: "posts · e1",
      known: false,
    });
  });

  it("is not final while the entry is still out", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    expect(forEntry().result.current.known).toBe(false);
  });

  it("is not final while the collection, which names the title field, is out", () => {
    entryMock.mockReturnValue({ data: { title: "Hello" } });
    expect(forEntry().result.current.known).toBe(false);
  });

  it("is final once both have answered, an untitled entry included", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({ data: { title: "" } });
    expect(forEntry().result.current).toEqual({
      title: "Untitled",
      known: true,
    });
  });

  it("is final when a read fails, so the trail is not held for ever", () => {
    collectionMock.mockReturnValue({ data: undefined, isError: true });
    entryMock.mockReturnValue({ data: undefined, isError: true });
    expect(forEntry().result.current.known).toBe(true);
  });

  it("is final for a single once its schema has answered", () => {
    const single = () =>
      renderHook(() =>
        useVersionDocumentTitle({ kind: "single", slug: "site-settings" })
      ).result.current.known;
    expect(single()).toBe(false);
    singleSchemaMock.mockReturnValue({ data: { label: "Site settings" } });
    expect(single()).toBe(true);
  });
});

describe("useVersionDocumentTitle — a single", () => {
  const forSingle = () =>
    renderHook(() =>
      useVersionDocumentTitle({ kind: "single", slug: "site-settings" })
    );

  it("uses the single's label", () => {
    singleSchemaMock.mockReturnValue({ data: { label: "Site settings" } });
    expect(forSingle().result.current.title).toBe("Site settings");
  });

  it("falls back to the slug, which is what the URL shows", () => {
    singleSchemaMock.mockReturnValue({ data: { label: "  " } });
    expect(forSingle().result.current.title).toBe("site-settings");
  });

  /**
   * The control on scope: a Single must not be asked for through the entry
   * query, and a collection entry must not be named from a Single's schema.
   * Without this, a hook that ignored `kind` would satisfy everything above.
   */
  it("does not read a single's schema for a collection entry", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({ data: { title: "An entry" } });
    singleSchemaMock.mockReturnValue({ data: { label: "A single" } });

    expect(forEntry().result.current.title).toBe("An entry");
  });
});

describe("useVersionDocumentTitle — the language it reads in", () => {
  /**
   * A localized entry holds a title per language. Read without one, a French
   * comparison is headed by the English title — while the editor it was opened
   * from passes its own active locale, so the two surfaces name one document
   * by different states of it.
   */
  it("reads the entry in the language it was given", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({ data: { title: "Bonjour" } });

    renderHook(() =>
      useVersionDocumentTitle(
        { kind: "collection", slug: "posts", entryId: "e1" },
        "fr"
      )
    );

    expect(entryMock).toHaveBeenCalledWith(
      expect.objectContaining({ locale: "fr" })
    );
  });

  /**
   * The control. Without a locale the query must ask for none rather than
   * inventing one — the server resolves the default, which is what a
   * non-localized document needs.
   */
  it("asks for no locale when the address names none", () => {
    collectionMock.mockReturnValue({ data: { fields: [field("title")] } });
    entryMock.mockReturnValue({ data: { title: "Hello" } });

    renderHook(() =>
      useVersionDocumentTitle({
        kind: "collection",
        slug: "posts",
        entryId: "e1",
      })
    );

    expect(entryMock).toHaveBeenCalledWith(
      expect.objectContaining({ locale: undefined })
    );
  });
});

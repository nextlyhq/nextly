/**
 * The one address every "open this document" link uses: a list row, a
 * dashboard card's row. A collection opens its entries where it says
 * (`admin.opensIn`); else in a view asking to open first for its field type,
 * on the one such field it has or the one it names (`admin.mainField`),
 * wherever that field sits; else in the form. A reader who may not update the entry gets the form,
 * unless that view draws a document read-only for them (`opensForReaders`); an
 * entry asked for in a language other than the default gets its translation
 * page, or the form where it keeps no text per language that is known.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { RegisteredDocumentView } from "@admin/lib/plugins/document-view-registry";

import {
  documentAddress,
  documentOpeningView,
  type OpenableCollection,
} from "../document-address";

const BUILDER: RegisteredDocumentView = {
  fieldType: "blocks",
  path: "builder",
  component: "@acme/builder#View",
  opensFirst: "mainField",
};
const REVIEW: RegisteredDocumentView = {
  slug: "posts",
  path: "review",
  component: "@acme/review#View",
};

const title = { name: "title", type: "text" };
const slug = { name: "slug", type: "text" };
const excerpt = { name: "excerpt", type: "textarea" };
const blocks = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  type: "blocks",
  ...extra,
});

const editor = { canUpdate: true, defaultLocale: "en" };

function open(
  collection: OpenableCollection | undefined,
  request: Parameters<typeof documentAddress>[2] = editor,
  collectionSlug = "pages"
): string {
  return documentAddress(
    { kind: "collection", slug: collectionSlug, id: "42" },
    collection,
    request,
    views
  );
}

/** The views the admin's metadata publishes, as each test sets them. */
let views: RegisteredDocumentView[] = [];
beforeEach(() => {
  views = [BUILDER, REVIEW];
});

describe("the default, by the field a view opens first for", () => {
  it("opens a page, whose blocks field comes first, in that view, naming the field", () => {
    expect(open({ fields: [title, slug, blocks("content")] })).toBe(
      "/admin/collections/pages/42/builder?field=content"
    );
  });

  it("opens a post, whose blocks field comes after an excerpt, in that view too", () => {
    expect(
      open(
        { fields: [title, slug, excerpt, blocks("sections")] },
        editor,
        "posts"
      )
    ).toBe("/admin/collections/posts/42/builder?field=sections");
  });

  it("opens an entry whose blocks field is its last, after several others", () => {
    expect(
      open({
        fields: [
          title,
          excerpt,
          { name: "author", type: "relationship" },
          { name: "publishedAt", type: "date" },
          blocks("body"),
        ],
      })
    ).toBe("/admin/collections/pages/42/builder?field=body");
  });

  it("reads into an unnamed group, as the form lays it out, wherever the group sits", () => {
    expect(
      open({
        fields: [title, { type: "group", fields: [blocks("content")] }],
      })
    ).toBe("/admin/collections/pages/42/builder?field=content");
    expect(
      open({
        fields: [
          title,
          excerpt,
          {
            type: "group",
            fields: [{ name: "intro", type: "text" }, blocks("content")],
          },
        ],
      })
    ).toBe("/admin/collections/pages/42/builder?field=content");
  });

  it("opens on the field a collection with two names as its main field", () => {
    expect(
      open({
        fields: [title, blocks("hero"), excerpt, blocks("body")],
        admin: { mainField: "body" },
      })
    ).toBe("/admin/collections/pages/42/builder?field=body");
    expect(
      open({
        fields: [title, blocks("hero"), excerpt, blocks("body")],
        admin: { mainField: "hero" },
      })
    ).toBe("/admin/collections/pages/42/builder?field=hero");
  });

  it("opens one with two that names neither in the view with no field, so the view asks which, rather than guess the first", () => {
    // Boot refuses such a collection made in code; one made in the Schema
    // Builder after boot reaches the admin unchecked.
    expect(open({ fields: [title, blocks("hero"), blocks("body")] })).toBe(
      "/admin/collections/pages/42/builder"
    );
  });

  it("opens the form, not another field's view, while the view of the field it names is not published", () => {
    // Its plugin switched off: the canvas view is gone, the builder is not.
    expect(
      open({
        fields: [title, blocks("body"), { name: "art", type: "canvas" }],
        admin: { mainField: "art" },
      })
    ).toBe("/admin/collections/pages/42");
  });

  it("opens one whose several are different views' fields, and names none, as a form", () => {
    views = [
      BUILDER,
      {
        fieldType: "canvas",
        path: "canvas",
        component: "@acme/canvas#View",
        opensFirst: "mainField",
      },
    ];
    expect(
      open({ fields: [title, blocks("body"), { name: "art", type: "canvas" }] })
    ).toBe("/admin/collections/pages/42");
  });

  it("opens a collection with no blocks field as a form", () => {
    expect(open({ fields: [title, excerpt] })).toBe(
      "/admin/collections/pages/42"
    );
  });

  it("passes over a hidden blocks field, so the form opens", () => {
    expect(
      open({
        fields: [title, blocks("layout", { admin: { hidden: true } }), excerpt],
      })
    ).toBe("/admin/collections/pages/42");
  });

  it("passes over a hidden one beside a shown one, which needs no name", () => {
    expect(
      open({
        fields: [
          title,
          blocks("legacy", { admin: { hidden: true } }),
          blocks("content"),
        ],
      })
    ).toBe("/admin/collections/pages/42/builder?field=content");
  });

  it("does not read into a named group", () => {
    expect(
      open({
        fields: [
          title,
          { type: "group", name: "hero", fields: [blocks("content")] },
        ],
      })
    ).toBe("/admin/collections/pages/42");
  });

  it("reads the legacy schemaDefinition shape the collections list carries", () => {
    expect(
      open({
        schemaDefinition: { fields: [title, excerpt, blocks("content")] },
      })
    ).toBe("/admin/collections/pages/42/builder?field=content");
  });

  it("opens every entry as a form when no view asks to open first", () => {
    views = [{ ...BUILDER, opensFirst: undefined }];
    expect(open({ fields: [title, blocks("content")] })).toBe(
      "/admin/collections/pages/42"
    );
  });

  it("opens as a form while the collection is not known yet", () => {
    expect(open(undefined)).toBe("/admin/collections/pages/42");
  });
});

describe("a collection that says where its entries open", () => {
  it("opens in the form when it says so, whatever its main field", () => {
    expect(
      open({ fields: [title, blocks("content")], admin: { opensIn: "form" } })
    ).toBe("/admin/collections/pages/42");
  });

  it("opens in a field-type view on its first top-level field of that type", () => {
    expect(
      open(
        {
          fields: [title, excerpt, blocks("sections")],
          admin: { opensIn: "builder" },
        },
        editor,
        "posts"
      )
    ).toBe("/admin/collections/posts/42/builder?field=sections");
  });

  it("opens a field-type view it names on the field it names as its main field", () => {
    expect(
      open({
        fields: [title, blocks("hero"), blocks("body")],
        admin: { opensIn: "builder", mainField: "body" },
      })
    ).toBe("/admin/collections/pages/42/builder?field=body");
  });

  it("opens in a view declared on the collection itself", () => {
    expect(
      open(
        { fields: [title, excerpt], admin: { opensIn: "review" } },
        editor,
        "posts"
      )
    ).toBe("/admin/collections/posts/42/review");
  });

  it("opens in the form when the view is not published (its plugin is off)", () => {
    views = [];
    expect(
      open({
        fields: [title, excerpt, blocks("sections")],
        admin: { opensIn: "builder" },
      })
    ).toBe("/admin/collections/pages/42");
  });
});

describe("the two ways back to the form", () => {
  const page = { fields: [title, blocks("content")] };

  it("opens the form, read-only, for a reader who may not update the entry", () => {
    expect(open(page, { canUpdate: false, defaultLocale: "en" })).toBe(
      "/admin/collections/pages/42"
    );
  });

  it("opens the form in a language other than the default, where it may keep one text", () => {
    expect(open(page, { ...editor, locale: "ar" })).toBe(
      "/admin/collections/pages/42?locale=ar"
    );
  });

  it("opens the translation page of a document known to keep text per language", () => {
    expect(
      open({ ...page, localized: true }, { ...editor, locale: "ar" })
    ).toBe("/admin/translations/collections/pages/42?locale=ar");
    // Reading it is enough: the page shows a reader its text, read-only.
    expect(
      open(
        { ...page, localized: true },
        { canUpdate: false, defaultLocale: "en", locale: "ar" }
      )
    ).toBe("/admin/translations/collections/pages/42?locale=ar");
  });

  it("opens the form, in no language, for the default one asked for by name", () => {
    expect(
      open(
        { ...page, localized: true },
        { canUpdate: false, defaultLocale: "en", locale: "en" }
      )
    ).toBe("/admin/collections/pages/42");
  });

  it("leaves the form to decide where the site's default is not known", () => {
    expect(
      open(
        { fields: [title, excerpt], localized: true },
        { canUpdate: true, locale: "fr" }
      )
    ).toBe("/admin/collections/pages/42?locale=fr");
  });

  it("opens where the rule says for the default language", () => {
    expect(open(page, { ...editor, locale: "en" })).toBe(
      "/admin/collections/pages/42/builder?field=content"
    );
  });

  it("keeps the language on the form when the site has no default to compare", () => {
    expect(
      open({ fields: [title, excerpt] }, { canUpdate: true, locale: "fr" })
    ).toBe("/admin/collections/pages/42?locale=fr");
  });
});

describe("a reader who may not update the document", () => {
  // In no language: the document is read-only for them wherever it opens.
  const reader = { canUpdate: false, readsOnly: true, defaultLocale: "en" };
  const page = { fields: [title, blocks("content")] };
  // The same view, drawing a document read-only for readers.
  const READ_BUILDER: RegisteredDocumentView = {
    ...BUILDER,
    opensForReaders: true,
  };

  it("opens the view the rule names where it draws a document read-only for them", () => {
    views = [READ_BUILDER, REVIEW];
    expect(open(page, reader)).toBe(
      "/admin/collections/pages/42/builder?field=content"
    );
  });

  it("opens a Single there too", () => {
    views = [READ_BUILDER, REVIEW];
    expect(
      documentAddress({ kind: "single", slug: "homepage" }, page, reader, views)
    ).toBe("/admin/singles/homepage/builder?field=content");
  });

  it("still opens the form for a collection without such a field", () => {
    views = [READ_BUILDER, REVIEW];
    expect(open({ fields: [title, excerpt] }, reader)).toBe(
      "/admin/collections/pages/42"
    );
  });

  it("opens the form where the view does not say it opens for readers", () => {
    // The rule names the builder, which edits only: the form, as before.
    expect(open(page, reader)).toBe("/admin/collections/pages/42");
  });

  it("opens the form where the collection says so, whatever the view says", () => {
    views = [READ_BUILDER, REVIEW];
    expect(open({ ...page, admin: { opensIn: "form" } }, reader)).toBe(
      "/admin/collections/pages/42"
    );
  });

  it("is judged on the view the rule names, not on another that opens for readers", () => {
    // The collection opens in its review view, which edits; the builder
    // opening for readers does not make the rule pick it instead.
    views = [READ_BUILDER, REVIEW];
    expect(
      open({ ...page, admin: { opensIn: "review" } }, reader, "posts")
    ).toBe("/admin/collections/posts/42");
  });

  it("keeps the form for someone who may update only other languages", () => {
    // Not a reader: the view would open editable for them, and edit the
    // default language they may not change.
    views = [READ_BUILDER, REVIEW];
    expect(open(page, { canUpdate: false, defaultLocale: "en" })).toBe(
      "/admin/collections/pages/42"
    );
    expect(
      open(page, { canUpdate: false, readsOnly: false, defaultLocale: "en" })
    ).toBe("/admin/collections/pages/42");
  });

  it("still opens the translation page in a language other than the default", () => {
    views = [READ_BUILDER, REVIEW];
    expect(
      open({ ...page, localized: true }, { ...reader, locale: "ar" })
    ).toBe("/admin/translations/collections/pages/42?locale=ar");
  });
});

describe("a Single, by the same rule", () => {
  // A Homepage: a title and a page layout, so the builder is its main field.
  const homepage: OpenableCollection = {
    fields: [title, blocks("layout")],
  };
  // Contact details: an email first and a blocks field further down.
  const contact: OpenableCollection = {
    fields: [{ name: "email", type: "email" }, blocks("extras")],
  };
  // Opening hours: no blocks field at all.
  const hours: OpenableCollection = {
    fields: [{ name: "weekdays", type: "text" }],
  };
  const single = (
    collection: OpenableCollection | undefined,
    request: Parameters<typeof documentAddress>[2] = editor,
    slugOf = "homepage"
  ) =>
    documentAddress(
      { kind: "single", slug: slugOf },
      collection,
      request,
      views
    );

  it("opens in the builder, on its main field, when the builder is its main field", () => {
    expect(single(homepage)).toBe(
      "/admin/singles/homepage/builder?field=layout"
    );
  });

  it("opens in the builder when its blocks field comes after others", () => {
    expect(single(contact, editor, "contact")).toBe(
      "/admin/singles/contact/builder?field=extras"
    );
  });

  it("opens in the builder on the field it names, of two", () => {
    expect(
      single(
        {
          fields: [
            blocks("top"),
            { name: "email", type: "email" },
            blocks("extras"),
          ],
          admin: { mainField: "extras" },
        },
        editor,
        "contact"
      )
    ).toBe("/admin/singles/contact/builder?field=extras");
  });

  it("opens as its form when it has no blocks field", () => {
    expect(single(hours, editor, "hours")).toBe("/admin/singles/hours");
  });

  it("opens the form, read-only, for a reader who may not update it", () => {
    expect(single(homepage, { canUpdate: false, defaultLocale: "en" })).toBe(
      "/admin/singles/homepage"
    );
  });

  it("opens the form in a language other than the default, where it may keep one text", () => {
    expect(single(homepage, { ...editor, locale: "ar" })).toBe(
      "/admin/singles/homepage?locale=ar"
    );
  });

  it("opens the translation page of one that keeps text per language", () => {
    expect(
      single({ ...homepage, localized: true }, { ...editor, locale: "ar" })
    ).toBe("/admin/translations/singles/homepage?locale=ar");
  });

  it("opens the form when it says so, whatever its main field", () => {
    expect(single({ ...homepage, admin: { opensIn: "form" } })).toBe(
      "/admin/singles/homepage"
    );
  });

  it("opens where it says, on its first field of the view's type", () => {
    expect(
      single(
        {
          ...hours,
          fields: [...(hours.fields ?? []), blocks("extras")],
          admin: { opensIn: "builder" },
        },
        editor,
        "hours"
      )
    ).toBe("/admin/singles/hours/builder?field=extras");
  });

  it("never opens in a view declared on a collection of the same slug", () => {
    // `views[slug]` declares a collection's view; a Single sharing the slug
    // has none of it, so naming it leaves the Single as its form.
    views = [BUILDER, { ...REVIEW, slug: "homepage" }];
    expect(single({ ...homepage, admin: { opensIn: "review" } })).toBe(
      "/admin/singles/homepage"
    );
  });

  it("opens as its form while the Single is not known, carrying its language", () => {
    expect(single(undefined)).toBe("/admin/singles/homepage");
    expect(single(undefined, { ...editor, locale: "ar" })).toBe(
      "/admin/singles/homepage?locale=ar"
    );
  });

  it("opens as its form while the builder is not published (its plugin is off)", () => {
    views = [];
    expect(single(homepage)).toBe("/admin/singles/homepage");
  });
});

describe("documentOpeningView", () => {
  // The same reading the links act on, asked by a view about its own
  // collection: each case pairs with the address a row would open.
  it("is the view a page's main field opens in", () => {
    const pages = { fields: [title, blocks("content")] };
    expect(
      documentOpeningView({ kind: "collection", slug: "pages" }, pages, views)
    ).toBe(BUILDER);
    expect(open(pages)).toBe(
      "/admin/collections/pages/42/builder?field=content"
    );
  });

  it("is none for a collection that says the form, whatever its main field", () => {
    const pages = {
      fields: [title, blocks("content")],
      admin: { opensIn: "form" },
    };
    expect(
      documentOpeningView({ kind: "collection", slug: "pages" }, pages, views)
    ).toBeUndefined();
  });

  it("is the view for a post, whose blocks field comes after an excerpt", () => {
    expect(
      documentOpeningView(
        { kind: "collection", slug: "posts" },
        { fields: [title, excerpt, blocks("sections")] },
        views
      )
    ).toBe(BUILDER);
  });

  it("is none for a collection without a blocks field", () => {
    expect(
      documentOpeningView(
        { kind: "collection", slug: "categories" },
        { fields: [title, excerpt] },
        views
      )
    ).toBeUndefined();
  });

  it("is the view a collection names, a view declared on it included", () => {
    expect(
      documentOpeningView(
        { kind: "collection", slug: "posts" },
        { fields: [title, excerpt], admin: { opensIn: "review" } },
        views
      )
    ).toBe(REVIEW);
  });

  it("is none while the view is not published (its plugin is off)", () => {
    views = [];
    expect(
      documentOpeningView(
        { kind: "collection", slug: "pages" },
        { fields: [title, blocks("content")] },
        views
      )
    ).toBeUndefined();
  });

  it("is the view a Single's main field opens in, and never a collection's own view of its slug", () => {
    const homepage = { fields: [title, blocks("layout")] };
    expect(
      documentOpeningView({ kind: "single", slug: "homepage" }, homepage, views)
    ).toBe(BUILDER);
    views = [BUILDER, { ...REVIEW, slug: "homepage" }];
    expect(
      documentOpeningView(
        { kind: "single", slug: "homepage" },
        { ...homepage, admin: { opensIn: "review" } },
        views
      )
    ).toBeUndefined();
  });
});

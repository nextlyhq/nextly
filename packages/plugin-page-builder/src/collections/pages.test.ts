/**
 * What the `pages` collection is made of, and what it deliberately is not.
 *
 * The absences here are the point, so each is paired with a positive control on
 * the same read: an assertion that a field is missing is satisfied just as well
 * by a collection with no fields at all.
 */
import { describe, expect, it } from "vitest";

import { ROLE_RIGHTS } from "../fields/role-rights";
import { pagesOptions } from "../plugin-definition/options";
import { pageBuilder } from "../plugin";
import { resolveSiteStyle } from "../site-style";

import { pagesCollection } from "./pages";

/**
 * The custom-CSS field and its permission were removed rather than fixed.
 *
 * Nothing rendered what the field stored and nothing sanitised it, while a
 * permission sat in front of it implying otherwise. These pin the removal,
 * because the failure mode of reinstating it is silent: the field would store
 * author-written CSS again and still reach no page, and the permission would
 * reappear in the admin's matrix as though it protected something.
 */
describe("pages carries no custom CSS surface", () => {
  const fieldNames = () =>
    (pagesCollection().fields as { name?: string }[]).map(f => f.name);

  it("declares no customCss field", () => {
    // The control: the collection does have fields, so the absence below is
    // about this one rather than about an empty list.
    expect(fieldNames()).toContain("content");
    expect(fieldNames()).not.toContain("customCss");
  });

  it("declares no custom CSS permission; each it declares is one a route reads", () => {
    // A permission nothing consults grants nothing when held and prevents
    // nothing when withheld, while still being offered to an administrator to
    // assign. So the declared list is exactly the permissions something reads:
    // `manage-page-builder-site`, demanded by the site's header and footer
    // defaults (`/site/parts`),
    // `lock-page-builder-shared-styles`, demanded by the shared-style lock, and
    // `manage-template-routing`, asked by the template address field's rules
    // and the template action (`templates/template-routing.test.ts`,
    // `templates/template-actions-route.test.ts`); and the six page editor
    // permissions, asked by the blocks field's judgement of every write
    // (`__tests__/role-rights.integration.test.ts`).
    const declared = pageBuilder().contributes?.permissions ?? [];
    expect(
      declared.map(permission => `${permission.action}-${permission.resource}`)
    ).toEqual([
      "manage-page-builder-site",
      "lock-page-builder-shared-styles",
      "manage-template-routing",
      ...Object.values(ROLE_RIGHTS).map(
        right => `${right.action}-${right.resource}`
      ),
    ]);
    const routes = pageBuilder().contributes?.routes ?? [];
    const route = (suffix: string) =>
      routes.find(candidate => candidate.path.endsWith(suffix));
    expect(route("/site/parts")?.requiredPermission).toBe(
      "manage-page-builder-site"
    );
    expect(route("/shared-styles/lock")?.requiredPermission).toBe(
      "lock-page-builder-shared-styles"
    );
  });
});

/**
 * Saving and publishing are two acts on a page, as they are on the components
 * and Layouts a page is built from.
 *
 * `status: true` alone resolves to a history-only collection, where a save to a
 * published page goes live at once. A page embedding a header would then
 * publish two different ways on one screen: its own edits on save, and the
 * header's only when the header is published.
 */
describe("pages separates saving from publishing", () => {
  it("keeps a working draft beside the published row", () => {
    const collection = pagesCollection() as {
      status?: boolean;
      versions?: { drafts?: boolean };
    };

    expect(collection.status).toBe(true);
    expect(collection.versions?.drafts).toBe(true);
  });
});

/**
 * How an entry is edited is decided by the FIELD, not per entry.
 *
 * Asserted on the collection rather than through the admin, because what this
 * guards is structural: the retired switch stored a UI preference as a column
 * and left a second content field beside it. Both are visible here, and neither
 * is something an admin-rendering test would have reported.
 */
describe("pages is built from blocks", () => {
  const fieldsOf = () =>
    pagesCollection().fields as { name?: string; type?: string }[];

  it("carries a blocks field for the page body", () => {
    // The positive control for the two absences below: each of them is
    // satisfied by a collection with no fields at all, and this is the
    // assertion that separates those cases.
    const content = fieldsOf().find(f => f.name === "content");
    expect(content?.type).toBe("blocks");
  });

  it("stores no editor-mode preference", () => {
    // `editorMode` was a real column, so it travelled in API responses and
    // exports and could be written by anything holding the entry.
    expect(fieldsOf().map(f => f.name)).not.toContain("editorMode");
  });

  it("offers no second content field to diverge from the blocks one", () => {
    // Both arms of the retired choice persisted at once — what hid one was
    // `admin.condition`, which reaches the admin form and nothing else — so an
    // entry could hold a block document AND rich text with one of them unread.
    expect(fieldsOf().map(f => f.name)).not.toContain("body");
  });
});

describe("where a page previews", () => {
  // Declared only when the host passes a path, and the reason is an interaction
  // between two behaviours: minting a preview link REFUSES when a collection
  // declares no preview URL. Without a declaration an editor is told a developer
  // must configure one; with a defaulted declaration the mint succeeds and the
  // reviewer gets a 404 that looks like an expired link. A default would
  // therefore make an installation that has mounted no preview route strictly
  // worse off than declaring nothing.
  it("declares no preview until the host supplies a path", () => {
    expect(pagesCollection().admin?.preview).toBeUndefined();
  });

  it("declares one once the host supplies a path", () => {
    const preview = pagesCollection({ previewPath: "/{slug}" }).admin?.preview;

    expect(typeof preview?.url).toBe("function");
  });

  it("serves a host that mounted its pages at the root", () => {
    const url = pagesCollection({ previewPath: "/{slug}" }).admin?.preview?.url;

    expect(url?.({ slug: "about" })).toBe("/about");
  });

  it("serves a host that mounted its pages under a prefix", () => {
    const url = pagesCollection({ previewPath: "/blocks/{slug}" }).admin
      ?.preview?.url;

    expect(url?.({ slug: "about" })).toBe("/blocks/about");
  });

  // An entry without a slug yet is not previewable, and becomes so once it has
  // one. `null` is how the resolver is told that rather than building a URL with
  // a hole in it.
  it("declines an entry whose slug is not filled in yet", () => {
    const url = pagesCollection({ previewPath: "/{slug}" }).admin?.preview?.url;

    expect(url?.({})).toBeNull();
  });

  it("carries a viewport declaration onto the preview it declares", () => {
    /*
     * The gap this closes: the helper that reads a site's breakpoints existed
     * and was exported, but nothing in the standard `pageBuilder()` flow could
     * hand it to this collection — so the primary page-builder workflow offered
     * no presets while the feature read as shipped.
     */
    const declared = [{ label: "Tablet", width: 1024 }];
    const preview = pagesCollection({
      previewPath: "/{slug}",
      breakpoints: declared,
    }).admin?.preview;

    expect(preview?.breakpoints).toBe(declared);
  });

  it("has NO breakpoints key when none was supplied", () => {
    /*
     * Absent rather than `undefined`, because `resolvePreviewViewports` reads
     * an absent declaration as "offer nothing" — and a key present but empty is
     * how a declaration that failed would look if this ever started catching
     * one.
     */
    const preview = pagesCollection({ previewPath: "/{slug}" }).admin?.preview;

    expect(preview).not.toBeUndefined();
    expect("breakpoints" in (preview as object)).toBe(false);
  });

  it("keeps the segments of a page's path, and escapes a slug that would otherwise change it", () => {
    const url = pagesCollection({ previewPath: "/{slug}" }).admin?.preview?.url;

    // The slug is a path (`db.slugPaths`), so a page's own segments stay.
    expect(url?.({ slug: "docs/install" })).toBe("/docs/install");
    // Anything that would leave the template, or end the path, is encoded.
    expect(url?.({ slug: "../admin" })).toBe("/..%2Fadmin");
    expect(url?.({ slug: "a?b#c" })).toBe("/a%3Fb%23c");
  });
});

describe("where a published page is served", () => {
  // The address every reader names (its canonical link, the sitemap, the
  // site-wide record of who holds each address) is the one its claims hold
  // and the content route serves: the host's preview path, else the slug at
  // the site root. Unlike the preview, a default is safe here: it names where
  // the page already is, and mints nothing a reviewer could follow.
  const addressOf = (pagePreviewPath?: string) =>
    pagesCollection(
      pagesOptions(
        pagePreviewPath === undefined ? {} : { pagePreviewPath },
        resolveSiteStyle(undefined),
        undefined
      )
    );

  it("is the slug at the site root where the host names no path", () => {
    const pages = addressOf();
    expect(pages.publicAddress).toBe("/{slug}");
    // The control: a page is the site's content, so the address is read.
    expect(pages.siteContent).toBe(true);
    // Still no preview: the address declares where a page is, not that the
    // host mounted a preview route.
    expect(pages.admin?.preview).toBeUndefined();
  });

  it("is the host's path where it names one", () => {
    expect(addressOf("/blocks/{slug}").publicAddress).toBe("/blocks/{slug}");
  });

  it("declares none when built with no address", () => {
    expect(pagesCollection().publicAddress).toBeUndefined();
  });
});

describe("pages keep their header and footer to their own choices", () => {
  it("holds no header & footer set and no switch, and hides each part's choice", () => {
    // The parts' rows write the four fields together; a form drawing one raw
    // would let an author set a part's component and its None apart.
    const fields = pagesCollection().fields as {
      name?: string;
      admin?: { hidden?: boolean };
    }[];
    const names = fields.map(field => field.name);
    expect(names).not.toContain("layout");
    expect(names).not.toContain("noHeaderFooter");
    for (const name of ["header", "noHeader", "footer", "noFooter"]) {
      expect(fields.find(field => field.name === name)?.admin?.hidden).toBe(
        true
      );
    }
  });
});

/**
 * Pages are the site's own content, so a plugin extending every content type
 * (an SEO plugin adding its fields) reaches them; the plugin's other
 * collections, such as its components, are not marked and are left alone.
 */
describe("pages are marked as the site's content", () => {
  it("marks pages, and only pages, among the collections the plugin adds", () => {
    const marked = (pageBuilder().contributes?.collections ?? [])
      .filter(collection => collection.siteContent === true)
      .map(collection => collection.slug);
    expect(marked).toEqual(["pages"]);
  });
});

describe("a page's title is text, judged by the one title rule", () => {
  type TitleHook = (hook: {
    operation: string;
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
  }) => unknown;
  /** The collection's own judge of a title, as core runs it before a write. */
  const titleHook = (): TitleHook => {
    const hooks = pagesCollection().hooks?.beforeValidate ?? [];
    expect(hooks).toHaveLength(1);
    return hooks[0] as unknown as TitleHook;
  };
  /** The issue a refused write is refused with. */
  const refusalOf = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return (error as { publicData?: unknown }).publicData;
    }
    return undefined;
  };
  const urdu = "ہمارے بارے میں";

  it("accepts any text, as typed: markup-looking, symbols, Urdu, 200 emoji", () => {
    const judge = titleHook();
    for (const title of [
      "Why <h1> matters",
      "########",
      urdu,
      "\u{1F680}".repeat(200),
    ]) {
      const data = { title };
      expect(refusalOf(() => judge({ operation: "create", data }))).toBe(
        undefined
      );
      // Kept as typed: the judge changes nothing it is handed.
      expect(data.title).toBe(title);
    }
  });

  it("refuses 201 characters, and a title of zero-width characters, on title, on a draft too", () => {
    const judge = titleHook();
    const cases = [
      ["t".repeat(201), "Title must be 200 characters or less."],
      ["\u{1F680}".repeat(201), "Title must be 200 characters or less."],
      ["​⁠﻿", "Give the page a title."],
      // A byte-order mark alone, which trim() drops as if it were a space.
      ["\uFEFF", "Give the page a title."],
    ] as const;
    for (const [title, message] of cases) {
      for (const operation of ["create", "update"]) {
        expect(
          refusalOf(() =>
            judge({
              operation,
              data: { title },
              originalData: { title: "About" },
            })
          )
        ).toEqual({
          errors: [expect.objectContaining({ path: "title", message })],
        });
      }
    }
  });

  it("lets a draft be untitled, and refuses a blank title only where the page is left published", () => {
    const judge = titleHook();
    const needed = {
      errors: [
        expect.objectContaining({
          path: "title",
          message: "Give the page a title.",
        }),
      ],
    };
    for (const title of ["", "   "]) {
      // A draft: made, or saved, untitled.
      expect(
        refusalOf(() => judge({ operation: "create", data: { title } }))
      ).toBe(undefined);
      expect(
        refusalOf(() =>
          judge({
            operation: "update",
            data: { title },
            originalData: { title: "About", status: "draft" },
          })
        )
      ).toBe(undefined);
      // Published as it is made, published by the save, or a published
      // page saved untitled: refused on title.
      expect(
        refusalOf(() =>
          judge({ operation: "create", data: { title, status: "published" } })
        )
      ).toEqual(needed);
      expect(
        refusalOf(() =>
          judge({
            operation: "update",
            data: { title, status: "published" },
            originalData: { title: "About", status: "draft" },
          })
        )
      ).toEqual(needed);
      expect(
        refusalOf(() =>
          judge({
            operation: "update",
            data: { title },
            originalData: { title: "About", status: "published" },
          })
        )
      ).toEqual(needed);
      // An untitled draft published without sending its title.
      expect(
        refusalOf(() =>
          judge({
            operation: "update",
            data: { status: "published" },
            originalData: { title, status: "draft" },
          })
        )
      ).toEqual(needed);
    }
  });

  it("keeps a stored title over the limit through a save that leaves it as it is", () => {
    const judge = titleHook();
    const long = "t".repeat(240);
    // The rest of the page changes; the title is sent back unchanged.
    expect(
      refusalOf(() =>
        judge({
          operation: "update",
          data: { title: long, slug: "moved" },
          originalData: { title: long },
        })
      )
    ).toBe(undefined);
    // The control: changing that title meets the rule.
    expect(
      refusalOf(() =>
        judge({
          operation: "update",
          data: { title: `${long}!` },
          originalData: { title: long },
        })
      )
    ).toEqual({
      errors: [expect.objectContaining({ path: "title" })],
    });
  });

  it("counts a title as it reads, without the spaces around it", () => {
    const judge = titleHook();
    expect(
      refusalOf(() =>
        judge({ operation: "create", data: { title: ` ${"t".repeat(200)} ` } })
      )
    ).toBe(undefined);
  });

  it("leaves a write that sends no title alone", () => {
    expect(
      refusalOf(() => titleHook()({ operation: "update", data: { slug: "a" } }))
    ).toBe(undefined);
  });

  it("refuses a title its column can't hold, counted in code points, in plain words", () => {
    const validate = (holds: number | undefined) => {
      const field = (
        pagesCollection({ titleColumnHolds: () => holds }).fields as {
          name?: string;
          validate?: (value: unknown) => unknown;
        }[]
      ).find(candidate => candidate.name === "title");
      return (value: unknown) => field?.validate?.(value);
    };
    // 200 characters as people see them, 400 code points: a letter with its mark each.
    const marked = "کِ".repeat(200);
    expect(validate(255)(marked)).toBe(
      "This title is too long to save. Shorten it."
    );
    // Within the column, and where the column holds any length.
    expect(validate(255)("ک".repeat(255))).toBe(true);
    expect(validate(undefined)(marked)).toBe(true);
  });
});

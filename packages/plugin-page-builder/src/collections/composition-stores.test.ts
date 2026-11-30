/**
 * What the three composition stores are made of, and that the plugin serves
 * them.
 *
 * Every assertion here is written against the failure it is meant to catch
 * rather than against the happy shape, because the plausible broken versions
 * of these collections all LOAD. A blocks field with no `kinds` option accepts
 * page documents and refuses the pattern it exists to hold; a collection that
 * declares `status` without `versions` publishes on save; a collection built
 * and never contributed is simply absent at boot. None of those throws, and a
 * test that only asserted a field list would pass on all three.
 */
import { describe, expect, it } from "vitest";

import { REUSE_FAMILY_WORDS } from "@nextlyhq/builder";

import { SAVED_SECTION_SIZES } from "../saved-section-sizes";
import { PATTERN_GRANULARITIES } from "../library-contract";
import { pageBuilder } from "../plugin";

import { LAYOUT_AREAS } from "./areas";
import { COMPONENTS_SLUG, componentsCollection } from "./components";
import { LAYOUTS_SLUG, layoutsCollection } from "./layouts";
import { pagesCollection } from "./pages";
import { PATTERNS_SLUG, patternsCollection } from "./patterns";
import { TEMPLATES_SLUG, templatesCollection } from "./templates";

/** A field as the collection config carries it, before any narrowing. */
interface DeclaredField {
  name?: string;
  type?: string;
  required?: boolean;
  unique?: boolean;
  options?: { value?: string }[];
  relationTo?: string | string[];
  fields?: DeclaredField[];
  blocks?: { kinds?: string[] };
  validate?: (
    value: unknown,
    args: { data: Record<string, unknown>; req: unknown }
  ) => string | true;
}

/** Every collection the plugin contributes, by slug. */
function contributedBySlug(): Map<string, { slug: string }> {
  const contributed = (pageBuilder().contributes?.collections ?? []) as {
    slug: string;
  }[];
  return new Map(contributed.map(collection => [collection.slug, collection]));
}

const fieldsOf = (collection: { fields: unknown }): DeclaredField[] =>
  collection.fields as DeclaredField[];

const named = (
  fields: DeclaredField[],
  name: string
): DeclaredField | undefined => fields.find(field => field.name === name);

describe("the composition stores reach a running site", () => {
  it("contributes patterns, components and layouts", () => {
    const bySlug = contributedBySlug();

    // The control: `pages` has always been contributed, so the three
    // assertions below are about these collections rather than about a
    // contributions list that is empty or unreadable.
    expect(bySlug.has("pages")).toBe(true);

    expect(bySlug.has(PATTERNS_SLUG)).toBe(true);
    expect(bySlug.has(COMPONENTS_SLUG)).toBe(true);
    expect(bySlug.has(LAYOUTS_SLUG)).toBe(true);
  });

  it("names the collection each entry points at, rather than spelling it", () => {
    const menu = (pageBuilder().contributes?.admin?.menu ?? []) as {
      label?: string;
      collection?: string;
    }[];
    const entry = (label: string) => menu.find(item => item.label === label);

    // Naming the collection is what makes the destination and the read gate
    // follow a host's `.rename()`. An entry that spelled the slug into `to`
    // and into `requiredPermission` would look identical on an installation
    // that renamed nothing, and would send readers to a list that does not
    // exist on one that did. Core resolves both; asserted there.
    expect(entry("Saved sections")?.collection).toBe(PATTERNS_SLUG);
    expect(entry("Components")?.collection).toBe(COMPONENTS_SLUG);
    expect(entry("Header & footer")?.collection).toBe(LAYOUTS_SLUG);

    // The control, and the reason the three above are not simply "every entry
    // names a collection": Pages deliberately names none, so it keeps the
    // ungated front door it has always had.
    expect(entry("Pages")?.collection).toBeUndefined();
  });
});

describe("each document store accepts only its own kind", () => {
  // The failure this catches is silent at declaration time and loud much
  // later: the blocks field defaults its `kinds` to `["page"]`, so a store
  // that forgot to name its kind refuses the first document written to it —
  // at the field validator, on a save the author has no reason to expect to
  // fail.
  // The kind comes before the factory so the two `%s` in the title take the
  // two strings. Positional interpolation reads the arguments in order, so a
  // factory in second place puts its whole source into the test's name — which
  // still passes and still fails, unreadably, and is only visible when
  // something reports a failure BY NAME.
  it.each([
    ["patterns", "pattern", patternsCollection],
    ["components", "component", componentsCollection],
  ])("%s stores %s documents", (_label, kind, build) => {
    const content = named(fieldsOf(build()), "content");

    // The control for the kinds assertion: a `content` field of the wrong
    // type, or none at all, would satisfy an assertion about `kinds` being
    // absent just as well as a correct field would.
    expect(content?.type).toBe("blocks");
    expect(content?.blocks?.kinds).toEqual([kind]);
  });

  it("layouts holds references rather than a document", () => {
    // A Layout is a set of pointers, so offering it a canvas would offer an
    // editor for content it does not have.
    expect(
      fieldsOf(layoutsCollection()).map(field => field.type)
    ).not.toContain("blocks");
  });
});

describe("every store separates saving from publishing", () => {
  // `status: true` alone resolves to a history-only collection: a save to a
  // published row goes live immediately. That is a defensible shape and it is
  // not this one — a component edit reaches every page carrying it, so the
  // draft split is what lets an author rework a header without shipping the
  // work in progress.
  it.each([
    ["patterns", patternsCollection],
    ["components", componentsCollection],
    ["layouts", layoutsCollection],
  ])("%s carries a working draft", (_label, build) => {
    const collection = build() as {
      status?: boolean;
      versions?: { drafts?: boolean };
    };

    expect(collection.status).toBe(true);
    expect(collection.versions?.drafts).toBe(true);
  });
});

describe("a Layout points at real components", () => {
  const areasField = () => named(fieldsOf(layoutsCollection()), "areas");

  it("names each area's component as a relationship to the components store", () => {
    const rowFields = areasField()?.fields ?? [];

    // Derived from the components collection rather than compared against the
    // string "components": a relationship pointing at a slug nothing declares
    // resolves to nothing, and a hand-written literal here would keep agreeing
    // with itself after the collection was renamed.
    expect(named(rowFields, "component")?.relationTo).toBe(
      componentsCollection().slug
    );
    expect(named(rowFields, "component")?.required).toBe(true);
  });

  it("holds areas as rows, so a new area costs no column", () => {
    // The shape is the claim: a `header` field beside a `footer` field would
    // pass every other assertion in this file and make the third area a
    // migration.
    expect(areasField()?.type).toBe("repeater");
    expect(
      fieldsOf(layoutsCollection()).map(field => field.name)
    ).not.toContain("header");
  });

  it("draws the rows as a Header picker and a Footer picker, named Header & footer, never Areas", () => {
    // The stored rows stay as above; only the form's control changes.
    const field = areasField() as
      | (DeclaredField & {
          label?: string;
          admin?: { component?: string };
        })
      | undefined;
    expect(field?.label).toBe("Header & footer");
    expect(field?.admin?.component).toBe(
      "@nextlyhq/plugin-page-builder/admin#LayoutAreasField"
    );
  });
});

describe("the area vocabulary is declared once", () => {
  const optionValues = (field: DeclaredField | undefined) =>
    (field?.options ?? []).map(option => option.value);

  it("offers the same areas on a Layout row and on a component", () => {
    const rowArea = named(
      named(fieldsOf(layoutsCollection()), "areas")?.fields ?? [],
      "area"
    );
    const componentArea = named(fieldsOf(componentsCollection()), "area");

    // Both are compared against the shared list rather than against each
    // other. Two fields that agree prove they were written together; agreeing
    // with the declaration is what survives one of them being edited alone,
    // which is the divergence that empties a picker with nothing reporting it.
    expect(optionValues(rowArea)).toEqual([...LAYOUT_AREAS]);
    expect(optionValues(componentArea)).toEqual([...LAYOUT_AREAS]);
  });
});

describe("a name identifies one row", () => {
  it.each([
    ["patterns", patternsCollection],
    ["components", componentsCollection],
    ["layouts", layoutsCollection],
  ])("%s requires a unique slug", (_label, build) => {
    const slug = named(fieldsOf(build()), "slug");

    expect(slug?.required).toBe(true);
    expect(slug?.unique).toBe(true);
  });
});

describe("a Layout fills each area once", () => {
  const validateAreas = () => {
    const areas = named(fieldsOf(layoutsCollection()), "areas");
    return areas?.validate;
  };

  it("refuses two rows claiming the same area", () => {
    // Not a cosmetic rule. An area is a POSITION, and the resolver reads the
    // rows to decide what wraps a page: two `header` rows leave it picking
    // whichever it reaches first, so the same Layout renders a different page
    // depending on iteration order. The refusal has to happen at the write —
    // once stored, nothing downstream can tell which row the author meant.
    expect(
      validateAreas()?.(
        [
          { area: "header", component: "a" },
          { area: "header", component: "b" },
        ],
        { data: {}, req: {} }
      )
    ).toBe("The header is chosen twice");
  });

  it("accepts one row per area", () => {
    // The control. A validator that refused everything would satisfy the
    // assertion above while making every Layout unsaveable.
    expect(
      validateAreas()?.(
        [
          { area: "header", component: "a" },
          { area: "footer", component: "b" },
        ],
        { data: {}, req: {} }
      )
    ).toBe(true);
  });

  it("says nothing about rows whose area is still unset", () => {
    // Mid-edit: a row added and not yet filled in. Two of them are not two
    // claims on one area, and reporting a collision here would refuse a save
    // for a reason the author cannot act on. The `required` on that select is
    // what speaks to an empty area.
    expect(
      validateAreas()?.([{ component: "a" }, { component: "b" }], {
        data: {},
        req: {},
      })
    ).toBe(true);
  });
});

describe("a published pattern can always be classified", () => {
  it("requires a granularity", () => {
    // The browser reads granularity to decide whether a pattern is offered as
    // something to insert or as a way to start a page. Optional, it saves and
    // publishes as null, and the row is then valid, offered nowhere, and
    // indistinguishable from one whose author simply has not answered.
    expect(named(fieldsOf(patternsCollection()), "granularity")?.required).toBe(
      true
    );
  });

  it("keeps every stored size valid, each named as the save dialog names it, never by its stored value", () => {
    const field = named(fieldsOf(patternsCollection()), "granularity") as
      | (DeclaredField & {
          options?: { value?: string; label?: string }[];
          admin?: { component?: string };
        })
      | undefined;
    // All four stored values stay options, so a stored page saves unchanged.
    expect(field?.options?.map(option => option.value)).toEqual([
      ...PATTERN_GRANULARITIES,
    ]);
    expect(field?.options?.map(option => option.label)).toEqual(
      PATTERN_GRANULARITIES.map(value => SAVED_SECTION_SIZES[value].label)
    );
    expect(field?.options?.map(option => option.label)).toEqual([
      "One block",
      "A few blocks",
      "A full-width band",
      "A whole page",
    ]);
    // The form's control offers the dialog's three, and a stored page only
    // to the row holding it.
    expect(field?.admin?.component).toBe(
      "@nextlyhq/plugin-page-builder/admin#SavedSectionSizeField"
    );
  });
});

describe("exactly one navigation source claims each store", () => {
  // Asserted as the OUTCOME rather than as the setting that produces it. The
  // first version of this test asserted `isPlugin: true` — the lever — and
  // passed while the stores were still listed twice, because opting into
  // `DynamicPluginNav` moved the duplicate into the Plugins section instead of
  // removing it. Both automatic sources have to be named for the assertion to
  // mean anything.
  it.each([
    ["patterns", PATTERNS_SLUG, patternsCollection],
    ["components", COMPONENTS_SLUG, componentsCollection],
    ["layouts", LAYOUTS_SLUG, layoutsCollection],
  ])(
    "%s is offered by the plugin menu and by nothing else",
    (_l, slug, build) => {
      const collection = build() as {
        admin?: { hidden?: boolean; isPlugin?: boolean };
      };

      // Source 1 — the Collections listing. `isInCollectionsSection` (admin
      // `lib/sidebar-landing`) admits every collection that is not hidden and
      // claims no sidebar group.
      expect(collection.admin?.hidden).toBe(true);

      // Source 2 — `DynamicPluginNav`, which lists every `isPlugin` collection
      // and which `SidebarNavigation` renders immediately above this plugin's
      // own menu. Opting in puts both copies in ONE section, side by side.
      expect(collection.admin?.isPlugin).toBeUndefined();

      // Source 3 — the plugin's own menu, which is the one that should claim it,
      // once. Two entries naming one store would satisfy both assertions above
      // and still show the author two links.
      const menu = (pageBuilder().contributes?.admin?.menu ?? []) as {
        collection?: string;
      }[];
      expect(menu.filter(item => item.collection === slug)).toHaveLength(1);
    }
  );
});

describe("exactly one navigation source claims Pages", () => {
  // Pages is the case the store assertions above do not cover, and it was the
  // one being listed twice. It is an ordinary collection that happens to
  // declare a `blocks` field, so the Collections listing is where it belongs —
  // with the rest of an author's content — and this plugin's menu holds the
  // pieces pages are built FROM.
  //
  // Asserted as the OUTCOME, for the reason the store block gives: the levers
  // are three separate settings and satisfying any two of them still shows the
  // author one screen under two names.
  it("is offered by the Collections listing", () => {
    const collection = pagesCollection() as {
      admin?: { hidden?: boolean; sidebarGroup?: string };
    };

    // `isInCollectionsSection` admits a collection that is not hidden and
    // claims no sidebar group. Both halves, since either one would exclude it.
    expect(collection.admin?.hidden).not.toBe(true);
    expect(collection.admin?.sidebarGroup).toBeUndefined();
  });

  it("is not also offered by the plugin-collection nav", () => {
    const collection = pagesCollection() as { admin?: { isPlugin?: boolean } };
    expect(collection.admin?.isPlugin).toBeUndefined();
  });

  it("is not also offered by this plugin's own menu", () => {
    const menu = (pageBuilder().contributes?.admin?.menu ?? []) as {
      label?: string;
      to?: string;
      collection?: string;
    }[];

    expect(
      menu.filter(
        item =>
          item.collection === "pages" ||
          item.to === "/admin/collections/pages" ||
          item.label === "Pages"
      )
    ).toEqual([]);

    // The control. Without it an empty menu — or one this test could not read
    // — satisfies the assertion above while saying nothing.
    expect(menu.map(item => item.collection)).toEqual([
      PATTERNS_SLUG,
      COMPONENTS_SLUG,
      LAYOUTS_SLUG,
      TEMPLATES_SLUG,
      // The bindings report and the Fonts page, pages rather than
      // collections.
      undefined,
      undefined,
    ]);
  });
});

describe("a Layout row names no variant", () => {
  it("offers no variant field", () => {
    // A component has no variants: nothing declares them, no registry lists
    // them, and the components collection carries no such field. A free-text
    // `variant` would accept every string and validate against none, and a
    // resolver could not tell one that was never built from a typo.
    const rowFields =
      named(fieldsOf(layoutsCollection()), "areas")?.fields ?? [];

    // The control: the row does carry the fields it is supposed to, so this
    // is an assertion about `variant` rather than about an empty row.
    expect(rowFields.map(field => field.name)).toEqual(["area", "component"]);
  });
});

describe("each library's list says its family under its name", () => {
  it("says Linked on Components, Header & footer and Collection templates, and Copy on Saved sections", () => {
    const description = (config: unknown) =>
      (config as { description?: string }).description;
    expect(description(componentsCollection())).toBe(
      REUSE_FAMILY_WORDS.componentsLine
    );
    expect(description(layoutsCollection())).toBe(REUSE_FAMILY_WORDS.linkedTip);
    expect(description(templatesCollection())).toBe(
      REUSE_FAMILY_WORDS.linkedTip
    );
    expect(description(patternsCollection())).toBe(REUSE_FAMILY_WORDS.copyTip);
  });
});

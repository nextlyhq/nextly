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

import { SAVED_SECTION_SIZES } from "../saved-section-sizes";
import { PATTERN_GRANULARITIES } from "../library-contract";
import { pageBuilder } from "../plugin";

import { LAYOUT_AREAS } from "./areas";
import { COMPONENTS_SLUG, componentsCollection } from "./components";
import { pagesCollection } from "./pages";
import { PATTERNS_SLUG, patternsCollection } from "./patterns";
import { TEMPLATES_SLUG } from "./templates";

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
  it("contributes patterns and components, and no header & footer sets", () => {
    const bySlug = contributedBySlug();

    // The control: `pages` has always been contributed, so the three
    // assertions below are about these collections rather than about a
    // contributions list that is empty or unreadable.
    expect(bySlug.has("pages")).toBe(true);

    expect(bySlug.has(PATTERNS_SLUG)).toBe(true);
    expect(bySlug.has(COMPONENTS_SLUG)).toBe(true);
    // The sets were dropped, storage and all.
    expect(bySlug.has("layouts")).toBe(false);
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
    expect(entry("Sections")?.collection).toBe(PATTERNS_SLUG);
    expect(entry("Components")?.collection).toBe(COMPONENTS_SLUG);
    // Headers and footers are components: no entry of their own.
    expect(menu.some(item => item.collection === "layouts")).toBe(false);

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
  ])("%s carries a working draft", (_label, build) => {
    const collection = build() as {
      status?: boolean;
      versions?: { drafts?: boolean };
    };

    expect(collection.status).toBe(true);
    expect(collection.versions?.drafts).toBe(true);
  });
});

describe("the area vocabulary is declared once", () => {
  const optionValues = (field: DeclaredField | undefined) =>
    (field?.options ?? []).map(option => option.value);

  it("offers the shared areas on a component", () => {
    const componentArea = named(fieldsOf(componentsCollection()), "area");

    // Compared against the shared list, which is what survives the field
    // being edited alone.
    expect(optionValues(componentArea)).toEqual([...LAYOUT_AREAS]);
  });
});

describe("a name identifies one row", () => {
  it.each([
    ["patterns", patternsCollection],
    ["components", componentsCollection],
  ])("%s requires a unique slug", (_label, build) => {
    const slug = named(fieldsOf(build()), "slug");

    expect(slug?.required).toBe(true);
    expect(slug?.unique).toBe(true);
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
    // — satisfies the assertion above while saying nothing. In the menu's
    // order: Components (headers and footers among them), Sections and
    // Collection templates, then the pages.
    expect(menu.map(item => item.collection)).toEqual([
      COMPONENTS_SLUG,
      PATTERNS_SLUG,
      TEMPLATES_SLUG,
      // Settings and the bindings report, pages rather than collections.
      // Fonts is a tab of Settings, so it has no menu item of its own.
      undefined,
      undefined,
    ]);
    // Each of those pages is the plugin's own, none of them Pages.
    expect(
      menu
        .filter(item => item.collection === undefined)
        .every(item =>
          item.to?.startsWith("/admin/plugins/nextlyhq-plugin-page-builder/")
        )
    ).toBe(true);
  });
});

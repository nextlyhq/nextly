/**
 * Where the entry page draws each field, as a surface covering it asks: the
 * identity, the page's own content, a plugin's tab that takes the field, or
 * nowhere; and the content's top-level fields, for the surface to find the
 * ones it draws its own way.
 *
 * @module components/entries/EntryForm/entry-fields-layout.test
 */
import { describe, expect, it } from "vitest";

import { entryFieldsLayout } from "./entry-fields-layout";

const title = { name: "title", type: "text", label: "Title" };
const slug = { name: "slug", type: "text" };
const summary = { name: "summary", type: "textarea", label: "Summary" };
const seo = { name: "seo", type: "group", fields: [{ name: "title" }] };
const layoutField = { name: "layout", type: "blocks", label: "Layout" };
const sidebar = { name: "sidebar", type: "blocks", label: "Sidebar" };
const hidden = { name: "mode", type: "text", admin: { hidden: true } };
// A nameless row only arranges the fields inside it, which the form stores
// at the root.
const row = {
  type: "row",
  fields: [{ name: "category", type: "select", label: "Category" }],
};
// Kept off the type by a plugin's switch: declared, and drawn nowhere.
const withheld = { name: "promo", type: "text" };

const all = [
  title,
  slug,
  summary,
  seo,
  layoutField,
  sidebar,
  hidden,
  row,
  withheld,
];
// What the page's content draws: every field less the one the SEO tab takes
// and the one kept off the type.
const content = [title, slug, summary, layoutField, sidebar, hidden, row];
const taken = new Map([["seo", "acme-seo.tab"]]);

describe("the entry page's layout of a document's fields", () => {
  const layout = entryFieldsLayout(all, content, taken);

  it("puts the title and the slug in the document's identity", () => {
    expect(layout.tabOf("title")).toEqual({ kind: "page" });
    expect(layout.tabOf("slug")).toEqual({ kind: "page" });
  });

  it("puts a field of the page's content, and a path inside one, in the content", () => {
    expect(layout.tabOf("summary")).toEqual({ kind: "content" });
    expect(layout.tabOf("layout.sections.0.heading")).toEqual({
      kind: "content",
    });
  });

  it("finds a field inside a nameless row by its own name", () => {
    expect(layout.tabOf("category")).toEqual({ kind: "content" });
  });

  it("puts a field a plugin's tab takes on that tab, by the tab's id", () => {
    expect(layout.tabOf("seo.title")).toEqual({
      kind: "tab",
      id: "acme-seo.tab",
    });
  });

  it("answers nowhere for a hidden field, one kept off the type, and an unknown path", () => {
    expect(layout.tabOf("mode")).toBeNull();
    expect(layout.tabOf("promo")).toBeNull();
    expect(layout.tabOf("nothing.here")).toBeNull();
  });

  it("lists only the fields the renderer draws now, by their conditions", () => {
    const aside = {
      name: "aside",
      type: "blocks",
      label: "Aside",
      admin: { condition: { field: "showAside", operator: "isTrue" } },
    };
    const fields = [summary, aside];
    expect(
      entryFieldsLayout(fields, fields, new Map(), {
        showAside: false,
      }).contentFields.map(f => f.name)
    ).toEqual(["summary"]);
    expect(
      entryFieldsLayout(fields, fields, new Map(), {
        showAside: true,
      }).contentFields.map(f => f.name)
    ).toEqual(["summary", "aside"]);
  });

  it("says which fields the collection asks for beside the page, and no other", () => {
    const marked = { ...summary, admin: { pageSettings: true } };
    const unmarked = { ...layoutField, admin: { pageSettings: false } };
    const fields = [marked, unmarked, sidebar];
    const listed = entryFieldsLayout(fields, fields, new Map()).contentFields;
    expect(listed).toEqual([
      {
        name: "summary",
        type: "textarea",
        label: "Summary",
        pageSettings: true,
      },
      { name: "layout", type: "blocks", label: "Layout" },
      { name: "sidebar", type: "blocks", label: "Sidebar" },
    ]);
  });

  describe("a marked field, by its kind", () => {
    const marked = (type: string, inner?: object[]) => ({
      name: "extra",
      type,
      label: "Extra",
      admin: { pageSettings: true },
      ...(inner === undefined ? {} : { fields: inner }),
    });
    const besideThePage = (field: ReturnType<typeof marked>) => {
      const listed = entryFieldsLayout([field], [field], new Map());
      // Listed either way, so the line naming Details' fields can name it.
      expect(listed.contentFields.map(each => each.label)).toEqual(["Extra"]);
      return listed.contentFields[0]?.pageSettings === true;
    };

    it.each([
      "text",
      "textarea",
      "email",
      "password",
      "code",
      "icon",
      "number",
      "checkbox",
      "select",
      "radio",
      "chips",
      "date",
      "relationship",
      "richText",
      "rating",
    ])("shows a %s beside the page", type => {
      expect(besideThePage(marked(type))).toBe(true);
    });

    // A component's type is stored one of two ways.
    const once = [
      "repeater",
      "component",
      "fieldGroup",
      "upload",
      "json",
      "blocks",
    ];
    it.each(once)("keeps a %s in the form alone", type => {
      expect(besideThePage(marked(type))).toBe(false);
    });

    it("shows a group of kinds that can be drawn twice", () => {
      const inner = { name: "line", type: "text" };
      const group = { name: "deeper", type: "group", fields: [inner] };
      expect(besideThePage(marked("group", [inner, group]))).toBe(true);
    });

    it.each(once)("keeps a group in the form where a %s is in it", type => {
      const inner = { name: "held", type };
      expect(besideThePage(marked("group", [inner]))).toBe(false);
      // Two levels down, beside fields that could be drawn twice.
      const deeper = { name: "deeper", type: "group", fields: [inner] };
      const line = { name: "line", type: "text" };
      const middle = { name: "middle", type: "group", fields: [line, deeper] };
      expect(besideThePage(marked("group", [line, middle]))).toBe(false);
    });
  });

  it("says which field decides whether another shows, where one does", () => {
    const aside = {
      ...sidebar,
      admin: { condition: { field: "summary", operator: "isNotEmpty" } },
    };
    const fields = [summary, aside];
    expect(
      entryFieldsLayout(fields, fields, new Map(), {
        summary: "Plans",
      }).contentFields.map(each => [each.name, each.shownBy])
    ).toEqual([
      ["summary", undefined],
      ["sidebar", "summary"],
    ]);
  });

  it("lists the fields inside an unnamed group apart, at any depth, as the form draws them now", () => {
    const line = (name: string, admin = {}) => ({
      name,
      type: "text",
      label: name.toUpperCase(),
      admin,
    });
    const inner = { type: "group", fields: [line("c")] };
    const group = {
      type: "group",
      admin: { condition: { field: "a", operator: "isNotEmpty" } },
      fields: [
        line("b"),
        line("secret", { hidden: true }),
        line("later", { condition: { field: "b", operator: "isNotEmpty" } }),
        inner,
      ],
    };
    const fields = [line("a"), group];
    // The form hands over every value a condition watches, the empty ones too.
    const read = (values: { a?: string; b?: string }) => {
      const listed = entryFieldsLayout(fields, fields, new Map(), {
        a: values.a,
        b: values.b,
      });
      // The field that decides whether the group shows is listed either way.
      expect(listed.contentFields.map(each => each.label)).toEqual(["A"]);
      return listed.arrangedFields.map(each => each.label);
    };
    expect(read({ a: "1" })).toEqual(["B", "C"]);
    expect(read({ a: "1", b: "2" })).toEqual(["B", "LATER", "C"]);
    expect(read({})).toEqual([]);
  });

  it("lists the content's named fields, less the identity and hidden ones, in order", () => {
    expect(layout.contentFields).toEqual([
      { name: "summary", type: "textarea", label: "Summary" },
      { name: "layout", type: "blocks", label: "Layout" },
      { name: "sidebar", type: "blocks", label: "Sidebar" },
    ]);
  });
});

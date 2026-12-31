/**
 * Where the entry page draws each of the document's fields, for a surface
 * that covers the page and draws them its own way: the document's identity
 * (title and slug), the page's own content, or a plugin's tab that takes the
 * field over (`fields` on the tab).
 *
 * A document view asks this to send an author to a field the page refused
 * to save, and to find the fields it draws in its own way (another editor of
 * the same kind) before it hands the rest to the entry's own renderer. It is
 * the same answer the entry page acts on, derived from the same fields: the
 * content the page draws, and the tabs drawn on it.
 *
 * @module components/features/entries/EntryForm/entry-fields-layout
 */
import { isFieldGroupFieldType } from "nextly/field-group-type";

import {
  computeFieldsBeside,
  controllerName,
  type LayoutField,
} from "@admin/lib/builder/takeoverLayout";

/** Where the entry page draws a field. */
export type EntryFieldTab =
  /** The document's identity: its title or its slug. */
  | { kind: "page" }
  /** The page's own content. */
  | { kind: "content" }
  /** A plugin's tab, by the contribution's id. */
  | { kind: "tab"; id: string };

/** A top-level field the page's own content draws, as a surface names it. */
export interface EntryContentField {
  name: string;
  /** The field's type, such as `"text"` or a plugin's own type. */
  type: string;
  /** The field's label as the form shows it, or its name where it has none. */
  label: string;
  /**
   * @experimental Whether the field is drawn beside the page as well: its
   * collection asks for it (`admin.pageSettings`), and its kind can be drawn
   * twice at once. Absent where it is in the form alone.
   */
  pageSettings?: true;
  /**
   * @experimental The field whose value decides whether this one shows
   * (`admin.condition`). Absent where none does. A surface editing this field
   * is never offered that one: changing it there could take the surface away.
   */
  shownBy?: string;
}

/** A field as the list of content fields reads it. */
type NamedLayoutField = LayoutField & {
  label?: unknown;
  admin?: { pageSettings?: unknown } | null;
};

/** The entry page's layout of the document's fields. */
export interface EntryFieldsLayout {
  /**
   * Where the field at a form path (`"summary"`, `"seo.title"`,
   * `"sections.0.heading"`) is drawn: the tab holding the top-level field it
   * sits in. Null where the page draws it nowhere: a hidden field, one a
   * plugin's switch keeps off this type, or a path naming no field.
   */
  tabOf: (path: string) => EntryFieldTab | null;
  /** The top-level named fields the page's own content draws, in order. */
  contentFields: readonly EntryContentField[];
  /**
   * @experimental The fields inside its nameless ones (an unnamed group),
   * which only arrange them: the form draws each there and nowhere else, so
   * a surface can name one, and never draw it or leave it out by its name.
   */
  arrangedFields: readonly EntryContentField[];
}

/** The fields drawn as the document's identity rather than its content. */
const IDENTITY_FIELDS = new Set(["title", "slug"]);

function isHidden(field: LayoutField): boolean {
  return field.admin?.hidden === true;
}

/**
 * Whether `name` is the value a top-level field holds at the form's root:
 * its own name, or, for a nameless field that only arranges others (a row),
 * the name of a field inside it, as the form stores those at the root.
 */
function holds(field: LayoutField, name: string): boolean {
  if (typeof field.name === "string") return field.name === name;
  return (field.fields ?? []).some(child => holds(child, name));
}

/**
 * The kinds whose input keeps something of its own that the form's value does
 * not hold. The form stays mounted under a surface beside the page, so a
 * second drawing of one goes wrong: a repeater's or a component's rows are
 * stale in the other drawing, an upload's preview and a json field's
 * half-typed text are lost when one of them goes, and a blocks field is the
 * way into an editor of its own. A component is asked for by the predicate
 * beside these, as a stored field spells its type one of two ways.
 */
const DRAWN_ONCE: ReadonlySet<string> = new Set([
  "repeater",
  "upload",
  "json",
  "blocks",
]);

/**
 * Whether a field's kind can be drawn in the form and beside the page at
 * once: every other kind reads the form's value alone. A group is judged by
 * what it holds, at any depth.
 */
function canBeDrawnTwice(field: LayoutField): boolean {
  const type = field.type ?? "";
  if (DRAWN_ONCE.has(type) || isFieldGroupFieldType(type)) return false;
  return (field.fields ?? []).every(canBeDrawnTwice);
}

/** A content field as a surface names it, or none for a nameless one. */
function contentFieldOf(field: NamedLayoutField): EntryContentField[] {
  if (typeof field.name !== "string") return [];
  const shownBy = controllerName(field);
  return [
    {
      name: field.name,
      type: field.type ?? "",
      label: typeof field.label === "string" ? field.label : field.name,
      ...(field.admin?.pageSettings === true && canBeDrawnTwice(field)
        ? { pageSettings: true }
        : {}),
      ...(shownBy === undefined ? {} : { shownBy }),
    },
  ];
}

/** The named fields inside the nameless ones of `fields`, at any depth. */
function arrangedIn(
  fields: readonly NamedLayoutField[],
  values: Record<string, unknown>
): EntryContentField[] {
  return fields
    .filter(field => typeof field.name !== "string")
    .flatMap(field => {
      const inner = computeFieldsBeside(
        [...(field.fields ?? [])],
        null,
        values
      );
      return [
        ...inner.content.flatMap(contentFieldOf),
        ...arrangedIn(inner.content, values),
      ];
    });
}

/**
 * The layout, from the document's fields, the content the page draws (its
 * fields less those a tab takes and those kept off the type), which tab
 * takes which top-level field, and the values the fields' conditions read.
 * The content's fields are the ones the renderer would draw now, by the same
 * rule (`computeFieldsBeside`): never a hidden one, or one whose condition
 * is false.
 */
export function entryFieldsLayout<F extends NamedLayoutField>(
  allFields: readonly F[],
  contentFields: F[],
  takenBy: ReadonlyMap<string, string>,
  values: Record<string, unknown> = {}
): EntryFieldsLayout {
  const drawn = new Set<LayoutField>(contentFields);
  const shown = computeFieldsBeside(contentFields, null, values).content;
  return {
    tabOf: path => {
      const first = path.split(".")[0] ?? "";
      const holder = allFields.find(field => holds(field, first));
      if (holder === undefined || isHidden(holder)) return null;
      if (IDENTITY_FIELDS.has(first)) return { kind: "page" };
      const tab = takenBy.get(first);
      if (tab !== undefined) return { kind: "tab", id: tab };
      return drawn.has(holder) ? { kind: "content" } : null;
    },
    contentFields: shown.flatMap(contentFieldOf),
    arrangedFields: arrangedIn(shown, values),
  };
}

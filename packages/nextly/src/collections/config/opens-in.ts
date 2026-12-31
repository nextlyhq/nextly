/**
 * The boot's judgement of where a collection's entries, and a Single, open.
 *
 * `admin.opensIn` names `"form"` or the path of a document view. A path no
 * view answers would leave every link to the document pointing at a page that
 * is not found, and a view offered on a field type the collection or Single
 * holds nowhere at its top level would open it on nothing; nothing in the
 * admin can tell either from a mistyped path. Boot is where the config and
 * the plugins' views meet, so the refusal is here and names both.
 *
 * A Single is judged as a collection is, except that a view declared on a
 * slug (`views[slug]`) is a collection's, so it is never a Single's: the
 * admin routes a Single's address only to views offered on a field type.
 *
 * Judged against every plugin's views, disabled ones included, so switching a
 * plugin off never stops a start: the admin opens the form while the view is
 * not published. Schema Builder collections never carry the option.
 *
 * Beside it, the field a view that asks to open first (`opensFirst`) opens
 * on. Such a view opens for a field of its type wherever the field sits at
 * the top level, so a collection or Single with two or more such fields has
 * no single answer: it names one with `admin.mainField`, and one that names
 * none is refused here, naming its fields, rather than opening whichever
 * comes first. A name that is not one of those fields is refused too, so a
 * typo never silently opens another field. Hidden fields are not counted:
 * the admin never opens on one.
 *
 * @module collections/config/opens-in
 */
import { NextlyError } from "../../errors/nextly-error";
import type { PluginDefinition } from "../../plugins/plugin-context";
import {
  declaredDocumentViews,
  type ContributedDocumentView,
} from "../../plugins/validate-document-views";

/** The value that keeps a collection's entries in the form. */
const OPENS_IN_FORM = "form";

/** A collection or Single as the merged configuration holds it. */
interface ConfiguredCollection {
  slug: string;
  fields?: readonly unknown[];
  admin?: unknown;
}

/** A collection's declared `admin.opensIn`, read through `unknown`. */
function declaredOpensIn(collection: ConfiguredCollection): unknown {
  const admin = collection.admin;
  if (typeof admin !== "object" || admin === null) return undefined;
  return "opensIn" in admin ? admin.opensIn : undefined;
}

/** A collection's declared `admin.mainField`, read through `unknown`. */
function declaredMainField(collection: ConfiguredCollection): unknown {
  const admin = collection.admin;
  if (typeof admin !== "object" || admin === null) return undefined;
  return "mainField" in admin ? admin.mainField : undefined;
}

/** A field's type, or `undefined` for a value that declares none. */
function typeOf(field: unknown): string | undefined {
  if (typeof field !== "object" || field === null) return undefined;
  return "type" in field && typeof field.type === "string"
    ? field.type
    : undefined;
}

/**
 * The fields an unnamed group lays out at its parent's level, or none for
 * anything else: a named group or a repeater moves its fields down a level.
 */
function unnamedGroupFields(field: unknown): readonly unknown[] {
  if (
    typeOf(field) !== "group" ||
    typeof field !== "object" ||
    field === null
  ) {
    return [];
  }
  // An empty name names nothing, as the admin reads it.
  if ("name" in field && typeof field.name === "string" && field.name !== "") {
    return [];
  }
  const children = "fields" in field ? field.fields : undefined;
  return Array.isArray(children) ? children : [];
}

/**
 * The fields a collection holds at its top level, in order: its own fields
 * and, as the form lays them out, those of an unnamed group, which adds
 * nothing to a field's path.
 */
function topLevelFields(
  fields: readonly unknown[] | undefined,
  within: readonly unknown[] = []
): unknown[] {
  return (fields ?? []).flatMap(field => {
    // A cycle in raw config would otherwise recurse until the stack ran out.
    if (within.includes(field)) return [field];
    return [
      field,
      ...topLevelFields(unnamedGroupFields(field), [...within, field]),
    ];
  });
}

/** The field types a collection holds at its top level (`topLevelFields`). */
function topLevelFieldTypes(
  fields: readonly unknown[] | undefined
): Set<string> {
  return new Set(topLevelFields(fields).flatMap(field => typeOf(field) ?? []));
}

/** Whether a field, or the unnamed group it sits in, is hidden from the form. */
function isHidden(field: unknown): boolean {
  if (typeof field !== "object" || field === null) return false;
  const admin = "admin" in field ? field.admin : undefined;
  return (
    typeof admin === "object" &&
    admin !== null &&
    "hidden" in admin &&
    admin.hidden === true
  );
}

/**
 * The names of the shown top-level fields whose type a view asks to open
 * first for: the fields such a view could open the document on. A field in a
 * hidden unnamed group is hidden with it.
 */
function openingFieldNames(
  fields: readonly unknown[] | undefined,
  openingTypes: ReadonlySet<string>,
  within: readonly unknown[] = []
): string[] {
  return (fields ?? []).flatMap(field => {
    if (within.includes(field) || isHidden(field)) return [];
    const type = typeOf(field);
    const name =
      typeof field === "object" && field !== null && "name" in field
        ? field.name
        : undefined;
    const own =
      type !== undefined && openingTypes.has(type) && typeof name === "string"
        ? [name]
        : [];
    return [
      ...own,
      ...openingFieldNames(unnamedGroupFields(field), openingTypes, [
        ...within,
        field,
      ]),
    ];
  });
}

/** Which kind of document a declaration opens: a collection's entries, or a Single. */
type OpenedKind = "collection" | "single";

/** How a refusal begins: the document named, and what of it opens. */
function namedOpening(kind: OpenedKind, slug: string): string {
  return kind === "collection"
    ? `The collection "${slug}" opens its entries in`
    : `The Single "${slug}" opens in`;
}

/** Why one collection's or Single's `opensIn` is refused, or `undefined` when it is not. */
function opensInProblem(
  kind: OpenedKind,
  collection: ConfiguredCollection,
  views: readonly ContributedDocumentView[]
): string | undefined {
  const opensIn = declaredOpensIn(collection);
  if (opensIn === undefined || opensIn === OPENS_IN_FORM) return undefined;
  const named = namedOpening(kind, collection.slug);
  if (typeof opensIn !== "string") {
    return `${named} ${JSON.stringify(opensIn)}, which is not "form" or a view's path.`;
  }
  // A view declared on a slug is a collection's own; a Single has none.
  const own =
    kind === "collection" &&
    views.some(
      view =>
        view.path === opensIn && "slug" in view && view.slug === collection.slug
    );
  if (own) return undefined;
  const offered = views.find(
    view => view.path === opensIn && "fieldType" in view
  );
  if (offered === undefined || !("fieldType" in offered)) {
    return `${named} "${opensIn}", a view no plugin declares on it.`;
  }
  if (topLevelFieldTypes(collection.fields).has(offered.fieldType)) {
    return undefined;
  }
  return (
    `${named} "${opensIn}", a view of "${offered.fieldType}" fields, and ` +
    `has no "${offered.fieldType}" field at its top level.`
  );
}

/** The field types a view asks to open first for, among every plugin's views. */
function openingFieldTypes(
  views: readonly ContributedDocumentView[]
): Set<string> {
  return new Set(
    views.flatMap(view =>
      "fieldType" in view && view.opensFirst !== undefined
        ? [view.fieldType]
        : []
    )
  );
}

/** The names, quoted and listed, as a refusal names them. */
function quoted(names: readonly string[]): string {
  return names.map(name => JSON.stringify(name)).join(", ");
}

/**
 * Why one collection's or Single's main field is refused, or `undefined`
 * when it is not: a name that is not one of the fields a view opens first
 * for, or none where there are several.
 */
function mainFieldProblem(
  kind: OpenedKind,
  collection: ConfiguredCollection,
  openingTypes: ReadonlySet<string>
): string | undefined {
  const declared = declaredMainField(collection);
  const candidates = openingFieldNames(collection.fields, openingTypes);
  const what =
    kind === "collection"
      ? `The collection "${collection.slug}"`
      : `The Single "${collection.slug}"`;
  if (declared !== undefined) {
    if (typeof declared === "string" && candidates.includes(declared)) {
      return undefined;
    }
    const offered =
      candidates.length === 0
        ? "it has no field a view opens first on"
        : `the fields it may name are ${quoted(candidates)}`;
    return (
      `${what} names ${JSON.stringify(declared)} as its main field, which is ` +
      `not one of its shown top-level fields a view opens first on; ${offered}.`
    );
  }
  if (candidates.length < 2) return undefined;
  return (
    `${what} has several fields a view opens first on (${quoted(candidates)}) ` +
    "and names none of them as its main field. Set `admin.mainField` to the " +
    "one its entries open on."
  );
}

/** Each `opensIn` refusal, and each main field refusal, among `documents` of one kind. */
function problemsOf(
  kind: OpenedKind,
  documents: readonly ConfiguredCollection[] | undefined,
  views: readonly ContributedDocumentView[]
): { opensIn: string[]; mainField: string[] } {
  const openingTypes = openingFieldTypes(views);
  const found = { opensIn: [] as string[], mainField: [] as string[] };
  for (const document of documents ?? []) {
    const opensIn = opensInProblem(kind, document, views);
    if (opensIn !== undefined) found.opensIn.push(opensIn);
    const mainField = mainFieldProblem(kind, document, openingTypes);
    if (mainField !== undefined) found.mainField.push(mainField);
  }
  return found;
}

/**
 * Throw where a collection's or a Single's `admin.opensIn` names a view it
 * does not have, or where the field a view opens first on is not one answer
 * (`admin.mainField`), naming every such collection, Single, view and field.
 *
 * @throws NextlyError (INVALID_INPUT) naming each problem, with the remedy.
 */
export function assertOpensIn(
  collections: readonly ConfiguredCollection[] | undefined,
  plugins: PluginDefinition[],
  singles: readonly ConfiguredCollection[] | undefined
): void {
  const views = declaredDocumentViews(plugins);
  const ofCollections = problemsOf("collection", collections, views);
  const ofSingles = problemsOf("single", singles, views);
  const opensIn = [...ofCollections.opensIn, ...ofSingles.opensIn];
  const mainField = [...ofCollections.mainField, ...ofSingles.mainField];
  const problems = [...opensIn, ...mainField];
  if (problems.length === 0) return;
  // Each remedy once, after the problems it answers.
  const opensInRemedy =
    opensIn.length === 0
      ? []
      : [
          `${opensIn.join(" ")} Set \`admin.opensIn\` to "form" or to the ` +
            "path of a view the collection or Single has, or remove it.",
        ];
  throw NextlyError.invalidInput({
    message: [...opensInRemedy, ...mainField].join(" "),
    logContext: { problems },
  });
}

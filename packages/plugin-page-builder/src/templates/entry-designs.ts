/**
 * An entry's own design: a template that serves one entry instead of its
 * collection, forked from the collection's template when it is made; and an
 * alternate template, one of a collection's further named templates.
 *
 * All are rows of the templates collection, told apart by which field they
 * fill. A collection's default template names its collection; an alternate
 * names its collection as `alternateOf`; an own design names its entry (its
 * collection, its id, and the unique key the two make). Each fills its own
 * field and none of the others. So everything that finds a collection's
 * template by its collection finds the default and never an alternate or an
 * own design, and the database holds one default per collection as it holds
 * one own design per entry.
 *
 * No new own design is made any more: an entry picks among its collection's
 * templates instead (`template-picks-contract`). An existing own design keeps
 * drawing its entry until it is removed, or until "Make it a template" turns
 * it into a named alternate the entry then picks: the one move from one kind
 * to another the rules allow, and only for the action that makes it
 * ({@link MAKE_TEMPLATE_CONTEXT}).
 *
 * @module templates/entry-designs
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import {
  entryDesignKey,
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
} from "../collections/templates";

/** The fields that name the entry an own design serves. */
const ENTRY_FIELDS = [
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
] as const;

/**
 * The fields a write may leave out, set to none, or fill, and never give an
 * empty value: those naming an entry, and an alternate's collection.
 */
const NAMING_FIELDS = [...ENTRY_FIELDS, TEMPLATE_ALTERNATE_OF_FIELD] as const;

/**
 * The hook context key the "Make it a template" action writes under: the
 * one write allowed to turn an entry's own design into an alternate of its
 * entry's collection, in place, so its blocks, drafts and history stay.
 */
export const MAKE_TEMPLATE_CONTEXT = "pageBuilder.makeEntryDesignATemplate";

/** Whether a stored or written value holds something: not absent, null or "". */
function filled(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/** Whether `row` is an entry's own design rather than a collection's template. */
export function isEntryDesign(row: Readonly<Record<string, unknown>>): boolean {
  return ENTRY_FIELDS.some(field => filled(row[field]));
}

/** Whether `row` is an alternate template: one naming its collection as `alternateOf`. */
export function isAlternate(row: Readonly<Record<string, unknown>>): boolean {
  return filled(row[TEMPLATE_ALTERNATE_OF_FIELD]);
}

/**
 * The collection a collection's template draws, the default's or an
 * alternate's, or null for an own design or a row naming none.
 */
export function templateCollectionOf(
  row: Readonly<Record<string, unknown>> | null | undefined
): string | null {
  if (row === null || row === undefined) return null;
  for (const field of [
    TEMPLATE_COLLECTION_FIELD,
    TEMPLATE_ALTERNATE_OF_FIELD,
  ] as const) {
    const value = row[field];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

/** What is wrong with a template write's shape, and the field it is on. */
export interface DesignShapeProblem {
  readonly path: string;
  readonly message: string;
}

/**
 * What is wrong with the shape of a write to a template, or null: an empty
 * value for a field naming an entry; a new own design that names a
 * collection, names its entry only in part, or carries a key its entry does
 * not make; or a change to what an existing template serves. `original` is
 * the stored row of an update, null for a create.
 *
 * Read from the write alone, so it is asked inside a transaction too.
 * `converting` is true for the write "Make it a template" makes, the one
 * allowed to turn an own design into an alternate of its entry's collection.
 */
export function designShapeProblem(
  original: Readonly<Record<string, unknown>> | null,
  data: Readonly<Record<string, unknown>>,
  converting = false
): DesignShapeProblem | null {
  return (
    emptyEntryFieldProblem(data) ??
    (original === null
      ? newDesignProblem(data)
      : changedTemplateProblem(original, data, converting))
  );
}

/** Whether a hook context marks the write "Make it a template" makes. */
export function isConverting(context: unknown): boolean {
  return (
    typeof context === "object" &&
    context !== null &&
    (context as Record<string, unknown>)[MAKE_TEMPLATE_CONTEXT] === true
  );
}

/**
 * What is wrong with a write giving a field that names an entry an empty
 * value, or null. Treated as none it would let the row through as a
 * collection's template, while the unique `entry` index holds the empty
 * value against every other row written the same way; so a field naming an
 * entry is left out, null, or names it. A form's cleared input is stored as
 * none before this is asked ({@link withoutEmptyEntryFields}).
 */
function emptyEntryFieldProblem(
  data: Readonly<Record<string, unknown>>
): DesignShapeProblem | null {
  const emptied = NAMING_FIELDS.find(field => data[field] === "");
  return emptied === undefined
    ? null
    : {
        path: emptied,
        message:
          "A template names the entry it serves in full, or leaves these fields out: an empty value names none.",
      };
}

/**
 * `data` with each field naming an entry that a write gives an empty value
 * stored as none, as a form sends a cleared input; or undefined where the
 * write gives none of them an empty value, so the write is kept as it is.
 */
export function withoutEmptyEntryFields(
  data: Readonly<Record<string, unknown>> | null
): Record<string, unknown> | undefined {
  if (data === null || !NAMING_FIELDS.some(field => data[field] === "")) {
    return undefined;
  }
  const kept: Record<string, unknown> = { ...data };
  for (const field of NAMING_FIELDS) {
    if (kept[field] === "") kept[field] = null;
  }
  return kept;
}

/**
 * What is wrong with an update to a stored template: a change to what it
 * serves (an own design keeps its entry, an alternate keeps its collection,
 * and a collection's default never becomes either, so a key once held never
 * moves), or an own design or an alternate given a collection. The one
 * exception is `converting`: "Make it a template" turns an own design into an
 * alternate of its entry's collection ({@link conversionProblem}).
 */
function changedTemplateProblem(
  original: Readonly<Record<string, unknown>>,
  data: Readonly<Record<string, unknown>>,
  converting: boolean
): DesignShapeProblem | null {
  if (converting && isEntryDesign(original)) {
    return conversionProblem(original, data);
  }
  const moved = NAMING_FIELDS.find(
    field =>
      Object.prototype.hasOwnProperty.call(data, field) &&
      (filled(original[field]) ? original[field] : null) !==
        (filled(data[field]) ? data[field] : null)
  );
  if (moved !== undefined) {
    return {
      path: moved,
      message:
        "A template keeps what it serves: an entry's own design keeps its entry, an alternate keeps its collection, and a collection's default template never becomes either.",
    };
  }
  if (isEntryDesign(original) && namesCollection(data))
    return collectionNamed();
  return isAlternate(original) && namesCollection(data)
    ? alternateNamesCollection()
    : null;
}

/**
 * What is wrong with the write turning own design `original` into an
 * alternate: it names the entry's collection as `alternateOf`, names no
 * entry any more, and names no collection as a default would.
 */
function conversionProblem(
  original: Readonly<Record<string, unknown>>,
  data: Readonly<Record<string, unknown>>
): DesignShapeProblem | null {
  if (namesCollection(data)) return alternateNamesCollection();
  const named = ENTRY_FIELDS.find(field => filled(data[field]));
  if (named !== undefined) {
    return {
      path: named,
      message:
        "A design made a template serves its collection, not one entry: it names no entry any more.",
    };
  }
  return data[TEMPLATE_ALTERNATE_OF_FIELD] ===
    original[TEMPLATE_ENTRY_COLLECTION_FIELD]
    ? null
    : {
        path: TEMPLATE_ALTERNATE_OF_FIELD,
        message:
          "A design made a template becomes an alternate of its entry's own collection.",
      };
}

/**
 * What is wrong with a new own design: one that names a collection, names
 * its entry only in part, or carries a key its entry does not make. A new
 * collection's template is judged elsewhere.
 */
function newDesignProblem(
  data: Readonly<Record<string, unknown>>
): DesignShapeProblem | null {
  if (isAlternate(data)) {
    if (namesCollection(data)) return alternateNamesCollection();
    return isEntryDesign(data)
      ? {
          path: TEMPLATE_ENTRY_FIELD,
          message:
            "An alternate template serves its collection, not one entry: leave the entry out.",
        }
      : null;
  }
  if (!isEntryDesign(data)) return null;
  if (namesCollection(data)) return collectionNamed();
  const collection = data[TEMPLATE_ENTRY_COLLECTION_FIELD];
  const id = data[TEMPLATE_ENTRY_ID_FIELD];
  if (
    typeof collection !== "string" ||
    collection === "" ||
    typeof id !== "string" ||
    id === ""
  ) {
    return {
      path: TEMPLATE_ENTRY_FIELD,
      message:
        "An entry's own design names the entry it serves: its collection and its id.",
    };
  }
  const key = entryDesignKey(collection, id);
  return data[TEMPLATE_ENTRY_FIELD] === key
    ? null
    : {
        path: TEMPLATE_ENTRY_FIELD,
        message: `An entry's own design is held under the key its entry makes, "${key}".`,
      };
}

/**
 * Whether a write gives `collection` any value but none: an empty string is
 * a value too, and the unique index would hold it against every other own
 * design written the same way, so an own design leaves the field out or
 * null.
 */
function namesCollection(data: Readonly<Record<string, unknown>>): boolean {
  const value = data[TEMPLATE_COLLECTION_FIELD];
  return value !== undefined && value !== null;
}

/** The problem of an own design that also names a collection. */
function collectionNamed(): DesignShapeProblem {
  return {
    path: TEMPLATE_COLLECTION_FIELD,
    message:
      "An entry's own design serves its entry, not a collection: leave its collection out.",
  };
}

/** The problem of an alternate that also names a collection as a default does. */
function alternateNamesCollection(): DesignShapeProblem {
  return {
    path: TEMPLATE_COLLECTION_FIELD,
    message:
      "An alternate template names its collection as an alternate, not as the default: leave its collection out.",
  };
}

/**
 * `data` for an update of the alternate `original` that names, as a version
 * from before "Make it a template" does, the entry of its own collection the
 * design once served: the same write with that entry left out and the
 * alternate's collection kept, so restoring an earlier version of the design
 * brings back its content and leaves the row the alternate it is now.
 * Undefined for any other write, which the shape rules judge as it is: one
 * naming another collection's entry is still refused.
 */
export function withAlternateKept(
  original: Readonly<Record<string, unknown>> | null,
  data: Readonly<Record<string, unknown>> | null
): Record<string, unknown> | undefined {
  if (original === null || data === null || !isAlternate(original)) {
    return undefined;
  }
  const collection = original[TEMPLATE_ALTERNATE_OF_FIELD];
  if (
    !isEntryDesign(data) ||
    data[TEMPLATE_ENTRY_COLLECTION_FIELD] !== collection ||
    namesCollection(data)
  ) {
    return undefined;
  }
  const kept: Record<string, unknown> = { ...data };
  for (const field of ENTRY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(kept, field)) kept[field] = null;
  }
  if (Object.prototype.hasOwnProperty.call(kept, TEMPLATE_ALTERNATE_OF_FIELD)) {
    kept[TEMPLATE_ALTERNATE_OF_FIELD] = collection;
  }
  return kept;
}

/** The refusal of a template write for `problem`. */
export function designShapeRefusal(problem: DesignShapeProblem): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: problem.path,
        code: "INVALID_TEMPLATE",
        message: problem.message,
      },
    ],
    logContext: { reason: "template-shape-refused", field: problem.path },
  });
}

/**
 * What draws an entry on the site: its own published design where it has
 * one, else the published alternate it picked, else its collection's
 * published default template, else nothing. Each later one is asked only
 * where every earlier one answered none, so a caller holding the own design
 * reads no template, and one whose pick is published reads no default. A
 * pick naming an alternate deleted since, or one not published, answers none,
 * and the default draws.
 *
 * The one answer the content route's read of an entry's design and the
 * entry's claims on its list's later pages ask, so an entry holds the later
 * pages of exactly the list it is drawn with.
 */
export async function drawingDesign<T>(
  own: T | null | undefined,
  ...templates: readonly (() =>
    | T
    | null
    | undefined
    | Promise<T | null | undefined>)[]
): Promise<T | null> {
  if (own !== null && own !== undefined) return own;
  for (const template of templates) {
    const drawn = await template();
    if (drawn !== null && drawn !== undefined) return drawn;
  }
  return null;
}

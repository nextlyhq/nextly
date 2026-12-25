/**
 * One structure across languages for repeaters and groups.
 *
 * A repeater or a group of a translated entity is stored in two parts:
 *
 * - the STRUCTURE, on the main table's column: a repeater's rows with their ids and order, and
 *   every shared value inside (a number, a select, a reference, a text marked `localized: false`).
 *   It is the same in every language, so a reorder, an added row or a removed row made in one
 *   language is made in all of them.
 * - one OVERLAY per language, on that language's translation row (the column of the same name in
 *   `<table>_locales`): only the translatable values inside, keyed by row id at every depth
 *   (`{ "<rowId>": { "caption": "…", "points": { "<rowId>": { … } } } }`), a group's keyed by
 *   field name. A row keeps its translations by its id, never by its position, so a reorder never
 *   hands one row's text to another.
 *
 * Which values inside are translatable is the rule top-level fields are classified by
 * (`isFieldLocalized`), applied at every depth; nothing here keeps a list of its own.
 *
 * This module is the pure part: the shape of what is translated inside a container, the split of
 * a written value into structure and overlay, the assembly of a read from the structure and the
 * overlays of a fallback chain, and the pruning of overlay entries whose rows are gone.
 *
 * @module domains/i18n/shared-structure
 */

import { isDeepStrictEqual } from "node:util";

import { isRichTextValue } from "@nextlyhq/blocks-engine";

import { addressableFields } from "../../shared/addressable-fields";
import { namesGuardedInOtherFieldGroups } from "../../shared/lib/field-level-registry/registry";
import { idForKind } from "../../shared/lib/id-for-kind";
import { parsedValue } from "../../shared/lib/json-column-value";
import { isPlainObject as isPlainRecord } from "../../shared/lib/plain-copy";
import { isUuid } from "../collections/services/collection-id";
import { instanceHeld } from "../field-groups/one-instance";
import { componentRowContentEntries } from "../field-groups/storage/component-row-content";
import { extractFieldGroupReferences } from "../field-groups/storage/field-group-field-type";
import {
  clearFieldGroupType,
  readFieldGroupType,
  writeFieldGroupType,
} from "../field-groups/storage/field-group-type-key";

import { isBlank } from "./blank-value";
import { isFieldLocalized, neverTranslatable } from "./classify-fields";

/** The field shape this module reads: a container and the fields inside it, at every depth. */
export interface StructuredField {
  name?: string;
  type: string;
  localized?: boolean;
  virtual?: boolean;
  options?: unknown;
  fields?: readonly StructuredField[];
}

/**
 * What one container translates inside: its kind, the names of the translatable values at its
 * level, and the containers at its level that translate values of their own, by name.
 */
export interface SharedStructureShape {
  kind: "repeater" | "group";
  texts: readonly string[];
  inner: Readonly<Record<string, SharedStructureShape>>;
  /**
   * A dynamic zone's: each component type's own shape, by its slug, read for an instance by the
   * type it records. `texts` and `inner` are every type's together, for an instance with none.
   */
  byType?: Readonly<Record<string, SharedStructureShape>>;
  /**
   * Set where the field holds field-group instances (a component field, a zone), each with an id
   * the system gives it: a language's held draft keeps a one-instance group's text by that id
   * (`heldOverlayOf`). An ordinary group's `id`, where it declares one, is a field like any other.
   * Not set for a field offering one field group whose instance is a row of its own, at the top
   * level or placed directly in another field group: a write updates that stored row in place
   * whatever id it is sent under, so the instance is the field's one, and its text stays kept by
   * field name.
   */
  fieldGroup?: true;
  /** Set instead where the field holds its one instance in place, kept by field name. */
  inPlace?: true;
  /** Set with either: the field groups the field offers, by slug. */
  offers?: readonly string[];
}

/**
 * Whether the field holds field-group instances, one in place among them: only there does a value
 * name its kind. An ordinary group or a repeater's row names none, whatever type key it holds.
 */
export function holdsInstances(
  shape: Pick<SharedStructureShape, "fieldGroup" | "inPlace">
): boolean {
  return shape.fieldGroup === true || shape.inPlace === true;
}

/** A component's own fields, by its slug, as the document's components resolve them. */
export type ComponentFieldsOf = (
  slug: string
) => readonly StructuredField[] | undefined;

/** One level of an overlay: a row's (or a group's) translatable values, nested overlays by name. */
type OverlayLevel = Record<string, unknown>;

/** The container types whose values hold one structure across languages. */
function isStructureContainer(
  field: StructuredField
): field is StructuredField & { type: "repeater" | "group" } {
  return field.type === "repeater" || field.type === "group";
}

/**
 * The shape of what `field` translates inside, or `null` where it translates nothing there: a
 * field that is no repeater or group, one carrying its own flag (translated whole, `localized:
 * true`, or shared whole, `localized: false`), one that is never translatable, or one holding no
 * translatable value at any depth. Read for a field of a translated entity.
 *
 * A component placed inside (its values held inline in the container's rows) is read through its
 * own fields with `components`; without, it is no value of the container's, as where its fields
 * are not to hand (`placesComponent` says whether the shape needs them).
 */
export function sharedStructureShape(
  field: StructuredField,
  components?: ComponentFieldsOf
): SharedStructureShape | null {
  if (!isStructureContainer(field)) return null;
  // A container saying it is not translated (`localized: false`) is shared whole, as a top-level
  // field saying so is; `localized: true` on one is refused at load.
  if (field.localized !== undefined || neverTranslatable(field)) return null;
  return shapeOfLevel(
    field.type,
    field.fields ?? [],
    new WeakSet(),
    components ? { fieldsOf: components, open: new Set() } : undefined
  );
}

/**
 * Whether a repeater or group places a component anywhere inside it, whose values its rows hold
 * inline: its shape then depends on that component's fields, read from the registry when its
 * values are split or put back together. Answered from the container's own definition alone.
 */
export function placesComponent(field: StructuredField): boolean {
  if (!isStructureContainer(field)) return false;
  const open = new WeakSet<object>();
  const visit = (level: readonly StructuredField[]): boolean =>
    level.some(child => {
      // The cutoff the shape is derived by (`childShape`): a field saying it is not translated,
      // a component or a container around one among them, is shared whole and places nothing.
      if (child.localized === false) return false;
      if (componentSlugsOf(child).length > 0) return true;
      if (!isStructureContainer(child) || open.has(child)) return false;
      if (neverTranslatable(child)) return false;
      open.add(child);
      return visit(child.fields ?? []);
    });
  return visit(field.fields ?? []);
}

/**
 * Whether `field` keeps translations inside it, and so has an overlay column on its entity's
 * translation table beside its structure on the main table: one holding translatable text, or
 * placing a component (whose text, if any, is known only from its own fields). Decided from the
 * entity's own definition, so its tables never depend on another entity's. False on an entity
 * that is not translated, and for a container carrying its own flag.
 *
 * False for a group with no name: a layout wrapper, not a container of its own. It has no column
 * to keep an overlay in, and its fields are stored at the row it sits in (`addressableFields`),
 * so taken for a container it would ask for a translations column with no name.
 */
export function keepsTranslationsInside(
  field: StructuredField,
  entityLocalized: boolean
): boolean {
  if (!entityLocalized) return false;
  const { name } = field as { name?: unknown };
  if (typeof name !== "string" || name === "") return false;
  if (field.localized !== undefined || neverTranslatable(field)) return false;
  return sharedStructureShape(field) !== null || placesComponent(field);
}

/**
 * The shape a container keeping translations inside is split by before its components' fields
 * are read: what it translates of its own, or nothing yet. Read again with the components' fields
 * once they are to hand (`sharedStructureShape`), a component holding no text leaves it empty.
 */
export function shapeBeforeComponents(
  field: StructuredField & { type: string }
): SharedStructureShape {
  return (
    sharedStructureShape(field) ?? {
      kind: field.type === "group" ? "group" : "repeater",
      texts: [],
      inner: {},
    }
  );
}

/**
 * The column a declared field has on its entity's translations table, or null for none: the
 * field's name, and whether it keeps one structure in every language with its text inside
 * (`keepsTranslationsInside`). The one answer the translations table is built from
 * (`localizedFieldRefs`) and every judgement of a translated value reads (`translatedAsStored`),
 * of a field at the entity's own level: one laid out in a group with no name has none.
 */
export function translationColumnOf(
  field: unknown
): { name: string; keepsInside: boolean } | null {
  const { name } = field as { name?: unknown };
  if (typeof name !== "string" || name === "") return null;
  const structured = field as StructuredField & { name: string };
  if (!hasTranslationColumn(structured, true)) return null;
  return { name, keepsInside: keepsTranslationsInside(structured, true) };
}

/**
 * Whether `field` has a column on its entity's translation table: a field translated as a whole
 * (`isFieldLocalized`), whose column there replaces the main table's, or a container keeping
 * translations inside (`keepsTranslationsInside`), whose overlay column there sits beside its
 * structure on the main table.
 */
export function hasTranslationColumn(
  field: StructuredField & { name: string },
  entityLocalized: boolean
): boolean {
  return (
    isFieldLocalized(field, entityLocalized) ||
    keepsTranslationsInside(field, entityLocalized)
  );
}

/** What {@link shapeOfLevel} reaches components through, and the components already open. */
interface ComponentReach {
  fieldsOf: ComponentFieldsOf;
  open: ReadonlySet<string>;
  /**
   * Whether a component keeps its values per language, by slug, as its storage keeps them. Given,
   * a component placed in rows of its own is read by its own storage (`componentStructureShape`);
   * left out, every component's text is read as each language's.
   */
  keptPerLanguage?: (slug: string) => boolean;
  /**
   * The level is a field group's own fields, whose field groups are each stored as a row of their
   * own; inside a group or a repeater they are part of its value.
   */
  rowed?: boolean;
}

/**
 * {@link sharedStructureShape} for one level's fields. `open` stops a layout that reaches itself.
 * With `components`, a component placed at the level is read through its own fields
 * ({@link componentStructureShape}); without, it is no value of the level's.
 */
function shapeOfLevel(
  kind: "repeater" | "group",
  fields: readonly StructuredField[],
  open: WeakSet<object>,
  components?: ComponentReach,
  /** Whether the level is a component's stored whole, every language's (`keptPerLanguage`). */
  storedWhole = false
): SharedStructureShape | null {
  const texts: string[] = [];
  const inner: Record<string, SharedStructureShape> = {};
  const visit = (level: readonly StructuredField[]) => {
    for (const child of level) {
      if (!child.name) {
        // A group with no name only lays fields out: they are values of this level. Saying it is
        // not translated, it shares every field it lays out, as a named one would.
        if (
          child.type === "group" &&
          child.fields &&
          child.localized !== false &&
          !open.has(child)
        ) {
          open.add(child);
          visit(child.fields);
          open.delete(child);
        }
        continue;
      }
      // A row's `id`, declared by its repeater whatever its type, is the key its text is filed
      // by (`rowKeys`), never text: it stays on the structure, where every language finds it.
      if (kind === "repeater" && child.name === "id") continue;
      const added = childShape(
        child,
        child.name,
        open,
        components,
        storedWhole
      );
      if (added === "text") texts.push(child.name);
      else if (added !== null) inner[child.name] = added;
    }
  };
  visit(fields);
  if (texts.length === 0 && Object.keys(inner).length === 0) return null;
  return { kind, texts, inner };
}

/**
 * What one named field of a level adds to the level's shape: the shape of what it translates
 * inside (a component it places, or a container inside), `"text"` where it is translatable text
 * of the level itself, or `null` where it translates nothing.
 */
function childShape(
  child: StructuredField,
  name: string,
  open: WeakSet<object>,
  components: ComponentReach | undefined,
  storedWhole = false
): SharedStructureShape | "text" | null {
  // A field inside saying it is not translated, a container or a component among them, holds no
  // text of any language's: shared whole with the rest of the structure.
  if (child.localized === false) return null;
  if (components && componentSlugsOf(child).length > 0) {
    return componentStructureShape(
      child,
      components.fieldsOf,
      components.open,
      components.rowed === true,
      components.keptPerLanguage
    );
  }
  // A component stored whole keeps its text and its containers on its one row, every language's:
  // only a component placed in it, in rows of its own, keeps text per language.
  if (storedWhole) return null;
  if (isStructureContainer(child)) {
    // A container inside keeps the one structure too, whatever its own flag says: no level of a
    // shared structure has rows of its own per language.
    if (open.has(child) || neverTranslatable(child)) return null;
    open.add(child);
    // A component placed inside it is held in the container's value, stored as what holds it is.
    const nested = shapeOfLevel(
      child.type,
      child.fields ?? [],
      open,
      components && {
        fieldsOf: components.fieldsOf,
        open: components.open,
        rowed: false,
      }
    );
    open.delete(child);
    return nested;
  }
  // The rule a top-level field of a translated entity is classified by.
  return isFieldLocalized({ ...child, name }, true) ? "text" : null;
}

/**
 * The names of the fields a component keeps through an edit (`before` to `after`, both its own
 * fields) whose translated text a container placing it inline reads differently: a field turned
 * translated or shared, or a container inside it whose text inside changes so. Derived from the
 * same reading every inline placement is split and put back by ({@link shapeOfLevel}), so it never
 * disagrees with what a read does. The component's own `slug` reads as `before` or `after`, and any
 * other component it places through `fieldsOf`. A field added or removed is no such change.
 */
export function componentFieldsChangingTranslation(
  slug: string,
  before: readonly StructuredField[],
  after: readonly StructuredField[],
  fieldsOf: ComponentFieldsOf = () => undefined
): string[] {
  const shapeOf = (fields: readonly StructuredField[]) =>
    shapeOfLevel("group", fields, new WeakSet(), {
      fieldsOf: other => (other === slug ? fields : fieldsOf(other)),
      open: new Set([slug]),
    });
  const was = shapeOf(before);
  const now = shapeOf(after);
  const part = (shape: SharedStructureShape | null, name: string) =>
    shape?.texts.includes(name)
      ? "text"
      : JSON.stringify(shape?.inner[name] ?? null, (key, value: unknown) =>
          // Which field groups a field offers says nothing of how one's text is read. A container
          // or a field group of that name holds a shape, never a list.
          key === "offers" && Array.isArray(value) ? undefined : value
        );
  const namesIn = (fields: readonly StructuredField[]) =>
    new Set(
      addressableFields(fields).flatMap(field =>
        typeof field.name === "string" ? [field.name] : []
      )
    );
  const kept = namesIn(after);
  return [...namesIn(before)].filter(
    name => kept.has(name) && part(was, name) !== part(now, name)
  );
}

/**
 * The fields inside an entity's repeaters and groups, at any depth, that a change makes translated
 * where they were shared, by path (`slides.rank`): each field kept by name in a container kept by
 * name, of the same kind, that already kept its text per language before the change. Its value
 * stored on the structure, every language's, would be read as one language's text from then on.
 * A container inside one kept, shared whole before, is read as having kept no text, so each text
 * the change translates inside it is named too (`slides.details.label`). A field added holds no
 * stored value yet; an entity's container that starts keeping text has its overlay seeded from the
 * structure, so neither is named.
 */
export function fieldsTurningTranslatedInside(
  before: readonly StructuredField[],
  after: readonly StructuredField[]
): string[] {
  // A level's fields by name, a group with no name read through, as `shapeOfLevel` reads it.
  const named = (fields: readonly StructuredField[] | undefined) => {
    const out = new Map<string, StructuredField>();
    const visit = (level: readonly StructuredField[]) => {
      for (const field of level) {
        if (typeof field.name === "string" && field.name !== "") {
          out.set(field.name, field);
        } else if (field.type === "group" && field.fields) {
          visit(field.fields);
        }
      }
    };
    visit(fields ?? []);
    return out;
  };
  const found: string[] = [];
  const walk = (
    was: SharedStructureShape,
    now: SharedStructureShape,
    fieldsBefore: readonly StructuredField[] | undefined,
    fieldsAfter: readonly StructuredField[] | undefined,
    path: string
  ): void => {
    const earlier = named(fieldsBefore);
    for (const [name, field] of named(fieldsAfter)) {
      const prior = earlier.get(name);
      if (prior === undefined) continue;
      // Own entries only: a field named like an object's built-ins (`constructor`) is no shape.
      const nestedWas = Object.hasOwn(was.inner, name)
        ? was.inner[name]
        : undefined;
      const nestedNow = Object.hasOwn(now.inner, name)
        ? now.inner[name]
        : undefined;
      if (
        isStructureContainer(field) &&
        prior.type === field.type &&
        nestedNow !== undefined
      ) {
        // A container inside with no shape before was shared whole (`localized: false`, or it held
        // nothing translatable): it kept no text per language, so every text inside it now is new.
        walk(
          nestedWas ?? { kind: nestedNow.kind, texts: [], inner: {} },
          nestedNow,
          prior.fields,
          field.fields,
          `${path}.${name}`
        );
      } else if (!was.texts.includes(name) && now.texts.includes(name)) {
        found.push(`${path}.${name}`);
      }
    }
  };
  const earlier = named(before);
  for (const [name, field] of named(after)) {
    const prior = earlier.get(name);
    if (prior === undefined || prior.type !== field.type) continue;
    const was = sharedStructureShape(prior);
    const now = sharedStructureShape(field);
    if (was === null || now === null) continue;
    walk(was, now, prior.fields, field.fields, name);
  }
  return found.sort();
}

/** The components a field places: one, or a dynamic zone's several; none for any other field. */
function componentSlugsOf(field: StructuredField): string[] {
  const { single, many } = extractFieldGroupReferences(field);
  return many ?? (single === undefined ? [] : [single]);
}

/**
 * The shape of what a component field translates inside, or `null` where it translates nothing:
 * its instances (one, or a list for a repeatable one, each with its id)
 * keep one structure across languages, as a group's or a repeater's rows do, and the text inside
 * is each language's. Read through each component's own fields (`fieldsOf`), every component it
 * places in turn; a component that reaches itself stops there.
 *
 * With `keptPerLanguage`, each component is read as its storage keeps it: one that keeps no value
 * per language holds its text on its one row, every language's, and translates only what a
 * component placed in it keeps per language in rows of its own. Without, every component's text
 * is read as each language's.
 */
export function componentStructureShape(
  field: StructuredField,
  fieldsOf: ComponentFieldsOf,
  open: ReadonlySet<string> = new Set(),
  /** Its instance is a row of its own: a field of the document, or one placed in a field group. */
  rowed = true,
  keptPerLanguage?: (slug: string) => boolean
): SharedStructureShape | null {
  const slugs = componentSlugsOf(field);
  if (slugs.length === 0) return null;
  // A list of instances only where the field is repeatable: one offering several component types
  // (`components`) holds one instance otherwise, stored as an object.
  const kind =
    (field as { repeatable?: unknown }).repeatable === true
      ? "repeater"
      : "group";
  const byType = typeShapes(kind, slugs, fieldsOf, open, keptPerLanguage);
  const shapes = Object.values(byType);
  if (
    shapes.every(
      shape => shape.texts.length === 0 && Object.keys(shape.inner).length === 0
    )
  ) {
    return null;
  }
  const texts = [...new Set(shapes.flatMap(shape => shape.texts))];
  const inner: Record<string, SharedStructureShape> = {};
  for (const shape of shapes) {
    for (const [name, nested] of Object.entries(shape.inner)) {
      inner[name] ??= nested;
    }
  }
  // One field group's instance stored as a row is written in place, whatever id it is sent under.
  const inPlace =
    rowed &&
    kind === "group" &&
    extractFieldGroupReferences(field).many === undefined;
  return {
    kind,
    texts,
    inner,
    ...(slugs.length > 1 ? { byType } : {}),
    ...(inPlace ? { inPlace: true as const } : { fieldGroup: true as const }),
    offers: slugs,
  };
}

/**
 * Each component type's shape for {@link componentStructureShape}: its own fields, each a row of
 * its own, read as its storage keeps it (`keptPerLanguage`). A type that reaches itself is left
 * out.
 */
function typeShapes(
  kind: "repeater" | "group",
  slugs: readonly string[],
  fieldsOf: ComponentFieldsOf,
  open: ReadonlySet<string>,
  keptPerLanguage: ((slug: string) => boolean) | undefined
): Record<string, SharedStructureShape> {
  const byType: Record<string, SharedStructureShape> = {};
  for (const slug of slugs) {
    const fields = open.has(slug) ? undefined : fieldsOf(slug);
    if (!fields) continue;
    const shape = shapeOfLevel(
      kind,
      fields,
      new WeakSet(),
      {
        fieldsOf,
        open: new Set([...open, slug]),
        rowed: true,
        keptPerLanguage,
      },
      keptPerLanguage !== undefined && !keptPerLanguage(slug)
    );
    // A type whose fields translate nothing keeps an empty shape: it still says what an instance
    // of it holds, so one changed to it reads none of another type's text.
    byType[slug] = shape ?? { kind, texts: [], inner: {} };
  }
  return byType;
}

/** The shape a row (or an instance) is read by: its component type's, in a dynamic zone. */
export function shapeOfRow(
  row: Record<string, unknown>,
  shape: SharedStructureShape
): SharedStructureShape {
  if (!shape.byType) return shape;
  const type = readFieldGroupType(row);
  return (type !== undefined && shape.byType[type]) || shape;
}

/**
 * The key each row of a list keeps its translations under: its id, a non-empty string as the
 * system gives every row, or a finite number a repeater declaring its own `id` field may hold, by
 * its text. A row with no such id, or whose id an earlier row of the list already holds, has none,
 * and keeps its translatable values on the structure: two rows never share one overlay entry.
 */
export function rowKeys(rows: readonly unknown[]): (string | undefined)[] {
  const taken = new Set<string>();
  return rows.map(row => {
    const key = rowKeyOf(row);
    if (key === undefined || taken.has(key)) return undefined;
    taken.add(key);
    return key;
  });
}

/**
 * A row's id as an overlay key, before {@link rowKeys} judges it against the other rows: the one
 * rule for which ids a list's rows are kept apart by, which a restore's check of a list's rows asks
 * too.
 */
export function rowKeyOf(row: unknown): string | undefined {
  if (!isPlainRecord(row)) return undefined;
  const { id } = row;
  if (typeof id === "string") return id === "" ? undefined : id;
  return typeof id === "number" && Number.isFinite(id) ? String(id) : undefined;
}

/**
 * One level of a language's overlay as the text alone, for every reader of one: a repeater's held
 * whole, as a list of rows, is read as its split's overlay. A container's value is held whole where
 * it was copied over to the default language from before the container kept its text apart.
 *
 * A group is read as it stands, whole or not: its text is under its fields' names either way, each
 * container inside is asked in its turn, and no reader looks for any other name it holds. So a
 * name the group no longer has, left by a field taken out of it, changes nothing beside it.
 */
export function overlayOf(
  value: unknown,
  shape: SharedStructureShape
): unknown {
  const parsed = valueOf(value);
  return shape.kind === "repeater" && Array.isArray(parsed)
    ? (splitSharedStructure(parsed, shape).overlay ?? {})
    : parsed;
}

/** A value as stored or sent: JSON text read, anything else as it is. */
function valueOf(value: unknown): unknown {
  return parsedValue(value);
}

/**
 * Split a written container value into its structure and one language's overlay. The structure
 * holds every row with its id and order and every shared value; the overlay holds the
 * translatable values, keyed by row id (a group's by field name). A row with no id keeps its
 * translatable values on the structure, so nothing written is lost: rows are given ids before a
 * write is split, and such a row only reaches here from a writer that skipped that step.
 *
 * `overlay` is `undefined` for a value that is not one this shape can split (null, or the wrong
 * kind), which the caller writes as given.
 */
export function splitSharedStructure(
  value: unknown,
  shape: SharedStructureShape
): { structure: unknown; overlay: OverlayLevel | undefined } {
  const parsed = valueOf(value);
  if (shape.kind === "group") {
    const held = instanceHeld(parsed);
    if (!isPlainRecord(held)) return { structure: value, overlay: undefined };
    // A single component instance offering several types is read by its own type's shape.
    const { structure, overlay } = splitLevel(held, shapeOfRow(held, shape));
    return { structure, overlay };
  }
  if (!Array.isArray(parsed)) return { structure: value, overlay: undefined };
  const overlay: OverlayLevel = {};
  const keys = rowKeys(parsed);
  const structure = parsed.map((row, index) => {
    if (!isPlainRecord(row)) return row;
    const id = keys[index];
    if (id === undefined) return row;
    const split = splitLevel(row, shapeOfRow(row, shape));
    if (Object.keys(split.overlay).length > 0) overlay[id] = split.overlay;
    return split.structure;
  });
  return { structure, overlay };
}

/** One row's (or one group's) split: its shared values, and its translatable values by name. */
function splitLevel(
  level: Record<string, unknown>,
  shape: SharedStructureShape
): { structure: Record<string, unknown>; overlay: OverlayLevel } {
  const structure: Record<string, unknown> = { ...level };
  // A key of the held drafts' own, which no value sent under it is.
  delete structure[UNPLACED];
  const overlay: OverlayLevel = {};
  for (const name of shape.texts) {
    if (!Object.hasOwn(structure, name)) continue;
    overlay[name] = structure[name];
    delete structure[name];
  }
  for (const [name, nestedShape] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(structure, name)) continue;
    const nested = splitSharedStructure(structure[name], nestedShape);
    structure[name] = nested.structure;
    if (nested.overlay && Object.keys(nested.overlay).length > 0) {
      overlay[name] = nested.overlay;
    }
  }
  return { structure, overlay };
}

/**
 * A container's value in one language: its structure, with each translatable value filled from
 * the first overlay of `overlays` (a fallback chain's, in its order) holding a value that is not
 * blank for that row and field. Each field falls back on its own. A value no language holds reads
 * as the structure itself holds it, which is how a value stored before the container kept its
 * translations apart still reads, or `null`. Overlay entries of rows the structure does not hold
 * are never read. Overlays and structure may be JSON text.
 */
export function assembleSharedStructure(
  structure: unknown,
  overlays: readonly unknown[],
  shape: SharedStructureShape,
  /**
   * Which rows (or which group) are new rows a change puts there: a translatable value no
   * language and not the structure holds is left unset on one, as the change sent it, not `null`.
   * `null` is a value set empty; unset, a save fills its default.
   */
  isNew?: (row: Record<string, unknown>) => boolean
): unknown {
  const parsed = valueOf(structure);
  const levels = overlays
    .map(overlay => overlayOf(overlay, shape))
    .map(o => (isPlainRecord(o) ? o : {}));
  if (shape.kind === "group") {
    const held = instanceHeld(parsed);
    return isPlainRecord(held)
      ? assembleLevel(
          held,
          levels,
          shapeOfRow(held, shape),
          isNew?.(held) === true
        )
      : structure;
  }
  if (!Array.isArray(parsed)) return structure;
  const keys = rowKeys(parsed);
  return parsed.map((row, index) => {
    if (!isPlainRecord(row)) return row;
    const id = keys[index];
    const rowLevels = levels.map(level => {
      if (id === undefined || !Object.hasOwn(level, id)) return {};
      const entry = level[id];
      return isPlainRecord(entry) ? entry : {};
    });
    return assembleLevel(
      row,
      rowLevels,
      shapeOfRow(row, shape),
      isNew?.(row) === true
    );
  });
}

/** One row (or one group) filled from its overlay entries, in fallback order. */
function assembleLevel(
  level: Record<string, unknown>,
  overlays: readonly OverlayLevel[],
  shape: SharedStructureShape,
  /** A new row: a value nothing holds stays unset (see `assembleSharedStructure`). */
  isNew = false
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...level };
  for (const name of shape.texts) {
    const found = overlays.find(
      overlay => Object.hasOwn(overlay, name) && !isBlank(overlay[name])
    );
    if (found) {
      out[name] = found[name];
    } else if (Object.hasOwn(level, name) && !isBlank(level[name])) {
      out[name] = level[name];
    } else if (
      !isNew ||
      Object.hasOwn(level, name) ||
      overlays.some(overlay => Object.hasOwn(overlay, name))
    ) {
      // Set empty, by a language or by the structure, or a stored row's value no one holds.
      out[name] = null;
    }
  }
  for (const [name, nestedShape] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(level, name)) continue;
    out[name] = assembleSharedStructure(
      level[name],
      overlays.map(overlay =>
        Object.hasOwn(overlay, name) ? overlay[name] : undefined
      ),
      nestedShape,
      // What a new row holds is new with it.
      isNew ? () => true : undefined
    );
  }
  return out;
}

/**
 * One language's overlay `primary` over `fallback`, an older overlay of the same language: each
 * text `primary` holds wins, a blank one included, since a held draft that clears a text means it;
 * each text it does not hold is `fallback`'s. Rows by their key and nested containers in turn,
 * read by `shape`, so a text value that is itself an object (a rich text document) is one value,
 * never merged with another.
 */
export function overlayOver(
  primary: unknown,
  fallback: unknown,
  shape: SharedStructureShape
): OverlayLevel {
  const over = asLevel(overlayOf(primary, shape));
  const under = asLevel(overlayOf(fallback, shape));
  if (shape.kind === "repeater") {
    const out: OverlayLevel = { ...under };
    for (const [key, entry] of Object.entries(over)) {
      out[key] = levelOver(asLevel(entry), asLevel(under[key]), shape);
    }
    return out;
  }
  return levelOver(over, under, shape);
}

/**
 * Held drafts only. A language's held text for a container, with each one-instance group's text
 * keyed by the id of the instance it was written for, as a list's rows already are: `{ [id]: { …texts } }`.
 *
 * Kept by part, a held change's structure is the shared part's and a language's text its own. A list
 * row's text is keyed by the row's id, so it can only ever be laid on that row; a group's was kept
 * by field name alone, so a publish laid it on whatever instance the shared part held, the one a
 * language never wrote for included (an instance put in place of the stored one). Keyed by its
 * instance here, it is laid only on that instance (`heldOverlayOn`).
 *
 * Live storage keeps a group's text by field name ({@link splitSharedStructure}): only the held
 * drafts take this form. A held text written before it (by field name: every key a field's name,
 * which a key here never is) is read as it was, laid on the instance the structure holds.
 *
 * Each row's text names the field group the row is of, as the structure it is split off holds it:
 * a row of another field group under the same id takes none of it. One instance of a field offering
 * several, held with no id of its own, keeps its text under a key made of its field group.
 *
 * @param overlay The container's text as {@link splitSharedStructure} splits it off `structure`.
 */
export function heldOverlayOf(
  overlay: unknown,
  structure: unknown,
  shape: SharedStructureShape
): unknown {
  if (!isPlainRecord(overlay)) return overlay;
  const parsed = valueOf(structure);
  if (shape.kind === "group") {
    const instance = instanceHeld(parsed);
    if (!isPlainRecord(instance)) return overlay;
    const level = innerByStep(
      overlay,
      instance,
      shapeOfRow(instance, shape),
      heldOverlayOf
    );
    const key = heldKeyOf(instance, shape);
    return key === undefined
      ? level
      : { [key]: ofKind(level, kindOf(instance, shape)) };
  }
  return rowsByStep(overlay, parsed, (entry, row) => {
    const level = innerByStep(
      entry,
      row,
      shapeOfRow(row, shape),
      heldOverlayOf
    );
    return shape.fieldGroup === true
      ? ofKind(level, kindOf(row, shape))
      : level;
  });
}

/**
 * The key inside a row's held text for what is laid on nothing: text that names no field group,
 * under a name a read rule of another one guards (`doubtedIn`). It is shown to nobody and put live
 * nowhere, and kept until a save changes the row's text under that name, or the language's waiting
 * change goes. No field is named so.
 */
export const UNPLACED = "~unplaced";

/**
 * The field group a row (or an instance) is of: the one its field offers, whatever the row says, or
 * the one it names where its field offers several.
 */
function kindOf(
  row: Record<string, unknown>,
  shape: SharedStructureShape
): string | undefined {
  return shape.offers?.length === 1
    ? shape.offers[0]
    : readFieldGroupType(row) || undefined;
}

/** A row's held text, naming the field group `kind` it is of. */
function ofKind(level: OverlayLevel, kind: string | undefined): OverlayLevel {
  if (kind === undefined) return level;
  const out = { ...level };
  writeFieldGroupType(out, kind);
  return out;
}

/** A row's held text alone: without the field group it names, or what is laid on nothing. */
function textAlone(entry: OverlayLevel): OverlayLevel {
  const out = { ...entry };
  clearFieldGroupType(out);
  delete out[UNPLACED];
  return out;
}

/** The key the text of an instance of `kind` with no id of its own is held under: never a field's name. */
const keyOfKind = (kind: string) => idForKind("", kind);

/** The key a language's held text of `instance` is kept under; none where it is kept by field name. */
function heldKeyOf(
  instance: Record<string, unknown>,
  shape: SharedStructureShape
): string | undefined {
  const id = instanceKeyOf(instance, shape);
  if (id !== undefined || shape.fieldGroup !== true) return id;
  const kind = shape.offers?.length === 1 ? undefined : kindOf(instance, shape);
  return kind === undefined ? undefined : keyOfKind(kind);
}

/** `level`'s entry for `instance`: under its id, else the one held for its kind while it had none. */
function entryOf(
  level: OverlayLevel,
  instance: Record<string, unknown>,
  shape: SharedStructureShape
): unknown {
  const key = heldKeyOf(instance, shape);
  const kind = kindOf(instance, shape);
  return (
    (key === undefined ? undefined : level[key]) ??
    (kind === undefined ? undefined : level[keyOfKind(kind)])
  );
}

/**
 * A held text as its level: JSON text read, and a list's rows held whole as the text split off
 * them, each row's of the field group it names itself.
 */
function heldLevelOf(held: unknown, shape: SharedStructureShape): unknown {
  const parsed = valueOf(held);
  if (shape.kind !== "repeater" || !Array.isArray(parsed)) return parsed;
  const { structure, overlay } = splitSharedStructure(parsed, shape);
  return heldOverlayOf(overlay, structure, { ...shape, offers: undefined });
}

/**
 * The names of `entry`, a row's held text naming no field group, whose text may be another field
 * group's than `kind`, the row's, and kept back there by a read rule: each name such a rule guards
 * in any other registered one, and each whose value holds one at any depth, a rich text document
 * being one value. A field inside holding instances is judged by them in turn. None for one instance
 * kept by field name in a field offering one field group, whose text was only ever that one's, nor
 * for a cleared text (`holdsNothing`) kept under an instance's own key: it keeps nothing back, and
 * left out, the text it cleared would be read in its place.
 */
function doubtedIn(
  entry: OverlayLevel,
  kind: string | undefined,
  { shape, levelShape, byKey, ofInstance = byKey }: RowRead
): OverlayLevel {
  if (!holdsInstances(shape) || readFieldGroupType(entry) !== undefined) {
    return {};
  }
  if (!byKey && shape.offers?.length === 1) return {};
  const guarded = namesGuardedInOtherFieldGroups(kind);
  if (guarded.size === 0) return {};
  const holdsGuarded = (stored: unknown): boolean => {
    const value = valueOf(stored);
    if (Array.isArray(value)) return value.some(holdsGuarded);
    return (
      isPlainRecord(value) &&
      !isRichTextAlone(value) &&
      Object.entries(value).some(
        ([key, inner]) => guarded.has(key) || holdsGuarded(inner)
      )
    );
  };
  const judgedInTurn = (name: string, value: unknown) => {
    const inner = Object.hasOwn(levelShape.inner, name)
      ? levelShape.inner[name]
      : undefined;
    if (inner === undefined || !holdsInstances(inner)) return false;
    return (
      inner.kind === "repeater" ||
      inner.offers?.length !== 1 ||
      (isPlainRecord(value) && isTextByInstance(value))
    );
  };
  return Object.fromEntries(
    Object.entries(textAlone(entry)).filter(
      ([name, value]) =>
        (guarded.has(name) ||
          (!judgedInTurn(name, value) && holdsGuarded(value))) &&
        !(ofInstance && holdsNothing(value))
    )
  );
}

/**
 * Whether `value` is a rich text document and nothing beside it, so one text value: a container's
 * text is under its fields' names or its rows' ids, and a list of nodes is under neither.
 */
const isRichTextAlone = (value: Record<string, unknown>): boolean =>
  isRichTextValue(value) && Object.keys(value).length === 1;

/**
 * `value`, where it is a record, and every record it holds, at any depth; a rich text document is
 * one text value, and its nodes are none of them.
 */
export function recordsIn(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(recordsIn);
  if (!isPlainRecord(value) || isRichTextAlone(value)) return [];
  return [value, ...Object.values(value).flatMap(recordsIn)];
}

/** A container held as JSON text, read; any other value, a text that is none included, as it is. */
const containerOf = (value: unknown): unknown =>
  typeof value === "string" && /^\s*[[{]/.test(value)
    ? (valueOf(value) ?? value)
    : value;

/**
 * Whether some record `value` holds meets `test`, at any depth and in JSON text, a rich text
 * document being one text value (`recordsIn`). It copies nothing, for a question asked of every
 * version read.
 */
export function someRecordIn(
  value: unknown,
  test: (record: Record<string, unknown>) => boolean
): boolean {
  const read = containerOf(value);
  if (Array.isArray(read)) return read.some(each => someRecordIn(each, test));
  if (!isPlainRecord(read) || isRichTextAlone(read)) return false;
  return (
    test(read) || Object.values(read).some(each => someRecordIn(each, test))
  );
}

/** A copy of `value` with every container it holds as JSON text read, at any depth. */
export function withTextsRead(value: unknown): unknown {
  const read = containerOf(value);
  if (Array.isArray(read)) return read.map(withTextsRead);
  if (!isPlainRecord(read)) return value;
  return Object.fromEntries(
    Object.entries(read).map(([key, inner]) => [key, withTextsRead(inner)])
  );
}

/**
 * Whether `snapshot` holds text a waiting change keeps apart from its rows: by instance id
 * (`isTextByInstance`), or laid on nothing (`UNPLACED`).
 */
export function holdsTextApart(snapshot: unknown): boolean {
  return someRecordIn(
    snapshot,
    level => Object.hasOwn(level, UNPLACED) || isTextByInstance(level)
  );
}

/** The nodes of a rich text that only lay out the text inside them. */
const TEXT_LAYOUT = new Set<unknown>([
  ...["root", "paragraph", "heading", "quote", "code"],
  ...["list", "listitem", "link", "autolink"],
]);

/**
 * Whether a rich text's node holds nothing: only text that is blank and line breaks. Emptied, an
 * editor can leave the block the text was in, a heading or a list's item, so those are as empty as
 * a paragraph here. A node of any other kind, a picture say, is something, whatever it holds.
 */
const nodeHoldsNothing = (node: unknown): boolean => {
  if (!isPlainRecord(node)) return false;
  if (node.type === "text") return isBlank(node.text);
  if (!TEXT_LAYOUT.has(node.type)) return node.type === "linebreak";
  return Array.isArray(node.children) && node.children.every(nodeHoldsNothing);
};

/**
 * Whether a held text is cleared: blank (`isBlank`), or a container, held as JSON text too, or a
 * rich text document that holds nothing else.
 */
const holdsNothing = (held: unknown): boolean => {
  const value = containerOf(held);
  if (Array.isArray(value)) return value.every(holdsNothing);
  if (!isPlainRecord(value)) return isBlank(value);
  return isRichTextAlone(value)
    ? nodeHoldsNothing(value.root)
    : Object.values(value).every(holdsNothing);
};

/**
 * How a row's held text is read: its field's shape, its own, whether it is kept under a key, and
 * whether that key is an instance's own, so a cleared text in it is that instance's.
 */
interface RowRead {
  shape: SharedStructureShape;
  levelShape: SharedStructureShape;
  byKey: boolean;
  ofInstance?: boolean;
}

/** `entry` without the names of `left`. */
const without = (entry: OverlayLevel, left: OverlayLevel): OverlayLevel =>
  Object.fromEntries(
    Object.entries(entry).filter(([name]) => !Object.hasOwn(left, name))
  );

/** Whether a row's held text names another field group than the row's. */
function ofAnotherKind(
  entry: OverlayLevel,
  row: Record<string, unknown>,
  shape: SharedStructureShape
): boolean {
  const named = holdsInstances(shape) ? readFieldGroupType(entry) : undefined;
  return named !== undefined && named !== kindOf(row, shape);
}

/** A row's held text as what of it is laid on the row (`heldOverlayOn`). */
function laidOn(
  entry: OverlayLevel,
  row: Record<string, unknown>,
  shape: SharedStructureShape,
  byKey: boolean
): OverlayLevel {
  if (ofAnotherKind(entry, row, shape)) return {};
  const levelShape = shapeOfRow(row, shape);
  const own = holdsInstances(shape) ? textAlone(entry) : entry;
  const doubted = doubtedIn(entry, kindOf(row, shape), {
    shape,
    levelShape,
    byKey,
  });
  return innerByStep(without(own, doubted), row, levelShape, heldOverlayOn);
}

/** One step of a walk of a held text: one container's text, read against its structure. */
type HeldStep = (
  value: unknown,
  structure: unknown,
  shape: SharedStructureShape
) => unknown;

/** `entry`, one row's (or one instance's) text, with each container inside it read by `step`. */
function innerByStep(
  entry: OverlayLevel,
  structure: Record<string, unknown>,
  shape: SharedStructureShape,
  step: HeldStep
): OverlayLevel {
  const out: OverlayLevel = { ...entry };
  for (const [name, nested] of Object.entries(shape.inner)) {
    if (Object.hasOwn(out, name)) {
      out[name] = step(out[name], structure[name], nested);
    }
  }
  return out;
}

/** A list's text, keyed by row id, each row's as `read` gives it against that row. */
function rowsByStep(
  overlay: OverlayLevel,
  parsed: unknown,
  read: (entry: OverlayLevel, row: Record<string, unknown>) => OverlayLevel
): OverlayLevel {
  const rows = keyedRowsOf(parsed);
  const out: OverlayLevel = {};
  for (const [key, entry] of Object.entries(overlay)) {
    const row = rows.get(key);
    out[key] = row && isPlainRecord(entry) ? read(entry, row) : entry;
  }
  return out;
}

/**
 * A language's held text ({@link heldOverlayOf}) as the text that belongs on `structure`, keyed as
 * {@link splitSharedStructure} keys one (a group's by field name), for every reader of a held
 * draft. A group's text keyed by another instance's id is none of this instance's: left out. One
 * held before the text was keyed (by field name) is this instance's, as it was read before. A row's
 * text of another field group than the row's is none of its either, and neither is one naming no
 * field group under a name another one guards (`doubtedIn`).
 */
export function heldOverlayOn(
  held: unknown,
  structure: unknown,
  shape: SharedStructureShape
): unknown {
  const level = heldLevelOf(held, shape);
  if (!isPlainRecord(level)) return held;
  const parsed = valueOf(structure);
  if (shape.kind === "group") {
    const instance = instanceHeld(parsed);
    const keyed = keyedByInstance(level, shape);
    // No instance to lay it on: text kept for an instance is none of the field's.
    if (!isPlainRecord(instance)) return keyed ? {} : level;
    const entry = keyed ? entryOf(level, instance, shape) : level;
    return isPlainRecord(entry) ? laidOn(entry, instance, shape, keyed) : {};
  }
  return rowsByStep(level, parsed, (entry, row) =>
    laidOn(entry, row, shape, true)
  );
}

/**
 * A language's held text ({@link heldOverlayOf}) whole, keyed as {@link splitSharedStructure} keys
 * one, for a copy that keeps all a waiting change held: the text laid on each row, naming no field
 * group, and the row's text that is laid on nothing under `UNPLACED`, that of another field group
 * included, so a reader can tell which is which. One instance's text is the one held for the
 * instance `structure` holds, or for one that had no id. Kept under no id there, nothing says later
 * whose it was, so each name any field group guards is told apart in it, its own one's too.
 */
export function heldOverlayWhole(
  held: unknown,
  structure: unknown,
  shape: SharedStructureShape
): unknown {
  const level = heldLevelOf(held, shape);
  if (!isPlainRecord(level)) return held;
  const parsed = valueOf(structure);
  const alone = shape.kind === "group";
  const whole = (entry: OverlayLevel, row: Record<string, unknown>) => {
    const levelShape = shapeOfRow(row, shape);
    const own = textAlone(entry);
    const left = ofAnotherKind(entry, row, shape)
      ? own
      : doubtedIn(alone ? own : entry, alone ? undefined : kindOf(row, shape), {
          shape,
          levelShape,
          byKey: true,
          ofInstance: !alone,
        });
    const unplaced = { ...left, ...asLevel(entry[UNPLACED]) };
    return {
      ...innerByStep(without(own, left), row, levelShape, heldOverlayWhole),
      ...(Object.keys(unplaced).length > 0 ? { [UNPLACED]: unplaced } : {}),
    };
  };
  if (shape.kind === "group") {
    const instance = asLevel(instanceHeld(parsed));
    if (!keyedByInstance(level, shape)) return whole(level, instance);
    const entry =
      entryOf(level, instance, shape) ??
      Object.entries(level).find(
        ([key, each]) => key === keyOfKind(readFieldGroupType(each) ?? "")
      )?.[1];
    return isPlainRecord(entry) ? whole(entry, instance) : {};
  }
  const rows = keyedRowsOf(parsed);
  return Object.fromEntries(
    Object.entries(level).map(([key, entry]) => [
      key,
      isPlainRecord(entry) ? whole(entry, rows.get(key) ?? {}) : entry,
    ])
  );
}

/**
 * The key a language's held text of a one-instance group is kept under (`heldOverlayOf`): the id
 * of a field-group instance, where it is a UUID, as every id the system gives one is. None for an
 * ordinary group, whose `id`, where it declares one, is a field like any other, nor for an
 * instance a client named otherwise: their text stays kept by field name, as every group's was.
 */
function instanceKeyOf(
  instance: Record<string, unknown>,
  shape: SharedStructureShape
): string | undefined {
  if (shape.fieldGroup !== true) return undefined;
  const key = rowKeyOf(instance);
  return isUuid(key) ? key : undefined;
}

/**
 * Whether a level of held text is a one-instance group's kept by instance ({@link heldOverlayOf}):
 * it holds a key, each key an instance's UUID (which no field's name ever is) and each entry that
 * instance's text. The one test every reader of a held draft applies, the walk read rules make
 * over a document's field groups included, so each reads the text as its writer kept it.
 */
export function isTextByInstance(level: Record<string, unknown>): boolean {
  const keys = Object.keys(level);
  return (
    keys.length > 0 &&
    keys.every(key => isUuid(key) && isPlainRecord(level[key]))
  );
}

/** {@link isTextByInstance}, for a field holding field-group instances. */
function keyedByInstance(
  level: OverlayLevel,
  shape: SharedStructureShape
): boolean {
  return shape.fieldGroup === true && isTextByInstance(level);
}

/**
 * `next`, a language's held text after a save, with each group's text `before` held for another
 * instance kept beside it: text written for an instance the shared part has since put another in
 * place of stays the language's until it publishes or discards, laid on nothing meanwhile, and on
 * that instance again should it come back under its id. Lists keep theirs by row as before. What a
 * row's text holds that is laid on nothing (`UNPLACED`) stays with it too, name by name, until a
 * save changes the row's text under that name: from `replaced`, the text of the document the save
 * replaced, kept as `next` is.
 */
export function withHeldElsewhere(
  next: unknown,
  before: unknown,
  structure: unknown,
  shape: SharedStructureShape,
  replaced?: unknown
): unknown {
  const was = heldLevelOf(before, shape);
  if (!isPlainRecord(was)) return next;
  const parsed = valueOf(structure);
  return shape.kind === "group"
    ? groupWithHeldElsewhere(next, was, instanceHeld(parsed), shape, replaced)
    : rowsWithHeldElsewhere(next, was, parsed, shape, asLevel(replaced));
}

/** {@link withHeldElsewhere} for a group's level, whose one instance the structure holds. */
function groupWithHeldElsewhere(
  next: unknown,
  before: OverlayLevel,
  instance: unknown,
  shape: SharedStructureShape,
  replaced: unknown
): unknown {
  const held = isPlainRecord(instance) ? instance : undefined;
  const level = asLevel(replaced);
  const earlier =
    held !== undefined && keyedByInstance(level, shape)
      ? entryOf(level, held, shape)
      : level;
  if (!keyedByInstance(before, shape)) {
    return byNameWithHeldElsewhere(next, before, held, shape, earlier);
  }
  const now = isPlainRecord(next) ? next : {};
  if (Object.keys(now).length > 0 && !keyedByInstance(now, shape)) {
    return next;
  }
  const out = keptBeside(now, before, held, shape, earlier);
  return Object.keys(out).length > 0 ? out : next;
}

/**
 * {@link withHeldElsewhere} for a group's level `before` kept by field name: the structure's one
 * instance's, whether `next` keeps it so too (a group with no id, as a plain group is) or by key.
 */
function byNameWithHeldElsewhere(
  next: unknown,
  before: OverlayLevel,
  instance: Record<string, unknown> | undefined,
  shape: SharedStructureShape,
  replaced: unknown
): unknown {
  if (instance === undefined) return next;
  const read = { shape, byKey: false, replaced };
  if (!isPlainRecord(next) || !keyedByInstance(next, shape)) {
    return rowWithHeldElsewhere(next, before, instance, read);
  }
  const key = heldKeyOf(instance, shape);
  if (key === undefined) return next;
  const own = rowWithHeldElsewhere(next[key], before, instance, read);
  return own === undefined ? next : { ...next, [key]: own };
}

/**
 * `now`, a group's text keyed by instance, with each instance's text `before` held for another
 * than `instance` kept beside it, and `instance`'s own containers keeping theirs in turn.
 */
function keptBeside(
  now: OverlayLevel,
  before: OverlayLevel,
  instance: Record<string, unknown> | undefined,
  shape: SharedStructureShape,
  replaced: unknown
): OverlayLevel {
  const key = instance === undefined ? undefined : heldKeyOf(instance, shape);
  const was =
    instance === undefined ? undefined : entryOf(before, instance, shape);
  const out: OverlayLevel = { ...now };
  for (const [id, entry] of Object.entries(before)) {
    if (id !== key && entry !== was && !Object.hasOwn(out, id)) out[id] = entry;
  }
  if (instance === undefined || key === undefined) return out;
  const own = rowWithHeldElsewhere(out[key], was, instance, {
    shape,
    byKey: true,
    replaced,
  });
  if (own !== undefined) out[key] = own;
  return out;
}

/** {@link withHeldElsewhere} for a list's text: each row's containers in turn, by its id. */
function rowsWithHeldElsewhere(
  next: unknown,
  before: OverlayLevel,
  parsed: unknown,
  shape: SharedStructureShape,
  replaced: OverlayLevel
): unknown {
  const out: OverlayLevel = { ...asLevel(next) };
  for (const [id, row] of keyedRowsOf(parsed)) {
    const own = rowWithHeldElsewhere(out[id], before[id], row, {
      shape,
      byKey: true,
      replaced: replaced[id],
    });
    if (own !== undefined) out[id] = own;
  }
  return Object.keys(out).length > 0 ? out : next;
}

/**
 * One row's (or one instance's) text `next` after a save, none where the save wrote none, with what
 * `before`, its earlier held text, keeps in it. Text of another field group than the row's keeps
 * nothing: what is inside it was held under that one.
 */
function rowWithHeldElsewhere(
  next: unknown,
  before: unknown,
  row: Record<string, unknown>,
  {
    shape,
    byKey,
    replaced,
  }: Pick<RowRead, "shape" | "byKey"> & { replaced: unknown }
): unknown {
  if (!isPlainRecord(before) || ofAnotherKind(before, row, shape)) return next;
  const levelShape = shapeOfRow(row, shape);
  const kind = kindOf(row, shape);
  const doubted = doubtedIn(before, kind, { shape, levelShape, byKey });
  const own = asLevel(next);
  const earlier = asLevel(replaced);
  const out = elsewhereLevel(
    own,
    without(before, doubted),
    row,
    levelShape,
    earlier
  );
  const unplaced = Object.entries({
    ...(holdsInstances(shape) ? asLevel(before[UNPLACED]) : {}),
    ...doubted,
  }).filter(([name]) =>
    // The texts themselves, never read as JSON.
    isDeepStrictEqual(withoutBlanks(own[name]), withoutBlanks(earlier[name]))
  );
  if (unplaced.length > 0) {
    out[UNPLACED] = Object.fromEntries(unplaced);
  } else if (Object.keys(out).length === 0) return next;
  return shape.fieldGroup === true ? ofKind(out, kind) : out;
}

/**
 * `next`, one row's (or one instance's) text, with each container inside it keeping the text
 * `before` held for an instance of its own put in another's place ({@link withHeldElsewhere}).
 */
function elsewhereLevel(
  next: OverlayLevel,
  before: OverlayLevel,
  structure: Record<string, unknown>,
  shape: SharedStructureShape,
  replaced: OverlayLevel
): OverlayLevel {
  const out: OverlayLevel = { ...next };
  for (const [name, nested] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(before, name)) continue;
    const kept = withHeldElsewhere(
      out[name],
      before[name],
      structure[name],
      nested,
      replaced[name]
    );
    if (kept !== undefined) out[name] = kept;
  }
  return out;
}

/** {@link overlayOver} for one row's (or one group's) entry. */
function levelOver(
  over: OverlayLevel,
  under: OverlayLevel,
  shape: SharedStructureShape
): OverlayLevel {
  const out: OverlayLevel = { ...under };
  for (const name of shape.texts) {
    if (Object.hasOwn(over, name)) out[name] = over[name];
  }
  for (const [name, nested] of Object.entries(shape.inner)) {
    if (Object.hasOwn(over, name)) {
      out[name] = overlayOver(over[name], under[name], nested);
    }
  }
  return out;
}

/**
 * The texts container value `after` holds that differ from `before`, the same container's value
 * as it stood earlier, a blank text included: where a hook reshaped the answer of a container the
 * save left out. Each row (or the group) is read by its own shape, its kind's in a container
 * offering several, and matched to its earlier self by its key; nested containers in turn, a text
 * that is itself an object (a rich text document) compared whole. Given as an overlay, keyed as
 * {@link splitSharedStructure} keys one; `undefined` where nothing differs.
 */
export function changedTexts(
  after: unknown,
  before: unknown,
  shape: SharedStructureShape
): OverlayLevel | undefined {
  const now = valueOf(after);
  const was = valueOf(before);
  if (shape.kind === "group") {
    return isPlainRecord(now)
      ? changedLevel(now, asLevel(was), shapeOfRow(now, shape))
      : undefined;
  }
  if (!Array.isArray(now)) return undefined;
  const earlier = new Map<string, Record<string, unknown>>();
  if (Array.isArray(was)) {
    const wasKeys = rowKeys(was);
    was.forEach((row, index) => {
      const key = wasKeys[index];
      if (key !== undefined && isPlainRecord(row)) earlier.set(key, row);
    });
  }
  const keys = rowKeys(now);
  const out: OverlayLevel = {};
  now.forEach((row, index) => {
    const key = keys[index];
    if (key === undefined || !isPlainRecord(row)) return;
    const changed = changedLevel(
      row,
      earlier.get(key) ?? {},
      shapeOfRow(row, shape)
    );
    if (changed !== undefined) out[key] = changed;
  });
  return Object.keys(out).length > 0 ? out : undefined;
}

/** {@link changedTexts} for one row (or one group), read by its own shape. */
function changedLevel(
  now: Record<string, unknown>,
  was: Record<string, unknown>,
  shape: SharedStructureShape
): OverlayLevel | undefined {
  const out: OverlayLevel = {};
  for (const name of shape.texts) {
    if (Object.hasOwn(now, name) && !isDeepStrictEqual(now[name], was[name])) {
      out[name] = now[name];
    }
  }
  for (const [name, nested] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(now, name)) continue;
    const changed = changedTexts(now[name], was[name], nested);
    if (changed !== undefined) out[name] = changed;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * `value`, a container's value read by `shape`, with each text of `texts` (an overlay, as
 * {@link changedTexts} gives one) put in its place as it is, a blank one included, unlike an
 * overlay a read assembles, where a blank text falls back. Rows by their key, a row `value` no
 * longer holds passed over.
 */
export function withTextsAt(
  value: unknown,
  texts: OverlayLevel,
  shape: SharedStructureShape
): unknown {
  const parsed = valueOf(value);
  const put = (
    level: Record<string, unknown>,
    entry: OverlayLevel,
    levelShape: SharedStructureShape
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...level };
    for (const name of levelShape.texts) {
      if (Object.hasOwn(entry, name)) out[name] = entry[name];
    }
    for (const [name, nested] of Object.entries(levelShape.inner)) {
      if (Object.hasOwn(entry, name) && isPlainRecord(entry[name])) {
        out[name] = withTextsAt(out[name], entry[name], nested);
      }
    }
    return out;
  };
  if (shape.kind === "group") {
    return isPlainRecord(parsed)
      ? asStoredLike(value, put(parsed, texts, shapeOfRow(parsed, shape)))
      : value;
  }
  if (!Array.isArray(parsed)) return value;
  const keys = rowKeys(parsed);
  return asStoredLike(
    value,
    parsed.map((row, index) => {
      const key = keys[index];
      const entry = key === undefined ? undefined : texts[key];
      return isPlainRecord(row) && isPlainRecord(entry)
        ? put(row, entry, shapeOfRow(row, shape))
        : row;
    })
  );
}

/** A value as an overlay level: a plain record, or an empty one. */
function asLevel(value: unknown): OverlayLevel {
  return isPlainRecord(value) ? value : {};
}

/**
 * `overlay` without the entries of rows `structure` no longer holds, at every depth, and whether
 * anything was dropped. Run on every language's overlay when a write changes the structure, so a
 * removed row's translations go with it rather than waiting for a row given its id again.
 *
 * `before`, the structure the write replaced, tells a component instance that kept its id but
 * changed type: its text is the earlier type's, even for a field both types name alike, so it
 * goes. Left out, an instance is judged by its type alone.
 */
export function pruneOverlay(
  overlay: unknown,
  structure: unknown,
  shape: SharedStructureShape,
  before?: unknown
): { overlay: OverlayLevel; changed: boolean } {
  const parsed = valueOf(overlay);
  const level = isPlainRecord(parsed) ? parsed : {};
  const kept = valueOf(structure);
  const earlier = valueOf(before);
  if (shape.kind === "group") {
    const now = instanceHeld(kept);
    const was = instanceHeld(earlier);
    return pruneLevel(
      level,
      isPlainRecord(now) ? now : {},
      shape,
      isPlainRecord(was) ? was : undefined
    );
  }
  const rows = keyedRowsOf(kept);
  const earlierRows = keyedRowsOf(earlier);
  const out: OverlayLevel = {};
  let changed = false;
  for (const [id, entry] of Object.entries(level)) {
    const row = rows.get(id);
    if (!row || !isPlainRecord(entry)) {
      changed = true;
      continue;
    }
    const pruned = pruneLevel(entry, row, shape, earlierRows.get(id));
    out[id] = pruned.overlay;
    changed ||= pruned.changed;
  }
  return { overlay: out, changed };
}

/**
 * One row's (or one group's) overlay entry pruned against its structure, read by the type it
 * records (`shapeOfRow`): its nested containers' removed rows go, and so does the text of another
 * type of the same component, which an instance that changed type no longer holds. A key no type
 * describes is left alone: this level's shape may have been read without its components' fields.
 */
function pruneLevel(
  entry: OverlayLevel,
  structure: Record<string, unknown>,
  levelShape: SharedStructureShape,
  before?: Record<string, unknown>
): { overlay: OverlayLevel; changed: boolean } {
  const shape = shapeOfRow(structure, levelShape);
  const out: OverlayLevel = { ...entry };
  let changed = false;
  // An instance whose type changed since `before` holds none of its text: all of it is the
  // earlier type's, a field both types name alike among it.
  const typeChanged =
    levelShape.byType !== undefined &&
    before !== undefined &&
    readFieldGroupType(before) !== readFieldGroupType(structure);
  if (typeChanged || shape !== levelShape) {
    const own = new Set(
      typeChanged ? [] : [...shape.texts, ...Object.keys(shape.inner)]
    );
    const anyType = new Set([
      ...levelShape.texts,
      ...Object.keys(levelShape.inner),
    ]);
    for (const name of Object.keys(out)) {
      if (anyType.has(name) && !own.has(name)) {
        delete out[name];
        changed = true;
      }
    }
  }
  for (const [name, nestedShape] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(out, name)) continue;
    const nested = pruneOverlay(
      out[name],
      structure[name],
      nestedShape,
      before?.[name]
    );
    out[name] = nested.overlay;
    changed ||= nested.changed;
  }
  return { overlay: out, changed };
}

/** A list's rows that have a key ({@link rowKeys}), by it; none for a value that is no list. */
function keyedRowsOf(value: unknown): Map<string, Record<string, unknown>> {
  const rows = new Map<string, Record<string, unknown>>();
  if (!Array.isArray(value)) return rows;
  const keys = rowKeys(value);
  value.forEach((row, index) => {
    const id = keys[index];
    if (id !== undefined && isPlainRecord(row)) rows.set(id, row);
  });
  return rows;
}

/**
 * Whether `value`, held for one language, is the container's whole value rather than the text
 * alone: a repeater's rows (its text is keyed by row id, never a list), or a group holding a value
 * that is not text, or holding a container inside that is whole, at any depth (a list inside is
 * rows, never text). A group holding text alone reads the same either way, and is the text.
 */
export function isWholeValue(
  value: unknown,
  shape: SharedStructureShape
): boolean {
  const parsed = valueOf(value);
  if (shape.kind === "repeater") return Array.isArray(parsed);
  if (!isPlainRecord(parsed)) return false;
  const text = new Set([...shape.texts, ...Object.keys(shape.inner)]);
  return Object.keys(parsed).some(
    key =>
      !text.has(key) ||
      (Object.hasOwn(shape.inner, key) &&
        isWholeValue(parsed[key], shape.inner[key]))
  );
}

/**
 * Whether two structures of a container are the same: both a structure or neither, and the same
 * rows, ids, order and shared values, a blank value read as an absent one. A structure coming to
 * be, or going, is a change even when it holds nothing: a group first written with only its text
 * has an empty structure that text is laid on, which a comparison leaving out blanks reads as none.
 */
export function sameStructure(a: unknown, b: unknown): boolean {
  return holdsStructure(a) === holdsStructure(b) && sameShare(a, b);
}

/** Whether `value` is a structure at all, a group's object or a repeater's rows, read as stored. */
function holdsStructure(value: unknown): boolean {
  const read = valueOf(value);
  return typeof read === "object" && read !== null;
}

/**
 * Whether `value`, a container's value, holds translatable text on a row or component instance
 * that has no key of its own (no id, or one an earlier row of its list holds), at any depth: text
 * a split cannot file by row, so it stays on the structure ({@link splitSharedStructure}), where
 * it would be read as every language's.
 */
export function holdsUnkeyedText(
  value: unknown,
  shape: SharedStructureShape
): boolean {
  const parsed = valueOf(value);
  if (shape.kind === "group") {
    const held = instanceHeld(parsed);
    return (
      isPlainRecord(held) &&
      innerHoldsUnkeyedText(held, shapeOfRow(held, shape))
    );
  }
  if (!Array.isArray(parsed)) return false;
  const keys = rowKeys(parsed);
  return parsed.some((row, index) => {
    if (!isPlainRecord(row)) return false;
    const rowShape = shapeOfRow(row, shape);
    // A row with no key: any text of its own, or text in a list inside it.
    if (keys[index] === undefined) {
      const { overlay } = splitLevel(row, rowShape);
      if (!sameShare(overlay, {})) return true;
    }
    return innerHoldsUnkeyedText(row, rowShape);
  });
}

/** Whether a container nested in `level` holds text on a row with no key. */
function innerHoldsUnkeyedText(
  level: Record<string, unknown>,
  shape: SharedStructureShape
): boolean {
  return Object.entries(shape.inner).some(
    ([name, nested]) =>
      Object.hasOwn(level, name) && holdsUnkeyedText(level[name], nested)
  );
}

/** Whether `value`, a container's value, holds any translatable text at any depth. */
export function holdsText(
  value: unknown,
  shape: SharedStructureShape
): boolean {
  const { overlay } = splitSharedStructure(value, shape);
  return overlay !== undefined && !sameShare(overlay, {});
}

/**
 * Whether two shares of a container (two structures, or two overlays) hold the same: JSON text
 * read (the stored value alone; the text values inside are values, never JSON), and a blank value
 * read as an absent one at every depth, since both read as nothing there (or nothing translated).
 * The one comparison a held share is judged changed by and an upgrade judges languages alike by.
 */
export function sameShare(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(
    withoutBlanks(valueOf(a)),
    withoutBlanks(valueOf(b))
  );
}

/**
 * `value` with every blank value left out, at every depth, and an object left with nothing in it
 * left out too: a row's text entry holding only blanks reads as no entry, as a split leaves none.
 */
function withoutBlanks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBlanks);
  if (!isPlainRecord(value)) return isBlank(value) ? undefined : value;
  const out: Record<string, unknown> = {};
  // A component instance's own row timestamps are no content of it (`component-row-content`).
  for (const [key, inner] of componentRowContentEntries(value)) {
    const kept = withoutBlanks(inner);
    if (kept !== undefined) out[key] = kept;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** `value` in the representation `like` came in: JSON text where `like` was text. */
function asStoredLike(like: unknown, value: unknown): unknown {
  return typeof like === "string" && value !== null && value !== undefined
    ? JSON.stringify(value)
    : value;
}

/**
 * {@link splitSharedStructure} for a value on its way to storage: the structure and the overlay
 * come back as JSON text where the value was text, as an earlier step of the write encoded it. A
 * value that is not one this shape splits (null, cleared) is the structure as given, and clears
 * the language's overlay.
 */
export function splitStoredValue(
  value: unknown,
  shape: SharedStructureShape
): { structure: unknown; overlay: unknown } {
  const { structure, overlay } = splitSharedStructure(value, shape);
  if (overlay === undefined) return { structure: value, overlay: null };
  return {
    structure: asStoredLike(value, structure),
    overlay: asStoredLike(value, overlay),
  };
}

/**
 * {@link assembleSharedStructure} for a value read from storage: the assembled value comes back
 * as JSON text where the structure was text, as the rest of the read expects a stored value.
 */
export function assembleStoredValue(
  structure: unknown,
  overlays: readonly unknown[],
  shape: SharedStructureShape
): unknown {
  const assembled = assembleSharedStructure(structure, overlays, shape);
  // A structure this shape cannot read comes back as it is, and stays as it was stored.
  return assembled === structure
    ? structure
    : asStoredLike(structure, assembled);
}

/**
 * Whether a structure a save writes is the one the row stores, read as values (`parsedValue`):
 * stored as JSON text on one driver and as an object on another, the two compare by what they
 * hold. A save writing back the same structure changes nothing the row's version covers.
 */
export function sameSharedStructure(
  written: unknown,
  stored: unknown
): boolean {
  if (stored === undefined) return false;
  return isDeepStrictEqual(parsedValue(written), parsedValue(stored));
}

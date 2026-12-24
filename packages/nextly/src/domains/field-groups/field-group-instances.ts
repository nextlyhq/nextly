/**
 * The field-group instances a document holds, wherever they sit.
 *
 * One walk for every pass that judges them by their own field rules, so a
 * read, a history read and a write reach the same instances: a single field
 * group, a repeatable one and each block of a dynamic zone, directly on the
 * document or inside its groups and repeaters, and the ones inside another
 * instance's groups.
 *
 * @module domains/field-groups/field-group-instances
 */

import { isFieldGroupField } from "../../collections/fields/guards";
import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import {
  fieldGroupsWithReadRules,
  getFieldFunctions,
  openNestedContainer,
} from "../../shared/lib/field-level-registry";
import { isTextByInstance, UNPLACED } from "../i18n/shared-structure";

import { COMPONENT_META_KEYS } from "./services/field-group-utils";
import {
  extractFieldGroupReferences,
  fieldGroupSlugList,
} from "./storage/field-group-field-type";
import {
  clearFieldGroupType,
  readFieldGroupType,
} from "./storage/field-group-type-key";

/** Field-group field schemas, keyed by field-group slug. */
export type ComponentFieldMap = ReadonlyMap<string, readonly FieldConfig[]>;

/**
 * What the walk asks of a schema source: one field group's fields by slug. A
 * map answers it, and so does a resolver a caller already holds.
 */
export interface FieldGroupFieldsBySlug {
  get(slug: string): readonly FieldConfig[] | undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The rows a value holds: an array's records, or the record itself. */
export function rowsOf(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

/**
 * The fields a container field holds (`fields` on a group or repeater), or undefined for any other.
 * Takes a stored field read as a plain record as well as a declared one: only `fields` is read.
 */
export function subFieldsOf(
  field: FieldConfig | Record<string, unknown>
): readonly FieldConfig[] | undefined {
  const fields = (field as { fields?: unknown }).fields;
  return Array.isArray(fields) ? (fields as FieldConfig[]) : undefined;
}

export function nameOf(field: FieldConfig): string | undefined {
  const name = (field as { name?: unknown }).name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * The instances a field-group field's value holds, each with the field group
 * it is judged by: a block's own type (under either stored key), or the field's
 * single field group.
 *
 * In a live document (`declaredComponentDecides`), a field declared with one
 * field group holds only that one, so its instances are judged by it whatever
 * type they claim: a value a hook retagged as a field group with no rules is
 * still judged by the rules it was declared under. A block of a live dynamic
 * zone is judged by its own type only when the zone allows that type; one with
 * no type, or one the zone does not allow, has no rules that can judge it, so
 * its `slug` is `null` and it is withheld whole. A version keeps the type it
 * was captured under, so there the type decides; an instance a version holds
 * with no type is judged by every type its field offers (`judgeByEveryOffered`).
 */
export function componentInstances(
  field: FieldConfig,
  value: unknown,
  declaredComponentDecides: boolean,
  /** Whether a dynamic zone's block is judged by the types the zone allows now; by default, as above. */
  liveZone: boolean = declaredComponentDecides
): { slug: string | null; instance: Record<string, unknown> }[] {
  const { single, many } = extractFieldGroupReferences(field);
  const allowed = fieldGroupSlugList(field);
  return rowsOf(value).flatMap(instance =>
    judgingSlugs(readFieldGroupType(instance), {
      single,
      zone: liveZone && many !== undefined ? allowed : null,
      declaredComponentDecides,
    }).map(slug => ({ slug, instance }))
  );
}

/**
 * The field group an instance `field` holds is of, as a live write judges it
 * ({@link componentInstances} with `declaredComponentDecides`): the group the
 * field declares, or for a field that offers several, the one of those the
 * instance is; none otherwise. The one answer every walk that pairs, lines up
 * or judges an instance takes, so each tells an instance as the write judges
 * it.
 */
export function fieldGroupOfInstance(
  field: FieldConfig,
  instance: unknown
): string | undefined {
  if (!isRecord(instance)) return undefined;
  const { single, many } = extractFieldGroupReferences(field);
  const [slug] = judgingSlugs(readFieldGroupType(instance), {
    single,
    zone: many !== undefined ? fieldGroupSlugList(field) : null,
    declaredComponentDecides: true,
  });
  return slug ?? undefined;
}

/**
 * The field groups one instance is judged by, given the type it claims
 * (`own`); see {@link componentInstances}. `zone` is the live dynamic zone's
 * allowed types, or `null` where the claimed type decides. `[null]` withholds
 * the instance whole.
 */
function judgingSlugs(
  own: string | undefined,
  declared: {
    single: string | undefined;
    zone: readonly string[] | null;
    declaredComponentDecides: boolean;
  }
): readonly (string | null)[] {
  const { single, zone } = declared;
  if (zone !== null) {
    return [own !== undefined && zone.includes(own) ? own : null];
  }
  if (declared.declaredComponentDecides && single !== undefined) {
    return [single];
  }
  const slug = own !== undefined && own !== "" ? own : single;
  return slug ? [slug] : [];
}

/** The types a field's instances may be of: the one it declares, or each its zone offers. */
function typesOffered(field: FieldConfig): readonly string[] {
  const { single, many } = extractFieldGroupReferences(field);
  return single === undefined ? (many ?? []) : [single];
}

/** Whether an instance names no field group of its own. */
export function namesNoType(instance: Record<string, unknown>): boolean {
  const own = readFieldGroupType(instance);
  return own === undefined || own === "";
}

/** One instance the walk reaches. */
export interface FieldGroupInstanceVisit {
  instance: Record<string, unknown>;
  slug: string;
  /** The name of the field holding the instance, at its own level. */
  field: string;
  /**
   * Whether that field holds one instance of one field group, which its save replaces in place
   * whatever id the instance is sent with; a list or a zone matches its instances by id.
   */
  single: boolean;
  /**
   * Whether that field holds at most one instance, of one field group or of several: one sent under
   * no id is its stored one where it is of that one's field group (`isStoredOne`).
   */
  alone: boolean;
  /**
   * Whether the instance sits inside a container's value (a group or a repeater
   * row, or anything held in one) rather than in a field-group field of the
   * document or of a stored instance. One in such a field is stored in its field
   * group's own table, at any depth; one inside a container is stored inline, in
   * that container's column.
   */
  inline: boolean;
  /**
   * The instance directly on the document that this one is held inline in,
   * at any depth; absent for one directly on the document. An inline instance
   * is written with that row, so it is created when that row is.
   */
  outer?: Record<string, unknown>;
}

/**
 * Visit every field-group instance `entry` holds, then what each holds, in
 * document order. `visit` runs on an instance before its own fields are
 * walked, so a pass that removes a field from it removes what lies beneath.
 */
export async function forEachFieldGroupInstance(
  entry: Record<string, unknown>,
  fields: readonly FieldConfig[],
  componentFields: FieldGroupFieldsBySlug,
  visit: (reached: FieldGroupInstanceVisit) => Promise<void>,
  options: {
    declaredComponentDecides: boolean;
    /**
     * Withhold a field-group value that is not an instance (see
     * {@link withholdMalformed}): a live read's answer. A write leaves it to
     * the save, which refuses it as invalid.
     */
    withholdMalformed?: boolean;
    /**
     * Whether a dynamic zone's block is judged by the types the zone allows now, withheld whole
     * where it allows none of them; by default where `declaredComponentDecides`. A version's block
     * keeps the type it was captured under, which may be one the zone no longer offers.
     */
    liveZones?: boolean;
    /**
     * Set for a read of a version, and for nothing else: it withholds values, so a walk over what
     * a save writes never sets it. An instance that names no type is judged by every type its
     * field offers (`judgeByEveryOffered`); without it, a dynamic zone's is not visited. A
     * list's text a language kept by row id is judged row by row. The field-group instances held
     * inside an instance whose own fields `componentFields` does not hold are withheld (see
     * {@link withholdHeldInstances}); its other values are judged by its own rules alone.
     */
    versionRead?: boolean;
  }
): Promise<void> {
  await walkLevel(entry, fields, false, new WeakSet(), undefined);

  async function walkLevel(
    level: Record<string, unknown>,
    levelFields: readonly FieldConfig[],
    inline: boolean,
    open: WeakSet<object>,
    outer: Record<string, unknown> | undefined
  ): Promise<void> {
    for (const field of levelFields) {
      await walkField(level, field, inline, open, outer);
    }
  }

  async function walkField(
    level: Record<string, unknown>,
    field: FieldConfig,
    inline: boolean,
    open: WeakSet<object>,
    outer: Record<string, unknown> | undefined
  ): Promise<void> {
    const name = nameOf(field);
    const sub = subFieldsOf(field);
    // A layout container keeps its fields on the same object, so it is the one
    // descent that recurses on the same value, and the one that can loop: a
    // container whose fields reach itself. `open` holds the containers open on
    // this path and releases each on the way out, so a container shared by
    // several rows is still walked once in each.
    if (name === undefined) {
      if (!sub || open.has(field)) return;
      open.add(field);
      await walkLevel(level, sub, inline, open, outer);
      open.delete(field);
      return;
    }
    if (!isFieldGroupField(field) && !sub) return;
    if (options.withholdMalformed === true && isFieldGroupField(field)) {
      withholdMalformed(level, name);
    }
    // A value held as JSON text (SQLite's shape, or what a hook returned) is
    // parsed, walked, and written back as text, as the entity's own pass does.
    const container = openNestedContainer(level[name]);
    if (container === null) return;
    await walkRows(container.rows, field, inline, outer);
    level[name] = container.serialize();
  }

  /**
   * The rows a named field holds: as instances of its field groups, or as the
   * rows of a group or repeater whose fields may reach more.
   */
  async function walkRows(
    rows: Record<string, unknown>[],
    field: FieldConfig,
    inline: boolean,
    outer: Record<string, unknown> | undefined
  ): Promise<void> {
    if (isFieldGroupField(field)) {
      await walkInstances(rows, field, inline, outer);
      return;
    }
    // A row moves to another value, where a loop through the same container is
    // no longer possible, so it starts a fresh set.
    const sub = subFieldsOf(field) ?? [];
    for (const row of rows) {
      await walkLevel(row, sub, true, new WeakSet(), outer);
    }
  }

  /** The instances a field-group field holds: each visited, then walked. */
  async function walkInstances(
    rows: Record<string, unknown>[],
    field: FieldConfig,
    inline: boolean,
    outer: Record<string, unknown> | undefined
  ): Promise<void> {
    // A field that isn't repeatable holds one instance, whichever field groups it offers.
    const alone = (field as { repeatable?: unknown }).repeatable !== true;
    // A language's held draft keeps such a field's text by the id of the instance it was written
    // for (`heldOverlayOf`), and a list's by its row's: each entry is an instance's text, judged
    // as that instance.
    const heldTexts = new Set<Record<string, unknown>>();
    const instances =
      alone || options.versionRead === true
        ? rows.flatMap(row => {
            const texts = heldTextByInstance(row);
            texts?.forEach(text => heldTexts.add(text));
            return texts ?? [row];
          })
        : rows;
    const ask = (slug: string, instance: Record<string, unknown>) =>
      visit({
        instance,
        slug,
        field: nameOf(field) ?? "",
        single: alone && extractFieldGroupReferences(field).many === undefined,
        alone,
        inline,
        outer,
      });
    const judgeAs = async (slug: string, instance: Record<string, unknown>) => {
      await ask(slug, instance);
      const inner = componentFields.get(slug);
      if (inner) {
        // The instance's own fields are stored as it is: a field group placed directly in a stored
        // instance is a row of its own, and one in an inline instance is inline with it.
        await walkLevel(
          instance,
          inner,
          inline,
          new WeakSet(),
          inline ? outer : instance
        );
      } else if (options.versionRead === true) {
        withholdHeldInstances(instance);
      }
    };
    for (const row of instances) {
      if (options.versionRead === true) {
        const held = heldTexts.has(row);
        if (await judgedNamingNone(row, field, held, judgeAs, ask)) continue;
      }
      for (const { slug, instance } of componentInstances(
        field,
        row,
        options.declaredComponentDecides,
        options.liveZones ?? options.declaredComponentDecides
      )) {
        if (slug === null) withholdWhole(instance);
        else await judgeAs(slug, instance);
      }
    }
  }

  /**
   * Judge what a version's `row` holds that is laid on nothing, and the row itself where it names no
   * type, in place; whether it names none, and so is judged. `held` says it is a language's held
   * text.
   */
  async function judgedNamingNone(
    row: Record<string, unknown>,
    field: FieldConfig,
    held: boolean,
    judgeAs: (slug: string, instance: Record<string, unknown>) => Promise<void>,
    ask: (slug: string, instance: Record<string, unknown>) => Promise<void>
  ): Promise<boolean> {
    await judgeUnplaced(row, ask);
    const type = readFieldGroupType(row);
    // Text of a field group nothing is known of any more is judged as text that names none.
    if (type !== undefined && held && !isKnown(type)) {
      clearFieldGroupType(row);
    }
    if (!namesNoType(row)) return false;
    await judgeByEveryOffered(
      row,
      typesOffered(field),
      judgeAs,
      held ? await judgedByRegistered(row, ask) : []
    );
    return true;
  }

  /**
   * Judge a version's instance that names no type by every type its field offers, in place: each
   * judges a copy of its own of the instance as the version holds it, and what any of them
   * withholds is withheld. So is a value under a name none of them declares, which no rule could
   * speak for; the keys every instance is stored with stay. With an offered type whose fields are
   * not known, the instance is withheld whole. `copies` are more of it, judged already.
   */
  async function judgeByEveryOffered(
    instance: Record<string, unknown>,
    offered: readonly string[],
    judgeAs: (slug: string, instance: Record<string, unknown>) => Promise<void>,
    copies: Record<string, unknown>[]
  ): Promise<void> {
    const declared = new Set<string>([...COMPONENT_META_KEYS, UNPLACED]);
    for (const slug of offered) {
      const own = componentFields.get(slug);
      if (own === undefined) {
        withholdWhole(instance);
        return;
      }
      // Those a group with no name lays out are stored on the instance too.
      for (const { name } of addressableFields(own)) {
        if (typeof name === "string") declared.add(name);
      }
      const copy = structuredClone(instance);
      await judgeAs(slug, copy);
      copies.push(copy);
    }
    keepWhatAllKept(instance, copies);
    for (const key of Object.keys(instance)) {
      if (!declared.has(key)) delete instance[key];
    }
  }

  /** Whether anything tells what a field group's text is judged by: its fields, or its rules. */
  function isKnown(slug: string): boolean {
    return (
      componentFields.get(slug) !== undefined ||
      getFieldFunctions("fieldGroup", slug) !== undefined
    );
  }

  /**
   * A copy of `text`, a language's held text, for each registered field group with a read rule,
   * judged by it at every depth: whose text it is is not known, and that one's field may offer it no
   * longer.
   */
  async function judgedByRegistered(
    text: Record<string, unknown>,
    ask: (slug: string, instance: Record<string, unknown>) => Promise<void>
  ): Promise<Record<string, unknown>[]> {
    const copies: Record<string, unknown>[] = [];
    for (const slug of fieldGroupsWithReadRules().keys()) {
      const copy = structuredClone(text);
      for (const held of recordsIn(copy)) await ask(slug, held);
      copies.push(copy);
    }
    return copies;
  }

  /** Judge what `row`, a row's text, holds that is laid on nothing (`UNPLACED`), in place. */
  async function judgeUnplaced(
    row: Record<string, unknown>,
    ask: (slug: string, instance: Record<string, unknown>) => Promise<void>
  ): Promise<void> {
    const text = row[UNPLACED];
    if (!isRecord(text)) return;
    keepWhatAllKept(text, await judgedByRegistered(text, ask));
    if (Object.keys(text).length === 0) delete row[UNPLACED];
  }

  /**
   * The entries of `row` where it is a language's held text kept by instance id rather than an
   * instance: told by the one test its writer's keys meet (`isTextByInstance`), and naming no field
   * group of its own. Undefined otherwise, so the value is judged as it is.
   */
  function heldTextByInstance(
    row: Record<string, unknown>
  ): Record<string, unknown>[] | undefined {
    if (readFieldGroupType(row) !== undefined || !isTextByInstance(row)) {
      return undefined;
    }
    return Object.values(row).filter(isRecord);
  }
}

/** `value`, where it is a record, and every record it holds, at any depth. */
function recordsIn(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(recordsIn);
  if (!isRecord(value)) return [];
  return [value, ...Object.values(value).flatMap(recordsIn)];
}

/**
 * Withhold, from a live document, a field-group value that is not an instance:
 * a primitive, text that does not parse, or a list entry that is not a
 * record. No field group's rules can judge one, and a hook may have copied a
 * denied value into it. A version keeps what was captured.
 */
function withholdMalformed(entry: Record<string, unknown>, name: string): void {
  const value = entry[name];
  if (value === null || value === undefined) return;
  if (typeof value !== "string") {
    if (instancesOnly(value) === undefined) delete entry[name];
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    delete entry[name];
    return;
  }
  const kept = instancesOnly(parsed);
  if (kept === undefined) delete entry[name];
  else entry[name] = JSON.stringify(kept);
}

/**
 * `value` with every entry that is not an instance removed, in place for a
 * list, or `undefined` when it is not an instance or a list at all.
 */
function instancesOnly(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) {
      if (!isRecord(value[i])) value.splice(i, 1);
    }
    return value;
  }
  return isRecord(value) ? value : undefined;
}

/**
 * Withhold each field-group instance `holder` holds, at any depth, in place, where no schema says
 * which of its values are: told by the type a version records on each. One in a list keeps its
 * place, left empty; one a field holds by itself is removed. A container held as JSON text is
 * opened, and written back as text where something in it was withheld.
 */
function withholdHeldInstances(holder: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(holder)) {
    const container = openNestedContainer(value);
    if (container === null) continue;
    const held = container.rows.filter(
      row => readFieldGroupType(row) !== undefined
    );
    held.forEach(withholdWhole);
    container.rows.forEach(withholdHeldInstances);
    if (typeof value !== "string" && isRecord(value) && held.length > 0) {
      delete holder[key];
    } else {
      holder[key] = container.serialize();
    }
  }
}

/**
 * Remove every field of an instance no rules can judge, in place: judged by
 * several types in turn, one's removals would hide from the next the stored
 * value its rule reads.
 */
function withholdWhole(instance: Record<string, unknown>): void {
  for (const key of Object.keys(instance)) delete instance[key];
}

/**
 * Remove from `value`, in place and at every depth, each field one of `copies` lacks: copies of
 * it, each judged by read rules that remove fields and nothing else. A container held as JSON text
 * is opened to be compared, and written back as text where something in it was removed. The
 * objects themselves are kept, since a caller may follow them (a release's link check does).
 */
export function keepWhatAllKept(
  value: Record<string, unknown>,
  copies: readonly Record<string, unknown>[]
): void {
  for (const key of Object.keys(value)) {
    if (copies.every(copy => Object.hasOwn(copy, key))) {
      value[key] = keptOf(
        value[key],
        copies.map(copy => copy[key])
      );
    } else {
      delete value[key];
    }
  }
}

/**
 * `value` with what any of `copies` had removed from it removed too (`keepWhatAllKept`). A
 * container with a copy that is not the same kind of container, or a list with one that is not as
 * long, can't be compared with it, so it is withheld: left empty, in its place.
 */
function keptOf(value: unknown, copies: readonly unknown[]): unknown {
  if (typeof value === "string") {
    const opened = openedText(value);
    if (opened === undefined) return value;
    // Taken first: what is removed is removed from the opened container itself.
    const before = JSON.stringify(opened);
    const kept = JSON.stringify(keptOf(opened, copies));
    return kept === before ? value : kept;
  }
  // A copy may hold a container opened where the document holds its text, or the other way round.
  const opened = copies.map(openedText);
  if (Array.isArray(value)) {
    const lists = opened.filter(
      (copy): copy is unknown[] =>
        Array.isArray(copy) && copy.length === value.length
    );
    if (lists.length !== copies.length) return [];
    return value.map((item: unknown, index) =>
      keptOf(
        item,
        lists.map(list => list[index])
      )
    );
  }
  if (isRecord(value)) {
    const records = opened.filter(isRecord);
    if (records.length !== copies.length) return {};
    keepWhatAllKept(value, records);
  }
  return value;
}

/** A container held as JSON text, opened; undefined for text that holds none. */
function openedText(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const opened: unknown = JSON.parse(value);
    return Array.isArray(opened) || isRecord(opened) ? opened : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Field read rules inside the components a version holds.
 *
 * `applyFieldReadAccess` judges an entity's own fields, groups and repeaters.
 * A component's fields are declared on the component, and its rules are
 * registered under it (`fieldGroup`), so they are judged here, instance by
 * instance, through the same pass with the component's own registration: a
 * single component, a repeatable one, and each block of a dynamic zone, at
 * any depth. Every history read, comparison and restore runs this after the
 * entity's own pass, so a version shows a reader only what the rules let them
 * read.
 *
 * @module domains/versions/component-read-access
 */

import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { isFieldGroupField } from "../../collections/fields/guards";
import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import {
  applyFieldReadAccess,
  getFieldFunctions,
  type CallerGrants,
  type FieldFunctions,
  type ReadAccessRedactions,
} from "../../shared/lib/field-level-registry";
import {
  forEachFieldGroupInstance,
  isRecord,
  keepWhatAllKept,
  nameOf,
  namesNoType,
  subFieldsOf,
  type ComponentFieldMap,
} from "../field-groups/field-group-instances";
import { COMPONENT_META_KEYS } from "../field-groups/services/field-group-utils";
import {
  extractFieldGroupReferences,
  fieldGroupSlugList,
} from "../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../field-groups/storage/field-group-type-key";
import {
  isTextByInstance,
  recordsIn,
  someRecordIn,
  withTextsRead,
} from "../i18n/held-text";
import { UNPLACED } from "../i18n/shared-structure";

import { isListField } from "./diff/field-cardinality";

/** Who is reading, and their grants, shared with the entity's own pass. */
export interface ComponentReadCaller {
  user?: Record<string, unknown>;
  authenticatedScope?: AuthenticatedScope;
  grants: () => Promise<CallerGrants>;
  /**
   * The store shared by the passes one read makes over a document, so a pass
   * after the hooks restores what an earlier one removed as evidence and
   * re-judges each instance against it, as the entity's own passes do. Keyed
   * by object, so it can be the entity's own store. A read judged once has
   * no use for one.
   */
  redactions?: ReadAccessRedactions;
  /**
   * Set for a live document: a field declared with one component judges its
   * value by that component, whatever type the value claims, since a hook may
   * retag it. Unset for a version, whose snapshot keeps the component it was
   * captured under, which is the one its values were written against, and by
   * the one its field declares as well.
   */
  declaredComponentDecides?: boolean;
}

/** Component field schemas, keyed by component slug. */
export type { ComponentFieldMap };

/**
 * Apply each component's own field read rules to the instances `entry` holds,
 * in place: a field the caller may not read is removed from its instance.
 * Walks groups and repeaters to reach components nested in them, and
 * components nested in components, through the one walk every pass over a
 * document's field groups shares.
 */
export async function applyComponentReadAccess(
  entry: Record<string, unknown>,
  fields: readonly FieldConfig[],
  componentFields: ComponentFieldMap,
  caller: ComponentReadCaller
): Promise<void> {
  const judge = (
    document: Record<string, unknown>,
    declaredComponentDecides: boolean
  ) =>
    forEachFieldGroupInstance(
      document,
      fields,
      componentFields,
      ({ instance, slug, withoutRow }) =>
        applyFieldReadAccess(
          {
            kind: "fieldGroup",
            slug,
            entry: instance,
            user: caller.user,
            authenticatedScope: caller.authenticatedScope,
            grants: caller.grants,
            overrideAccess: false,
            withoutRow,
          },
          caller.redactions
        ),
      {
        declaredComponentDecides,
        // A live read withholds what no rules can judge; a version keeps it.
        withholdMalformed: caller.declaredComponentDecides === true,
        // A version's dynamic-zone blocks keep the types they were captured under.
        liveZones: caller.declaredComponentDecides === true,
        versionRead: caller.declaredComponentDecides !== true,
      }
    );
  if (caller.declaredComponentDecides === true) {
    await judge(entry, true);
    return;
  }
  // Also by the field group its field declares: a version may have been recorded when the field
  // declared a different group. Each judges the whole document as stored, on a copy of its own,
  // and what either withholds is withheld, so neither's rules see the other's removals.
  const byRecorded = structuredClone(entry);
  const byDeclared = structuredClone(entry);
  await judge(byRecorded, false);
  await judge(byDeclared, true);
  keepWhatAllKept(entry, [byRecorded, byDeclared]);
}

/**
 * Withhold, in place, all a version holds that is laid on nothing (`UNPLACED`), wherever it is, in
 * JSON text too: it no longer tells whose text it is, so no rule can be asked about it, and no
 * person is shown it.
 */
export function withholdUnplaced(entry: Record<string, unknown>): void {
  if (!someRecordIn(entry, held => Object.hasOwn(held, UNPLACED))) return;
  const read = withTextsRead(entry) as Record<string, unknown>;
  for (const held of recordsIn(read)) delete held[UNPLACED];
  keepWhatAllKept(entry, [read]);
}

/**
 * The rows a container value holds, each with its place in it: its index in
 * a list, so an entry that is not a row still keeps its place in the count,
 * or 0 for a value that is one row. A container held as JSON text is parsed
 * first, as the redaction parses it, so what was withheld inside it is
 * reported too.
 */
function containerRows(
  value: unknown
): { index: number; row: Record<string, unknown> }[] {
  let opened: unknown = value;
  if (typeof value === "string") {
    // Text that is not JSON holds no rows, as the redaction reads it.
    try {
      opened = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (Array.isArray(opened)) {
    return opened.flatMap((row: unknown, index) =>
      isRecord(row) ? [{ index, row }] : []
    );
  }
  return isRecord(opened) ? [{ index: 0, row: opened }] : [];
}

/**
 * Each row of a container before redaction, paired with its redacted copy by
 * its place, which the redaction leaves alone: it removes fields, not rows.
 */
function pairedRows(
  beforeValue: unknown,
  afterValue: unknown
): {
  index: number;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}[] {
  const afterRows = new Map(
    containerRows(afterValue).map(({ index, row }) => [index, row])
  );
  return containerRows(beforeValue).flatMap(({ index, row }) => {
    const after = afterRows.get(index);
    return after ? [{ index, before: row, after }] : [];
  });
}

/**
 * {@link pairedRows}, each with what names its place in a list: its index, or its id where a
 * language's text of a field-group field is kept by row id, each entry being a row's text.
 */
function namedRows(
  field: FieldConfig,
  beforeValue: unknown,
  afterValue: unknown
): {
  place: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}[] {
  return pairedRows(beforeValue, afterValue).flatMap(
    ({ index, before, after }) => {
      const byId =
        isFieldGroupField(field) &&
        namesNoType(before) &&
        isTextByInstance(before);
      if (!byId) return [{ place: String(index), before, after }];
      return Object.entries(before).flatMap(([id, held]) => {
        const kept = after[id];
        return isRecord(held) && isRecord(kept)
          ? [{ place: id, before: held, after: kept }]
          : [];
      });
    }
  );
}

/**
 * The fields one row of a container declares: a component instance's own
 * type's and its field's single one, since a version is judged by both, or
 * every type its field offers where it names none; a group's or repeater's own
 * fields.
 */
function rowFields(
  field: FieldConfig,
  row: Record<string, unknown>,
  componentFields: ComponentFieldMap
): readonly FieldConfig[] {
  if (!isFieldGroupField(field)) return subFieldsOf(field) ?? [];
  const judgedBy = [
    readFieldGroupType(row),
    extractFieldGroupReferences(field).single,
  ].filter(slug => slug !== undefined);
  const slugs = judgedBy.length > 0 ? judgedBy : fieldGroupSlugList(field);
  return [...new Set(slugs)].flatMap(slug => componentFields.get(slug) ?? []);
}

/** What names each thing a redaction took from a row itself: a name in it, or it (undefined). */
const lostOf = (
  field: FieldConfig,
  row: { before: Record<string, unknown>; after: Record<string, unknown> },
  fields: readonly FieldConfig[]
) => [...keysLost(field, row.before, row.after), ...unplacedLost(row, fields)];

/**
 * What names a row's text laid on nothing (`UNPLACED`) once it is withheld, never its key: each of
 * its names a field of `fields`, the row's own, has, where the row shows no value under it; and,
 * where no field has one, the row itself (undefined), if it shows nothing else.
 */
function unplacedLost(
  row: { before: Record<string, unknown>; after: Record<string, unknown> },
  fields: readonly FieldConfig[]
): (string | undefined)[] {
  const held = withTextsRead(row.before[UNPLACED]);
  if (!isRecord(held) || Object.hasOwn(row.after, UNPLACED)) return [];
  const declared = new Set(addressableFields(fields).map(({ name }) => name));
  const names = Object.keys(held).filter(name => declared.has(name));
  const shows = (name: string) => (row.after[name] ?? null) !== null;
  if (names.length > 0) return names.filter(name => !shows(name));
  const left = Object.keys(row.after).some(
    key => !COMPONENT_META_KEYS.has(key) && shows(key)
  );
  return left ? [] : [undefined];
}

/**
 * The keys a field-group instance lost to a redaction, one that no known field declares among
 * them. None for any other row, whose fields name what it lost.
 */
function keysLost(
  field: FieldConfig,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): string[] {
  if (!isFieldGroupField(field)) return [];
  return Object.keys(before).filter(key => key !== UNPLACED && !(key in after));
}

/**
 * The dotted paths of the fields a redaction removed below the top level
 * (`banner.secret`, `meta.secret`), by comparing a copy taken before it with
 * the redacted entry. A field removed from a row of a list is named by that
 * row's index (`items.1.secret`), so a rule that allows a field in one row
 * and denies it in another withholds it only where it denied it. The top
 * level is the caller's to compare: it holds keys no field declares.
 */
export function nestedWithheldPaths(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly FieldConfig[],
  componentFields: ComponentFieldMap,
  prefix = ""
): Set<string> {
  const paths = new Set<string>();
  // `open`: the containers open on this value, as in `judgeField`. A descent
  // into a row or an instance moves to another value, where a loop through
  // the same container is no longer possible, so it starts a fresh set.
  const walk = (
    beforeObj: Record<string, unknown>,
    afterObj: Record<string, unknown>,
    level: readonly FieldConfig[],
    at: string,
    open: WeakSet<object> = new WeakSet()
  ): void => {
    for (const field of level) visit(field, beforeObj, afterObj, at, open);
  };
  // One field at this level: a nameless layout container lays its fields out
  // on this same value; a named field is either gone, or holds rows to walk.
  const visit = (
    field: FieldConfig,
    beforeObj: Record<string, unknown>,
    afterObj: Record<string, unknown>,
    at: string,
    open: WeakSet<object>
  ): void => {
    const name = nameOf(field);
    if (name === undefined) {
      const sub = subFieldsOf(field);
      if (!sub || open.has(field)) return;
      open.add(field);
      walk(beforeObj, afterObj, sub, at, open);
      open.delete(field);
      return;
    }
    const path = at === "" ? name : `${at}.${name}`;
    if (at !== "" && name in beforeObj && !(name in afterObj)) {
      paths.add(path);
      return;
    }
    for (const row of namedRows(field, beforeObj[name], afterObj[name])) {
      // A row of a list is named by its index, decided by the field's
      // cardinality as the comparison reads rows: a single group or instance
      // is named by none, even arriving as a one-element array.
      const rowPath = isListField(field) ? `${path}.${row.place}` : path;
      const inner = rowFields(field, row.before, componentFields);
      for (const lost of lostOf(field, row, inner)) {
        paths.add(lost === undefined ? rowPath : `${rowPath}.${lost}`);
      }
      walk(row.before, row.after, inner, rowPath);
    }
  };
  walk(before, after, fields, prefix);
  return paths;
}

function hasReadRule(fns: Record<string, FieldFunctions> | undefined): boolean {
  if (!fns) return false;
  return Object.values(fns).some(
    fn => fn.access?.read !== undefined || hasReadRule(fn.fields)
  );
}

/**
 * What a schema walk has already visited: component slugs, and the container
 * fields themselves. A walk of the schema alone has no data to bottom out on,
 * so any container that reaches itself, named or not, would loop.
 */
interface SchemaSeen {
  slugs: Set<string>;
  containers: WeakSet<object>;
}

function freshSeen(): SchemaSeen {
  return { slugs: new Set(), containers: new WeakSet() };
}

function componentCarriesReadRule(
  slug: string,
  componentFields: ComponentFieldMap,
  seen: SchemaSeen
): boolean {
  if (seen.slugs.has(slug)) return false;
  seen.slugs.add(slug);
  if (hasReadRule(getFieldFunctions("fieldGroup", slug))) return true;
  return reachesComponentRule(
    componentFields.get(slug) ?? [],
    componentFields,
    seen
  );
}

/**
 * Whether any component these fields reach carries a read rule, through
 * groups, repeaters and layout containers as well as components themselves:
 * a component's rules live in its own registration, not its holder's.
 */
function reachesComponentRule(
  level: readonly FieldConfig[],
  componentFields: ComponentFieldMap,
  seen: SchemaSeen
): boolean {
  return level.some(field => {
    if (isFieldGroupField(field)) {
      return fieldGroupSlugList(field).some(slug =>
        componentCarriesReadRule(slug, componentFields, seen)
      );
    }
    const sub = subFieldsOf(field);
    if (sub === undefined || seen.containers.has(field)) return false;
    seen.containers.add(field);
    return reachesComponentRule(sub, componentFields, seen);
  });
}

/**
 * The top-level fields that carry a read rule anywhere beneath them: on the
 * field itself, in a group or repeater it holds, or in a component it reaches.
 * What a redaction withholds when the rules cannot be evaluated.
 */
export function fieldsCarryingReadRules(
  kind: "collection" | "single",
  fields: readonly FieldConfig[],
  componentFields: ComponentFieldMap,
  slug: string
): string[] {
  const own = getFieldFunctions(kind, slug) ?? {};
  const names: string[] = [];
  const visited = new WeakSet<object>();
  const visit = (level: readonly FieldConfig[]): void => {
    for (const field of level) {
      const name = nameOf(field);
      if (name === undefined) {
        const sub = subFieldsOf(field);
        // A schema walk: a container that reaches itself is visited once.
        if (sub && !visited.has(field)) {
          visited.add(field);
          visit(sub);
        }
      } else if (carriesReadRule(field, own[name], componentFields)) {
        names.push(name);
      }
    }
  };
  visit(fields);
  return names;
}

/** Whether a field has a read rule on itself, beneath it, or in its components. */
function carriesReadRule(
  field: FieldConfig,
  fn: FieldFunctions | undefined,
  componentFields: ComponentFieldMap
): boolean {
  if (fn?.access?.read !== undefined || hasReadRule(fn?.fields)) return true;
  return reachesComponentRule([field], componentFields, freshSeen());
}

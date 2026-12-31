/**
 * The field-function registry itself: what a field's functions are, the
 * store they are kept in, how a live config is walked into it, and the
 * questions asked of it (whether an entity declares a rule or a hook).
 *
 * Part of {@link module:shared/lib/field-level-registry}, which re-exports it.
 *
 * @module shared/lib/field-level-registry/registry
 */

import type { FieldHookHandler } from "../../../hooks/types";
import { addressableFields } from "../../addressable-fields";
import { FIELD_ACCESS_KEYS } from "../../base-validator";
import type { AccessRuleContext } from "../../types/access";
import type { ValidatableField } from "../entry-validation";

type MaybePromise<T> = T | Promise<T>;

/** A field rule, handed the one context every access rule is handed. */
export type FieldAccessFn = (args: AccessRuleContext) => MaybePromise<boolean>;

// The registry stores exactly what a field hook is declared as, so the shape
// lives in one place rather than being restated here.
type FieldHookFn = FieldHookHandler;

export interface FieldFunctions {
  validate?: ValidatableField["validate"];
  /**
   * A `defaultValue` declared as a function. Only the function form lives
   * here: a constant default survives the stored definition and is read from
   * it, while a function does not survive storage at all.
   */
  defaultValue?: (data: Record<string, unknown>) => unknown;
  access?: {
    create?: FieldAccessFn;
    read?: FieldAccessFn;
    update?: FieldAccessFn;
  };
  hooks?: {
    beforeValidate?: FieldHookFn[];
    beforeChange?: FieldHookFn[];
    afterChange?: FieldHookFn[];
    afterRead?: FieldHookFn[];
  };
  /** Nested function-bearing fields (repeater/group containers). */
  fields?: Record<string, FieldFunctions>;
}

/**
 * What a registration is keyed by.
 *
 * A field group joins the two entity kinds because it has the same problem and
 * only the registry solves it: its fields are read from a stored definition on
 * every write, and a function does not survive being stored. What is CONSUMED
 * from a field group's entry today is the `defaultValue` alone. Its `access`
 * rules and hooks are captured by the same walk but nothing reads them for a
 * field group, so registering one does not mean they are enforced.
 */
export type EntityKind = "collection" | "single" | "fieldGroup";
type Store = Map<string, Record<string, FieldFunctions>>;

const GLOBAL_KEY = "__nextlyFieldFunctionRegistry";

function store(): Store {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = new Map();
  return g[GLOBAL_KEY] as Store;
}

function key(kind: EntityKind, slug: string): string {
  return `${kind}:${slug}`;
}

/**
 * The answer of each rule written as `true` or `false`, keyed by the function
 * that stands for it, so a rule run can answer one without resolving the
 * caller's grants: a literal asks nothing of the caller.
 */
export const literalRules = new WeakMap<FieldAccessFn, boolean>();

/** A function standing for a literal rule, answering it. */
function literalRule(answer: boolean): FieldAccessFn {
  const rule: FieldAccessFn = () => answer;
  literalRules.set(rule, answer);
  return rule;
}

/**
 * A field's access rules as the registry runs them: each a function.
 *
 * A rule written as `true` or `false` becomes a function answering itself,
 * so every read and write that redacts asks it the way it asks a function;
 * kept as a boolean, it would not be called, and `read: false` would withhold
 * nothing. Undefined when the field declares no rule.
 */
function fieldRules(access: unknown): FieldFunctions["access"] | undefined {
  if (!access || typeof access !== "object") return undefined;
  const rules: NonNullable<FieldFunctions["access"]> = {};
  for (const operation of FIELD_ACCESS_KEYS) {
    const rule = (access as Record<string, unknown>)[operation];
    if (typeof rule === "function") rules[operation] = rule as FieldAccessFn;
    else if (typeof rule === "boolean") rules[operation] = literalRule(rule);
  }
  return Object.keys(rules).length > 0 ? rules : undefined;
}

/** Extract the function-bearing subset of one field config. */
function extractFieldFunctions(
  field: Record<string, unknown>
): FieldFunctions | undefined {
  const out: FieldFunctions = {};
  let hasAny = false;

  if (typeof field.defaultValue === "function") {
    out.defaultValue = field.defaultValue as FieldFunctions["defaultValue"];
    hasAny = true;
  }
  if (typeof field.validate === "function") {
    out.validate = field.validate as FieldFunctions["validate"];
    hasAny = true;
  }
  const access = fieldRules(field.access);
  if (access) {
    out.access = access;
    hasAny = true;
  }
  const hooks = field.hooks as FieldFunctions["hooks"] | undefined;
  if (
    hooks &&
    (hooks.beforeValidate?.length ||
      hooks.beforeChange?.length ||
      hooks.afterChange?.length ||
      hooks.afterRead?.length)
  ) {
    out.hooks = hooks;
    hasAny = true;
  }

  const nested = field.fields;
  if (Array.isArray(nested)) {
    const nestedMap = collectFieldFunctions(nested);
    if (nestedMap) {
      out.fields = nestedMap;
      hasAny = true;
    } else if (hasAny) {
      // The container's own functions registered above, with nothing
      // function-bearing below it: the entry stays a container in the map, so
      // a caller asking what hides inside containers sees this one too. Empty
      // walks descend into nothing, and a container without functions of its
      // own still registers no entry at all.
      out.fields = {};
    }
  }

  return hasAny ? out : undefined;
}

/**
 * An unnamed GROUP is layout: its children are stored at the level the group
 * sits in, which is the level this map is keyed by. An unnamed REPEATER is not:
 * its children are stored PER ROW, so flattening them here would file a row's
 * field under the parent's name and hand its rules the wrong object.
 *
 * The same distinction `collection-sources` draws, and it has to be made DURING
 * the walk: the walk emits the children themselves, so by the time a predicate
 * could read the result, a field reached through an unnamed repeater is
 * indistinguishable from one reached through an unnamed group.
 */
export function storedAtThisLevel(container: { type?: unknown }): boolean {
  return container.type === "group";
}

/**
 * The function-bearing fields at one level, keyed by name.
 *
 * Flattened through the shared `addressableFields` walk rather than a loop over
 * the array, because an unnamed presentational container stores its children at
 * the level it sits in. A loop over named entries drops every rule declared
 * inside one: not just a `defaultValue`, but the `access` rule deciding whether
 * a caller may read or write that field, and the hooks that shape it. The data
 * side already flattens these containers, so the two now agree.
 *
 * `defineCollection` refuses a field with no name, so the documented code-first
 * path cannot build this shape. A plugin contributing raw config can:
 * `assertPluginFieldDeclarations` checks each field's TYPE and not its name, so
 * an unnamed `group` reaches the live config and this map. Silently dropping
 * the access rules inside it is the failure worth spending a walk to avoid.
 */
function collectFieldFunctions(
  fields: unknown[]
): Record<string, FieldFunctions> | undefined {
  const map: Record<string, FieldFunctions> = {};
  let hasAny = false;
  for (const raw of addressableFields(fields, {
    descendInto: storedAtThisLevel,
  })) {
    const field = raw as unknown as Record<string, unknown>;
    if (typeof field.name !== "string" || !field.name) continue;
    const fns = extractFieldFunctions(field);
    if (fns) {
      map[field.name] = fns;
      hasAny = true;
    }
  }
  return hasAny ? map : undefined;
}

/**
 * Capture function-bearing field configs for one entity from the live
 * config object. Replaces any previous registration for the slug.
 */
export function registerFieldFunctions(
  kind: EntityKind,
  slug: string,
  fields: unknown[]
): void {
  const map = collectFieldFunctions(fields);
  if (map) {
    store().set(key(kind, slug), map);
  } else {
    store().delete(key(kind, slug));
  }
}

/** One entity's live config, for a wholesale registry replacement. */
export interface FieldFunctionSource {
  kind: EntityKind;
  slug: string;
  fields: unknown[];
}

/**
 * Rebuild the whole registry from the config that is now in force.
 *
 * Replacing rather than adding, because a reload can REMOVE an entity: a
 * collection dropped from `nextly.config.ts` keeps its registry row and its
 * table so an orphan sweep can find them later, so it stays addressable, and
 * an entry left behind here would keep deciding its access, running its hooks
 * and filling its defaults from a config that no longer declares it.
 *
 * Called at the reload's commit point, not when the new config is read. A
 * reload that is refused after its DDL has run still parsed a valid config,
 * and installing these early would leave a rule the process explicitly
 * rejected deciding writes while every other service still ran the previous
 * one.
 */
export function replaceFieldFunctions(
  sources: readonly FieldFunctionSource[]
): void {
  const next: Store = new Map();
  for (const source of sources) {
    if (!source.slug || !Array.isArray(source.fields)) continue;
    const map = collectFieldFunctions(source.fields);
    if (map) next.set(key(source.kind, source.slug), map);
  }
  const current = store();
  current.clear();
  for (const [k, v] of next) current.set(k, v);
}

export function getFieldFunctions(
  kind: EntityKind,
  slug: string
): Record<string, FieldFunctions> | undefined {
  return store().get(key(kind, slug));
}

/** Test seam. */
export function clearFieldFunctions(): void {
  store().clear();
}

/**
 * Attach registered custom `validate` functions onto the (serialized)
 * field definitions so the entry validator can run them. Returns the
 * original array when the entity registered no functions.
 */
export function attachFieldValidators(
  kind: EntityKind,
  slug: string,
  fields: ValidatableField[]
): ValidatableField[] {
  const fns = getFieldFunctions(kind, slug);
  if (!fns) return fields;
  return attachValidators(fields, fns);
}

function attachValidators(
  fields: ValidatableField[],
  fns: Record<string, FieldFunctions>
): ValidatableField[] {
  return fields.map(field => {
    // An unnamed container holds no entry of its own, and its children are
    // registered at THIS level because that is where their values are stored.
    // Descending with the same map is what makes the two agree; returning it
    // untouched left a validator captured at registration unattached, so a
    // value it should have rejected was accepted.
    if (!field.name) {
      if (!field.fields || !storedAtThisLevel(field)) return field;
      return { ...field, fields: attachValidators(field.fields, fns) };
    }
    const entry = fns[field.name];
    if (!entry) return field;
    const next: ValidatableField = { ...field };
    if (entry.validate) next.validate = entry.validate;
    if (entry.fields && field.fields) {
      next.fields = attachValidators(field.fields, entry.fields);
    }
    return next;
  });
}

/**
 * The container rows a nested field set applies to: a `group` value is one
 * object, a `repeater` value is its array of row objects. Non-object rows
 * are skipped (they carry no nested fields to process).
 */
export function nestedRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isNestedRow);
  if (value !== null && typeof value === "object") {
    return [value as Record<string, unknown>];
  }
  return [];
}

/** Whether a repeater's entry is a row, an object carrying nested fields. */
export function isNestedRow(row: unknown): row is Record<string, unknown> {
  return row !== null && typeof row === "object" && !Array.isArray(row);
}

/**
 * Open a container value for in-place editing, parsing a JSON string first.
 *
 * SQLite stores `group` / `repeater` values as JSON strings, so a caller that
 * hands over a row straight from the database has containers that
 * {@link nestedRows} cannot descend — the nested fields inside would keep
 * whatever the rules should have removed. `serialize()` writes the (mutated)
 * container back in the shape it arrived in, so a string column stays a string.
 * Returns null when there is nothing to descend into.
 */
export function openNestedContainer(
  value: unknown
): { rows: Record<string, unknown>[]; serialize: () => unknown } | null {
  if (typeof value !== "string") {
    const rows = nestedRows(value);
    return rows.length > 0 ? { rows, serialize: () => value } : null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const rows = nestedRows(parsed);
  if (rows.length === 0) return null;
  return { rows, serialize: () => JSON.stringify(parsed) };
}

/**
 * Whether any field at this level has an access callback for the operation.
 *
 * Decides whether a snapshot is worth taking at all: a level with no callbacks
 * never shows its data to app code, so copying it would be pure cost on every
 * row of every list read.
 */
/**
 * Whether any field of this entity declares an access rule for one operation,
 * at any depth.
 *
 * Answers the question a caller asks before paying to resolve the caller's
 * grants: the pass consults them only for a field carrying `access[operation]`,
 * so an entity whose registered functions are all validators, defaults, hooks
 * or READ rules never reaches a grants lookup, and resolving them for it is
 * pure cost on every write.
 */
export function hasFieldAccessRule(
  kind: EntityKind,
  slug: string,
  operation: "create" | "update" | "read"
): boolean {
  const fns = getFieldFunctions(kind, slug);
  return fns ? nestedHasAccessCallback(fns, operation) : false;
}

/**
 * Whether this entity hides anything a save of it could carry without showing
 * it: a read rule on a container, or on a field inside one. A container is
 * written whole, so what it hides has to be put back; a field of its own
 * column is not written by a save that does not name it.
 */
export function hidesInsideContainer(kind: EntityKind, slug: string): boolean {
  const fns = getFieldFunctions(kind, slug);
  return Object.values(fns ?? {}).some(
    entry =>
      entry.fields !== undefined &&
      (typeof entry.access?.read === "function" ||
        nestedHasAccessCallback(entry.fields, "read"))
  );
}

/**
 * Whether any field of this entity declares a hook for one phase, at any
 * depth.
 *
 * Asked by a read deciding whether it may take fewer columns than the whole
 * row: a field hook is handed the row its field sits in, so it may read a
 * sibling the caller did not select, and such a read has to take every value
 * a hook could look at.
 */
export function hasFieldHook(
  kind: EntityKind,
  slug: string,
  phase: keyof NonNullable<FieldFunctions["hooks"]>
): boolean {
  const fns = getFieldFunctions(kind, slug);
  return fns ? nestedHasHook(fns, phase) : false;
}

function nestedHasHook(
  fns: Record<string, FieldFunctions>,
  phase: keyof NonNullable<FieldFunctions["hooks"]>
): boolean {
  for (const entry of Object.values(fns)) {
    if ((entry.hooks?.[phase]?.length ?? 0) > 0) return true;
    if (entry.fields && nestedHasHook(entry.fields, phase)) return true;
  }
  return false;
}

/**
 * Whether any field group declares an access rule for one operation, at any
 * depth.
 *
 * The question a read asks before paying to resolve the field groups its
 * fields reach: their rules live in their own registrations, so an
 * application whose field groups declare none has nothing to judge inside
 * them, and the schema lookups would be pure cost on every read.
 */
export function anyFieldGroupHasAccessRule(
  operation: "create" | "update" | "read"
): boolean {
  return fieldGroupsWithRule(operation).next().done !== true;
}

/**
 * Whether a field group's own fields declare a create or update rule, at any depth, that may refuse
 * a write: one written as `true` refuses nobody.
 */
export function fieldGroupMayRefuseWrite(slug: string): boolean {
  return holdsRuleFor(getFieldFunctions("fieldGroup", slug), [
    "create",
    "update",
  ]);
}

/**
 * Whether a field group's own fields declare a read rule, at any depth, that may hide one: a rule
 * written as `true` hides nothing from anybody.
 */
export function fieldGroupMayHidePart(slug: string): boolean {
  return holdsRuleFor(getFieldFunctions("fieldGroup", slug), ["read"]);
}

/** Whether a field inside `field`, at any depth, declares a read rule that may hide it. */
export function fieldMayHidePart(
  kind: EntityKind,
  slug: string,
  field: string
): boolean {
  return holdsRuleFor(getFieldFunctions(kind, slug)?.[field]?.fields, ["read"]);
}

/** Whether a field at any depth declares a rule for one of `operations` other than one written as `true`. */
function holdsRuleFor(
  fns: Record<string, FieldFunctions> | undefined,
  operations: readonly ("create" | "update" | "read")[]
): boolean {
  return Object.values(fns ?? {}).some(
    ({ access, fields }) =>
      operations.some(operation => {
        const rule = access?.[operation];
        return rule !== undefined && literalRules.get(rule) !== true;
      }) || holdsRuleFor(fields, operations)
  );
}

/** Each registered field group with a read rule on a field, at any depth, by its slug. */
export function fieldGroupsWithReadRules(): Map<
  string,
  Record<string, FieldFunctions>
> {
  return new Map(fieldGroupsWithRule("read"));
}

/** Each registered field group with an access rule for one operation, at any depth, by its slug. */
function* fieldGroupsWithRule(
  operation: "create" | "update" | "read"
): Generator<[string, Record<string, FieldFunctions>]> {
  const prefix = key("fieldGroup", "");
  for (const [registered, fns] of store()) {
    if (
      registered.startsWith(prefix) &&
      nestedHasAccessCallback(fns, operation)
    ) {
      yield [registered.slice(prefix.length), fns];
    }
  }
}

/**
 * The names a read rule guards, at any depth, in a registered field group other than `slug`; in
 * every one where it is left out. A rule written `true` keeps nothing back from anyone, so it
 * guards none; a function does, whatever it would answer.
 */
export function namesGuardedInOtherFieldGroups(
  slug: string | undefined
): ReadonlySet<string> {
  const names = new Set<string>();
  const add = (fns: Record<string, FieldFunctions>) => {
    for (const [name, { access, fields }] of Object.entries(fns)) {
      if (access?.read && literalRules.get(access.read) !== true) {
        names.add(name);
      }
      if (fields) add(fields);
    }
  };
  for (const [other, fns] of fieldGroupsWithReadRules()) {
    if (other !== slug) add(fns);
  }
  return names;
}

function nestedHasAccessCallback(
  fns: Record<string, FieldFunctions>,
  operation: "create" | "update" | "read"
): boolean {
  for (const entry of Object.values(fns)) {
    if (typeof entry.access?.[operation] === "function") return true;
    if (entry.fields && nestedHasAccessCallback(entry.fields, operation)) {
      return true;
    }
  }
  return false;
}

export function levelHasAccessCallback(
  fns: Record<string, FieldFunctions>,
  operation: "create" | "update" | "read"
): boolean {
  for (const entry of Object.values(fns)) {
    if (typeof entry.access?.[operation] === "function") return true;
  }
  return false;
}

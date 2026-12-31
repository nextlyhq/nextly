/**
 * Field-level function registry: the bridge that makes code-first
 * field `validate` / `access` / `hooks` actually execute.
 *
 * The DB-backed collection registry serializes field definitions, which
 * drops functions — so the write/read services can never find them on the
 * field defs they load. This registry captures the function-bearing field
 * configs from the LIVE `defineConfig` object during service registration
 * and hands them back to the services by collection slug.
 *
 * globalThis-backed so dev-mode HMR re-execution reuses one store (the
 * same pattern as init/schema-snapshot-cache); re-registration replaces a
 * slug's entry wholesale, so a config reload never leaves stale functions.
 *
 * Semantics implemented here (matching the types' documented contracts):
 * - `access.create/update`: a `false` result strips the field from the
 *   write silently (the caller keeps working with the fields they may
 *   touch); `overrideAccess` bypasses.
 * - `access.read`: a `false` result strips the field from serialized
 *   responses.
 * - `hooks.beforeValidate` / `hooks.beforeChange`: transform the incoming
 *   field value (return value replaces it; `undefined` keeps it).
 * - `hooks.afterChange` / `hooks.afterRead`: observe/transform the stored
 *   value on the way out.
 *
 * The parts live beside this file under `field-level-registry/`, one area
 * each: the registry and its questions (`registry`), the caller's grants
 * (`caller-grants`), running one rule (`field-rules`), write access
 * (`write-access`), read access (`read-access`) and field hooks
 * (`field-hooks`). This module re-exports every name imported from it, so
 * nothing that imports it changes. Two types used only by the parts that
 * declare them (`FieldFunctionSource`, `FieldRuleCaller`) stay with those
 * parts.
 *
 * @module shared/lib/field-level-registry
 */

export {
  anyFieldGroupHasAccessRule,
  attachFieldValidators,
  clearFieldFunctions,
  fieldGroupMayHidePart,
  fieldGroupMayRefuseWrite,
  fieldMayHidePart,
  fieldGroupsWithReadRules,
  getFieldFunctions,
  hasFieldAccessRule,
  hasFieldHook,
  hidesInsideContainer,
  openNestedContainer,
  registerFieldFunctions,
  replaceFieldFunctions,
  storedAtThisLevel,
} from "./field-level-registry/registry";
export type {
  EntityKind,
  FieldFunctions,
} from "./field-level-registry/registry";
export {
  callerAccessGrants,
  resolvedCallerGrants,
} from "./field-level-registry/caller-grants";
export type {
  CallerGrants,
  VisitorGrantsLoader,
} from "./field-level-registry/caller-grants";
export {
  fieldRuleTarget,
  readableWithoutEntry,
} from "./field-level-registry/field-rules";
export {
  applyFieldWriteAccess,
  fieldWritesRefused,
} from "./field-level-registry/write-access";
export type { FieldPlace } from "./field-level-registry/write-access";
export { applyFieldReadAccess } from "./field-level-registry/read-access";
export type { ReadAccessRedactions } from "./field-level-registry/read-access";
export { runFieldHooks } from "./field-level-registry/field-hooks";

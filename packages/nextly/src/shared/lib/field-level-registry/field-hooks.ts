/**
 * Running a field's hooks over a value, in registration order.
 *
 * Part of {@link module:shared/lib/field-level-registry}, which re-exports it.
 *
 * @module shared/lib/field-level-registry/field-hooks
 */

import { withCurrentPrincipal } from "../../../auth/principal-scope";
import { NextlyError } from "../../../errors/nextly-error";
import { withHookLanguage } from "../../../hooks/hook-language";
import { normalizeHookError } from "../../../hooks/normalize-hook-error";
import { singleHookNamespace } from "../../../hooks/register-single-hooks";
import { recordSideEffectWarning } from "../../../hooks/side-effect-warnings";
import { consoleLogger } from "../../types";

import {
  type EntityKind,
  type FieldFunctions,
  getFieldFunctions,
  nestedRows,
} from "./registry";

/** Recursive worker for hooks. Transforms values in registration order. */
async function runFieldHooksRec(
  data: Record<string, unknown>,
  fns: Record<string, FieldFunctions>,
  phase: "beforeValidate" | "beforeChange" | "afterChange" | "afterRead",
  ctx: {
    slug: string;
    kind: EntityKind;
    operation: "create" | "read" | "update" | "delete";
    user?: Record<string, unknown>;
  },
  /** Top level only; a nested row's names are its own. See {@link runFieldHooks}. */
  only?: ReadonlySet<string>
): Promise<void> {
  for (const [name, entry] of Object.entries(fns)) {
    if (!(name in data)) continue;
    if (only && !only.has(name)) continue;
    if (entry.fields) {
      for (const row of nestedRows(data[name])) {
        await runFieldHooksRec(row, entry.fields, phase, ctx);
      }
    }
    const handlers = entry.hooks?.[phase];
    if (!handlers?.length) continue;
    let value = data[name];
    for (const handler of handlers) {
      // `afterChange` runs once the row is durable, so a handler throwing
      // there cannot un-save it. Letting it propagate failed the whole write
      // -- and in a bulk operation classified a committed row as failed,
      // which is the retry-duplicates-the-write hazard the collection-level
      // phases already avoid. Field-level handlers get the same treatment:
      // normalize, report, and keep going, so one broken handler does not
      // silently skip the ones after it.
      //
      // Every other phase runs BEFORE the write and keeps failing fast: there
      // the throw is the handler rejecting the input, and the operation has
      // not happened yet.
      if (phase === "afterChange") {
        try {
          const result = await handler(
            withCurrentPrincipal(
              withHookLanguage({
                collection: ctx.slug,
                operation: ctx.operation,
                fieldName: name,
                value,
                data,
                user: ctx.user,
              })
            )
          );
          if (result !== undefined) value = result;
        } catch (error) {
          // The registry has no `afterChange` phase: it maps onto
          // `afterCreate` / `afterUpdate`, and the operation says which. A
          // warning naming a phase the registry does not have would not match
          // what a collection-level handler on the same write reports.
          const committedPhase =
            ctx.operation === "create" ? "afterCreate" : "afterUpdate";
          // The key the hook registry stores a Single under, so a warning
          // from a field-level handler and one from an entity-level handler
          // on the same write name the same entity. A bare slug would also
          // collide with a collection sharing it.
          const registryKey =
            ctx.kind === "single" ? singleHookNamespace(ctx.slug) : ctx.slug;
          const normalized = normalizeHookError(
            error,
            committedPhase,
            registryKey,
            { fieldName: name }
          );
          consoleLogger.error(
            `Field hook "afterChange" failed for "${registryKey}.${name}" after the write committed`,
            { normalized }
          );
          recordSideEffectWarning({
            phase: committedPhase,
            collection: registryKey,
            error: NextlyError.is(normalized)
              ? normalized
              : NextlyError.internal({
                  logContext: { collection: registryKey, fieldName: name },
                }),
          });
        }
        continue;
      }
      const result = await handler(
        withCurrentPrincipal(
          withHookLanguage({
            collection: ctx.slug,
            operation: ctx.operation,
            fieldName: name,
            value,
            data,
            user: ctx.user,
          })
        )
      );
      if (result !== undefined) value = result;
    }
    data[name] = value;
  }
}

/**
 * Run one field-hook phase over the provided values, at every depth. A
 * hook's non-undefined return replaces the field value; hooks run in
 * registration order.
 */
export async function runFieldHooks(opts: {
  kind: EntityKind;
  slug: string;
  phase: "beforeValidate" | "beforeChange" | "afterChange" | "afterRead";
  data: Record<string, unknown>;
  operation: "create" | "read" | "update" | "delete";
  user?: Record<string, unknown>;
  /**
   * Restrict WHICH fields' handlers run, without restricting what they SEE.
   *
   * Presence in `data` normally decides both, and for most callers that is the
   * same question. It stops being the same question when the row carries more
   * than the write touched: a localized update assembles the whole translation
   * for its snapshot, and firing `afterChange` for a sibling nobody edited
   * sends mail for an unchanged value. Withholding those keys from `data`
   * instead would answer that at the cost of the other half — a handler that
   * does run could no longer read its siblings, which is what a search-index
   * or derived-value hook is for.
   *
   * Names at the TOP level only. A nested row's fields are its own, and the
   * parent's gate has already decided whether its subtree runs at all.
   */
  only?: ReadonlySet<string>;
}): Promise<void> {
  const fns = getFieldFunctions(opts.kind, opts.slug);
  if (!fns) return;
  await runFieldHooksRec(
    opts.data,
    fns,
    opts.phase,
    {
      slug: opts.slug,
      kind: opts.kind,
      operation: opts.operation,
      user: opts.user,
    },
    opts.only
  );
}

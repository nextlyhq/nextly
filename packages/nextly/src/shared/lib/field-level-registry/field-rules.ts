/**
 * Running one field rule: the context it is handed and the guard that
 * denies a rule that throws or cannot run.
 *
 * Part of {@link module:shared/lib/field-level-registry}, which re-exports it.
 *
 * @module shared/lib/field-level-registry/field-rules
 */

import { buildRuleContext } from "../../../auth/access/rule-context";
import { currentPrincipal } from "../../../auth/principal-scope";
import { noticeFieldRuleRefusedBesideKey } from "../../../auth/refused-beside-key-log";
import type { RequestContext } from "../../../collections/fields/types/base";
import {
  ruleCouldNotRun,
  waitedOutPoolBound,
} from "../../../errors/rule-could-not-run";
import type { AccessRuleContext, AccessRuleTarget } from "../../types/access";

import type { CallerGrants } from "./caller-grants";
import {
  type EntityKind,
  type FieldAccessFn,
  type FieldFunctions,
  literalRules,
} from "./registry";

/** What a field rule is told about the caller, the row and its entity. */
export interface FieldRuleCaller {
  user?: Record<string, unknown>;
  id?: string;
  grants: () => Promise<CallerGrants>;
  /** The collection, Single or component the field is declared on. */
  target: AccessRuleTarget;
}

/** The target a field rule judges, for the entity kind it is registered under. */
export function fieldRuleTarget(
  kind: EntityKind,
  slug: string
): AccessRuleTarget {
  return { kind: kind === "fieldGroup" ? "component" : kind, slug };
}

/**
 * Run one field's access rule. The read and the write ask it identically, so
 * one function asks: a rule told different things on the two paths is how
 * one field ends up readable by a caller who may not write it, or the
 * reverse, for no reason anyone chose.
 */
export async function fieldRuleAllows(
  fn: FieldAccessFn,
  operation: FieldRuleOperation,
  ctx: FieldRuleCaller,
  snapshot: Record<string, unknown> | undefined,
  field: string
): Promise<boolean> {
  return runFieldRule(
    fn,
    operation,
    ctx,
    { id: ctx.id, data: snapshot },
    field
  );
}

/** What a field rule may be asked: the field operations alone. */
type FieldRuleOperation = "create" | "read" | "update";

/**
 * Call a field rule with the caller's grants and the entry fields given, and
 * read its answer; a rule that throws denies (fail-secure), except one that
 * could not reach the database, which ends the request (`ruleCouldNotRun`).
 *
 * `entry` is spread into the arguments, so a caller may pass accessors in
 * place of values and observe whether the rule reads them.
 */
async function runFieldRule(
  fn: FieldAccessFn,
  operation: FieldRuleOperation,
  ctx: Omit<FieldRuleCaller, "id">,
  entry: Pick<AccessRuleContext, "id" | "data">,
  /** The field the rule guards, where the caller knows it, to name it. */
  field?: string
): Promise<boolean> {
  // A literal answers before the grants are resolved: it reads neither them
  // nor the entry, so resolving them would be a lookup with no question.
  const literal = literalRules.get(fn);
  if (literal !== undefined) return literal;
  try {
    const { permissions, roles } = await ctx.grants();
    const userId = ctx.user?.id;
    const email = ctx.user?.email;
    const args = buildRuleContext(
      {
        user:
          typeof userId === "string"
            ? { id: userId, ...(typeof email === "string" ? { email } : {}) }
            : null,
        // The request's own user object, as a field rule has always read it.
        requestUser: ctx.user as RequestContext["user"],
        roles,
        permissions,
        // The person the operation is made as, from the same frame the
        // collection gate reads, so a field rule and the gate above it agree
        // on who is asking.
        principal: currentPrincipal(),
      },
      { operation, target: ctx.target },
      entry
    );
    return await fn(args);
  } catch (error) {
    // A rule whose own query, or the caller's grants it reads, waited out the
    // bound for a database connection never answered: the field is neither
    // shown nor hidden, and the whole request ends naming the rule, rather
    // than returning the document with the field silently withheld.
    if (waitedOutPoolBound(error)) {
      throw ruleCouldNotRun({
        subject: ctx.target.slug,
        ...(field !== undefined ? { field } : {}),
        rule: `the field ${operation} rule`,
        cause: error,
      });
    }
    noticeFieldRuleRefusedBesideKey(error, operation, ctx.target.slug, field);
    // Fail-secure: an access rule that throws denies the field.
    return false;
  }
}

/**
 * Whether one read rule allows the caller without reading the entry at all.
 *
 * A rule that reads `id` or `data` depends on the entry, and with none its
 * answer is an accident of comparing absent values: the documented ownership
 * rule `data?.owner === req.user?.id` reads `undefined === undefined` for an
 * anonymous caller and answers true. So reading either refuses, whatever the
 * rule then returns. A rule that never touches them is judged by its answer.
 */
async function ruleAllowsWithoutEntry(
  rule: FieldAccessFn,
  caller: Omit<FieldRuleCaller, "id">
): Promise<boolean> {
  let readsEntry = false;
  const entry = {
    get id(): string | undefined {
      readsEntry = true;
      return undefined;
    },
    get data(): Record<string, unknown> | undefined {
      readsEntry = true;
      return undefined;
    },
  };
  const allowed = await runFieldRule(rule, "read", caller, entry);
  return allowed === true && !readsEntry;
}

/**
 * Whether one rule allows the caller on text kept without its row, whose values aren't there to be
 * judged by. A rule may be handed the row and read nothing of it, as one that allows by role or
 * user does, and is judged by its answer. Reading anything of its values refuses, whatever the rule
 * then answers, an error of its own it catches included; so does reading `id` where `ctx` has none,
 * which is given only where the document's own is known.
 */
export async function ruleAllowsWithoutRow(
  fn: FieldAccessFn,
  operation: FieldRuleOperation,
  ctx: FieldRuleCaller,
  field: string
): Promise<boolean> {
  let readsRow = false;
  const read = <T>(answer: T): T => {
    readsRow = true;
    return answer;
  };
  const entry = {
    get id() {
      return ctx.id ?? read(undefined);
    },
    data: new Proxy<Record<string, unknown>>(
      {},
      {
        get: () => read(undefined),
        has: () => read(false),
        ownKeys: () => read([]),
        getOwnPropertyDescriptor: () => read(undefined),
        getPrototypeOf: () => read(Object.prototype),
      }
    ),
  };
  const allowed = await runFieldRule(fn, operation, ctx, entry, field);
  return allowed === true && !readsRow;
}

/**
 * Whether every read rule on this field, and on anything nested in it, lets
 * the caller read it when no entry is given.
 *
 * The question a query asks before it filters, sorts, groups or searches on a
 * field. There is no row yet, so a rule that needs one — reading `data` or
 * `id` — cannot allow, and the field is unreadable for the query: that is what
 * keeps a predicate, an ordering or a match from revealing the value on the
 * entries where the rule hides it. A rule that allows the caller outright
 * (by role, permission or identity) allows here too. A nested child is judged
 * because a container is stored as one value, so matching the container
 * probes the child. Asked through the same rule runner as a read, so a rule
 * that throws denies here as it does there.
 */
export async function readableWithoutEntry(
  fns: FieldFunctions,
  caller: Omit<FieldRuleCaller, "id">
): Promise<boolean> {
  const rule = fns.access?.read;
  if (rule && !(await ruleAllowsWithoutEntry(rule, caller))) return false;
  for (const nested of Object.values(fns.fields ?? {})) {
    if (!(await readableWithoutEntry(nested, caller))) return false;
  }
  return true;
}

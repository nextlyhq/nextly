/**
 * The collection gate's and the Single gate's answers, asked of the one
 * decision.
 *
 * The gate keeps the order and the answers it has always given. Each step
 * either returns the decision's answer, where today's gate agrees with it, or
 * keeps today's answer through a named deviation (`./deviations`), where it
 * does not yet. A rule is asked exactly where the gate asked it before, once,
 * so an app's rule runs as often as it did.
 *
 * The gate presents the answer: a refusal here says only which kind it is,
 * and the gate words it.
 */
import { NextlyError } from "../../errors/nextly-error";
import type { Principal } from "../../plugins/principals/types";
import type { AccessOperation } from "../../services/access/types";
import { canonicalJson } from "../../shared/lib/canonical-json";
import type { AuthenticatedScope } from "../authenticated-scope";
import { effectiveCallerScope } from "../caller-scope";

import {
  holdsPermission,
  isSuperAdmin,
  type Actor,
  type KeyActor,
  type UserActor,
  type VisitorActor,
} from "./actor";
import { superAdminRefusedOn } from "./closed-to-super-admin-refusal";
import {
  askRule,
  askRules,
  decide,
  declaresRule,
  judge,
  outcomeAnswer,
  plainRule,
  targetRefusal,
  type AccessTarget,
  type Decision,
  type JudgedTarget,
  type RuleOutcome,
} from "./decide";
import { targetAsDeclared } from "./declared-rules";
import { deviate } from "./deviations";
import { withDepartedPluginOfSlug } from "./removed-with-plugin";
import {
  JUDGED_OTHERWISE,
  rememberRuleOutcome,
  routeVerdictFor,
} from "./request-memo";
import {
  actorForPrincipal,
  actorForScope,
  actorForUser,
  actorForVisitor,
  userHoldsPermission,
  userIsSuperAdmin,
} from "./resolve-actor";
import { allowsSome, mayAnswerFilter, type RuleFilter } from "./rule-answer";
import {
  noticePermissionNowComesFirst,
  noticeRuleNoLongerAllows,
} from "./rule-answer-log";
import {
  askReadAsPlainRead,
  currentRuleLanguage,
  ruleLanguageKey,
} from "./rule-language";

/**
 * Allowed, refused with the kind of refusal the gate words, or allowed only
 * for the entries a rule's filter matches. The last is handed only to an
 * asker that applies the filter ({@link GateQuestion.appliesFilter}), and is
 * not `allowed`, which means every entry.
 */
export type GateVerdict =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly refusal: "only-matching-entries";
      readonly filter: RuleFilter;
    }
  | {
      readonly allowed: false;
      /**
       * `insufficient`: the caller may not; `unauthenticated`: the action
       * needs a signed-in caller; `failed`: the caller's access could not be
       * read, and the gate refuses rather than guess.
       */
      readonly refusal: "insufficient" | "unauthenticated" | "failed";
      readonly error?: unknown;
    }
  | {
      readonly allowed: false;
      /**
       * The collection's or Single's plugin left the configuration, and the
       * caller holds the permission it asked with, so it is told why
       * (`error`): only a super-admin reads a departed plugin's data.
       */
      readonly refusal: "removed-with-plugin";
      readonly error: NextlyError;
    };

/**
 * How a gate answers a refusal: `failed` when the caller's access could not
 * be read, `missing` when the caller named one entry it may not read (it is
 * answered exactly as a missing entry is), else `refused`, in words.
 */
export type RefusalAnswer =
  | { readonly answer: "failed"; readonly error: unknown }
  // A refusal the caller is told the reason for, in the error's own words,
  // code and status.
  | { readonly answer: "explained"; readonly error: NextlyError }
  | { readonly answer: "missing" }
  | { readonly answer: "refused" };

/**
 * The answer to `refused`, a refusal of `action`. A caller that names one
 * entry (`namesOne`) and was refused it for want of a grant is asked whether it
 * may read it, as a plain read is asked: one it may not read is answered as
 * missing, so the refusal does not confirm the entry exists. `ask` asks the
 * gate's own question about another action.
 */
export async function answerForRefusal(
  refused: Extract<GateVerdict, { allowed: false }>,
  action: string,
  namesOne: boolean,
  ask: (action: "read") => Promise<GateVerdict>
): Promise<RefusalAnswer> {
  if (refused.refusal === "failed") {
    return { answer: "failed", error: refused.error };
  }
  if (refused.refusal === "removed-with-plugin") {
    return { answer: "explained", error: refused.error };
  }
  if (!namesOne || refused.refusal !== "insufficient") {
    return { answer: "refused" };
  }
  const read = action === "read" ? refused : await askReadAsPlainRead(ask);
  if (read.allowed) return { answer: "refused" };
  if (read.refusal === "failed") return { answer: "failed", error: read.error };
  return { answer: "missing" };
}

const ALLOWED: GateVerdict = Object.freeze({ allowed: true });
const INSUFFICIENT: GateVerdict = Object.freeze({
  allowed: false,
  refusal: "insufficient",
});
const UNAUTHENTICATED: GateVerdict = Object.freeze({
  allowed: false,
  refusal: "unauthenticated",
});

const verdictOf = (allowed: boolean): GateVerdict =>
  allowed ? ALLOWED : INSUFFICIENT;

const isLifecycle = (action: AccessOperation) =>
  action === "publish" || action === "unpublish";

/**
 * The actions whose rule's filter the gate hands to an asker that applies it:
 * a read, which lists only the matching entries, and a write that matches the
 * entry it changes against the filter first, and an update after it too. A
 * create has no entry to match, so its rule's filter refuses.
 */
const FILTER_APPLIED: ReadonlySet<AccessOperation> = new Set<AccessOperation>([
  "read",
  "update",
  "delete",
  "publish",
  "unpublish",
]);

/**
 * The filter a collection's rule for `action` answered, where it answered a
 * well-formed one and the action is one whose filter is applied; `undefined`
 * for any other answer, action or target.
 */
function appliedFilterOf(
  target: JudgedTarget,
  action: AccessOperation,
  outcome: RuleOutcome
): RuleFilter | undefined {
  if (!FILTER_APPLIED.has(action) || !mayAnswerFilter(target.kind, action)) {
    return;
  }
  if (!outcome.declared || "threw" in outcome) return;
  const answer = outcomeAnswer(outcome);
  return answer.kind === "filter" ? answer.filter : undefined;
}

/**
 * The filter a collection's read rule answered, where it answered a
 * well-formed one. A visitor is limited by a read filter alone: its writes
 * are not judged by a filter yet.
 */
function readFilterOf(
  target: JudgedTarget,
  action: AccessOperation,
  outcome: RuleOutcome
): RuleFilter | undefined {
  return action === "read"
    ? appliedFilterOf(target, action, outcome)
    : undefined;
}

/**
 * A rule's filter as the gate answers it: the filter, to an asker that
 * applies it, and a refusal to any other. That refusal differs from the
 * decision, which allows the entries the filter matches to a caller it lets
 * act on the collection (`decisionAllows`), so it is recorded as the
 * deviation it is.
 */
async function onlyMatching(
  q: GateQuestion,
  filter: RuleFilter,
  decisionAllows: boolean
): Promise<GateVerdict> {
  if (q.appliesFilter) {
    return { allowed: false, refusal: "only-matching-entries", filter };
  }
  // A yes or no to "may the caller read the collection" is yes: the caller
  // may read the entries the filter matches, as the decision says.
  if (q.asksSomeEntries) return ALLOWED;
  await deviate("filter-not-applied", false, () => decisionAllows);
  return INSUFFICIENT;
}

/** Where the gate reads the targets apps declare rules for. */
interface RuleSource {
  getRegisteredTarget(slug: string): AccessTarget | undefined;
}

/** What a gate is asked, as it is asked it. */
export interface GateQuestion {
  readonly slug: string;
  readonly action: AccessOperation;
  readonly user?: { id: string; role?: string; roles?: string[] };
  readonly routeAuthorized?: boolean;
  /**
   * The key scope in force. For a collection, the caller's own, else the
   * request's; a Single reads only the caller's own.
   */
  readonly scope?: AuthenticatedScope;
  /** The plugin person the call is made as, if any. */
  readonly principal: Principal | null;
  /** The caller's transaction, when the gate is asked inside one. */
  readonly executor?: unknown;
  /**
   * The asker applies a collection rule's filter to the entries it acts on:
   * a read lists only the matching entries, and a delete matches the entry it
   * removes against the filter first. So the gate hands the filter back. Any
   * other asker is refused it, as it cannot limit what it acts on to the
   * entries the filter matches.
   */
  readonly appliesFilter?: boolean;
  /**
   * The asker wants only a yes or no to "may the caller read the
   * collection", so a read rule's filter answers yes: the caller may read the
   * entries it matches. The answer does not carry the filter, so the asker
   * reads no entries on it, or reads them only through a handle checked as the
   * caller, which asks the rule again and applies its filter to every read.
   */
  readonly asksSomeEntries?: boolean;
  /** The access-control service's rules; absent without the service. */
  readonly rules?: RuleSource;
  /**
   * Without the access-control service, whether a signed-in user may: for a
   * collection, the permission read from the gate's own database.
   */
  readonly permissionWithoutService: () => Promise<boolean>;
  /**
   * Without the access-control service, the visitor as the gate's own
   * database holds it: the Public role read there, as a signed-in user's
   * permission is. Absent, the Public role is read on the pool.
   */
  readonly visitorWithoutService?: () => Promise<VisitorActor>;
}

/** What the collection gate is asked. */
export type CollectionQuestion = GateQuestion;

/**
 * What the Single gate is asked. Without the service it allows a signed-in
 * user unread, and reads a visitor's Public role as the collection gate does:
 * on the asking service's own database where it hands one in.
 */
export type SingleQuestion = Omit<GateQuestion, "permissionWithoutService">;

/**
 * The decision's answer, for a deviation to compare today's against: with the
 * rules the target declares, whether or not this gate has the service that
 * reads them.
 */
const decided = async (
  actor: Actor | Promise<Actor>,
  action: AccessOperation,
  target: JudgedTarget
): Promise<boolean> =>
  allowsSome(
    await decide(await actor, action, targetAsDeclared(target)),
    action
  );

export function collectionGateVerdict(
  q: CollectionQuestion
): Promise<GateVerdict> {
  return gateVerdict("collection", q, "known");
}

/**
 * The collection gate's answer to a route, which names an entity by its slug
 * alone: one `read-<slug>` covers a collection and a Single of that slug, so
 * the route cannot say which kind it means. The entity the rules register
 * under the slug is judged, and only where none is does the gate read which
 * kind a departed plugin left. Every other asker knows the kind it reads and
 * asks {@link collectionGateVerdict} or {@link singleGateVerdict}, whose
 * departure is always the kind's own: only the route gate asks this one.
 */
export function routeEntityGateVerdict(
  q: CollectionQuestion
): Promise<GateVerdict> {
  return gateVerdict("collection", q, "unknown");
}

/**
 * The Single gate's answer. A call that names no key scope is judged under the
 * one in force, as the collection gate judges it: inside a request that arrived
 * on a key, the key, not the person who made it.
 */
export async function singleGateVerdict(
  q: SingleQuestion
): Promise<GateVerdict> {
  return gateVerdict(
    "single",
    {
      ...q,
      scope: effectiveCallerScope(q.scope, q.user?.id),
      // Without the service a signed-in user is allowed, the permission unread.
      permissionWithoutService: () => Promise.resolve(true),
    },
    "known"
  );
}

/**
 * The actor a gate question names, as the gate judges it: a plugin's person,
 * a visitor, a key's scope, or a signed-in user by the roles their lookup
 * finds.
 */
function actorOfQuestion(q: GateQuestion): Promise<Actor> | Actor {
  if (q.principal !== null) return actorForPrincipal(q.principal);
  if (!q.user) return visitorOf(q);
  if (q.scope?.actorType === "apiKey") return actorForScope(q.scope, q.user);
  return actorForUser(q.user.id, { executor: q.executor });
}

/**
 * The refusal of a departed plugin's collection or Single (`targetRefusal`),
 * asked before every other answer, since several pass a caller without
 * asking the decision (a route's allow, a grant read without the service);
 * `null` where the target is not departed, or the caller is a super-admin.
 *
 * A caller holding the permission it asked with is told the plugin left and
 * how to bring it back, naming the kind the lookup found (a route asks the
 * collection gate of a Single's slug too). Anyone else is refused as for any
 * entity they may not act on, so the refusal names no plugin to them: a
 * visitor is asked to sign in, as for any collection or Single the Public role
 * does not open.
 */
async function departedVerdict(
  q: GateQuestion,
  target: JudgedTarget
): Promise<GateVerdict | null> {
  if (target.departedPlugin === null) return null;
  // A visitor is never a super-admin: refused as for an entity the Public
  // role does not open, asked to sign in, so a departed slug answers as any
  // other does.
  if (q.principal === null && !q.user) return UNAUTHENTICATED;
  let actor: Actor;
  try {
    actor = await actorOfQuestion(q);
  } catch (error) {
    return { allowed: false, refusal: "failed", error };
  }
  if (targetRefusal(actor, target) === null) return null;
  if (!holdsPermission(actor, q.action, q.slug)) return INSUFFICIENT;
  return {
    allowed: false,
    refusal: "removed-with-plugin",
    error: NextlyError.removedFromCode({
      kind: target.kind,
      slug: q.slug,
      plugin: target.departedPlugin,
      refused: q.action === "read" ? "read" : "change",
    }),
  };
}

async function gateVerdict(
  kind: "collection" | "single",
  q: GateQuestion,
  /**
   * Whether the asker knows the kind it reads (`known`: a service of that
   * kind), whose departure is then read even where a live entity of the
   * other kind holds the slug, or names the slug alone (`unknown`: the route
   * gate, {@link routeEntityGateVerdict}).
   */
  kindOfSlug: "known" | "unknown"
): Promise<GateVerdict> {
  // A registry that cannot be read answers as a caller's access that cannot
  // be read: refused, not guessed.
  let target: JudgedTarget;
  try {
    target = await withDepartedPluginOfSlug(
      q.slug,
      q.rules?.getRegisteredTarget(q.slug),
      { executor: q.executor, kind, fallback: kindOfSlug === "unknown" }
    );
  } catch (error) {
    return { allowed: false, refusal: "failed", error };
  }
  const departed = await departedVerdict(q, target);
  if (departed) return departed;
  // A plugin's person is judged by the rule alone, and a target that declares
  // none, as every target does without the service, refuses them.
  if (q.principal !== null) {
    return answerOf(
      q,
      await decide(actorForPrincipal(q.principal), q.action, target)
    );
  }
  // A collection closed to super-admin refuses a super-admin person or a key
  // with super-admin authority before any of the shortcuts below, which each
  // let super-admin authority through, and whatever route vouched for them.
  if (
    kind === "collection" &&
    q.user &&
    (await superAdminRefusedOn(q.slug, {
      userId: q.user.id,
      scope: q.scope?.actorType === "apiKey" ? q.scope : undefined,
      executor: q.executor,
    }))
  ) {
    return INSUFFICIENT;
  }
  return staffOrVisitorVerdict(kind, q, target);
}

/**
 * The verdict for a signed-in user, an API key or a visitor. A user is judged
 * by the roles their lookup finds: role names on the `user` a caller hands in
 * grant nothing, so super-admin authority is decided in one place.
 */
async function staffOrVisitorVerdict(
  kind: "collection" | "single",
  q: GateQuestion,
  target: JudgedTarget
): Promise<GateVerdict> {
  const keyScope = q.scope?.actorType === "apiKey" ? q.scope : undefined;
  if (q.routeAuthorized) return routeAuthorizedVerdict(kind, q, target);
  if (!q.user) return visitorVerdict(kind, q, target);
  if (keyScope) return keyVerdict(q, target, keyScope, q.user);
  return userVerdict(q, target, q.user);
}

/**
 * The route gate already decided for the user it authenticated; a route that
 * authenticated nobody cannot vouch for anyone. A Single still gives such a
 * request the visitor's answer, as it always has.
 */
async function routeAuthorizedVerdict(
  kind: "collection" | "single",
  q: GateQuestion,
  target: JudgedTarget
): Promise<GateVerdict> {
  if (q.user && readsRouteFilter(kind, q, target)) {
    // The route's allow said only that the caller may act; the route kept
    // its verdict for the request, every entry or the rule's filter, and the
    // read or the write applies it. The rule is not asked again: the route asked it,
    // and a rule may call out to a service, whose second answer could differ
    // from the first.
    const kept = routeVerdictFor({
      userId: q.user.id,
      ...(q.scope ? { scope: q.scope } : {}),
      slug: q.slug,
      action: q.action,
      language: currentRuleLanguage(),
    });
    // A route that judged this only for another caller of the same user, or
    // only in another language, said nothing of this one.
    if (kept === JUDGED_OTHERWISE) return INSUFFICIENT;
    if (kept && "filter" in kept) return onlyMatching(q, kept.filter, true);
    // `routeAuthorized` is set by server code that has already judged the
    // caller, never from a request's input. Where no route in this request
    // kept a verdict, the server code that set it judged the caller as it
    // always has, and its allow is for every entry.
    return ALLOWED;
  }
  if (q.user) return ALLOWED;
  if (kind === "collection") return UNAUTHENTICATED;
  const today = await visitorVerdict(kind, q, target);
  await deviate("single-route-authorized-visitor", today.allowed, () => false);
  return today;
}

/**
 * Whether a read or write the route already authorized reads the filter the
 * route let its caller through on: where the action is one whose filter is
 * applied and the collection's rule for it is a function, which may answer
 * one. A plain `true` or `false` was judged by the route, as before.
 *
 * A read reads it only where its asker applies the filter. A write's is read
 * whoever asks, so an asker that cannot apply a filter the route let the
 * caller through on refuses, rather than allowing every entry.
 */
function readsRouteFilter(
  kind: "collection" | "single",
  q: GateQuestion,
  target: JudgedTarget
): boolean {
  if (!FILTER_APPLIED.has(q.action) || kind !== "collection") return false;
  if (q.action === "read" && !q.appliesFilter) return false;
  return (
    declaresRule(target, q.action) && plainRule(target, q.action) === undefined
  );
}

/**
 * What a rule is told about an actor (`ruleContext`), as a question kept for
 * the request names it, and nothing it is not told: a signed-in user and a
 * key are each the user id, the roles and the grants' slugs; a plugin person
 * is the whole person, its attributes included, which the rule is told; a
 * visitor is the Public role's grants' slugs. So a narrower scope, a person
 * whose attributes changed, or a Public role whose grants changed, never
 * reuses an earlier answer, and two asks that hand the rule the same context,
 * whichever way they built the actor, share one.
 * `undefined` for a person no key can name, whose answer is not kept.
 */
function ruleContextKeyOf(
  actor: Exclude<Actor, { kind: "system" }>
): string | undefined {
  // The slugs of the grants the rule is handed as its `permissions`.
  const slugs = (held: UserActor | KeyActor | VisitorActor) =>
    held.permissions.map(grant => grant.slug);
  switch (actor.kind) {
    case "user":
    case "key":
      // In the order the rule is handed them: a rule may read `roles[0]`,
      // so two scopes holding the same roles in another order are told
      // different things.
      return JSON.stringify(["staff", actor.userId, actor.roles, slugs(actor)]);
    case "principal": {
      const person = canonicalJson(actor.principal);
      return person === undefined
        ? undefined
        : JSON.stringify(["principal", person]);
    }
    case "visitor":
      // A visitor's rule reads the Public role's grants, which another
      // instance may change within a long request.
      return JSON.stringify(["visitor", slugs(actor)]);
  }
}

/**
 * A read rule's outcome, asked once in a request where the asker applies its
 * filter, so the route's question and the service's re-ask of the same read
 * run the rule once. Kept by the target, the actor as its rule is told it
 * (identity, roles and grants) and the language, which is all a rule's
 * context is made of in one request. Any other ask asks the rule as before.
 */
function askedOnce<T>(
  q: GateQuestion,
  actor: Exclude<Actor, { kind: "system" }>,
  target: JudgedTarget,
  ask: () => Promise<T>,
  asked: "rule" | "rules"
): Promise<T> {
  if (!q.appliesFilter || q.action !== "read") return ask();
  const context = ruleContextKeyOf(actor);
  if (context === undefined) return ask();
  const question = [
    asked,
    `${target.kind}:${target.slug}`,
    context,
    ruleLanguageKey(),
  ].join("|");
  return rememberRuleOutcome(question, ask);
}

/**
 * The decision's answer as the gate gives it. A filter it names for an action
 * whose filter is applied is handed to an asker that applies it; any other
 * rule's filter is not applied yet, so it refuses.
 */
function answerOf(q: GateQuestion, decision: Decision): Promise<GateVerdict> {
  if (
    !decision.allowed &&
    decision.reason === "only-matching-entries" &&
    FILTER_APPLIED.has(q.action)
  ) {
    return onlyMatching(q, decision.filter, true);
  }
  return Promise.resolve(verdictOf(decision.allowed));
}

async function visitorVerdict(
  kind: "collection" | "single",
  q: GateQuestion,
  target: JudgedTarget
): Promise<GateVerdict> {
  // A Single refuses a visitor's publish before asking its rule.
  if (kind === "single" && isLifecycle(q.action)) return UNAUTHENTICATED;
  let visitor: VisitorActor;
  try {
    visitor = await visitorOf(q);
  } catch (error) {
    // The Public role's grants could not be read: refused, never guessed.
    return { allowed: false, refusal: "failed", error };
  }
  // Asked in the decision's order, the permission before the rule, and once
  // per request where the asker applies a filter: a visitor never publishes
  // or unpublishes, and one the Public role does not grant the action is
  // refused as needing a signed-in caller before its rule, application code,
  // is run.
  const outcomes = await askedOnce(
    q,
    visitor,
    target,
    () => askRules(visitor, q.action, target),
    "rules"
  );
  if (outcomes === null) return UNAUTHENTICATED;
  return visitorRuleVerdict(visitor, q, target, outcomes.action);
}

/**
 * A visitor the Public role grants the action, judged by its rule's outcome,
 * already asked.
 */
function visitorRuleVerdict(
  visitor: VisitorActor,
  q: GateQuestion,
  target: JudgedTarget,
  outcome: RuleOutcome
): GateVerdict | Promise<GateVerdict> {
  // A rule that answers `false` or fails refuses a visitor outright.
  if (outcome.declared && ("threw" in outcome || outcome.value === false)) {
    return INSUFFICIENT;
  }
  const filter = readFilterOf(target, q.action, outcome);
  if (filter) return visitorFilterVerdict(q, outcome, filter);
  // Otherwise a declared rule lets a visitor through only by answering
  // `true`.
  if (!outcomeAllows(outcome)) {
    noticeWhereRuleAllowedBefore(outcome, allowedVisitorBefore, q, "visitor");
    return INSUFFICIENT;
  }
  return visitorPassVerdict(visitor, q, target, outcome);
}

/**
 * The visitor a gate judges. Without the service, as the gate's own database
 * holds it where it has one, as a signed-in user's permission is read there;
 * otherwise on the pool, or the caller's transaction.
 */
function visitorOf(q: GateQuestion): Promise<VisitorActor> {
  return !q.rules && q.visitorWithoutService
    ? q.visitorWithoutService()
    : actorForVisitor({ executor: q.executor });
}

/**
 * A visitor whose read rule answered a filter, and whom the Public role
 * grants the action. An asker that applies it shows the visitor the entries
 * it matches, one asking only whether the visitor may read some entries is
 * told yes, and any other asker refuses, as the decision does.
 */
function visitorFilterVerdict(
  q: GateQuestion,
  outcome: RuleOutcome,
  filter: RuleFilter
): Promise<GateVerdict> {
  // The Public role's permission for the action was asked before the rule,
  // so the visitor holds it: the filter alone narrows what it is shown.
  if (!q.appliesFilter && !q.asksSomeEntries) {
    noticeWhereRuleAllowedBefore(outcome, allowedVisitorBefore, q, "visitor");
  }
  return onlyMatching(q, filter, true);
}

/**
 * A visitor whose rule did not refuse: no rule for the action, or one that
 * answered `true`. The decision, judged from the rule's outcome already
 * asked, so the rule runs once: the visitor needs the Public role's
 * permission for the action, and a rule only narrows it.
 *
 * A visitor refused for want of that permission is told the action needs a
 * signed-in caller, as a write no rule names always was: a visitor may hold
 * no more than the Public role grants, and signing in is how to hold more.
 */
function visitorPassVerdict(
  visitor: VisitorActor,
  q: GateQuestion,
  target: JudgedTarget,
  outcome: RuleOutcome
): GateVerdict {
  const decision = judge(visitor, q.action, target, { action: outcome });
  if (decision.allowed) return ALLOWED;
  return decision.reason === "no-permission" ? UNAUTHENTICATED : INSUFFICIENT;
}

async function keyVerdict(
  q: GateQuestion,
  target: JudgedTarget,
  scope: AuthenticatedScope,
  user: { id: string; roles?: string[] }
): Promise<GateVerdict> {
  const actor = actorForScope(scope, user);
  // A key carrying its maker's super-admin authority passes every collection
  // and Single rule, as the decision gives a super-admin.
  if (isSuperAdmin(actor)) return ALLOWED;
  return grantJudgedVerdict(
    q,
    target,
    actor,
    holdsPermission(actor, q.action, q.slug)
  );
}

/** A key's answer, `holds` saying whether it holds the permission. */
async function grantJudgedVerdict(
  q: GateQuestion,
  target: JudgedTarget,
  actor: KeyActor,
  holds: boolean
): Promise<GateVerdict> {
  if (isLifecycle(q.action)) {
    // A key without the grant is refused before its rule is read, as today
    // and as the decision does: it lacks the permission either way.
    if (!holds) return INSUFFICIENT;
    const outcome = await askRule(actor, q.action, target);
    const filter = appliedFilterOf(target, q.action, outcome);
    if (filter) return onlyMatching(q, filter, true);
    return verdictOf(outcomeAllows(outcome));
  }
  const answer = judge(
    actor,
    q.action,
    target,
    await askedOnce(
      q,
      actor,
      target,
      () => askRules(actor, q.action, target),
      "rules"
    )
  );
  if (q.rules) return answerOf(q, answer);
  // Without the service no rule is read, where the decision reads the rules
  // the target declares.
  return verdictOf(
    await deviate("no-service", answer.allowed, () =>
      decided(actor, q.action, target)
    )
  );
}

/**
 * A rule allows every entry only by answering `true`; no rule adds no limit.
 * A filter allows only the entries it matches, which this gate does not
 * apply, so it refuses.
 */
function outcomeAllows(outcome: RuleOutcome): boolean {
  if (!outcome.declared) return true;
  return !("threw" in outcome) && outcomeAnswer(outcome).kind === "allow";
}

/**
 * Names a refusal this gate would have allowed before, once. `allowedBefore`
 * says how this caller's answer was judged then, because the two callers
 * differed: a visitor was refused only by `false` or a throw, so `null` and
 * `undefined` let it through, while a signed-in user was judged truthy, so
 * those refused it already. A throw refused both then and now.
 */
function noticeWhereRuleAllowedBefore(
  outcome: RuleOutcome,
  allowedBefore: (value: unknown) => boolean,
  q: GateQuestion,
  caller: string
): void {
  if (!outcome.declared || "threw" in outcome) return;
  if (!allowedBefore(outcome.value)) return;
  noticeRuleNoLongerAllows(
    q.slug,
    q.action,
    caller,
    outcome.value,
    outcomeAnswer(outcome)
  );
}

/** A visitor's rule refused only by answering `false`. */
const allowedVisitorBefore = (value: unknown): boolean => value !== false;

/** A signed-in user's rule answer was judged truthy. */
const allowedUserBefore = (value: unknown): boolean => Boolean(value);

/** How a signed-in user's verdict is asked, by what the target declares. */
interface UserAsk {
  readonly q: CollectionQuestion;
  readonly target: JudgedTarget;
  readonly userId: string;
  /** The user's whole actor, resolved only where a rule needs its context. */
  readonly looked: () => Promise<UserActor>;
}

async function userVerdict(
  q: GateQuestion,
  target: JudgedTarget,
  user: { id: string }
): Promise<GateVerdict> {
  const ask: UserAsk = {
    q,
    target,
    userId: user.id,
    looked: () => actorForUser(user.id, { executor: q.executor }),
  };
  try {
    if (!q.rules) return await withoutServiceVerdict(ask);
    if (!declaresRule(target, q.action)) return await ruleLessVerdict(ask);
    const plain = plainRule(target, q.action);
    if (plain !== undefined) return await plainRuleVerdict(ask, plain);
    return await ruleVerdict(ask);
  } catch (error) {
    return { allowed: false, refusal: "failed", error };
  }
}

/** Without the service, today's answer, which reads no rule. */
async function withoutServiceVerdict({
  q,
  target,
  looked,
}: UserAsk): Promise<GateVerdict> {
  const today = await q.permissionWithoutService();
  return verdictOf(
    await deviate("no-service", today, () =>
      decided(looked(), q.action, target)
    )
  );
}

/**
 * With no rule for the action, the decision is the permission alone,
 * super-admin authority included, so the targeted check answers it without
 * loading the caller's every role and grant.
 */
async function ruleLessVerdict({ q, userId }: UserAsk): Promise<GateVerdict> {
  return verdictOf(
    await userHoldsPermission(userId, q.action, q.slug, {
      executor: q.executor,
    })
  );
}

/**
 * A plain yes or no reads nothing of the caller, so only super-admin
 * authority, which passes every rule, is looked up, through its cached check.
 * A user named by no id holds nothing.
 */
async function plainRuleVerdict(
  { q, userId }: UserAsk,
  plain: boolean
): Promise<GateVerdict> {
  if (!userId) return INSUFFICIENT;
  if (await userIsSuperAdmin(userId, { executor: q.executor })) {
    return ALLOWED;
  }
  // The permission first; a rule only narrows it. A rule of `false` refused
  // this caller before too, so its refusal is not named as new.
  const holds = await userHoldsPermission(userId, q.action, q.slug, {
    executor: q.executor,
  });
  if (!holds) return plain ? refusedWithoutPermission(q) : INSUFFICIENT;
  return verdictOf(plain);
}

/**
 * A signed-in user refused for want of the permission, where the target
 * declares a rule for the action: named once, since that rule used to decide
 * alone.
 */
function refusedWithoutPermission(q: GateQuestion): GateVerdict {
  noticePermissionNowComesFirst(q.slug, q.action, "signed-in user");
  return INSUFFICIENT;
}

/** A rule function, handed the caller's roles and permissions. */
async function ruleVerdict({
  q,
  target,
  userId,
  looked,
}: UserAsk): Promise<GateVerdict> {
  // A user named by no id holds nothing, and a super-admin passes every rule:
  // neither asks the rule, nor needs the caller's whole access read for it.
  if (!userId) return INSUFFICIENT;
  if (await userIsSuperAdmin(userId, { executor: q.executor })) {
    return ALLOWED;
  }
  const actor = await looked();
  // The permission first: a user without it is refused before the rule is
  // asked, as the decision refuses.
  if (!holdsPermission(actor, q.action, q.slug)) {
    return refusedWithoutPermission(q);
  }
  const outcome = await askedOnce(
    q,
    actor,
    target,
    () => askRule(actor, q.action, target),
    "rule"
  );
  const filter = appliedFilterOf(target, q.action, outcome);
  if (filter) {
    if (!q.appliesFilter && !q.asksSomeEntries) {
      noticeWhereRuleAllowedBefore(
        outcome,
        allowedUserBefore,
        q,
        "signed-in user"
      );
    }
    return onlyMatching(q, filter, true);
  }
  // The rule then lets the user through only by answering `true`.
  const allowed = outcomeAllows(outcome);
  if (!allowed) {
    noticeWhereRuleAllowedBefore(
      outcome,
      allowedUserBefore,
      q,
      "signed-in user"
    );
  }
  return verdictOf(allowed);
}

/**
 * Whether the caller holds the permission to `action` on `slug`, its rule not
 * read: asked of a publish or an unpublish of every language before the work
 * only that change needs, its rule being asked once the languages going live
 * are known. Trusted work holds it. `false` where the caller certainly lacks
 * it: no user, who never publishes or unpublishes, a signed-in user without
 * the permission, or a key whose grants do not hold it. Anything else is left
 * to the full gate, which a caller refused here is asked too, so the refusal
 * reads as that gate words it.
 */
export async function holdsGrant(params: {
  action: AccessOperation;
  slug: string;
  user?: { id?: string; roles?: readonly string[] } | null;
  overrideAccess?: boolean;
  authenticatedScope?: AuthenticatedScope;
}): Promise<boolean> {
  if (params.overrideAccess) return true;
  const userId = params.user?.id;
  if (!userId) return false;
  const scope = params.authenticatedScope;
  if (scope?.actorType === "apiKey") {
    return holdsPermission(
      actorForScope(scope, { id: userId, roles: params.user?.roles }),
      params.action,
      params.slug
    );
  }
  if (scope !== undefined && scope.actorType !== "user") return true;
  return userHoldsPermission(userId, params.action, params.slug);
}

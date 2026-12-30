/**
 * The Direct API, bound to the identity a job resolved.
 *
 * ## The hole this closes
 *
 * `resolveRunAs` establishes who a job runs as and fails closed when it cannot.
 * None of that reaches the work unless the calls the handler makes carry it.
 * A Direct API call is checked by default, but it is judged as the `user` it
 * names, so a handler doing the obvious thing — importing `nextly` and calling
 * `find` — is judged as a visitor, or as whoever it happens to name, while
 * the carefully resolved identity sits unused in its context. The identity
 * design would be decorative.
 *
 * ## Why binding rather than documenting
 *
 * "Remember to pass `{ user }` on every call" is a rule that holds until the
 * first call that forgets, or that adds `overrideAccess: true` to make
 * something work, which then succeeds with MORE authority. A guarantee that
 * can drift toward privilege one call at a time is not a guarantee.
 *
 * ## Why the bypass cannot be re-enabled through this client
 *
 * A handler passing `overrideAccess: true` is ignored. If it were honoured the
 * binding would be a default rather than a guarantee, and any helper that
 * spread its own options last would quietly restore system authority.
 *
 * A job that genuinely needs trusted access imports `nextly` directly and asks
 * for it with `overrideAccess: true`. That is then a visible, deliberate line
 * in the handler rather than something this client lets through — which is
 * the whole difference.
 *
 * ## Why no identity means ANONYMOUS, not system
 *
 * A job queued without an identity acts as nobody. Nobody is not the system:
 * running that case trusted would make the least-privileged job the
 * most-privileged one.
 *
 * @module domains/jobs/job-content-api
 */

import type {
  CollectionSlug,
  CountArgs,
  CountResult,
  CreateArgs,
  DeleteArgs,
  DeleteResult,
  DuplicateArgs,
  FindArgs,
  FindByIDArgs,
  FindSingleArgs,
  FoundSingle,
  FindSinglesArgs,
  CollectionReadRow,
  ListResult,
  MutationResult,
  StatusOption,
  RowFromCollectionSlug,
  RowFromSingleSlug,
  SingleListResult,
  SingleSlug,
  UpdateArgs,
  UpdateSingleArgs,
} from "../../direct-api/types";
import { runWithRequestScope } from "../../hooks/request-scope";
import type { Nextly } from "../../init/nextly-instance";
import type { UserContext } from "../collections/services/collection-types";

/**
 * The options this client OWNS, and which a handler therefore cannot pass.
 *
 * Every one of them decides authorization, and each is a distinct way to have
 * the bound identity ignored.
 *
 * - `overrideAccess` turns enforcement off outright.
 * - `user` is the identity itself.
 * - `actor` is an `AuthenticatedScope`, whose permission rows decide rather
 *   than the bound user's grants — so a handler could hand itself `delete` on
 *   `posts`.
 * - `trusted` widens which collections a populated relationship may reach.
 * - `enforceFieldAccess` / `fieldAccessUser` decide whether field rules run at
 *   all, and whose identity they run against.
 * - `frameworkFilter` exempts a where clause from `assertFilterableFields`,
 *   whose whole subject is a caller probing a field it may not read.
 *
 * They are stripped from the call rather than overridden. Overriding reaches
 * only the options this client sets, which leaves the rest to arrive from an
 * ordinary spread; a value that is never set here must be unable to arrive at
 * all.
 */
const JOB_OWNED_ACCESS_OPTIONS = [
  "overrideAccess",
  "user",
  "actor",
  "trusted",
  "enforceFieldAccess",
  "fieldAccessUser",
  "frameworkFilter",
  // A plugin-defined person carries authority as a user does, and a job runs
  // as the owner it was queued with: job code naming a person would act as
  // someone the job was never given.
  "principal",
  // A job runs on nobody's request. Cleared rather than forwarded so job code
  // cannot hand a hook a request it did not receive: `ctx.req.http` is what a
  // rate limit or a honeypot reads to decide it is looking at a visitor, and a
  // job that could supply one could make that rule believe anything.
  "request",
] as const;

type JobOwnedAccessOption = (typeof JOB_OWNED_ACCESS_OPTIONS)[number];

/**
 * The `DirectAPIConfig` options that carry no authority and are forwarded.
 *
 * Listed so the guard below can prove the two lists COVER the config. Without
 * that, a new authorization-bearing option added upstream would be forwarded by
 * default and nothing here would notice — which is exactly how the five doors
 * above stayed open.
 */
type ForwardedOption =
  // Shared config.
  | "req"
  | "context"
  | "locale"
  | "fallbackLocale"
  | "showHiddenFields"
  | "disableErrors"
  | "disableTransaction"
  // How deep relationships are populated. Shaping, not authority: WHICH
  // collections a populate may reach is governed by `trusted`, which this
  // client owns, so a deeper read still cannot cross a boundary the bound
  // identity may not cross.
  | "depth"
  // Output shaping.
  | "richTextFormat"
  | "richTextStyles"
  // Which collections hold form definitions and submissions — namespace
  // configuration.
  | "forms"
  // Document (soft) locks, and not an escalation: it defaults to `true`, so
  // locks are already ignored. Passing it can only make a job RESPECT a lock it
  // would otherwise have walked through, which is the safe direction.
  | "overrideLock"
  // Which document, and which part of it.
  | "collection"
  | "id"
  | "slug"
  | "data"
  | "overrides"
  | "duplicateFromID"
  // Query shaping. `where` and `search` choose rows; they do not decide who may
  // see them, and the filterable-field guard that governs probing through
  // `where` is reached via `frameworkFilter`, which this client owns.
  | "where"
  | "search"
  | "sort"
  | "limit"
  | "page"
  | "offset"
  // Whether a list counts its total. Shaping, not authority: the rows are the
  // same either way, and only the count beside them goes.
  | "count"
  // Can only make a read refuse more, never widen it.
  | "unknownSort"
  | "pagination"
  | "select"
  | "populate"
  // Lifecycle SELECTION. `status` and `draft` say which lifecycle a read asks
  // for; whether the caller may HAVE it is decided by `resolveStatusFilter`
  // from the access options this client owns.
  | "status"
  | "draft"
  // Whether a Single read creates a missing document. Shaping, not
  // authority: `false` only declines to write.
  | "createIfMissing"
  // What a Single read that declines to create answers instead: shaping
  // too, since the default document is read under the same access as any.
  | "whenAbsent"
  // Which language a read answers in, and what it says beside its values.
  // Shaping, not authority: whole-document fallback reads a language under
  // the same access as a request for it, and every language's values and
  // their sources are judged by the field read rules as the row's are.
  | "wholeDocumentFallback"
  | "sourceLocales"
  | "translations"
  // Each row's review state beside its values. Shaping, not authority: it is
  // given only for rows the read already returns, among the parts it may see,
  // and never to a read that names no one.
  | "reviewState"
  // `findSingles` filters.
  | "source"
  | "migrationStatus"
  | "locked"
  // Side-effect suppression.
  | "disableRevalidate"
  | "disableVerificationEmail"
  | "overwriteExistingFiles";

/**
 * Every argument key of every bound operation.
 *
 * The complete surface this client wraps, not the shared config alone.
 * `frameworkFilter` is declared on `FindArgs` and `CountArgs` rather than on
 * `DirectAPIConfig`, so a check over the shared config reports complete while
 * an operation-specific authorization option passes straight through.
 */
type AllBoundArgKeys = {
  [K in BoundOperation]: keyof NonNullable<Parameters<Nextly[K]>[0]>;
}[BoundOperation];

/**
 * Fails to compile when `DirectAPIConfig` gains an option neither list names.
 *
 * The error names the offending key, and the fix is a decision: either it
 * carries authority and belongs in `JOB_OWNED_ACCESS_OPTIONS`, or it does not
 * and belongs in `ForwardedOption`.
 */
type UnclassifiedOption = Exclude<
  AllBoundArgKeys,
  JobOwnedAccessOption | ForwardedOption
>;
type AssertEveryOptionClassified = [UnclassifiedOption] extends [never]
  ? true
  : ["unclassified Direct API option", UnclassifiedOption];
const _everyOptionClassified: AssertEveryOptionClassified = true;
void _everyOptionClassified;

/** One operation's arguments, minus what this client owns. */
type JobArgs<TArgs> = Omit<TArgs, JobOwnedAccessOption>;

/**
 * The subset of the Direct API this binds.
 *
 * Written out per operation rather than mapped over `Nextly`. A mapped type
 * collapses each generic signature to its constraint, so
 * `find({ collection: "posts" })` came back typed as the union of EVERY
 * collection's row in a project with generated types, and `findSingles()` lost
 * its optional argument. The argument types are still the Direct API's own, so
 * only the method list is restated here — and that list already exists below.
 */
export interface JobContentApi {
  find: <
    TSlug extends CollectionSlug,
    TStatus extends StatusOption | undefined = undefined,
  >(
    args: JobArgs<FindArgs<TSlug>> & { status?: TStatus }
  ) => Promise<ListResult<CollectionReadRow<TSlug, TStatus>>>;
  findByID: <
    TSlug extends CollectionSlug,
    TStatus extends StatusOption | undefined = undefined,
    TDraft extends boolean | undefined = undefined,
  >(
    args: JobArgs<FindByIDArgs<TSlug>> & { status?: TStatus; draft?: TDraft }
  ) => Promise<CollectionReadRow<TSlug, TStatus, TDraft> | null>;
  create: <TSlug extends CollectionSlug>(
    args: JobArgs<CreateArgs<TSlug>>
  ) => Promise<MutationResult<RowFromCollectionSlug<TSlug>>>;
  update: <TSlug extends CollectionSlug>(
    args: JobArgs<UpdateArgs<TSlug>>
  ) => Promise<MutationResult<RowFromCollectionSlug<TSlug>>>;
  delete: <TSlug extends CollectionSlug = CollectionSlug>(
    args: JobArgs<DeleteArgs<TSlug>>
  ) => Promise<MutationResult<{ id: string }> | DeleteResult>;
  count: (args: JobArgs<CountArgs>) => Promise<CountResult>;
  duplicate: <TSlug extends CollectionSlug>(
    args: JobArgs<DuplicateArgs<TSlug>>
  ) => Promise<MutationResult<RowFromCollectionSlug<TSlug>>>;
  findSingle: <
    TSlug extends SingleSlug,
    TCreate extends boolean | undefined = undefined,
  >(
    args: JobArgs<FindSingleArgs<TSlug>> & { createIfMissing?: TCreate }
  ) => Promise<FoundSingle<TSlug, TCreate>>;
  updateSingle: <TSlug extends SingleSlug>(
    args: JobArgs<UpdateSingleArgs<TSlug>>
  ) => Promise<MutationResult<RowFromSingleSlug<TSlug>>>;
  findSingles: (args?: JobArgs<FindSinglesArgs>) => Promise<SingleListResult>;
}

/**
 * The content operations a job is expected to reach for.
 *
 * Deliberately not the whole Direct API. Authentication and account operations
 * take their own identity arguments and mean something different inside a
 * background job; binding them here would imply a job can log somebody in.
 */
const BOUND_OPERATIONS = [
  "find",
  "findByID",
  "create",
  "update",
  "delete",
  "count",
  "duplicate",
  "findSingle",
  "updateSingle",
  "findSingles",
] as const;

export type BoundOperation = (typeof BOUND_OPERATIONS)[number];

/**
 * The contract each bound operation must still satisfy.
 *
 * The interface above is written out per operation, which is what preserves the
 * per-slug generics a mapped type collapses. The cost is a second statement of
 * a shape the Direct API owns, and the runtime object reaches it through an
 * assertion — so nothing would otherwise compare the two, and a changed
 * argument or result contract upstream would leave this silently stale.
 *
 * Checked at the constraint rather than per slug: instantiating the generic is
 * what a mapped type cannot do, but a change to the ARGUMENT or RESULT type is
 * visible without it, and that is the drift worth catching.
 */
type JobParams<K extends BoundOperation> =
  Parameters<Nextly[K]> extends [infer TArgs]
    ? [args: JobArgs<TArgs>]
    : // The optional-argument case, which `findSingles` is: a required parameter
      // here would report drift for an operation that correctly keeps its
      // argument optional, and losing that optionality is one of the defects this
      // interface exists to fix.
      [args?: JobArgs<NonNullable<Parameters<Nextly[K]>[0]>>];

type BoundContract<K extends BoundOperation> = (
  ...args: JobParams<K>
) => ReturnType<Nextly[K]>;

/**
 * A bound signature at its constraint, the way `BoundContract` reads the
 * Direct API's. The reverse comparison below uses it so both sides are judged
 * at the same point: a generic whose RESULT depends on a type parameter (as
 * `findSingle`'s does on `createIfMissing`) cannot be shown equal to a
 * non-generic contract for every instantiation, though at the constraint the
 * two still differ exactly when the argument or result contract drifted.
 */
type AtConstraint<K extends BoundOperation> = (
  ...args: Parameters<JobContentApi[K]>
) => ReturnType<JobContentApi[K]>;

/**
 * Fails to compile when a bound signature stops matching the Direct API.
 *
 * Bidirectional: one direction alone would accept an interface that merely
 * widened its arguments or narrowed its result, which is drift that still
 * compiles at every call site and only shows up as a wrong shape at runtime.
 */
type AssertBoundContractsMatch = {
  [K in BoundOperation]: JobContentApi[K] extends BoundContract<K>
    ? BoundContract<K> extends AtConstraint<K>
      ? true
      : ["bound signature drifted from the Direct API", K]
    : ["bound signature drifted from the Direct API", K];
};
const _boundContractsMatch: AssertBoundContractsMatch = {
  find: true,
  findByID: true,
  create: true,
  update: true,
  delete: true,
  count: true,
  duplicate: true,
  findSingle: true,
  updateSingle: true,
  findSingles: true,
};
void _boundContractsMatch;

/** The Direct API surface this needs, named so the runner can inject a double. */
export type JobContentSource = Pick<Nextly, BoundOperation>;

export function createJobContentApi(
  user: UserContext | null,
  source: JobContentSource
): JobContentApi {
  const bound = {} as Record<BoundOperation, unknown>;
  for (const name of BOUND_OPERATIONS) {
    // The generic per-slug signatures cannot be preserved through this loop, so
    // the call is made untyped here and the assembled object is asserted to
    // `JobContentApi` once. The types callers see are the Direct API's own; the
    // erasure is confined to these two lines.
    // Called ON `source`, never through an extracted reference. The module-level
    // `nextly` facade is arrow functions and survives extraction, but a real
    // `Nextly` INSTANCE reaches its context through `this` — extracting the
    // method there loses it, and the call fails inside `mergeConfig` reading
    // `ctx.defaultConfig` of undefined. A wrapper that only works against one
    // of the two shapes its own type admits is not bound to anything.
    const operation = (args: unknown): unknown =>
      (source[name] as (a: unknown) => unknown).call(source, args);
    bound[name] = (args: unknown) => {
      // CLEARED to `undefined`, not deleted. Every operation begins with
      // `mergeConfig(ctx.defaultConfig, args)`, which is `{ ...defaultConfig,
      // ...args }` — so a DELETED key is merely absent from `args` and the
      // instance default survives into the authorized call. An instance
      // configured with `actor` would have reinstated an API-key scope whose
      // `permissions` array is read as authoritative, behind a wrapper
      // advertising a bound identity; a configured `user` would have been
      // reinstated for a job that runs as nobody. Present-and-undefined wins
      // the spread, which is what makes the clearing reach the merge.
      const caller = { ...((args ?? {}) as Record<string, unknown>) };
      for (const owned of JOB_OWNED_ACCESS_OPTIONS) caller[owned] = undefined;
      // Clearing the field is not enough once the HTTP boundary pins the
      // request ambiently: a job started from inside a request would otherwise
      // inherit it and be judged as the visitor who set it going. Runs on
      // nobody's request, which is what a job is.
      return runWithRequestScope(undefined, () =>
        operation({
          ...caller,
          // Applied AFTER the stripped arguments, so a future edit that stopped
          // stripping would still not let an explicit `overrideAccess: true`
          // through.
          overrideAccess: false,
          ...(user === null ? {} : { user }),
        })
      );
    };
  }
  return bound as unknown as JobContentApi;
}

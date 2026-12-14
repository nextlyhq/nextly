/**
 * Shared Direct API Type Definitions
 *
 * Cross-cutting types used by all domain namespaces: generated-type resolution
 * helpers, the base `DirectAPIConfig`, and request/user context types.
 *
 * @packageDocumentation
 */

import type { PaginationMeta } from "../../api/response-shapes";
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import type { HookWarning } from "../../hooks/side-effect-warnings";
import type {
  RichTextOutputFormat,
  RichTextStyles,
} from "../../lib/rich-text-html";
import type { Principal } from "../../plugins/principals/types";
import type { TrustBound } from "../../services/collections/trust-grant";

import type { FormsConfig } from "./forms";
import type { LanguageOptionsFrom } from "./locales";

// (`{ items, meta }`) so the in-process Direct API speaks the same envelope
// as the wire API. The legacy `PaginatedResponse` (Payload's `{ docs,
// totalDocs, ... }`) is still re-exported for callers that have not yet
// migrated, but the Direct API itself no longer returns that shape.
export type { PaginatedResponse } from "../../types/pagination";
// PaginationMeta is the canonical pagination metadata object used by both
// here so consumers can `import { PaginationMeta } from "nextly"`
// without reaching into `api/response-shapes`.
export type { PaginationMeta } from "../../api/response-shapes";
export type {
  WhereFilter,
  QueryOperator,
  FieldCondition,
} from "../../services/collections/query-operators";
export type {
  RichTextOutputFormat,
  RichTextStyles,
} from "../../lib/rich-text-html";

/**
 * Canonical Direct API list-response shape.
 *
 * Phase 4 alignment: in-process find() / namespace.find() calls return
 * `{ items, meta }` (matching the wire API's `respondList` envelope) so
 * callers see the same shape regardless of transport.
 *
 * Migrate from the legacy `{ docs, totalDocs, ... }` shape:
 * - `result.docs`         -> `result.items`
 * - `result.totalDocs`    -> `result.meta.total`
 * - `result.hasNextPage`  -> `result.meta.hasNext`
 * - `result.hasPrevPage`  -> `result.meta.hasPrev`
 *
 * @typeParam T - Element type for each item in the list
 */
export interface ListResult<T> {
  /** Page of items for the current query slice. */
  items: T[];
  /** Pagination metadata. */
  meta: PaginationMeta;
}

/**
 * Canonical Direct API mutation-response shape.
 *
 * Phase 4 alignment: create/update/delete return `{ message, item }`
 * (matching the wire API's `respondMutation` envelope). The `message` is a
 * server-authored toast string callers can surface verbatim; `item` is the
 * affected document (or a minimal `{ id }` shape for deletes).
 *
 * @typeParam T - Item type returned by the mutation
 */
export interface MutationResult<T> {
  /** Human-readable status message (e.g. "Post created."). */
  message: string;
  /** The affected item. */
  item: T;
  /**
   * Side effects that failed after the write committed, when any did.
   *
   * A post-commit hook cannot un-save the row, so the operation reports
   * success and the failure travels beside it. Absent when every hook
   * succeeded, so an ordinary result is unchanged.
   *
   * Mirrors the `warnings` field on the wire API's mutation envelope, so the
   * same failure is equally visible whether the caller came through REST or
   * called the Direct API in-process.
   */
  warnings?: HookWarning[];
}

/**
 * Interface augmented by generated types.
 *
 * Running `nextly generate:types` creates a `Config` interface mapping
 * collection and single slugs to their TypeScript types, then augments
 * this interface via module declaration:
 *
 * ```typescript
 * // In generated nextly-types.ts:
 * declare module "nextly" {
 *   export interface GeneratedTypes extends Config {}
 * }
 * ```
 *
 * When augmented, Direct API methods gain full type inference:
 * - Collection slugs are constrained to valid slugs
 * - Return types resolve to the correct document type
 * - Invalid slugs produce compile-time errors
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface GeneratedTypes {}

/**
 * Collection slug type.
 *
 * When generated types exist, this resolves to a union of valid collection
 * slug literals (e.g., `'posts' | 'users'`). Without generated types,
 * falls back to `string` for maximum flexibility.
 */
export type CollectionSlug = GeneratedTypes extends {
  collections: infer C;
}
  ? keyof C & string
  : string;

/**
 * Single slug type.
 *
 * When generated types exist, this resolves to a union of valid single
 * slug literals (e.g., `'site-settings' | 'header'`). Without generated
 * types, falls back to `string`.
 */
export type SingleSlug = GeneratedTypes extends { singles: infer C }
  ? keyof C & string
  : string;

/**
 * Resolves the document type for a given collection slug.
 *
 * When generated types exist and the slug maps to a known collection,
 * returns the corresponding TypeScript interface. Otherwise returns
 * `Record<string, unknown>`.
 *
 * @typeParam TSlug - The collection slug string literal
 *
 * @example
 * ```typescript
 * // With generated types:
 * type PostDoc = DataFromCollectionSlug<'posts'>; // → Post interface
 *
 * // Without generated types:
 * type AnyDoc = DataFromCollectionSlug<string>; // → Record<string, unknown>
 * ```
 */
export type DataFromCollectionSlugFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { collections: infer C }
  ? TSlug extends keyof C
    ? C[TSlug]
    : Record<string, unknown>
  : Record<string, unknown>;

export type DataFromCollectionSlug<TSlug extends string> =
  DataFromCollectionSlugFrom<GeneratedTypes, TSlug>;

/**
 * Resolves the document type for a given single/global slug.
 *
 * @typeParam TSlug - The single slug string literal
 */
export type DataFromSingleSlugFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { singles: infer C }
  ? TSlug extends keyof C
    ? C[TSlug]
    : Record<string, unknown>
  : Record<string, unknown>;

export type DataFromSingleSlug<TSlug extends string> = DataFromSingleSlugFrom<
  GeneratedTypes,
  TSlug
>;

/**
 * The timestamp fields every entity carries, whatever its own fields are.
 *
 * Used as the in-process shape for a project whose generated types predate
 * `collectionDateFields`: the built-in timestamps are true of every collection,
 * so they can be named without consulting the schema.
 */
type BuiltInDateField = "createdAt" | "updatedAt";

/**
 * A document as it exists inside the running process, given the fields the
 * database returns as `Date`.
 *
 * The generated interfaces describe the WIRE: `routeHandler` formats every REST
 * response, so a timestamp really is a string by the time a browser sees it. In
 * process there is no such step and a timestamp column arrives as the `Date` the
 * driver decoded, so the two shapes differ in exactly those fields.
 *
 * Homomorphic on purpose: `?` and `readonly` are carried over, so an optional
 * `publishedAt?: string` stays optional rather than becoming required.
 *
 * TOP LEVEL ONLY. A relationship field is typed `string | Related`, and at a
 * depth that populates it the related row carries decoded `Date`s while that
 * `Related` interface still spells them as strings. Reaching into it needs the
 * generated types to record which fields are relations and to what, which this
 * mapping has no way to know from the document type alone. A date nested in a
 * field group or repeater needs nothing: those are stored as JSON, so their
 * dates really are strings in process too.
 */
export type InProcessRow<TData, TDateField extends PropertyKey> = {
  [K in keyof TData]: K extends TDateField ? InProcessDate<TData[K]> : TData[K];
};

/**
 * What a timestamp column hands back, given how the generated type spells the
 * field it belongs to.
 *
 * A date that the schema requires is always a `Date`. An OPTIONAL one is
 * `Date | null`, and the `null` is not decoration: codegen writes `?` exactly
 * when a field is not required, a field that is not required has a nullable
 * column, and a nullable timestamp column reads back as `null` -- the same
 * answer on PostgreSQL, MySQL and SQLite, with the key present on the row.
 *
 * So `undefined` is the one value a full read never produces and `null` is the
 * one it always produces for an unset date. `?` is still carried over by the
 * mapping above, because a projected read can leave the key off entirely; what
 * matters here is that `null` can no longer be narrowed away. A caller who
 * checks `!== undefined` and then calls a `Date` method is the failure this
 * exists to make impossible.
 *
 * A source type that already states its own `null` keeps it, so this stays
 * correct if the generated interfaces start spelling nullability themselves.
 */
type InProcessDate<TValue> = [undefined] extends [TValue]
  ? Date | null | Extract<TValue, undefined>
  : Date | Extract<TValue, null>;

/**
 * The `Date`-backed field names of a collection, as codegen recorded them.
 *
 * Falls back to the built-in timestamps when a project has no generated types,
 * or has types generated before this map existed — the fields that are always
 * right, rather than none at all.
 *
 * The key here MUST match the one `TypeGenerator` emits into `Config`. If the
 * two drift, this conditional silently takes the fallback branch and a `date`
 * field goes back to being typed as a string — no compile error anywhere, just
 * a row type that is wrong again. Pinned by
 * `__tests__/generated-config-contract.test.ts`.
 */
type DateFieldsOfCollectionFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { collectionDateFields: infer D }
  ? TSlug extends keyof D
    ? Extract<D[TSlug], PropertyKey>
    : BuiltInDateField
  : BuiltInDateField;

/**
 * The `Date`-backed field names of a single.
 *
 * Falls back to NOTHING rather than to the built-in timestamps, unlike
 * {@link DateFieldsOfCollectionFrom}. A single is read through a deserializer
 * that normalizes its system timestamps to ISO strings, so `updatedAt` is a
 * string here and naming it would be the one guess that is always wrong. Only
 * a single's own date fields are decoded, and those are known only from the
 * generated map.
 */
type DateFieldsOfSingleFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { singleDateFields: infer D }
  ? TSlug extends keyof D
    ? Extract<D[TSlug], PropertyKey>
    : never
  : never;

/**
 * Resolves the in-process document type for a collection slug — what the Direct
 * API hands back, as opposed to what the REST API serializes.
 *
 * Factored through a `From` generic for the same reason the field-group types
 * are: a test asserting against a locally re-declared copy of the conditional
 * would pass even when this alias reads the wrong key, which is the failure
 * being guarded.
 *
 * The document and its date fields are resolved inside ONE conditional on
 * `TSlug`, which distributes, so a union of slugs pairs each document with its
 * own date fields. Resolving the two separately and combining them afterwards
 * would union the date sets first, and a field one collection stores as text
 * would be typed `Date` because a different collection happens to store a date
 * under that name.
 *
 * @typeParam TSlug - The collection slug string literal
 *
 * @example
 * ```typescript
 * const post = await nextly.findByID({ collection: "posts", id });
 * post?.createdAt.getTime(); // a Date in process
 *
 * type Wire = DataFromCollectionSlug<"posts">;
 * // Wire["createdAt"] is a string: the REST response is formatted text.
 * ```
 */
export type RowFromCollectionSlugFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { collections: infer C }
  ? TSlug extends keyof C
    ? InProcessRow<C[TSlug], DateFieldsOfCollectionFrom<TGenerated, TSlug>>
    : Record<string, unknown>
  : Record<string, unknown>;

export type RowFromCollectionSlug<TSlug extends string> =
  RowFromCollectionSlugFrom<GeneratedTypes, TSlug>;

/**
 * Resolves the in-process type of a collection's entry as a read that can
 * return a draft returns it: the collection's draft interface, in which every
 * field may be empty, since a draft is saved with required fields still empty
 * and judged only when it is published.
 *
 * Read from `collectionDrafts`, which `generate:types` writes only for the
 * collections that keep drafts. Every other collection, and a project whose
 * types predate that map, resolves to {@link RowFromCollectionSlugFrom}: no
 * draft of those is ever saved incomplete.
 *
 * The key here MUST match the one `TypeGenerator` emits into `Config`. Pinned
 * by `domains/schema/services/__tests__/draft-read-types.compile.test.ts`.
 */
export type DraftRowFromCollectionSlugFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { collectionDrafts: infer D }
  ? TSlug extends keyof D
    ? InProcessRow<D[TSlug], DateFieldsOfCollectionFrom<TGenerated, TSlug>>
    : RowFromCollectionSlugFrom<TGenerated, TSlug>
  : RowFromCollectionSlugFrom<TGenerated, TSlug>;

export type DraftRowFromCollectionSlug<TSlug extends string> =
  DraftRowFromCollectionSlugFrom<GeneratedTypes, TSlug>;

/** What a collection read's `status` may ask for. */
export type ReadStatusOption = "published" | "draft" | "all";

/**
 * Whether a read can return a draft, from what it asks for: `status: "draft"`
 * or `"all"`, or `draft: true`. A read that names neither, or names
 * `"published"`, is answered as today.
 *
 * Distributes, so a `status` or `draft` held in a variable whose type admits
 * both answers gives `boolean`, and the row type the union of both rows.
 */
export type ReadCanReturnDrafts<TStatus, TDraft = undefined> = TStatus extends
  | "draft"
  | "all"
  ? true
  : TDraft extends true
    ? true
    : false;

/**
 * The in-process row a collection read returns, given what it asked for: the
 * draft row (`DraftRowFromCollectionSlug`) where the read can return a draft,
 * and the entry row (`RowFromCollectionSlug`) otherwise.
 *
 * Asks whether the generated types name any draft type BEFORE it asks about the
 * read. A project with no collection keeping drafts, or none generated, so
 * resolves to exactly the row type reads had before, whatever the read asked
 * for, and code that implements or stubs these reads keeps compiling.
 */
export type CollectionReadRowFrom<
  TGenerated,
  TSlug extends string,
  TStatus,
  TDraft = undefined,
> = TGenerated extends { collectionDrafts: infer D }
  ? TSlug extends keyof D
    ? ReadCanReturnDrafts<TStatus, TDraft> extends infer Drafts
      ? Drafts extends true
        ? DraftRowFromCollectionSlugFrom<TGenerated, TSlug>
        : RowFromCollectionSlugFrom<TGenerated, TSlug>
      : never
    : RowFromCollectionSlugFrom<TGenerated, TSlug>
  : RowFromCollectionSlugFrom<TGenerated, TSlug>;

export type CollectionReadRow<
  TSlug extends string,
  TStatus,
  TDraft = undefined,
> = CollectionReadRowFrom<GeneratedTypes, TSlug, TStatus, TDraft>;

/**
 * Resolves the in-process document type for a single slug.
 *
 * @typeParam TSlug - The single slug string literal
 */
export type RowFromSingleSlugFrom<
  TGenerated,
  TSlug extends string,
> = TGenerated extends { singles: infer C }
  ? TSlug extends keyof C
    ? InProcessRow<C[TSlug], DateFieldsOfSingleFrom<TGenerated, TSlug>>
    : Record<string, unknown>
  : Record<string, unknown>;

export type RowFromSingleSlug<TSlug extends string> = RowFromSingleSlugFrom<
  GeneratedTypes,
  TSlug
>;

/**
 * User context for access control when `overrideAccess` is false.
 *
 * Carries the identity an access rule decides on. `id` and `role` are the
 * canonical fields; anything else you attach is passed through to the rule
 * untouched, so a `custom` rule can decide on a claim of your own (a tenant, a
 * plan, an entitlement) the same way it can over HTTP.
 */
export interface UserContext {
  /** Unique user identifier */
  id: string;
  /** User's primary role for role-based access control */
  role?: string;
  /** Full authorized role set, for rules that decide on more than one role. */
  roles?: string[];
  /** Any further claims your rules read. */
  [claim: string]: unknown;
}

/**
 * Request context passed through to services and hooks.
 *
 * Contains information about the current request, user, and
 * provides access to the Direct API instance within hooks.
 */
export interface RequestContext {
  /** Current user context (when authenticated) */
  user?: UserContext;
  /** Custom context data passed to hooks */
  context?: Record<string, unknown>;
  /** Locale for localized content */
  locale?: string;
  /** Fallback locale when requested locale data is missing */
  fallbackLocale?: string | false;
  /** Transaction context for database operations */
  transactionID?: string;
}

/**
 * @experimental Running a collection or Single operation as a plugin-defined
 * signed-in person, rather than as staff or as the server.
 *
 * Accepted by the operations that decide access through a collection's or a
 * Single's code-defined rules: `find`, `findByID`, `create`, `update`,
 * `delete`, `count`, `group`, `timeseries`, `bulkDelete`, `duplicate`,
 * `findSingle`, `updateSingle` and `findSingles`.
 */
export interface RunAsPrincipal {
  /**
   * The person this operation is made as, as `nextly.principals.fromRequest`
   * or `byId` returned them.
   *
   * Access rules always apply: a rule that names the person, or one set to
   * `true`, is the only way in, and database permissions and the
   * super-admin bypass never do. The call is refused, and runs nothing, when
   * it also sets `overrideAccess: true` or `trusted`, names a `user`, a
   * `fieldAccessUser` or an API key's `actor`, or names a person core did
   * not make.
   */
  principal?: Principal;
}

/**
 * Base configuration options shared across all Direct API operations.
 *
 * These options control access control, transactions, and response formatting.
 *
 * @example
 * ```typescript
 * // Checked, as a visitor who is not signed in (the default)
 * await nextly.find({ collection: 'posts' });
 *
 * // Checked, as a person
 * await nextly.find({
 *   collection: 'posts',
 *   user: { id: 'user-123', role: 'editor' },
 * });
 *
 * // Trusted: access rules skipped, asked for explicitly
 * await nextly.find({ collection: 'posts', overrideAccess: true });
 * ```
 */
// The language options (`locale`, `fallbackLocale`) come from `LanguageOptionsFrom`, applied to
// this site's generated types.
export interface DirectAPIConfig extends LanguageOptionsFrom<GeneratedTypes> {
  /**
   * Bypass access control checks.
   *
   * When `true`, all access control is skipped: trusted server work asks for
   * it explicitly. Left out or `false`, collection and field access rules are
   * enforced, for the `user` named or, when none is, for a site visitor who is
   * not signed in.
   *
   * @default false
   */
  overrideAccess?: boolean;

  /**
   * Which collections `overrideAccess` may actually reach, asked per RELATED
   * collection as relationships are expanded.
   *
   * `overrideAccess: true` says the caller is trusted. It says nothing about
   * the collection a relationship points at — that one was never named here,
   * it was reached through a field — so a trusted read spreads its trust into
   * every target it populates, along with a widened lifecycle that includes
   * drafts.
   *
   * For a caller who has already decided who is asking, that is correct, and
   * omitting this keeps exactly that behaviour. A caller serving ONE fixed
   * audience is in the opposite position: it can state its trusted set up
   * front, and anything outside it must be read as that audience would read
   * it. A public route is the clearest case — it pre-renders, so a draft or
   * access-restricted row pulled in through a relationship is written to a
   * static artifact and outlives the row being unpublished.
   *
   * ```ts
   * // A blog route that populates authors, and trusts nothing else.
   * await nextly.find({
   *   collection: "posts",
   *   overrideAccess: true,
   *   trusted: name => name === "posts" || name === "authors",
   * });
   * ```
   *
   * **This can only ever narrow.** It is evaluated as
   * `overrideAccess && trusted(target)`, so supplying it removes trust the
   * caller already had and can never grant trust it did not — the same shape
   * as passing `overrideAccess: false`. A predicate rather than a list because
   * the question is asked once per target at several points, and membership is
   * often derivable rather than worth enumerating.
   *
   * @default undefined — every populated target inherits the caller's trust
   */
  trusted?: TrustBound;

  /**
   * Enforce FIELD-level read rules even though `overrideAccess` is on.
   *
   * `overrideAccess: true` says two things at once — "you may see this row" and
   * "skip every field rule" — and a caller can genuinely need the first without
   * the second. Set this beside a `user` to keep the row bypass and give up
   * only the field one; the rules are then evaluated as that user.
   *
   * ```ts
   * // A shared preview link: reach a never-published draft, but show its
   * // recipient only the fields the person who shared it can see.
   * await nextly.findByID({
   *   collection: "pages",
   *   id: entryId,
   *   draft: true,
   *   overrideAccess: true,
   *   enforceFieldAccess: true,
   *   user: sharer,
   * });
   * ```
   *
   * **This can only ever narrow**, like `trusted`: it withdraws part of a
   * bypass the caller already had and can never grant one it did not. On a read
   * that is not overriding access, field rules already run and this changes
   * nothing.
   *
   * @default undefined — field trust follows row trust, as it always has
   */
  enforceFieldAccess?: boolean;

  /**
   * Whose field-level read rules to judge by, when that is NOT the caller.
   *
   * A shared preview link is the case this exists for. Its bearer is anonymous
   * and must stay anonymous to every hook — a hook branching on `req.user` that
   * saw the sharer would produce an editor-only value and hand it to whoever
   * holds the link, and a value a hook invents need not correspond to any
   * declared field, so field access cannot remove it again. What the sharer
   * decides is narrower: which of the document's DECLARED fields are visible.
   *
   * A redaction basis, then, and never a principal — which is why it is its own
   * option rather than a second meaning for `user`.
   *
   * @default undefined — field rules are judged as `user`, the ordinary case
   */
  fieldAccessUser?: UserContext;

  /**
   * User context for access control.
   *
   * Whose access is judged when `overrideAccess` is `false`: the identity
   * and role permission checks read. Without one, the call is judged as a
   * signed-out visitor.
   */
  user?: UserContext;

  /**
   * The authenticated caller's own scope, when it is an API key.
   *
   * Distinct from `user`, which says WHO the caller is. This says what KIND of
   * caller it is and which grants the key itself carries. A scoped key is
   * authorized on its own stamped permissions, not its owner's, so without this
   * an update-only key issued by a reader-plus-publisher is judged by the
   * owner's grants and reads what it was never given.
   *
   * Leave unset for session and system callers; they resolve grants normally.
   */
  actor?: AuthenticatedScope;

  /**
   * Request context passed to hooks.
   *
   * Use this to pass custom data to hooks via `req.context`.
   */
  req?: RequestContext;

  /**
   * Custom context data passed to hooks.
   *
   * This data is accessible in hooks via `req.context`.
   * Useful for passing request-specific information.
   */
  context?: Record<string, unknown>;

  /**
   * The HTTP request this operation is serving, when it is serving one.
   *
   * A route handler calling the Direct API passes the request it was given, and
   * the core resolves it into what hooks read as `ctx.req.http`: the headers,
   * and a client address judged against this deployment's proxy-trust settings.
   * Leave it out for background work, and a hook scoped to a visitor stands
   * down instead of judging a script as one.
   *
   * The request rather than an address, because a caller does not get to name
   * its own client.
   */
  request?: Request;

  /**
   * Include hidden fields (`admin.hidden: true`) in the response.
   *
   * `admin.hidden` is a UI flag, so every read returns such fields unless it
   * passes `false`, trusted or judged as a caller alike; a field's read rule
   * (`access.read`) is what keeps a value from a caller. With `false`, a
   * `where` or `sort` naming a hidden field is refused, as is an aggregate's
   * group key or date field, once the caller has passed the read gate. A
   * related document populated at a `depth` loses its own collection's hidden
   * fields too, and a user read its hidden custom user fields.
   * Password fields are never returned, whatever this says.
   *
   * @default true
   */
  showHiddenFields?: boolean;

  /**
   * Return `null` instead of throwing errors for not-found scenarios.
   *
   * Applies to `findByID` and similar single-document operations.
   * When `true`, returns `null` if document not found.
   * When `false` (default), throws `NotFoundError`.
   *
   * @default false
   */
  disableErrors?: boolean;

  /**
   * Skip database transaction wrapping.
   *
   * By default, write operations are wrapped in transactions.
   * Set to `true` to disable transaction wrapping.
   *
   * @default false
   */
  disableTransaction?: boolean;

  /**
   * Relationship population depth.
   *
   * Controls how deeply to populate relationship and upload fields.
   * - `0`: No population (return IDs only)
   * - `1`: Populate direct relationships
   * - `2+`: Populate nested relationships
   *
   * @default 0
   */
  depth?: number;

  /**
   * Output format for rich text fields.
   *
   * Controls how rich text (Lexical JSON) fields are returned in responses.
   * - `"json"` (default): Return only the Lexical JSON structure
   * - `"html"`: Return only the HTML string
   * - `"both"`: Return an object with both `json` and `html` properties
   *
   * @default "json"
   *
   * @example
   * ```typescript
   * // Get rich text as both JSON and HTML
   * const posts = await nextly.find({
   *   collection: 'posts',
   *   richTextFormat: 'both',
   * });
   * // posts.items[0].content => { json: {...}, html: "<p>...</p>" }
   *
   * // Get rich text as HTML only
   * const posts = await nextly.find({
   *   collection: 'posts',
   *   richTextFormat: 'html',
   * });
   * // posts.items[0].content => "<p>...</p>"
   * ```
   */
  richTextFormat?: RichTextOutputFormat;

  /**
   * How rich text HTML is styled, where `richTextFormat` returns HTML.
   *
   * - `"default"`: Nextly's own look as inline styles, so the HTML reads well
   *   in a page whose CSS resets every element.
   * - `"none"`: no style Nextly adds. Every element carries a class in the
   *   `nextly-rich-text-` namespace and alignment is a class, so the site's
   *   stylesheet decides the look. Styles an author chose in the editor (a
   *   text colour, a button's colours) are kept.
   *
   * @default "default"
   *
   * @example
   * ```typescript
   * const posts = await nextly.find({
   *   collection: 'posts',
   *   richTextFormat: 'html',
   *   richTextStyles: 'none',
   * });
   * // posts.items[0].content => '<p class="nextly-rich-text-paragraph">...</p>'
   * ```
   */
  richTextStyles?: RichTextStyles;

  /**
   * Ignore document locks.
   *
   * When `true` (default), operations proceed regardless of document locks.
   * Set to `false` to respect locks and fail if document is locked.
   *
   * @default true
   */
  overrideLock?: boolean;

  /**
   * Forms API configuration.
   *
   * Override the default collection slugs used by the form builder plugin.
   * Only relevant when using the `nextly.forms.*` namespace.
   *
   * @example
   * ```typescript
   * const nextly = new Nextly({
   *   forms: {
   *     collectionSlug: 'contact-forms',
   *     submissionCollectionSlug: 'contact-responses',
   *   },
   * });
   * ```
   */
  forms?: FormsConfig;
}

/**
 * Options for controlling relationship field population.
 *
 * Allows fine-grained control over which fields to populate
 * and how deeply to populate nested relationships.
 */
export interface PopulateOptions {
  /**
   * Whether to populate this field.
   *
   * Set to `false` to skip population for this field.
   */
  populate?: boolean;

  /**
   * Specific fields to select from the populated document.
   *
   * Use this to reduce response size by selecting only needed fields.
   */
  select?: Record<string, boolean>;

  /**
   * Maximum depth for nested relationship population.
   *
   * Overrides the global `depth` option for this specific field.
   */
  depth?: number;
}

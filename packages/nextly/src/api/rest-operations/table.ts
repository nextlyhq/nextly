/**
 * The REST operations under `/collections`, `/singles`, `/me` and `/api-keys`, declared as data:
 * every route the router answers under those four resources, each once, at its real shape. The
 * router matches requests against these rows (`match.ts`) and the OpenAPI document is built from
 * the same rows, so what is answered and what is documented are one list.
 *
 * Each row's `service`, `method`, `operation` and `:name` segments are what the route parsers in
 * `route-handler/routes/` answered for the same request, so moving a resource onto the table
 * changes no answer. The few answers the parsers give that a path of exact length cannot express
 * are listed at the end of this file rather than imitated.
 *
 * The rows live in one file per resource (`table-collections.ts`, `table-singles.ts`,
 * `table-account.ts` for `/me` and `/api-keys`), with the auth values they share in
 * `table-auth.ts`; this file joins them, in that order, into the one table.
 *
 * @module api/rest-operations/table
 * @experimental
 */
import type { RestOperation } from "./operation";
import { ACCOUNT_OPERATIONS } from "./table-account";
import { COLLECTION_OPERATIONS } from "./table-collections";
import { SINGLE_OPERATIONS } from "./table-singles";

// ============================================================================
// The operations
// ============================================================================

/**
 * The resources whose every route is a row of this table: the router answers a path under any of
 * them from the table alone.
 */
export const REST_OPERATION_RESOURCES: ReadonlySet<string> = new Set([
  "collections",
  "singles",
  "me",
  "api-keys",
]);

export const REST_OPERATIONS: readonly RestOperation[] = [
  ...COLLECTION_OPERATIONS,
  ...SINGLE_OPERATIONS,
  ...ACCOUNT_OPERATIONS,
];

// ============================================================================
// Paths answered with further segments, and the answers that changed
// ============================================================================
//
// The parsers were written as branches, and a number of them answer a path of
// any length past their own route: `GET /me/permissions/…`, the API key reads
// and writes by id, the Single schema read and update, the schema actions and
// the delete-impact read of both collections and Singles, the collection schema
// read, the entry count, the two bulk writes and the duplicate. Those rows are
// marked `trailing`, so the router answers those paths as it always has. A
// trailing route answers a longer path only where no route of that path's own
// length does, which keeps the order the branches gave in every case but the
// two below.
//
// Four answers are not kept, each to a path that names no route of its own:
//
// - `GET /collections/schema/entries/:entryId` read the schema of a
//   collection named `entries`, since the schema branch ignored what followed
//   the name. It now reads the entry `:entryId` of a collection named
//   `schema`, as the path says.
// - `POST /collections/:collectionName/entries/{bulk-delete|bulk-update}/…`
//   followed by an entry's own action (`duplicate`, `publish`, `unpublish`,
//   `publish-all`, `unpublish-all`, `keep-current`,
//   `suggestions/:suggestionId/{accept|dismiss}`) ran the bulk write, since
//   the bulk branches came first and ignored what followed. It now runs that
//   action on an entry whose id is the word, which finds none.
// - `POST /collections/:collectionName/entries/:entryId/<member>`, where
//   `<member>` is a name every object inherits (`constructor`, `toString`,
//   `__proto__`, …), answered with that inherited member as its method, since
//   the parser read its all-locales routes from a plain object by the path's
//   segment. It named no route; the table answers nothing there, so the
//   request is refused as an unknown route.
// - The Single version routes' lookups upper-cased the verb, so a lower-case
//   verb reached them. The route handler always passes the verb in upper case,
//   so no request ever arrived that way; the table compares verbs as given.
//
// Every route param the parsers set under these resources is a path segment
// here: none sets a fixed value. The `/me` routes' `userId` is added by the
// request handler from the caller, after parsing, not by the parser.

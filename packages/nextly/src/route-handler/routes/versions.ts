/**
 * The history routes: a document's events, and the versions of a
 * collection entry or a Single.
 */

import type { OperationType } from "@nextly/services/dispatcher";

import type { ParsedRoute } from "./parsed-route";

/**
 * Parse bulk delete route for collection entries
 * POST /api/collections/{slug}/entries/bulk-delete
 */
/**
 * `GET /collections/{slug}/entries/{entryId}/events` and
 * `GET /singles/{slug}/events`: a document's events, nested under it like its
 * version history so the document's `read-{slug}` permission guards them with
 * no separate authorization branch.
 */
export function parseDocumentEventRoutes(
  resource: string,
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod !== "GET" || !id) return null;
  if (
    resource === "collections" &&
    subresource === "entries" &&
    subId &&
    additionalParams.length === 1 &&
    additionalParams[0] === "events"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "list",
      method: "listEntryEvents",
      routeParams,
    };
  }
  if (
    resource === "singles" &&
    subresource === "events" &&
    !subId &&
    additionalParams.length === 0
  ) {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "list",
      method: "listSingleEvents",
      routeParams,
    };
  }
  return null;
}

/**
 * `/collections/{slug}/entries/{entryId}/versions[/{versionNo}]`
 *
 * Version history nests under its entry so the existing `read-{slug}`
 * permission that guards the document guards its history too, with no separate
 * authorization branch.
 */
export function parseCollectionEntryVersionRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (
    !id ||
    subresource !== "entries" ||
    !subId ||
    additionalParams[0] !== "versions"
  ) {
    return null;
  }

  // `versions/{versionNo}/seen` records that the caller was shown the version.
  // PUT because it is idempotent, and authorized as a read of one entry
  // (`single`): it changes only the caller's own "last looked at" marker,
  // never the document or its history, so reading the document is what it
  // needs.
  if (
    additionalParams.length === 3 &&
    additionalParams[2] === "seen" &&
    httpMethod === "PUT"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    routeParams.versionNo = additionalParams[1] ?? "";
    return {
      service: "collections",
      operation: "single",
      method: "markEntryVersionSeen",
      routeParams,
    };
  }

  // `versions/{versionNo}/restore` is a write.
  if (
    additionalParams.length === 3 &&
    additionalParams[2] === "restore" &&
    httpMethod === "POST"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    routeParams.versionNo = additionalParams[1] ?? "";
    return {
      service: "collections",
      // Restoring writes the document, so it is authorized as an update rather
      // than as a read of its history.
      operation: "update",
      method: "restoreEntryVersion",
      routeParams,
    };
  }

  // Naming a version edits history rather than the document, but it is still a
  // write, so it is authorized as one. PATCH because it is idempotent: sending
  // the same label twice leaves the same state.
  if (additionalParams.length === 2 && httpMethod === "PATCH") {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    routeParams.versionNo = additionalParams[1] ?? "";
    return {
      service: "collections",
      operation: "update",
      method: "setEntryVersionLabel",
      routeParams,
    };
  }

  // `versions/working-draft` DELETE discards the pending working draft
  // (draft/published split), reverting the document to its live published row.
  // `working-draft` is a named sub-resource, never a version number, so it can
  // never collide with `versions/{versionNo}`. Authorized as an update: it
  // changes what the editor sees, not the document's history.
  if (
    additionalParams.length === 2 &&
    additionalParams[1] === "working-draft" &&
    httpMethod === "DELETE"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "update",
      method: "discardWorkingDraft",
      routeParams,
    };
  }

  // `versions/working-draft/shared-changes` DELETE discards the shared changes
  // waiting in one language's pending work (`?locale=` names it), so the
  // language can be published alone. Authorized as an update, as a discard is:
  // it only removes pending work.
  if (
    additionalParams.length === 3 &&
    additionalParams[1] === "working-draft" &&
    additionalParams[2] === "shared-changes" &&
    httpMethod === "DELETE"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "update",
      method: "discardSharedChanges",
      routeParams,
    };
  }

  // `versions/working-draft/take-live` POST brings one language's pending
  // change up to date with the live shared values (`?locale=` names it).
  // Authorized as an update, as a discard is: it rewrites the pending change.
  if (
    additionalParams.length === 3 &&
    additionalParams[1] === "working-draft" &&
    additionalParams[2] === "take-live" &&
    httpMethod === "POST"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "update",
      method: "takeLiveSharedValues",
      routeParams,
    };
  }

  // `versions/autosave` PUT records the author's rolling recovery point.
  // `autosave` is a named sub-resource and a version number is always numeric,
  // so the two can never collide.
  //
  // PUT rather than POST because it is idempotent by construction: there is one
  // autosave row per document and author, rewritten in place, so repeating the
  // request leaves the same single row rather than accumulating them.
  //
  // Authorized as an UPDATE of the entry. A recovery point holds the same
  // content the entry does, so anyone who may not change the entry must not be
  // able to store its contents, and anyone editing it already holds this.
  if (
    additionalParams.length === 2 &&
    additionalParams[1] === "autosave" &&
    httpMethod === "PUT"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "update",
      method: "autosaveEntry",
      routeParams,
    };
  }

  // The matching read. Claimed here rather than left to the generic version
  // read below, which would take `autosave` as a version NUMBER and answer a
  // validation error for a path that has a real handler. Authorized as a read:
  // it returns the caller's own recovery point and nothing else.
  if (
    additionalParams.length === 2 &&
    additionalParams[1] === "autosave" &&
    httpMethod === "GET"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "single",
      method: "getEntryAutosave",
      routeParams,
    };
  }

  if (
    // Only `versions` or `versions/{versionNo}`; anything deeper is not a
    // route this owns and must not be silently truncated to one that is.
    additionalParams.length > 2 ||
    httpMethod !== "GET"
  ) {
    return null;
  }

  routeParams.collectionName = id;
  routeParams.entryId = subId;

  // `versions/diff?from=A&to=B` compares two versions. It is a read of history,
  // authorized like reading a single version; `diff` can never collide with a
  // version number, which is always numeric.
  if (additionalParams[1] === "diff") {
    return {
      service: "collections",
      operation: "single",
      method: "getEntryVersionDiff",
      routeParams,
    };
  }

  const versionNo = additionalParams[1];
  if (versionNo) {
    routeParams.versionNo = versionNo;
    return {
      service: "collections",
      operation: "single",
      method: "getEntryVersion",
      routeParams,
    };
  }

  return {
    service: "collections",
    operation: "list",
    method: "listEntryVersions",
    routeParams,
  };
}

/**
 * `/singles/{slug}/versions[/{versionNo}]` — the Single equivalent, nesting
 * under the document for the same reason.
 */
/**
 * Named sub-resources under a Single's `versions`, keyed by `"{name} {METHOD}"`.
 *
 * A table rather than a branch each: every one of these tests the same three
 * things and returns a fixed descriptor, so a branch per entry is decision
 * points spent restating a shape.
 *
 * A `Map` rather than an object literal because the key is built from a URL
 * segment: a lookup on an object would reach inherited members, so a request for
 * `versions/constructor` would find one.
 *
 * `autosave` is PUT because the row is rolling — one per document and author,
 * rewritten in place — so repeating the request leaves one recovery point.
 * `working-draft` is DELETE of the pending change, authorized as an update
 * because it changes what the editor sees rather than the document's history.
 */
const SINGLE_VERSION_SUBRESOURCES = new Map<
  string,
  { operation: OperationType; method: string }
>([
  ["autosave PUT", { operation: "update", method: "autosaveSingle" }],
  ["autosave GET", { operation: "single", method: "getSingleAutosave" }],
  [
    "working-draft DELETE",
    { operation: "update", method: "discardSingleWorkingDraft" },
  ],
]);

/** Actions on one version of a Single (`versions/{versionNo}/{action}`). */
const SINGLE_VERSION_ACTIONS = new Map<
  string,
  { operation: OperationType; method: string }
>([
  ["restore POST", { operation: "update", method: "restoreSingleVersion" }],
  ["seen PUT", { operation: "single", method: "markSingleVersionSeen" }],
]);

export function parseSingleVersionRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id || subresource !== "versions") {
    return null;
  }

  // `versions/working-draft/shared-changes` DELETE: see the collection parser.
  // Matched before the version actions, whose shape it shares.
  if (
    subId === "working-draft" &&
    additionalParams.length === 1 &&
    additionalParams[0] === "shared-changes" &&
    httpMethod.toUpperCase() === "DELETE"
  ) {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "update",
      method: "discardSingleSharedChanges",
      routeParams,
    };
  }

  // `versions/working-draft/take-live` POST: see the collection parser. Matched
  // before the version actions, whose `versions/{versionNo}/{action}` shape it
  // shares; `working-draft` is a name, never a version number.
  if (
    subId === "working-draft" &&
    additionalParams.length === 1 &&
    additionalParams[0] === "take-live" &&
    httpMethod.toUpperCase() === "POST"
  ) {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "update",
      method: "takeLiveSingleSharedValues",
      routeParams,
    };
  }

  // `versions/{versionNo}/{action}`: an action on one version, matched from
  // the table above. Restoring writes the document, so it is an update;
  // marking a version seen changes only the caller's own marker, so it is a
  // read of the document (see the collection parser).
  if (subId && additionalParams.length === 1) {
    const action = SINGLE_VERSION_ACTIONS.get(
      `${additionalParams[0]} ${httpMethod.toUpperCase()}`
    );
    if (action) {
      routeParams.slug = id;
      routeParams.versionNo = subId;
      return { service: "singles", ...action, routeParams };
    }
  }

  // The named sub-resources of a Single's history, matched from the table above
  // rather than as one `if` each. A Single's history nests directly under the
  // document, so these arrive as `subId` where the collection parser sees them
  // in `additionalParams`; a version number is always numeric, so a name can
  // never collide with one.
  if (subId !== undefined && additionalParams.length === 0) {
    const named = SINGLE_VERSION_SUBRESOURCES.get(
      `${subId} ${httpMethod.toUpperCase()}`
    );
    if (named) {
      routeParams.slug = id;
      return { service: "singles", ...named, routeParams };
    }
  }

  // See the collection parser: naming a version is an idempotent write on
  // history, authorized as an update.
  if (subId && additionalParams.length === 0 && httpMethod === "PATCH") {
    routeParams.slug = id;
    routeParams.versionNo = subId;
    return {
      service: "singles",
      operation: "update",
      method: "setSingleVersionLabel",
      routeParams,
    };
  }

  if (
    // Only `versions` or `versions/{versionNo}`; a deeper path is not ours.
    additionalParams.length > 0 ||
    httpMethod !== "GET"
  ) {
    return null;
  }

  routeParams.slug = id;

  // `versions/diff?from=A&to=B` compares two versions; a read of history like
  // reading one version. `diff` cannot collide with a numeric version number.
  if (subId === "diff") {
    return {
      service: "singles",
      operation: "single",
      method: "getSingleVersionDiff",
      routeParams,
    };
  }

  if (subId) {
    routeParams.versionNo = subId;
    return {
      service: "singles",
      operation: "single",
      method: "getSingleVersion",
      routeParams,
    };
  }

  return {
    service: "singles",
    operation: "list",
    method: "listSingleVersions",
    routeParams,
  };
}

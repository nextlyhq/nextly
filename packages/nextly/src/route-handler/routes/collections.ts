/**
 * The routes of collections and their entries: reads and writes,
 * duplicate, publish to every language, bulk changes and counts.
 */

import type { ParsedRoute } from "./parsed-route";
import { COLLECTION_SCHEMA_ACTIONS, schemaActionRoute } from "./schema";
import { parseCollectionEntryTranslationRoute } from "./translations";

/**
 * The all-locales lifecycle routes, by their URL token.
 *
 * A table rather than a branch per direction. The takedown was built, tested and
 * reachable by nothing for exactly as long as its wiring was a second copy of
 * the publish branch that nobody wrote.
 */
const ALL_LOCALES_ENTRY_ROUTES: Record<string, string> = {
  "publish-all": "publishAllLocales",
  "unpublish-all": "unpublishAllLocales",
  // The chosen languages and the shared part, named in the body (@experimental).
  publish: "publishParts",
  unpublish: "unpublishParts",
};

export function parseCollectionRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>,
  additionalParams: string[] = []
): ParsedRoute | null {
  // Check for bulk operations first (more specific routes)
  const bulkDeleteRoute = parseCollectionEntryBulkDeleteRoute(
    id,
    subresource,
    subId,
    httpMethod,
    routeParams
  );
  if (bulkDeleteRoute) return bulkDeleteRoute;

  const bulkUpdateRoute = parseCollectionEntryBulkUpdateRoute(
    id,
    subresource,
    subId,
    httpMethod,
    routeParams
  );
  if (bulkUpdateRoute) return bulkUpdateRoute;

  const bulkUpdateByQueryRoute = parseCollectionEntryBulkUpdateByQueryRoute(
    id,
    subresource,
    subId,
    httpMethod,
    routeParams
  );
  if (bulkUpdateByQueryRoute) return bulkUpdateByQueryRoute;

  // An entry's translations: its units, a field's source, its suggestions
  // (more specific than getEntry/updateEntry)
  const translationRoute = parseCollectionEntryTranslationRoute(
    id,
    subresource,
    subId,
    additionalParams,
    httpMethod,
    routeParams
  );
  if (translationRoute) return translationRoute;

  // Check for duplicate route (more specific)
  const duplicateRoute = parseCollectionEntryDuplicateRoute(
    id,
    subresource,
    subId,
    additionalParams,
    httpMethod,
    routeParams
  );
  if (duplicateRoute) return duplicateRoute;

  // i18n M7: publish-all-languages route (more specific than getEntry/updateEntry)
  const publishAllRoute = parseCollectionEntryPublishAllRoute(
    id,
    subresource,
    subId,
    additionalParams,
    httpMethod,
    routeParams
  );
  if (publishAllRoute) return publishAllRoute;

  // Check for count route (more specific than getEntry)
  const countRoute = parseCollectionEntryCountRoute(
    id,
    subresource,
    subId,
    httpMethod,
    routeParams
  );
  if (countRoute) return countRoute;

  if (!id && httpMethod === "POST") {
    // POST /api/collections → create collection
    return {
      service: "collections",
      operation: "create",
      method: "createCollection",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/collections → list all collections
    return {
      service: "collections",
      operation: "list",
      method: "listCollections",
      routeParams,
    };
  }

  // POST /api/collections/schema/{slug}/{preview|type-change-targets|apply}: the Builder save's
  // actions on one collection's schema (`COLLECTION_SCHEMA_ACTIONS`).
  const schemaAction = schemaActionRoute(
    "collections",
    COLLECTION_SCHEMA_ACTIONS,
    { id, subresource, subId, httpMethod },
    { routeParams, param: "collectionName" }
  );
  if (schemaAction) return schemaAction;

  // GET /api/collections/schema/{slug}/delete-impact → what deleting the
  // collection takes with it, by plugin (a dry run the delete dialog asks)
  if (
    id === "schema" &&
    subresource &&
    subId === "delete-impact" &&
    httpMethod === "GET"
  ) {
    routeParams.collectionName = subresource;
    return {
      service: "collections",
      operation: "single",
      method: "previewCollectionDelete",
      routeParams,
    };
  }

  // POST /api/collections/schema/address-check → what creating a collection under an address
  // would answer, asked before the create. Under the collections service, so the collection
  // create's own permission gates it.
  if (
    id === "schema" &&
    subresource === "address-check" &&
    !subId &&
    httpMethod === "POST"
  ) {
    return {
      service: "collections",
      operation: "single",
      method: "checkCollectionAddress",
      routeParams,
    };
  }

  // POST /api/collections/schema/bulk-delete → delete those of the named collections that can go.
  // A POST, as the entries' bulk delete is, for the body that names each by its slug and id.
  if (
    id === "schema" &&
    subresource === "bulk-delete" &&
    !subId &&
    httpMethod === "POST"
  ) {
    return {
      service: "collections",
      operation: "delete",
      method: "bulkDeleteCollections",
      routeParams,
    };
  }

  if (id === "schema" && subresource && httpMethod === "GET") {
    // GET /api/collections/schema/course → get collection schema with enriched component fields
    routeParams.collectionName = subresource;
    return {
      service: "collections",
      operation: "single",
      method: "getCollection",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "GET") {
    // GET /api/collections/products → get collection by name
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "single",
      method: "getCollection",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "PATCH") {
    // PATCH /api/collections/products → update collection
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "update",
      method: "updateCollection",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "DELETE") {
    // DELETE /api/collections/products → delete collection
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "delete",
      method: "deleteCollection",
      routeParams,
    };
  }

  if (id && subresource === "entries" && !subId && httpMethod === "GET") {
    // GET /api/collections/products/entries → list entries
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "list",
      method: "listEntries",
      routeParams,
    };
  }

  if (id && subresource === "entries" && !subId && httpMethod === "POST") {
    // POST /api/collections/products/entries → create entry
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "create",
      method: "createEntry",
      routeParams,
    };
  }

  // The three branches below match the entry itself, so they must not claim a
  // path that carries further segments. Every real sub-route (duplicate,
  // publish-all, count, bulk, versions) is matched earlier, so anything still
  // trailing here belongs to no route: without this guard
  // `DELETE /entries/{id}/versions` would silently delete the entry.
  const targetsEntryItself = additionalParams.length === 0;

  if (
    id &&
    subresource === "entries" &&
    subId &&
    targetsEntryItself &&
    httpMethod === "GET"
  ) {
    // GET /api/collections/products/entries/123 → get entry by id
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "single",
      method: "getEntry",
      routeParams,
    };
  }

  if (
    id &&
    subresource === "entries" &&
    subId &&
    targetsEntryItself &&
    httpMethod === "PATCH"
  ) {
    // PATCH /api/collections/products/entries/123 → update entry
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "update",
      method: "updateEntry",
      routeParams,
    };
  }

  if (
    id &&
    subresource === "entries" &&
    subId &&
    targetsEntryItself &&
    httpMethod === "DELETE"
  ) {
    // DELETE /api/collections/products/entries/123 → delete entry
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "delete",
      method: "deleteEntry",
      routeParams,
    };
  }

  return null;
}

function parseCollectionEntryDuplicateRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (
    id &&
    subresource === "entries" &&
    subId &&
    additionalParams[0] === "duplicate" &&
    httpMethod === "POST"
  ) {
    // POST /api/collections/products/entries/123/duplicate → duplicate entry
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "create",
      method: "duplicateEntry",
      routeParams,
    };
  }

  return null;
}

/**
 * Parse the publish-all-languages routes for a collection entry.
 * POST /api/collections/{slug}/entries/{id}/publish-all
 * GET /api/collections/{slug}/entries/{id}/publish-all
 */
function parseCollectionEntryPublishAllRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Both directions of the all-locales lifecycle, as a lookup rather than two
  // branches. They differ only in the token and the method it names, and stating
  // that difference twice is how a route and its twin start to disagree about
  // the shape they both match.
  const allLocales = ALL_LOCALES_ENTRY_ROUTES[additionalParams[0] ?? ""];
  // The route ends at the action: a path that goes on past it names nothing here.
  if (
    id &&
    subresource === "entries" &&
    subId &&
    allLocales &&
    additionalParams.length === 1 &&
    httpMethod === "POST"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      // Authorized as an `update` in BOTH directions: no route-level gate can
      // express publish or unpublish, so the service judges a scoped key's own
      // grant on top of this. Giving either its own operation would invent a
      // permission name nothing seeds.
      operation: "update",
      method: allLocales,
      routeParams,
    };
  }

  // GET /api/collections/{slug}/entries/{id}/publish-all → what publishing
  // every language would do, language by language, without doing it. A read,
  // admitted on `publish-{slug}` as the POST is: a caller who may not publish
  // is not told what a publish would do.
  if (
    id &&
    subresource === "entries" &&
    subId &&
    additionalParams[0] === "publish-all" &&
    additionalParams.length === 1 &&
    httpMethod === "GET"
  ) {
    routeParams.collectionName = id;
    routeParams.entryId = subId;
    return {
      service: "collections",
      operation: "single",
      method: "previewPublishAllLocales",
      routeParams,
    };
  }

  return null;
}

function parseCollectionEntryBulkDeleteRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (
    id &&
    subresource === "entries" &&
    subId === "bulk-delete" &&
    httpMethod === "POST"
  ) {
    // POST /api/collections/products/entries/bulk-delete → bulk delete entries
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "delete",
      method: "bulkDeleteEntries",
      routeParams,
    };
  }

  return null;
}

/**
 * Parse bulk update route for collection entries
 * POST /api/collections/{slug}/entries/bulk-update
 */
function parseCollectionEntryBulkUpdateRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (
    id &&
    subresource === "entries" &&
    subId === "bulk-update" &&
    httpMethod === "POST"
  ) {
    // POST /api/collections/products/entries/bulk-update → bulk update entries
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "update",
      method: "bulkUpdateEntries",
      routeParams,
    };
  }

  return null;
}

/**
 * Parse bulk update by query route for collection entries
 * PATCH /api/collections/{slug}/entries (with where clause in body)
 *
 * This is different from bulk-update which uses POST with IDs.
 * This endpoint accepts a where clause in the body to update
 * all matching entries.
 */
function parseCollectionEntryBulkUpdateByQueryRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (id && subresource === "entries" && !subId && httpMethod === "PATCH") {
    // PATCH /api/collections/products/entries → bulk update by query
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "update",
      method: "bulkUpdateByQuery",
      routeParams,
    };
  }

  return null;
}

/**
 * Parse count route for collection entries
 * GET /api/collections/{slug}/entries/count
 */
function parseCollectionEntryCountRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (
    id &&
    subresource === "entries" &&
    subId === "count" &&
    httpMethod === "GET"
  ) {
    // GET /api/collections/products/entries/count → count entries
    routeParams.collectionName = id;
    return {
      service: "collections",
      operation: "count",
      method: "countEntries",
      routeParams,
    };
  }

  return null;
}

/**
 * Route Parser Module
 *
 * Handles REST route parsing and mapping to service operations.
 * Extracted from routeHandler.ts for better separation of concerns.
 */

import type { ServiceType, OperationType } from "@nextly/services/dispatcher";

// ============================================================================
// Types
// ============================================================================

export interface ParsedRoute {
  service?: ServiceType;
  operation?: OperationType;
  method?: string;
  routeParams?: Record<string, string>;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Map HTTP method to permission action
 */
export function getActionFromMethod(httpMethod: string): string {
  switch (httpMethod) {
    case "GET":
      return "read";
    case "POST":
      return "create";
    case "PATCH":
    case "PUT":
      return "update";
    case "DELETE":
      return "delete";
    default:
      return "read";
  }
}

/**
 * Check if endpoint is public (no auth required)
 */
export function isPublicEndpoint(service: string, method: string): boolean {
  // Public endpoints that don't require authentication
  if (service === "auth") {
    return [
      "register",
      "generatePasswordResetToken",
      "resetPasswordWithToken",
      "verifyEmail",
    ].includes(method);
  }
  return false;
}

/**
 * Check if endpoint requires auth but no specific permission
 */
export function requiresAuthOnly(service: string, method: string): boolean {
  if (service === "auth") {
    return ["changePassword", "generateEmailVerificationToken"].includes(
      method
    );
  }
  // Collection schema reads: admin UI needs these for sidebar and entry forms.
  // Any authenticated user can read schemas; sidebar filtering handles visibility.
  if (service === "collections" && ["listCollections"].includes(method)) {
    return true;
  }
  // Single schema reads: admin UI needs these for sidebar and content forms.
  if (service === "singles" && ["listSingles"].includes(method)) {
    return true;
  }
  // Component reads: admin UI needs to fetch component details for embedding.
  // Listing is the same class of builder-surface metadata read (the palette
  // needs it), so it requires authentication but no specific permission —
  // matching the collection/single schema-list endpoints above. It must not
  // be public: unauthenticated callers must not enumerate component schemas.
  // Where a field group is used is the same class of read: every name it
  // answers with (collections, Singles, field groups and their field paths)
  // is one any signed-in user already reads through those schema reads.
  if (
    service === "field-groups" &&
    ["getComponent", "listComponents", "getComponentUsedBy"].includes(method)
  ) {
    return true;
  }
  return false;
}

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

/**
 * The environment routes (@experimental), by the path after `environment/`:
 *
 * - `held`: whether the site is held, for the admin's held banner;
 * - `settings`: how the site behaves, for Settings › Environments;
 * - `test-inbox`: the catch-all address a staging site sends email to;
 * - `held-sends/:id/release` and `held-sends/:id/discard`: a held bulk send.
 *
 * Named by path, whatever the verb, so the handler answers a verb it does not
 * serve as not allowed; any other tail is no route.
 */
function parseEnvironmentRoutes(
  path: Array<string | undefined>,
  routeParams: Record<string, string>
): ParsedRoute | null {
  const [first, second, third, ...rest] = path;
  if (rest.length > 0) return null;
  const single = (method: string, operation: "single" | "update") =>
    ({ service: "environment", operation, method, routeParams }) as const;
  if (second === undefined) {
    if (first === "held") return single("getHeldSite", "single");
    if (first === "settings") return single("getEnvironmentSettings", "single");
    if (first === "test-inbox") return single("updateTestInbox", "update");
    return null;
  }
  if (first === "held-sends" && (third === "release" || third === "discard")) {
    return {
      service: "environment",
      operation: "update",
      method: third === "release" ? "releaseHeldSend" : "discardHeldSend",
      routeParams: { ...routeParams, id: second },
    };
  }
  return null;
}

/**
 * Map parsed route operation to permission action.
 *
 * More reliable than `getActionFromMethod()` for bulk operations where the
 * HTTP method doesn't match the semantic action (e.g., POST for bulk-delete).
 */
export function getActionFromOperation(operation: string): string {
  switch (operation) {
    case "create":
      return "create";
    case "update":
      return "update";
    case "delete":
      return "delete";
    default:
      // "single", "list", "count" → read
      return "read";
  }
}

// ============================================================================
// Route Parsers by Resource
// ============================================================================

function parseMeRoutes(
  httpMethod: string,
  subresource: string | undefined,
  hasMoreSegments: boolean,
  routeParams: Record<string, string>,
  rest: readonly string[]
): ParsedRoute | null {
  // /api/me/identities[/456] → the caller's own external identities
  if (subresource === "identities") {
    return parseMeIdentityRoutes(httpMethod, rest, routeParams);
  }

  // GET /api/me/permissions → get current user's resolved permissions
  if (subresource === "permissions" && httpMethod === "GET") {
    return {
      service: "users",
      operation: "list",
      method: "getCurrentUserPermissions",
      routeParams,
    };
  }

  // GET /api/me/capabilities → what the current caller may do with each
  // collection and Single, as the route gates decide it. Nothing may follow:
  // a longer path is another route, not this one with its tail ignored.
  if (
    subresource === "capabilities" &&
    !hasMoreSegments &&
    httpMethod === "GET"
  ) {
    return {
      service: "users",
      operation: "list",
      method: "getCurrentUserCapabilities",
      routeParams,
    };
  }

  // GET or PATCH /api/me/preferences → the signed-in person's own interface
  // preferences. Its handler signs the person in, refuses an API key and
  // reads its own body. Nothing may follow, as for capabilities.
  if (
    subresource === "preferences" &&
    !hasMoreSegments &&
    (httpMethod === "GET" || httpMethod === "PATCH")
  ) {
    return httpMethod === "GET"
      ? {
          service: "mePreferences",
          operation: "single",
          method: "getMyPreferences",
          routeParams,
        }
      : {
          service: "mePreferences",
          operation: "update",
          method: "patchMyPreferences",
          routeParams,
        };
  }

  // Sub-resource routes that don't match above → not found
  if (subresource) {
    return null;
  }

  if (httpMethod === "GET") {
    // GET /api/me → get current user profile
    return {
      service: "users",
      operation: "single",
      method: "getCurrentUser",
      routeParams,
    };
  }

  if (httpMethod === "PATCH") {
    // PATCH /api/me → update current user profile
    return {
      service: "users",
      operation: "update",
      method: "updateCurrentUser",
      routeParams,
    };
  }

  return null;
}

/**
 * The caller's own external identities: the same listing and unlink the
 * users resource nests, for the signed-in account itself. The request
 * handler names that account from the session, as it does for every
 * `/api/me` route, so no user id is read from the path. Nothing may follow
 * the identity's id.
 */
function parseMeIdentityRoutes(
  httpMethod: string,
  rest: readonly string[],
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (rest.length === 0 && httpMethod === "GET") {
    // GET /api/me/identities → list the caller's own identities
    return {
      service: "identities",
      operation: "list",
      method: "listUserIdentities",
      routeParams,
    };
  }

  if (rest.length === 1 && httpMethod === "DELETE") {
    // DELETE /api/me/identities/456 → unlink one of the caller's own
    routeParams.identityId = rest[0];
    return {
      service: "identities",
      operation: "delete",
      method: "unlinkUserIdentity",
      routeParams,
    };
  }

  return null;
}

function parseUserRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "POST") {
    // POST /api/users → create user
    return {
      service: "users",
      operation: "create",
      method: "createLocalUser",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/users → list all users
    return {
      service: "users",
      operation: "list",
      method: "listUsers",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "GET") {
    // GET /api/users/123 → get user by id
    routeParams.userId = id;
    return {
      service: "users",
      operation: "single",
      method: "getUserById",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "PATCH") {
    // PATCH /api/users/123 → update user
    routeParams.userId = id;
    return {
      service: "users",
      operation: "update",
      method: "updateUser",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "DELETE") {
    // DELETE /api/users/123 → delete user
    routeParams.userId = id;
    return {
      service: "users",
      operation: "delete",
      method: "deleteUser",
      routeParams,
    };
  }

  if (id && subresource === "password" && httpMethod === "PATCH") {
    // PATCH /api/users/123/password → update password
    routeParams.userId = id;
    return {
      service: "users",
      operation: "update",
      method: "updatePasswordHash",
      routeParams,
    };
  }

  if (id && subresource === "roles" && !subId && httpMethod === "POST") {
    // POST /api/users/123/roles → assign role to user
    routeParams.userId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "assignRoleToUser",
      routeParams,
    };
  }

  if (id && subresource === "roles" && !subId && httpMethod === "GET") {
    // GET /api/users/123/roles → list user roles
    routeParams.userId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listUserRoles",
      routeParams,
    };
  }

  if (id && subresource === "roles" && subId && httpMethod === "DELETE") {
    // DELETE /api/users/123/roles/456 → unassign role from user
    routeParams.userId = id;
    routeParams.roleId = subId;
    return {
      service: "rbac",
      operation: "update",
      method: "unassignRoleFromUser",
      routeParams,
    };
  }

  return parseUserIdentityRoutes(
    id,
    subresource,
    subId,
    additionalParams,
    httpMethod,
    routeParams
  );
}

/**
 * The roles screen's own routes under `/api/roles/screen`:
 * - `GET /api/roles/screen` → what the roles screen shows for each collection
 *   and Single;
 * - `PATCH /api/roles/screen/closed-to-super-admin` → close a collection to
 *   super-admin, or open it again (a super-admin, password entered again).
 */
function parseRolesScreenRoute(
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!subresource && httpMethod === "GET") {
    return {
      service: "rolesScreen",
      operation: "list",
      method: "getRolesScreen",
      routeParams,
    };
  }
  if (subresource === "closed-to-super-admin" && httpMethod === "PATCH") {
    return {
      service: "rolesScreen",
      operation: "update",
      method: "setClosedToSuperAdmin",
      routeParams,
    };
  }
  return null;
}

/**
 * A user's external identities, nested under the user as the role
 * assignments are: the listing, and the unlink of one. Null for anything
 * else, which is the users routes' own answer for a path they do not name.
 */
function parseUserIdentityRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // A longer path is another route, not this one with its tail ignored.
  if (!id || subresource !== "identities" || additionalParams.length > 0) {
    return null;
  }

  if (!subId && httpMethod === "GET") {
    // GET /api/users/123/identities → list the user's external identities
    routeParams.userId = id;
    return {
      service: "identities",
      operation: "list",
      method: "listUserIdentities",
      routeParams,
    };
  }

  if (subId && httpMethod === "DELETE") {
    // DELETE /api/users/123/identities/456 → unlink one external identity
    routeParams.userId = id;
    routeParams.identityId = subId;
    return {
      service: "identities",
      operation: "delete",
      method: "unlinkUserIdentity",
      routeParams,
    };
  }

  return null;
}

function parseRoleRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "POST") {
    // POST /api/roles → create role
    return {
      service: "rbac",
      operation: "create",
      method: "createRole",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/roles → list all roles
    return {
      service: "rbac",
      operation: "list",
      method: "listRoles",
      routeParams,
    };
  }

  if (id === "screen") {
    // Ahead of the role-by-id branch, which would otherwise read "screen" as
    // a role id.
    const screen = parseRolesScreenRoute(subresource, httpMethod, routeParams);
    if (screen) return screen;
  }

  if (id && !subresource && httpMethod === "GET") {
    // GET /api/roles/123 → get role by id
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "single",
      method: "getRoleById",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "PATCH") {
    // PATCH /api/roles/123 → update role
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "updateRole",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "DELETE") {
    // DELETE /api/roles/123 → delete role
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "delete",
      method: "deleteRole",
      routeParams,
    };
  }

  if (id && subresource === "children" && !subId && httpMethod === "POST") {
    // POST /api/roles/123/children → add child role (role inheritance)
    routeParams.parentRoleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "addRoleInheritance",
      routeParams,
    };
  }

  if (id && subresource === "children" && !subId && httpMethod === "GET") {
    // GET /api/roles/123/children → list child roles
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listDescendantRoles",
      routeParams,
    };
  }

  if (id && subresource === "children" && subId && httpMethod === "DELETE") {
    // DELETE /api/roles/123/children/456 → remove child role
    routeParams.parentRoleId = id;
    routeParams.childRoleId = subId;
    return {
      service: "rbac",
      operation: "update",
      method: "removeRoleInheritance",
      routeParams,
    };
  }

  if (id && subresource === "parents" && httpMethod === "GET") {
    // GET /api/roles/123/parents → list parent roles
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listAncestorRoles",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && !subId && httpMethod === "PATCH") {
    // PATCH /api/roles/123/permissions → bulk-set (replace) all permissions for role
    // Body: { permissionIds: string[] } — the complete desired set
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "setRolePermissions",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && !subId && httpMethod === "POST") {
    // POST /api/roles/123/permissions → add permission to role
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "addPermissionToRole",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && !subId && httpMethod === "GET") {
    // GET /api/roles/123/permissions → list role permissions
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listRolePermissions",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && subId && httpMethod === "DELETE") {
    // DELETE /api/roles/123/permissions/456 → remove permission from role
    routeParams.roleId = id;
    routeParams.permissionId = subId;
    return {
      service: "rbac",
      operation: "update",
      method: "removePermissionFromRole",
      routeParams,
    };
  }

  return null;
}

/** One POST action on an entity's schema: the operation its permission is judged as, and its method. */
type SchemaAction = { operation: ParsedRoute["operation"]; method: string };

/** POST /api/collections/schema/{slug}/[action], by action. */
const COLLECTION_SCHEMA_ACTIONS: Readonly<Record<string, SchemaAction>> = {
  // Preview schema changes (dry-run diff).
  preview: { operation: "single", method: "previewSchemaChanges" },
  // What each other type would do to a saved field's values, as the Builder's type picker lists them.
  "type-change-targets": { operation: "single", method: "typeChangeTargets" },
  // Apply confirmed schema changes.
  apply: { operation: "update", method: "applySchemaChanges" },
};

/** POST /api/singles/schema/[slug]/[action], by action: as a collection's, under the Single's names. */
const SINGLE_SCHEMA_ACTIONS: Readonly<Record<string, SchemaAction>> = {
  "type-change-targets": {
    operation: "single",
    method: "singleTypeChangeTargets",
  },
  preview: { operation: "single", method: "previewSingleSchemaChanges" },
  apply: { operation: "update", method: "applySingleSchemaChanges" },
};

/**
 * The route of a POST action on one entity's schema (`/schema/{slug}/{action}`) that `actions`
 * names, with the entity's address in `param`; null for any other request. An action spelled like
 * an inherited member (`toString`) is none of them.
 */
function schemaActionRoute(
  service: ParsedRoute["service"],
  actions: Readonly<Record<string, SchemaAction>>,
  request: {
    id: string | undefined;
    subresource: string | undefined;
    subId: string | undefined;
    httpMethod: string;
  },
  target: { routeParams: Record<string, string>; param: string }
): ParsedRoute | null {
  const { id, subresource, subId, httpMethod } = request;
  if (id !== "schema" || !subresource || subId === undefined) return null;
  if (httpMethod !== "POST" || !Object.hasOwn(actions, subId)) return null;
  const action = actions[subId];
  target.routeParams[target.param] = subresource;
  return {
    service,
    operation: action.operation,
    method: action.method,
    routeParams: target.routeParams,
  };
}

function parseCollectionRoutes(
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

/** One action on a document's translations: what admits it, and the method each kind names. */
interface TranslationAction {
  operation: OperationType;
  entryMethod: string;
  singleMethod: string;
}

/**
 * The actions on a document's translations, by verb and URL token
 * (@experimental): what changed in a field's source and the document's units,
 * each admitted as a read of the document, and keeping a translation as it is,
 * admitted as an update.
 */
const TRANSLATION_ACTIONS: ReadonlyMap<string, TranslationAction> = new Map<
  string,
  TranslationAction
>([
  [
    "GET source-change",
    {
      operation: "single",
      entryMethod: "getEntrySourceChange",
      singleMethod: "getSingleSourceChange",
    },
  ],
  [
    "GET translation-units",
    {
      operation: "single",
      entryMethod: "getEntryTranslationUnits",
      singleMethod: "getSingleTranslationUnits",
    },
  ],
  [
    "POST keep-current",
    {
      operation: "update",
      entryMethod: "keepEntryTranslation",
      singleMethod: "keepSingleTranslation",
    },
  ],
]);

/** The actions on one suggestion for a document, each admitted as an update of it. */
const SUGGESTION_ACTIONS: ReadonlyMap<string, TranslationAction> = new Map<
  string,
  TranslationAction
>([
  [
    "POST accept",
    {
      operation: "update",
      entryMethod: "acceptEntrySuggestion",
      singleMethod: "acceptSingleSuggestion",
    },
  ],
  [
    "POST dismiss",
    {
      operation: "update",
      entryMethod: "dismissEntrySuggestion",
      singleMethod: "dismissSingleSuggestion",
    },
  ],
]);

/**
 * The action the path past a document names, and the suggestion it is on.
 * The route ends at the action: a path that goes on past it names nothing here.
 */
function translationAction(
  httpMethod: string,
  path: readonly string[]
): { action: TranslationAction; suggestionId?: string } | null {
  const [token, suggestionId, decision] = path;
  if (path.length === 1) {
    const action = TRANSLATION_ACTIONS.get(`${httpMethod} ${token}`);
    return action ? { action } : null;
  }
  if (path.length !== 3 || token !== "suggestions" || !suggestionId) {
    return null;
  }
  const action = SUGGESTION_ACTIONS.get(`${httpMethod} ${decision}`);
  return action ? { action, suggestionId } : null;
}

/**
 * Parse the translation routes for a collection entry.
 * GET /api/collections/{slug}/entries/{id}/source-change
 * GET /api/collections/{slug}/entries/{id}/translation-units
 * POST /api/collections/{slug}/entries/{id}/keep-current
 * POST /api/collections/{slug}/entries/{id}/suggestions/{suggestionId}/accept
 * POST /api/collections/{slug}/entries/{id}/suggestions/{suggestionId}/dismiss
 */
function parseCollectionEntryTranslationRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id || subresource !== "entries" || !subId) return null;
  const named = translationAction(httpMethod, additionalParams);
  if (named === null) return null;
  routeParams.collectionName = id;
  routeParams.entryId = subId;
  if (named.suggestionId) routeParams.suggestionId = named.suggestionId;
  return {
    service: "collections",
    operation: named.action.operation,
    method: named.action.entryMethod,
    routeParams,
  };
}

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
function parseDocumentEventRoutes(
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
function parseCollectionEntryVersionRoutes(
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

function parseSingleVersionRoutes(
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

function parsePermissionRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "POST") {
    // POST /api/permissions → create permission
    return {
      service: "rbac",
      operation: "create",
      method: "ensurePermission",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/permissions → list permissions
    return {
      service: "rbac",
      operation: "list",
      method: "listPermissions",
      routeParams,
    };
  }

  if (id && httpMethod === "GET") {
    // GET /api/permissions/123 → get permission by id
    routeParams.permissionId = id;
    return {
      service: "rbac",
      operation: "single",
      method: "getPermissionById",
      routeParams,
    };
  }

  if (id && httpMethod === "PATCH") {
    // PATCH /api/permissions/123 → update permission
    routeParams.permissionId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "updatePermission",
      routeParams,
    };
  }

  if (id && httpMethod === "DELETE") {
    // DELETE /api/permissions/123 → delete permission by id
    routeParams.permissionId = id;
    return {
      service: "rbac",
      operation: "delete",
      method: "deletePermissionById",
      routeParams,
    };
  }

  return null;
}

/**
 * Parse the translation routes for a Single.
 * GET /api/singles/{slug}/source-change
 * GET /api/singles/{slug}/translation-units
 * POST /api/singles/{slug}/keep-current
 * POST /api/singles/{slug}/suggestions/{suggestionId}/accept
 * POST /api/singles/{slug}/suggestions/{suggestionId}/dismiss
 */
function parseSingleTranslationRoute(
  id: string | undefined,
  path: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id) return null;
  const named = translationAction(httpMethod, path);
  if (named === null) return null;
  routeParams.slug = id;
  if (named.suggestionId) routeParams.suggestionId = named.suggestionId;
  return {
    service: "singles",
    operation: named.action.operation,
    method: named.action.singleMethod,
    routeParams,
  };
}

function parseSingleRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/singles → list all Singles
  if (!id && httpMethod === "GET") {
    return {
      service: "singles",
      operation: "list",
      method: "listSingles",
      routeParams,
    };
  }

  // POST /api/singles → create new Single (Schema Builder)
  if (!id && httpMethod === "POST") {
    return {
      service: "singles",
      operation: "create",
      method: "createSingle",
      routeParams,
    };
  }

  // GET /api/singles/[slug] → get Single document
  if (id && !subresource && httpMethod === "GET") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "single",
      method: "getSingleDocument",
      routeParams,
    };
  }

  // PATCH /api/singles/[slug] → update Single document
  if (id && !subresource && httpMethod === "PATCH") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "update",
      method: "updateSingleDocument",
      routeParams,
    };
  }

  // DELETE /api/singles/[slug] → delete Single (UI-created only)
  if (id && !subresource && httpMethod === "DELETE") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "delete",
      method: "deleteSingle",
      routeParams,
    };
  }

  // POST /api/singles/[slug]/publish-all → publish every language at once.
  // Admitted on `publish-{slug}` like the collection entry equivalent (see
  // the route's resolveAuthorization); the service asks the publish rule in
  // each language the publish puts live.
  if (id && subresource === "publish-all" && !subId && httpMethod === "POST") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "update",
      method: "publishAllSingleLocales",
      routeParams,
    };
  }

  // GET /api/singles/[slug]/publish-all → what publishing every language
  // would do, language by language, without doing it. A read, admitted on
  // `publish-{slug}` as the POST is: a caller who may not publish is not told
  // what a publish would do.
  if (id && subresource === "publish-all" && !subId && httpMethod === "GET") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "single",
      method: "previewPublishAllSingleLocales",
      routeParams,
    };
  }

  // POST /api/singles/[slug]/publish and /unpublish → publish or unpublish the
  // parts of the Single the body chooses (@experimental). Admitted as an
  // update, as a collection entry's are: the service asks each chosen part's
  // own publish or unpublish rule. Nothing past the action names this route.
  if (
    id &&
    (subresource === "publish" || subresource === "unpublish") &&
    !subId &&
    httpMethod === "POST"
  ) {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "update",
      method:
        subresource === "publish"
          ? "publishSingleParts"
          : "unpublishSingleParts",
      routeParams,
    };
  }

  // GET /api/singles/[slug]/schema → get Single schema/metadata
  if (id && subresource === "schema" && httpMethod === "GET") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "single",
      method: "getSingleSchema",
      routeParams,
    };
  }

  // PATCH /api/singles/[slug]/schema → update Single schema (Schema Builder)
  if (id && subresource === "schema" && httpMethod === "PATCH") {
    routeParams.slug = id;
    return {
      service: "singles",
      operation: "update",
      method: "updateSingleSchema",
      routeParams,
    };
  }

  // POST /api/singles/schema/[slug]/{type-change-targets|preview|apply}: the Builder save's actions
  // on one Single's schema (`SINGLE_SCHEMA_ACTIONS`).
  const schemaAction = schemaActionRoute(
    "singles",
    SINGLE_SCHEMA_ACTIONS,
    { id, subresource, subId, httpMethod },
    { routeParams, param: "slug" }
  );
  if (schemaAction) return schemaAction;

  // POST /api/singles/schema/address-check → what creating a Single under an address would
  // answer, asked before the create. Under the singles service, so the Single create's own
  // permission gates it.
  if (
    id === "schema" &&
    subresource === "address-check" &&
    !subId &&
    httpMethod === "POST"
  ) {
    return {
      service: "singles",
      operation: "single",
      method: "checkSingleAddress",
      routeParams,
    };
  }

  return null;
}

// ============================================================================
// Components Routes Parser
// ============================================================================

/**
 * Parse Components routes
 *
 * Handles component definition endpoints:
 * - GET /api/field-groups → list all components
 * - POST /api/field-groups → create component (Schema Builder)
 * - GET /api/field-groups/[slug] → get component by slug
 * - PATCH /api/field-groups/[slug] → update component
 * - DELETE /api/field-groups/[slug] → delete component
 * - POST /api/field-groups/schema/[slug]/preview → preview component schema changes
 * - POST /api/field-groups/schema/[slug]/apply → apply confirmed component schema changes
 */
function parseComponentRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>,
  subresource?: string,
  subId?: string
): ParsedRoute | null {
  // A schema action is matched by verb and action. Any other path under
  // `schema` matches none of the routes below, which take a bare slug only.
  const schemaRoute =
    id === "schema" && subresource && subId
      ? parseComponentSchemaRoute(subresource, subId, httpMethod, routeParams)
      : null;
  if (schemaRoute) return schemaRoute;

  // POST /api/field-groups/schema/address-check → what creating a field group under an address
  // would answer, asked before the create. A POST under this service, so it asks the permission
  // the field-group create asks.
  if (
    id === "schema" &&
    subresource === "address-check" &&
    !subId &&
    httpMethod === "POST"
  ) {
    return componentRoute("single", "checkComponentAddress", routeParams);
  }

  // GET /api/field-groups/[slug]/used-by → the fields that place the field
  // group, and what holds each; with `?through=field-groups`, then each holder
  // reaching it through other field groups, with the chain (`via`). The query
  // travels as a route param. Matched before the bare slug routes below,
  // which do not look at a subresource and would answer this as the field
  // group itself.
  if (id && subresource === "used-by" && !subId && httpMethod === "GET") {
    routeParams.slug = id;
    return componentRoute("single", "getComponentUsedBy", routeParams);
  }

  if (!id) {
    const route = COMPONENT_COLLECTION_ROUTES[httpMethod];
    return route
      ? componentRoute(route.operation, route.method, routeParams)
      : null;
  }
  // The field group itself is a bare slug. A path going further names
  // something else, so it is no route here rather than the field group: an
  // unmatched `DELETE /field-groups/<slug>/<anything>` must not delete it.
  if (subresource !== undefined) return null;
  const route = COMPONENT_ROUTES[httpMethod];
  if (!route) return null;
  routeParams.slug = id;
  return componentRoute(route.operation, route.method, routeParams);
}

type ComponentRoute = { operation: ParsedRoute["operation"]; method: string };

function componentRoute(
  operation: ParsedRoute["operation"],
  method: string,
  routeParams: Record<string, string>
): ParsedRoute {
  return { service: "field-groups", operation, method, routeParams };
}

/** /api/field-groups, by verb. */
const COMPONENT_COLLECTION_ROUTES: Readonly<Record<string, ComponentRoute>> = {
  // GET /api/field-groups → list all components
  GET: { operation: "list", method: "listComponents" },
  // POST /api/field-groups → create component (Schema Builder)
  POST: { operation: "create", method: "createComponent" },
};

/** /api/field-groups/[slug], by verb. */
const COMPONENT_ROUTES: Readonly<Record<string, ComponentRoute>> = {
  // GET /api/field-groups/[slug] → get component by slug
  GET: { operation: "single", method: "getComponent" },
  // PATCH /api/field-groups/[slug] → update component
  PATCH: { operation: "update", method: "updateComponent" },
  // DELETE /api/field-groups/[slug] → delete component
  DELETE: { operation: "delete", method: "deleteComponent" },
};

/** /api/field-groups/schema/[slug]/[action], by verb and action. */
const COMPONENT_SCHEMA_ROUTES: Readonly<Record<string, ComponentRoute>> = {
  // POST /api/field-groups/schema/[slug]/preview → preview component schema changes
  "POST preview": {
    operation: "single",
    method: "previewComponentSchemaChanges",
  },
  // POST /api/field-groups/schema/[slug]/type-change-targets → the Builder type picker's answer for
  // a saved field, as a collection's
  "POST type-change-targets": {
    operation: "single",
    method: "componentTypeChangeTargets",
  },
  // POST /api/field-groups/schema/[slug]/apply → apply confirmed component schema changes
  "POST apply": { operation: "update", method: "applyComponentSchemaChanges" },
  // GET /api/field-groups/schema/[slug]/reconcile → what that repair WOULD change, changing
  // nothing. The same path as the repair below, separated by verb: GET asks, POST does.
  //
  // Classified as `update` rather than the `read` its verb implies, and the override in
  // `routeHandler` is what enforces that. The plan names live columns and the drift between them
  // and the stored definition, which is not something a principal who may only read definitions
  // should be able to enumerate — and nobody who cannot perform the repair needs to preview it.
  "GET reconcile": { operation: "single", method: "previewComponentReconcile" },
  // POST /api/field-groups/schema/[slug]/reconcile → repair the stored definition to describe the
  // live tables. Classified as `update`: it writes the registry row, so it takes the same
  // authorization as the other definition writes — a reader must not be able to rewrite a
  // definition by way of repairing it.
  "POST reconcile": { operation: "update", method: "reconcileComponent" },
};

function parseComponentSchemaRoute(
  slug: string,
  action: string,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  const route = COMPONENT_SCHEMA_ROUTES[`${httpMethod} ${action}`];
  if (!route) return null;
  routeParams.slug = slug;
  return componentRoute(route.operation, route.method, routeParams);
}

// ============================================================================
// Forms Routes Parser
// ============================================================================

// ============================================================================
// Email Provider Routes Parser
// ============================================================================

/**
 * Parse Email Provider routes
 *
 * Handles email provider management endpoints:
 * - GET /api/email-providers → list all providers
 * - POST /api/email-providers → create provider
 * - GET /api/email-providers/[id] → get provider by id
 * - PATCH /api/email-providers/[id] → update provider
 * - DELETE /api/email-providers/[id] → delete provider
 * - PATCH /api/email-providers/[id]/default → set as default
 * - GET /api/email-providers/types → registered provider catalog
 * - GET /api/email-providers/settings → default sender, code provider
 * - POST /api/email-providers/check → check unsaved settings, sending nothing
 * - POST /api/email-providers/[id]/check → check a saved provider's changed settings
 * - POST /api/email-providers/[id]/test → send test email
 */
/**
 * The reserved words beside the provider collection: the registered catalog,
 * how email goes out when no provider is chosen, and a configuration checked
 * with its provider before it is saved, sending nothing. Each is matched
 * BEFORE the by-id branch, which would otherwise read the word as a provider
 * id and answer 404 for a route that has nothing to do with one.
 */
function parseEmailProviderCollectionKeywordRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/email-providers/types → the registered provider catalog.
  if (id === "types" && !subresource && httpMethod === "GET") {
    return {
      service: "emailProviders",
      operation: "list",
      method: "listProviderTypes",
      routeParams,
    };
  }

  // GET /api/email-providers/settings → the default sender and the provider
  // set in code, without its configuration. A read, gated as one.
  if (id === "settings" && !subresource && httpMethod === "GET") {
    return {
      service: "emailProviders",
      operation: "list",
      method: "getSendingSettings",
      routeParams,
    };
  }

  // POST /api/email-providers/check → check a configuration with its provider
  // before it is saved. Gated as a create, since it is the first step of
  // adding one and hands the provider credentials to try.
  if (id === "check" && !subresource && httpMethod === "POST") {
    return {
      service: "emailProviders",
      operation: "create",
      method: "checkProvider",
      routeParams,
    };
  }

  return null;
}

function parseEmailProviderRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  const keywordRoute = parseEmailProviderCollectionKeywordRoutes(
    id,
    subresource,
    httpMethod,
    routeParams
  );
  if (keywordRoute) return keywordRoute;

  // GET /api/email-providers → list all providers
  if (!id && httpMethod === "GET") {
    return {
      service: "emailProviders",
      operation: "list",
      method: "listProviders",
      routeParams,
    };
  }

  // POST /api/email-providers → create provider
  if (!id && httpMethod === "POST") {
    return {
      service: "emailProviders",
      operation: "create",
      method: "createProvider",
      routeParams,
    };
  }

  // PATCH /api/email-providers/[id]/default → set as default provider
  if (id && subresource === "default" && httpMethod === "PATCH") {
    routeParams.providerId = id;
    return {
      service: "emailProviders",
      operation: "update",
      method: "setDefault",
      routeParams,
    };
  }

  // POST /api/email-providers/[id]/check → check a saved provider's changed
  // settings before they are saved, with its stored secrets standing in for
  // the masked ones. An edit's first step, gated as one: the stored secrets it
  // uses are the provider's, and only someone who may change the provider may
  // try them against another server.
  if (id && subresource === "check" && httpMethod === "POST") {
    routeParams.providerId = id;
    return {
      service: "emailProviders",
      operation: "update",
      method: "checkSavedProvider",
      routeParams,
    };
  }

  // POST /api/email-providers/[id]/test → send test email
  if (id && subresource === "test" && httpMethod === "POST") {
    routeParams.providerId = id;
    return {
      service: "emailProviders",
      operation: "single",
      method: "testProvider",
      routeParams,
    };
  }

  // GET /api/email-providers/[id] → get provider by id
  if (id && !subresource && httpMethod === "GET") {
    routeParams.providerId = id;
    return {
      service: "emailProviders",
      operation: "single",
      method: "getProvider",
      routeParams,
    };
  }

  // PATCH /api/email-providers/[id] → update provider
  if (id && !subresource && httpMethod === "PATCH") {
    routeParams.providerId = id;
    return {
      service: "emailProviders",
      operation: "update",
      method: "updateProvider",
      routeParams,
    };
  }

  // DELETE /api/email-providers/[id] → delete provider
  if (id && !subresource && httpMethod === "DELETE") {
    routeParams.providerId = id;
    return {
      service: "emailProviders",
      operation: "delete",
      method: "deleteProvider",
      routeParams,
    };
  }

  return null;
}

// ============================================================================
// Email Template Routes Parser
// ============================================================================

/** The template ownership routes, by their URL token. */
const EMAIL_TEMPLATE_OWNERSHIP_ROUTES: Record<
  string,
  { httpMethod: "GET" | "PATCH"; method: string }
> = {
  override: { httpMethod: "PATCH", method: "overrideTemplate" },
  reset: { httpMethod: "PATCH", method: "resetTemplate" },
  compare: { httpMethod: "GET", method: "compareTemplate" },
  "apply-update": { httpMethod: "PATCH", method: "applyOwnerUpdate" },
  "undo-update": { httpMethod: "PATCH", method: "undoOwnerUpdate" },
  // Whether a template is kept on the engine it was written for, and why;
  // and the step that reads it as Liquid from now on.
  engine: { httpMethod: "GET", method: "templateEngine" },
  "read-as-liquid": { httpMethod: "PATCH", method: "readAsLiquid" },
  // What sends it: its owner's word and the settings that use it.
  senders: { httpMethod: "GET", method: "templateSenders" },
};

/** A route's operation (which picks nothing: the HTTP method picks the permission) and service method. */
type EmailTemplateRoute = { operation: OperationType; method: string };

/** `/api/email-templates`, by HTTP method. */
const EMAIL_TEMPLATE_COLLECTION_ROUTES: Record<string, EmailTemplateRoute> = {
  GET: { operation: "list", method: "listTemplates" },
  POST: { operation: "create", method: "createTemplate" },
};

/** `/api/email-templates/[id]`, by HTTP method. */
const EMAIL_TEMPLATE_ITEM_ROUTES: Record<string, EmailTemplateRoute> = {
  GET: { operation: "single", method: "getTemplate" },
  PATCH: { operation: "update", method: "updateTemplate" },
  DELETE: { operation: "delete", method: "deleteTemplate" },
};

/**
 * `/api/email-templates/brand`, by HTTP method: the brand settings. Reading
 * them needs the permission to read templates, and changing them the
 * permission to update templates, as editing the default layout does.
 */
const EMAIL_TEMPLATE_BRAND_ROUTES: Record<string, EmailTemplateRoute> = {
  GET: { operation: "single", method: "getBrand" },
  PATCH: { operation: "update", method: "updateBrand" },
};

/** `/api/email-templates/[id]/<subresource>`: preview with sample data, and the ownership steps. */
function emailTemplateSubresourceRoute(
  subresource: string,
  httpMethod: string
): EmailTemplateRoute | undefined {
  if (subresource === "preview") {
    return httpMethod === "POST"
      ? { operation: "single", method: "previewTemplate" }
      : undefined;
  }
  // A test send, to the signed-in user's own address: PATCH sends it, so the
  // method-derived permission is `update-email-templates`; GET says where it
  // would go and which provider would deliver it, before anything is sent.
  if (subresource === "send-test") {
    if (httpMethod === "PATCH") {
      return { operation: "update", method: "sendTestTemplate" };
    }
    return httpMethod === "GET"
      ? { operation: "single", method: "testSendTarget" }
      : undefined;
  }
  // The ownership steps. Each changes the template, so each is a PATCH and
  // needs the update permission, as an edit does; the comparison only reads.
  const ownership = EMAIL_TEMPLATE_OWNERSHIP_ROUTES[subresource];
  if (!ownership || httpMethod !== ownership.httpMethod) return undefined;
  return {
    operation: ownership.httpMethod === "GET" ? "single" : "update",
    method: ownership.method,
  };
}

/**
 * Parse Email Template routes
 *
 * Handles email template management endpoints:
 * - GET /api/email-templates → list all templates
 * - POST /api/email-templates → create template
 * - GET /api/email-templates/layout → get shared layout (header/footer)
 * - PATCH /api/email-templates/layout → update shared layout
 * - GET /api/email-templates/brand → the brand settings and which emails they reach
 * - PATCH /api/email-templates/brand → change the brand settings
 * - GET /api/email-templates/[id] → get template by id
 * - PATCH /api/email-templates/[id] → update template
 * - DELETE /api/email-templates/[id] → delete template
 * - POST /api/email-templates/preview → render unsaved fields (draft)
 * - POST /api/email-templates/[id]/preview → preview with sample data
 * - GET /api/email-templates/[id]/send-test → where a test would go, and which provider delivers it
 * - PATCH /api/email-templates/[id]/send-test → send a test, of the saved template or of a draft, to the signed-in user
 * - GET /api/email-templates/[id]/senders → what sends it, before it is deleted
 * - GET /api/email-templates/[id]/engine → whether it is kept on its first engine, and why
 * - PATCH /api/email-templates/[id]/read-as-liquid → read a kept template as Liquid from now on
 * - PATCH /api/email-templates/[id]/override → override an owned template
 * - PATCH /api/email-templates/[id]/reset → return it to its owner's version
 * - GET /api/email-templates/[id]/compare → the owner's changes since the override
 * - PATCH /api/email-templates/[id]/apply-update → apply a review of them
 * - PATCH /api/email-templates/[id]/undo-update → undo that review
 * - GET /api/email-templates/[id]/sample-records → the real records its owner offers for its test data
 * - GET /api/email-templates/[id]/sample-records/[recordId] → one record's values for the preview
 */
function parseEmailTemplateRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  extraSegments: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Every email template route goes to the same service with the same
  // params; the tables only differ in operation and method.
  const parsed = (route: EmailTemplateRoute | undefined) =>
    route
      ? { service: "emailTemplates" as const, ...route, routeParams }
      : null;

  // GET lists the templates; POST creates one.
  if (!id) return parsed(EMAIL_TEMPLATE_COLLECTION_ROUTES[httpMethod]);

  // POST /api/email-templates/preview → render UNSAVED fields
  //
  // Ahead of every `[id]` branch because this segment is a ROUTE, not an id.
  // Read as an id it matches no POST operation at all, so the mounted admin's
  // live preview answered not-found on every keystroke while the standalone
  // route module worked in isolation — the catch-all is what a generated app
  // actually mounts.
  //
  // `single` matches its id-addressed sibling below: both are non-CRUD reads
  // returning one rendered artifact. The operation does not select the
  // permission here — that comes from the HTTP method — so POST resolves to
  // create-or-manage on email-templates either way.
  if (id === "preview" && !subresource && httpMethod === "POST") {
    return parsed({ operation: "single", method: "previewDraft" });
  }

  // /api/email-templates/brand → the brand settings. Ahead of the `[id]`
  // branches for the reason `preview` is: this segment is a route, not an id.
  if (id === "brand" && !subresource) {
    return parsed(EMAIL_TEMPLATE_BRAND_ROUTES[httpMethod]);
  }

  // The real records a template's owner offers, and one record's values. Both
  // read, so the method-derived permission is `read-email-templates`; the
  // handler then asks the caller may read what the records are read from.
  if (subresource === "sample-records") {
    if (httpMethod !== "GET" || extraSegments.length > 0) return null;
    routeParams.templateId = id;
    if (!subId) {
      return parsed({ operation: "list", method: "listSampleRecords" });
    }
    routeParams.recordId = subId;
    return parsed({ operation: "single", method: "loadSampleRecord" });
  }

  const route = subresource
    ? emailTemplateSubresourceRoute(subresource, httpMethod)
    : EMAIL_TEMPLATE_ITEM_ROUTES[httpMethod];
  if (!route) return null;
  routeParams.templateId = id;
  return parsed(route);
}

// ============================================================================
// Email Delivery Routes Parser
// ============================================================================

/** `/api/email-deliveries/<read>`, each a GET, by its URL token. */
const EMAIL_DELIVERY_READS: Record<string, string> = {
  queued: "listQueuedEmails",
  activity: "listActivity",
  "last-sent": "lastSentByTemplate",
  overdue: "overdueQueuedEmails",
};

/**
 * Parse the Email hub's Activity routes. Each is a read, answered by the
 * direct-dispatch `email` service, whose handler asks
 * `read-email-deliveries`:
 * - GET /api/email-deliveries → delivery records, newest first, filtered
 * - GET /api/email-deliveries/queued → queued emails, newest first, filtered
 * - GET /api/email-deliveries/activity → queued emails and the deliveries of
 *   sends not queued, merged under one cursor and one set of filters
 * - GET /api/email-deliveries/last-sent → when each template was last sent
 * - GET /api/email-deliveries/overdue → whether queued email is overdue
 * - GET /api/email-deliveries/[id] → one delivery's detail and timeline
 * - GET /api/email-deliveries/queued/[id] → one queued email's detail
 * - POST /api/email-deliveries/queued/[id]/retry → retry a queued email now
 * - POST /api/email-deliveries/queued/[id]/cancel → cancel a queued email
 * - POST /api/email-deliveries/search → the merged Activity for one exact
 *   address, sent in the body so it is never in a URL, a log line or a
 *   browser's history
 */
/** The queued-email actions a POST names, by their last segment. */
const QUEUED_EMAIL_ACTIONS: Record<string, string> = {
  retry: "retryQueuedEmail",
  cancel: "cancelQueuedEmail",
};

/**
 * What a POST under `/api/email-deliveries` names, or null for none:
 * - the search, a read sent as a POST so its address is in the body;
 * - `queued/[id]/retry` and `queued/[id]/cancel`, which act on one queued
 *   email, asking `manage-email-deliveries`.
 */
function emailDeliveryPostMethod(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined
): { operation: OperationType; method: string; queuedId?: string } | null {
  if (id === "search" && subresource === undefined && subId === undefined) {
    return { operation: "list", method: "searchByAddress" };
  }
  // Own keys only: a segment such as `constructor` names no action.
  const action =
    subId !== undefined && Object.hasOwn(QUEUED_EMAIL_ACTIONS, subId)
      ? QUEUED_EMAIL_ACTIONS[subId]
      : undefined;
  if (id === "queued" && subresource && action) {
    return { operation: "update", method: action, queuedId: subresource };
  }
  return null;
}

function parseEmailDeliveryRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>,
  additionalParams: readonly string[] = []
): ParsedRoute | null {
  // No route here has a segment past its own: a longer path names none,
  // rather than doing what the shorter one does.
  if (additionalParams.length > 0) return null;
  const read = (operation: OperationType, method: string): ParsedRoute => ({
    service: "email",
    operation,
    method,
    routeParams,
  });
  if (httpMethod === "POST") {
    const posted = emailDeliveryPostMethod(id, subresource, subId);
    if (!posted) return null;
    if (posted.queuedId !== undefined) routeParams.queuedId = posted.queuedId;
    return read(posted.operation, posted.method);
  }
  // Every other route here is a read, and none has a segment past its id.
  if (httpMethod !== "GET" || subId !== undefined) return null;
  if (id === undefined) return read("list", "listDeliveries");
  // GET /api/email-deliveries/queued/[id] → one queued email's detail
  if (id === "queued" && subresource) {
    routeParams.queuedId = subresource;
    return read("single", "findQueuedEmail");
  }
  if (subresource) return null;
  const named = EMAIL_DELIVERY_READS[id];
  if (named) {
    const list = named === "listQueuedEmails" || named === "listActivity";
    return read(list ? "list" : "single", named);
  }
  // GET /api/email-deliveries/[id] → one delivery's detail. After the named
  // reads, which are routes rather than ids.
  routeParams.deliveryId = id;
  return read("single", "findDelivery");
}

// ============================================================================
// User Field Routes Parser
// ============================================================================

/**
 * Parse User Field Definition routes
 *
 * Handles custom user field definition management endpoints:
 * - GET /api/user-fields → list all field definitions (merged code + UI)
 * - POST /api/user-fields → create field definition
 * - PATCH /api/user-fields/reorder → reorder field definitions
 * - GET /api/user-fields/[id] → get field definition by id
 * - PATCH /api/user-fields/[id] → update field definition
 * - DELETE /api/user-fields/[id] → delete field definition
 */
function parseUserFieldRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/user-fields → list all field definitions
  if (!id && httpMethod === "GET") {
    return {
      service: "userFields",
      operation: "list",
      method: "listUserFields",
      routeParams,
    };
  }

  // POST /api/user-fields → create field definition
  if (!id && httpMethod === "POST") {
    return {
      service: "userFields",
      operation: "create",
      method: "createField",
      routeParams,
    };
  }

  // PATCH /api/user-fields/reorder → reorder field definitions
  if (id === "reorder" && !subresource && httpMethod === "PATCH") {
    return {
      service: "userFields",
      operation: "update",
      method: "reorderFields",
      routeParams,
    };
  }

  // GET /api/user-fields/[id] → get field definition by id
  if (id && !subresource && httpMethod === "GET") {
    routeParams.fieldId = id;
    return {
      service: "userFields",
      operation: "single",
      method: "getField",
      routeParams,
    };
  }

  // PATCH /api/user-fields/[id] → update field definition
  if (id && !subresource && httpMethod === "PATCH") {
    routeParams.fieldId = id;
    return {
      service: "userFields",
      operation: "update",
      method: "updateField",
      routeParams,
    };
  }

  // DELETE /api/user-fields/[id] → delete field definition
  if (id && !subresource && httpMethod === "DELETE") {
    routeParams.fieldId = id;
    return {
      service: "userFields",
      operation: "delete",
      method: "deleteField",
      routeParams,
    };
  }

  return null;
}

/**
 * Preview links:
 *
 * - `POST /api/nextly/preview-links` mints a link for one document;
 * - `GET /api/nextly/preview-links?…` lists one document's live links;
 * - `POST /api/nextly/preview-links/:id/revoke` revokes one link;
 * - `POST /api/nextly/preview-links/revoke` revokes one document's links, or,
 *   with no document in the body, every link ever issued.
 *
 * Every change is a POST: minting issues a bearer credential and revoking ends
 * them. Neither is safe to repeat from a browser's history or to prefetch,
 * which is what a GET invites. The list is the one read.
 */
function parsePreviewLinkRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod === "GET") {
    // Only the collection itself is listed; a path naming more is refused.
    if (id !== undefined) return null;
    return {
      service: "previewLinks",
      operation: "list",
      method: "listPreviewLinks",
      routeParams,
    };
  }

  if (httpMethod !== "POST") return null;
  // Anything deeper than the known paths is refused rather than falling
  // through to the nearest match. Ignoring the extra segments would make
  // `/preview-links/revoke/anything` revoke every link on the site, which is
  // the most destructive thing these endpoints do.
  if (subId !== undefined) return null;

  // One link: `/:id/revoke`. `revoke` itself is never a link's id, so the
  // revoke-all path cannot be read as revoking a link named "revoke".
  if (id !== undefined && id !== "revoke" && subresource === "revoke") {
    return {
      service: "previewLinks",
      operation: "update",
      method: "revokePreviewLink",
      routeParams: { ...routeParams, linkId: id },
    };
  }

  if (subresource !== undefined) return null;

  if (id === "revoke") {
    return {
      service: "previewLinks",
      operation: "create",
      method: "revokePreviewLinks",
      routeParams,
    };
  }

  if (!id) {
    return {
      service: "previewLinks",
      operation: "create",
      method: "mintPreviewLink",
      routeParams,
    };
  }

  return null;
}

/**
 * `POST /api/nextly/preview-url` resolves where one entry previews.
 *
 * The entry travels in the body rather than the path, because an editor
 * previews what is on screen — including values not yet saved — so there is no
 * id that identifies what is being asked about.
 *
 * Anything deeper is refused rather than folded in. A trailing segment here
 * would otherwise be ignored, and a caller who mistyped a longer path would get
 * a confident answer to a route they did not ask for.
 */
function parsePreviewUrlRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // The entry travels in the body, so only POST can carry a request at all.
  // Matching regardless of method would hand a GET straight to the JSON-body
  // handler rather than answering method-not-allowed.
  if (httpMethod !== "POST") return null;
  if (id !== undefined || subresource !== undefined) return null;

  return {
    service: "previewUrl",
    operation: "create",
    method: "resolveEntryPreviewUrl",
    routeParams,
  };
}

function parseApiKeyRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "GET") {
    // GET /api/api-keys → list all keys for authenticated user
    return {
      service: "apiKeys",
      operation: "list",
      method: "listApiKeys",
      routeParams,
    };
  }

  if (!id && httpMethod === "POST") {
    // POST /api/api-keys → create a new API key (session-only)
    return {
      service: "apiKeys",
      operation: "create",
      method: "createApiKey",
      routeParams,
    };
  }

  if (id === "abilities" && !subresource && httpMethod === "GET") {
    // GET /api/api-keys/abilities → what a key of the asked type and role
    // would be able to do, before it is created (@experimental). Matched
    // before `:id`, which would otherwise read "abilities" as a key's id,
    // and only with nothing after it: a longer path is not this endpoint.
    return {
      service: "apiKeys",
      operation: "single",
      method: "getApiKeyAbilities",
      routeParams,
    };
  }

  if (id && httpMethod === "GET") {
    // GET /api/api-keys/:id → get single key metadata
    routeParams.apiKeyId = id;
    return {
      service: "apiKeys",
      operation: "single",
      method: "getApiKeyById",
      routeParams,
    };
  }

  if (id && httpMethod === "PATCH") {
    // PATCH /api/api-keys/:id → update name or description (session-only)
    routeParams.apiKeyId = id;
    return {
      service: "apiKeys",
      operation: "update",
      method: "updateApiKey",
      routeParams,
    };
  }

  if (id && httpMethod === "DELETE") {
    // DELETE /api/api-keys/:id → revoke key (session-only)
    routeParams.apiKeyId = id;
    return {
      service: "apiKeys",
      operation: "delete",
      method: "revokeApiKey",
      routeParams,
    };
  }

  return null;
}

/**
 * The command line's sign-in routes and a person's list of their sign-ins
 * (@experimental), as data: each row a verb, a path whose `:name` parts are
 * read into the route's params, the handler's method and the dispatcher's
 * operation word. Only a path of exactly a row's length matches, so a longer
 * path is not mistaken for a shorter route.
 *
 * - `POST /cli-sign-in/browser` starts a browser sign-in (the command line);
 *   `GET /cli-sign-in/browser/:requestId` shows it, and `POST …/approve` and
 *   `…/deny` decide it (the signed-in person's page); `POST …/token`
 *   exchanges its code (the command line).
 * - `POST /cli-sign-in/phone` starts a phone sign-in (the command line);
 *   `POST /cli-sign-in/phone/find`, `…/approve` and `…/deny` take the typed
 *   code (the signed-in person's page); `POST …/token` polls (the command
 *   line).
 * - `POST /cli-sign-in/renew` renews the command line's sign-in with its
 *   refresh token; `POST /cli-sign-in/sign-out` ends it;
 *   `POST /cli-sign-in/agent-pass` makes an agent pass from it.
 * - `GET /cli-sign-ins` lists the person's sign-ins and agent passes, and
 *   `DELETE /cli-sign-ins/:credentialId` ends one.
 */
const CLI_SIGN_IN_ROUTES: ReadonlyArray<{
  verb: string;
  path: readonly string[];
  method: string;
  operation: OperationType;
}> = [
  {
    verb: "POST",
    path: ["cli-sign-in", "browser"],
    method: "startBrowserSignIn",
    operation: "create",
  },
  {
    verb: "GET",
    path: ["cli-sign-in", "browser", ":requestId"],
    method: "describeBrowserSignIn",
    operation: "single",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "browser", ":requestId", "approve"],
    method: "approveBrowserSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "browser", ":requestId", "deny"],
    method: "denyBrowserSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "browser", ":requestId", "token"],
    method: "exchangeBrowserSignIn",
    operation: "create",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone"],
    method: "startPhoneSignIn",
    operation: "create",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "find"],
    method: "findPhoneSignIn",
    operation: "single",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "approve"],
    method: "approvePhoneSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "deny"],
    method: "denyPhoneSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "phone", "token"],
    method: "pollPhoneSignIn",
    operation: "create",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "sign-out"],
    method: "signOutCli",
    operation: "delete",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "renew"],
    method: "renewCliSignIn",
    operation: "update",
  },
  {
    verb: "POST",
    path: ["cli-sign-in", "agent-pass"],
    method: "issueAgentPass",
    operation: "create",
  },
  {
    verb: "GET",
    path: ["cli-sign-ins"],
    method: "listCliSignIns",
    operation: "list",
  },
  {
    verb: "DELETE",
    path: ["cli-sign-ins", ":credentialId"],
    method: "revokeCliSignIn",
    operation: "delete",
  },
];

/** The `:name` parts of `path` read from `params`, or null when it does not match. */
function matchRoutePath(
  path: readonly string[],
  params: readonly string[]
): Record<string, string> | null {
  if (path.length !== params.length) return null;
  const named: Record<string, string> = {};
  for (const [index, part] of path.entries()) {
    const value = params[index];
    if (part.startsWith(":") && value !== "") {
      named[part.slice(1)] = value;
    } else if (part !== value) {
      return null;
    }
  }
  return named;
}

function parseCliSignInRoutes(
  params: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  for (const route of CLI_SIGN_IN_ROUTES) {
    if (route.verb !== httpMethod) continue;
    const named = matchRoutePath(route.path, params);
    if (named === null) continue;
    // The path's own parts win over a query parameter of the same name.
    Object.assign(routeParams, named);
    return {
      service: "cliSignIn",
      operation: route.operation,
      method: route.method,
      routeParams,
    };
  }
  return null;
}

/**
 * The `/api/releases` route table.
 *
 * Declared as data rather than as a branch per route. Eight routes written as
 * eight `if` blocks is one function with twenty-five paths through it, and the
 * shape they all match on — id, subresource, sub-id, verb — is identical, so the
 * branches differ only in their values. Stating the values once means a new
 * route is a row, and means the depth guard and the verb gate cannot be
 * forgotten for one of them.
 *
 * `operation` is the dispatcher's shared vocabulary — list, single, create,
 * update, delete — and deliberately does NOT carry the release authority. The
 * three seeded permissions are read / create / publish, and `publish` has no
 * member in that union; widening a type every service shares to describe one of
 * them would be the wrong trade. The authority each method needs is declared in
 * `api/releases`, beside the handler that enforces it.
 */
interface ReleaseRoute {
  /**
   * Whether the path carries a release id, or the word a read of the whole
   * set is named by in that place. Release ids are UUIDs, so a word never
   * names a release.
   */
  id: boolean | string;
  /** The segment after the id, or `null` for none. */
  subresource: string | null;
  /**
   * Whether the path carries a fourth segment, such as a member id, or the
   * word a step over several members is named by in that place. Member ids
   * are UUIDs, so a word never names a member.
   */
  subId: boolean | string;
  verb: string;
  operation: OperationType;
  method: string;
}

const RELEASE_ROUTES: ReleaseRoute[] = [
  {
    id: false,
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleases",
  },
  {
    id: false,
    subresource: null,
    subId: false,
    verb: "POST",
    operation: "create",
    method: "createRelease",
  },
  // The calendar, a read of every release in a window of days. Before the
  // route that reads one release by id, so the word is not taken for an id.
  {
    id: "calendar",
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "list",
    method: "releaseCalendar",
  },
  // Scheduling a document in one step: on its own, with an existing release
  // or in a new one, the path chosen by the body. A word in the id's place,
  // before the route that reads one release by id, as the calendar is.
  {
    id: "schedule-document",
    subresource: null,
    subId: false,
    verb: "POST",
    operation: "create",
    method: "scheduleDocument",
  },
  // The readiness of a page of releases at once, named by `?ids=`. Before the
  // route that reads one release by id, like the calendar, for the same
  // reason.
  {
    id: "readiness",
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleasesReadiness",
  },
  {
    id: true,
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "single",
    method: "getRelease",
  },
  // A release's own title and description, and the release itself. `PATCH`
  // changes only those two fields: a state is moved by the routes below,
  // never by a body.
  {
    id: true,
    subresource: null,
    subId: false,
    verb: "PATCH",
    operation: "update",
    method: "updateRelease",
  },
  {
    id: true,
    subresource: null,
    subId: false,
    verb: "DELETE",
    operation: "delete",
    method: "deleteRelease",
  },
  {
    id: true,
    subresource: "members",
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleaseMembers",
  },
  {
    id: true,
    subresource: "members",
    subId: false,
    verb: "POST",
    operation: "create",
    method: "addReleaseMember",
  },
  // Several documents added in one step, all or none. A word in the member
  // id's place, so it is matched before any route taking a member id.
  {
    id: true,
    subresource: "members",
    subId: "batch",
    verb: "POST",
    operation: "create",
    method: "addReleaseMembers",
  },
  {
    id: true,
    subresource: "members",
    subId: true,
    verb: "DELETE",
    operation: "delete",
    method: "removeReleaseMember",
  },
  // Switching a document between going live and coming down: a change to the
  // member, so the member's own path, with the new action in the body.
  {
    id: true,
    subresource: "members",
    subId: true,
    verb: "PATCH",
    operation: "update",
    method: "changeReleaseMemberAction",
  },
  // Scheduling and cancelling are separate routes rather than one `PATCH` with a
  // state in the body: they are the two directions of the authority the seed
  // calls "schedule or cancel", and a body field is not something a route table
  // or an audit log can see.
  {
    id: true,
    subresource: "schedule",
    subId: false,
    verb: "POST",
    operation: "update",
    method: "scheduleRelease",
  },
  {
    id: true,
    subresource: "cancel",
    subId: false,
    verb: "POST",
    operation: "update",
    method: "cancelRelease",
  },
  // Publish now: a run of its own rather than a schedule with "now" in the
  // body, because it is refused in states scheduling accepts (a stopped
  // release is scheduled again, never run as it is), and a route is something
  // an audit log can see.
  {
    id: true,
    subresource: "publish",
    subId: false,
    verb: "POST",
    operation: "update",
    method: "publishRelease",
  },
  // A READ, and deliberately its own route rather than a field on the detail.
  // Answering it costs an identity lookup over every member, which the detail
  // read must not pay to tell the overwhelming majority of callers that nothing
  // is wrong — the state already said that. Asked instead at the moment
  // somebody is about to commit to an instant.
  {
    id: true,
    subresource: "blockers",
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleaseBlockers",
  },
  // Every problem the release's documents have, hard and soft. Its own route
  // for the reason `blockers` is: answering it checks every document.
  {
    id: true,
    subresource: "readiness",
    subId: false,
    verb: "GET",
    operation: "single",
    method: "getReleaseReadiness",
  },
];

/**
 * The workflow routes, by path and verb. Documents are named in the query or the
 * body, as an entry of a collection or a Single, so one route serves both.
 */
const WORKFLOW_ROUTES: readonly {
  path: readonly [string, string | null];
  verb: string;
  operation: OperationType;
  method: string;
}[] = [
  // The workflows a Schema Builder collection or Single may name, for the Builder's picker.
  {
    path: ["candidates", null],
    verb: "GET",
    operation: "list",
    method: "listWorkflowCandidates",
  },
  // The Builder collections and Singles whose workflow this start could not use.
  {
    path: ["fallbacks", null],
    verb: "GET",
    operation: "list",
    method: "listWorkflowFallbacks",
  },
  {
    path: ["review-state", null],
    verb: "GET",
    operation: "single",
    method: "getReviewState",
  },
  {
    path: ["waiting", null],
    verb: "GET",
    operation: "list",
    method: "listWaiting",
  },
  // Whether anything can ever wait for the caller's review: the admin's sidebar asks it.
  {
    path: ["waiting", "scope"],
    verb: "GET",
    operation: "single",
    method: "getWaitingScope",
  },
  {
    path: ["steps", null],
    verb: "POST",
    operation: "update",
    method: "takeStep",
  },
  {
    path: ["steps", "bulk"],
    verb: "POST",
    operation: "update",
    method: "stepMany",
  },
  {
    path: ["assignments", null],
    verb: "POST",
    operation: "update",
    method: "assign",
  },
  {
    path: ["assignments", "bulk"],
    verb: "POST",
    operation: "update",
    method: "assignMany",
  },
];

/**
 * A workflow route, or null; a longer path than the table's names none. Beside the table:
 * `/workflows` lists the registered workflows, and `/workflows/:slug/settings` reads or changes
 * one's settings, the slug put in `routeParams`. The table's fixed paths are matched first, so a
 * workflow cannot shadow one by its slug.
 */
function parseWorkflowRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): Omit<ParsedRoute, "routeParams"> | null {
  if (subId !== undefined) return null;
  if (id === undefined) {
    return httpMethod === "GET"
      ? { service: "workflows", operation: "list", method: "listWorkflows" }
      : null;
  }
  const route = WORKFLOW_ROUTES.find(
    candidate =>
      candidate.path[0] === id &&
      candidate.path[1] === (subresource ?? null) &&
      candidate.verb === httpMethod
  );
  if (route) {
    return {
      service: "workflows",
      operation: route.operation,
      method: route.method,
    };
  }
  if (subresource !== "settings") return null;
  const settings: Record<string, Omit<ParsedRoute, "routeParams">> = {
    GET: {
      service: "workflows",
      operation: "single",
      method: "getWorkflowSettings",
    },
    PATCH: {
      service: "workflows",
      operation: "update",
      method: "updateWorkflowSettings",
    },
  };
  const parsed = settings[httpMethod];
  if (!parsed) return null;
  routeParams.slug = id;
  return parsed;
}

/**
 * `/api/releases` — the content-release surface.
 *
 * A release is a first-class object with its own lifecycle rather than a
 * sub-resource of the documents it batches, so it gets a top-level route. That
 * is the shape Contentful, Strapi and Sanity all give it, and the only one that
 * answers "what is going live on Friday?" without starting from a document.
 */
function parseReleaseRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Nothing deeper than the table exists. Guarded once, so a longer path 404s
  // instead of matching a shorter route and silently ignoring the tail — which
  // would make `.../schedule/tomorrow` schedule the release.
  if (additionalParams.length > 0) return null;

  const route = RELEASE_ROUTES.find(
    candidate =>
      (typeof candidate.id === "string"
        ? candidate.id === id
        : candidate.id === Boolean(id)) &&
      candidate.subresource === (subresource ?? null) &&
      (typeof candidate.subId === "string"
        ? candidate.subId === subId
        : candidate.subId === Boolean(subId)) &&
      candidate.verb === httpMethod
  );
  if (!route) return null;

  // A word in the id's place names the route, not a release.
  if (id && route.id === true) routeParams.releaseId = id;
  // A word in the member id's place names the route, not a member.
  if (subId && route.subId === true) routeParams.memberId = subId;

  return {
    service: "releases",
    operation: route.operation,
    method: route.method,
    routeParams,
  };
}

/**
 * A reserved path under `/webhooks`: an operation's name, not an endpoint id.
 * Endpoint ids are generated UUIDs and cannot collide with one.
 */
function parseReservedWebhookPath(
  path: "event-types" | "drain",
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/webhooks/event-types → the event types an endpoint may subscribe
  // to.
  if (path === "event-types") {
    if (httpMethod !== "GET") return null;
    return {
      service: "webhooks",
      operation: "list",
      method: "listWebhookEventTypes",
      routeParams,
    };
  }
  // GET or POST /api/webhooks/drain → run one drain pass. GET is accepted
  // because Vercel Cron triggers with a GET; the drain is idempotent, and the
  // route is authorized regardless of method.
  if (httpMethod !== "POST" && httpMethod !== "GET") return null;
  // A drain is not a CRUD OperationType, but the dispatch guard rejects a
  // route with no operation before the direct-dispatch webhooks branch runs;
  // a truthy value is required. The webhook handler dispatches on `method` and
  // does its own authorization, so this value is otherwise unused.
  return {
    service: "webhooks",
    operation: "single",
    method: "drainWebhooks",
    routeParams,
  };
}

/**
 * GET /api/activity-log → one page of the Activity log.
 * GET /api/activity-log/filters → the filters its reader may use.
 * POST /api/activity-log/export → the filtered log as a CSV or JSON file. Its
 * address is matched under every method, so the handler refuses any other
 * as a method not allowed rather than the address reading as missing.
 * GET /api/activity-log/:record/:id → one row, `record` being `activity` or
 * `security`.
 *
 * `filters` and `export` take one segment and a row's address two, so they
 * never meet. Any other shape, or any other method, is no route here.
 */
function parseActivityLogRoutes(
  resource: string | undefined,
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (resource !== "activity-log") return null;
  if (id === "export" && subresource === undefined) {
    return {
      service: "activityLogRead",
      operation: "single",
      method: "exportActivityLog",
      routeParams,
    };
  }
  if (httpMethod !== "GET") return null;
  if (id === undefined) {
    return {
      service: "activityLogRead",
      operation: "list",
      method: "listActivityLog",
      routeParams,
    };
  }
  if (id === "filters" && subresource === undefined) {
    return {
      service: "activityLogRead",
      operation: "single",
      method: "getActivityLogFilters",
      routeParams,
    };
  }
  if (subresource !== undefined && subId === undefined) {
    return {
      service: "activityLogRead",
      operation: "single",
      method: "getActivityLogRow",
      routeParams: { ...routeParams, record: id, id: subresource },
    };
  }
  return null;
}

/**
 * GET /api/jobs → list the most recently touched jobs.
 * GET or POST /api/jobs/run → run one background job pass.
 * POST /api/jobs/{id}/retry → queue a failed job again.
 * POST /api/jobs/{id}/cancel → cancel a job that hasn't finished.
 *
 * `run` is an operation rather than an id, and a job's id is a UUID, so the
 * two cannot collide: `run` with nothing after it is the trigger, and a
 * person action is always an id followed by its name.
 * GET is accepted because Vercel Cron triggers with a GET; the pass is
 * idempotent under its lease, and the route authorizes either method.
 */
function parseJobRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/jobs → the recent-runs read. Ahead of the `run` branch because it
  // is the only shape with no id at all, and a reader must not fall through to
  // a trigger: this route is a read, and running the queue is a side effect
  // nobody asked for by listing it.
  if (id === undefined && !subresource && httpMethod === "GET") {
    return {
      service: "jobs",
      operation: "list",
      method: "listJobs",
      routeParams,
    };
  }

  // A person's Retry or Cancel: POST only, as a write, and nothing after its
  // name, so a longer path is refused rather than read as one of them.
  const action =
    subresource === "retry"
      ? "retryJob"
      : subresource === "cancel"
        ? "cancelJob"
        : undefined;
  if (id !== undefined && id !== "run" && action !== undefined) {
    if (httpMethod !== "POST" || subId !== undefined) return null;
    return {
      service: "jobs",
      operation: "update",
      method: action,
      routeParams: { ...routeParams, jobId: id },
    };
  }

  if (id !== "run" || subresource) return null;
  if (httpMethod !== "POST" && httpMethod !== "GET") return null;
  // Running the queue is not a CRUD OperationType, but the dispatch guard
  // rejects a route with no operation before the direct-dispatch jobs branch
  // runs, so a truthy value is required. The handler does its own
  // authorization and this value is otherwise unused — the same accommodation
  // the webhook drain makes one function below.
  return {
    service: "jobs",
    operation: "single",
    method: "runJobs",
    routeParams,
  };
}

function parseWebhookRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/webhooks/:id/deliveries/:deliveryId → one delivery with its
  // attempt history. Handled before the one-level depth guard below, which is
  // the only two-segment route under an endpoint.
  if (
    id &&
    subresource === "deliveries" &&
    subId &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "GET") return null;
    routeParams.webhookId = id;
    routeParams.deliveryId = subId;
    return {
      service: "webhooks",
      operation: "single",
      method: "getWebhookDelivery",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/deliveries/:deliveryId/redeliver → re-arm a past
  // delivery for another attempt. Handled here (before the one-level guard)
  // because it is the deepest webhook route.
  if (
    id &&
    subresource === "deliveries" &&
    subId &&
    additionalParams.length === 1 &&
    additionalParams[0] === "redeliver"
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    routeParams.deliveryId = subId;
    return {
      service: "webhooks",
      operation: "single",
      method: "redeliverWebhookDelivery",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/secret/rotate → rotate the signing secret with an
  // overlap window (session-only). Handled before the one-level guard because
  // it nests a level under `secret`.
  if (
    id &&
    subresource === "secret" &&
    subId === "rotate" &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "rotateWebhookSecret",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/secret/expire-old → immediately retire every
  // overlapping (rotated-away) secret, leaving only the primary (session-only).
  if (
    id &&
    subresource === "secret" &&
    subId === "expire-old" &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "expireWebhookOldSecrets",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/missed-events/resend and .../decline → answer the
  // offer to resend what an endpoint missed while the site had it switched
  // off (session-only).
  if (
    id &&
    subresource === "missed-events" &&
    (subId === "resend" || subId === "decline") &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method:
        subId === "resend"
          ? "resendMissedWebhookEvents"
          : "declineMissedWebhookEvents",
      routeParams,
    };
  }

  // Nothing else here nests further than one level, so any deeper path is not a
  // route. Without this, `/webhooks/:id/secret/anything` would still match the
  // secret branch and hand back active signing secrets.
  if (subId || additionalParams.length > 0) return null;

  // POST /api/webhooks/:id/test → send a synthetic signed ping to the endpoint
  // and report the outcome. Side-effecting (an outbound request), so it is a
  // POST and authorized like a mutation.
  if (id && subresource === "test") {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "testWebhookEndpoint",
      routeParams,
    };
  }

  if (id && subresource === "deliveries") {
    // GET /api/webhooks/:id/deliveries → the endpoint's delivery log (paged).
    if (httpMethod !== "GET") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "list",
      method: "listWebhookDeliveries",
      routeParams,
    };
  }

  // The reserved paths under `/webhooks`, matched before `GET /webhooks/:id`
  // so neither is read as an endpoint id.
  if (!subresource && (id === "event-types" || id === "drain")) {
    return parseReservedWebhookPath(id, httpMethod, routeParams);
  }

  if (id && subresource === "secret") {
    // GET /api/webhooks/:id/secret → reveal active signing secrets.
    // Its own path rather than a field on the document, so the route can
    // require a stronger permission than an ordinary read.
    if (httpMethod !== "GET") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "revealWebhookSecret",
      routeParams,
    };
  }

  // Anything else below the endpoint is not a route; falling through would
  // match it as the endpoint itself.
  if (subresource) return null;

  if (!id && httpMethod === "GET") {
    // GET /api/webhooks → list every registered endpoint
    return {
      service: "webhooks",
      operation: "list",
      method: "listWebhooks",
      routeParams,
    };
  }

  if (!id && httpMethod === "POST") {
    // POST /api/webhooks → register an endpoint (session-only)
    return {
      service: "webhooks",
      operation: "create",
      method: "createWebhook",
      routeParams,
    };
  }

  if (id && httpMethod === "GET") {
    // GET /api/webhooks/:id → single endpoint, never carrying its secret
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "getWebhookById",
      routeParams,
    };
  }

  if (id && httpMethod === "PATCH") {
    // PATCH /api/webhooks/:id → update, including enable/disable (session-only)
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "update",
      method: "updateWebhook",
      routeParams,
    };
  }

  if (id && httpMethod === "DELETE") {
    // DELETE /api/webhooks/:id → remove endpoint and its deliveries (session-only)
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "delete",
      method: "deleteWebhook",
      routeParams,
    };
  }

  return null;
}

// ============================================================================
// Dashboard Routes
// ============================================================================

/**
 * Parse the AI routes.
 *
 *   GET /api/ai/status → getAIStatus
 *
 * The handler owns its own auth: any signed-in caller, judged on their own
 * grants.
 */
function parseAIRoutes(
  id: string | undefined,
  extra: readonly unknown[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Only the documented path: a trailing segment is a different path.
  if (extra.some(segment => segment !== undefined)) return null;
  if (httpMethod !== "GET" || id !== "status") return null;
  return {
    service: "ai",
    operation: "single",
    method: "getAIStatus",
    routeParams,
  };
}

/**
 * Parse the notices routes: the signed-in person's own notices.
 *
 *   GET  /api/notices        → getNotices
 *   GET  /api/notices/count  → getNoticeCount
 *   GET  /api/notices/kinds  → getNoticeKinds (experimental)
 *   GET    /api/notices/settings → getNoticeSettings (experimental)
 *   PATCH  /api/notices/settings → updateNoticeSetting (experimental)
 *   DELETE /api/notices/settings → resetNoticeSettings (experimental)
 *   POST /api/notices/read   → markNoticesRead
 *   POST /api/notices/unread → markNoticesUnread
 *   POST /api/notices/done   → markNoticesDone
 *   POST /api/notices/undone → markNoticesUndone
 *
 * The handler owns its own auth: the person is always the signed-in user, so
 * no route carries a user.
 */
function parseNoticeRoutes(
  id: string | undefined,
  extra: readonly unknown[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Only the documented paths: a trailing segment is a different path,
  // and `POST /api/notices/read/anything` must not mark anything read.
  if (extra.some(segment => segment !== undefined)) return null;
  const routes: Record<string, { operation: OperationType; method: string }> = {
    "GET ": { operation: "list", method: "getNotices" },
    "GET count": { operation: "count", method: "getNoticeCount" },
    // The kinds the person may receive, for the Inbox page's kind filter.
    "GET kinds": { operation: "list", method: "getNoticeKinds" },
    // The person's notification settings: read, change one kind, reset.
    "GET settings": { operation: "list", method: "getNoticeSettings" },
    "PATCH settings": { operation: "update", method: "updateNoticeSetting" },
    "DELETE settings": { operation: "delete", method: "resetNoticeSettings" },
    "POST read": { operation: "update", method: "markNoticesRead" },
    "POST unread": { operation: "update", method: "markNoticesUnread" },
    "POST done": { operation: "update", method: "markNoticesDone" },
    "POST undone": { operation: "update", method: "markNoticesUndone" },
  };
  const route = routes[`${httpMethod} ${id ?? ""}`];
  return route === undefined
    ? null
    : { service: "notices", ...route, routeParams };
}

/**
 * Parse the translation worklist and queue routes.
 *
 *   GET /api/translations         → getTranslationWorklist
 *   GET /api/translations/fields  → getTranslationQueue
 *
 * GET-only and authenticated; the handler owns its own auth, and which rows come
 * back is decided per row by each collection's read rules.
 *
 * Bare rather than nested under a language (`/translations/es`): the language is
 * a filter over one list, not a different resource, and it travels as a query
 * parameter beside the state and the limit it belongs with. `fields` is the one
 * sub-path: the queue answers per FIELD where the worklist answers per document,
 * and naming the grain in the path keeps the two answers distinguishable at a
 * glance. Any other sub-path is refused here rather than answered as the
 * worklist — an address that names something else must not quietly list.
 */
function parseTranslationRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod !== "GET") return null;
  if (id === undefined) {
    return {
      service: "translations",
      operation: "list",
      method: "getTranslationWorklist",
      routeParams,
    };
  }
  if (id === "fields") {
    return {
      service: "translations",
      operation: "list",
      method: "getTranslationQueue",
      routeParams,
    };
  }
  return null;
}

/**
 * Every `/api/dashboard` route, as a table keyed by verb and then by id.
 *
 * A table rather than a ladder of `if`s. The ladder's cyclomatic complexity
 * grew with the route count and tripped the repository's threshold at the
 * sixth route, and each new arm restated four lines of the same object literal
 * — so a route added under the wrong `operation` looked exactly like one added
 * under the right one.
 */
const DASHBOARD_ROUTES: Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        { operation: NonNullable<ParsedRoute["operation"]>; method: string }
      >
    >
  >
> = {
  GET: {
    stats: { operation: "list", method: "getDashboardStats" },
    content: { operation: "list", method: "getDashboardContent" },
    "recent-entries": {
      operation: "list",
      method: "getDashboardRecentEntries",
    },
    activity: { operation: "list", method: "getDashboardActivity" },
    layout: { operation: "list", method: "getWidgetLayout" },
    gallery: { operation: "list", method: "getDashboardGallery" },
    pins: { operation: "list", method: "getDashboardPins" },
    summary: { operation: "list", method: "getDashboardSummary" },
    "new-types": { operation: "list", method: "getDashboardNewTypes" },
    setup: { operation: "list", method: "getDashboardSetup" },
    diagnostics: { operation: "list", method: "getDashboardDiagnostics" },
  },
  POST: {
    query: { operation: "list", method: "postWidgetQuery" },
    pins: { operation: "create", method: "postDashboardPin" },
    "new-types": { operation: "create", method: "postDashboardNewType" },
  },
  PUT: {
    layout: { operation: "update", method: "putWidgetLayout" },
    setup: { operation: "update", method: "putDashboardSetup" },
  },
  DELETE: {
    layout: { operation: "delete", method: "deleteWidgetLayout" },
    pins: { operation: "delete", method: "deleteDashboardPin" },
  },
};

/**
 * Parse dashboard-related routes.
 *
 *   GET  /api/dashboard/stats          → getDashboardStats
 *   GET  /api/dashboard/content        → getDashboardContent
 *   GET  /api/dashboard/recent-entries → getDashboardRecentEntries
 *   GET  /api/dashboard/activity       → getDashboardActivity
 *   GET  /api/dashboard/layout         → getWidgetLayout
 *   GET  /api/dashboard/gallery        → getDashboardGallery
 *   GET  /api/dashboard/summary        → getDashboardSummary
 *   PUT  /api/dashboard/layout         → putWidgetLayout
 *   DELETE /api/dashboard/layout       → deleteWidgetLayout
 *   POST /api/dashboard/query          → postWidgetQuery
 *   GET  /api/dashboard/pins           → getDashboardPins
 *   POST /api/dashboard/pins           → postDashboardPin
 *   DELETE /api/dashboard/pins         → deleteDashboardPin
 *   GET  /api/dashboard/new-types      → getDashboardNewTypes
 *   POST /api/dashboard/new-types      → postDashboardNewType
 *   GET  /api/dashboard/setup          → getDashboardSetup
 *   PUT  /api/dashboard/setup          → putDashboardSetup
 *   GET  /api/dashboard/diagnostics    → getDashboardDiagnostics
 *
 * All require authentication (no specific permission). Handlers manage their
 * own auth.
 */
function parseDashboardRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Nothing deeper than the top-level id segment exists under `/dashboard`.
  // Guarded once, so a longer path 404s instead of matching a shorter route
  // and silently ignoring the tail — which would let
  // `/api/dashboard/query/extra` reach the widget-query executor. Segments
  // are contiguous, so a truthy `subresource` is the only way a sub-id or
  // anything past it could exist — the same shape `parseJobRoutes` uses.
  if (subresource || id === undefined) return null;

  // 🔴 `Object.hasOwn` on BOTH lookups, because both keys come off the URL.
  // A plain `TABLE[key]` reaches `Object.prototype`, so `OPTIONS` is safely
  // absent but `constructor` is not: `DASHBOARD_ROUTES.constructor` is a
  // function, and `.constructor.constructor` a truthy object, so
  // `/api/dashboard/constructor` would get past a bare presence check and
  // dispatch on `route.method` read off `Object`. This is the same hole the
  // widget span-class and archetype tables already closed.
  if (!Object.hasOwn(DASHBOARD_ROUTES, httpMethod)) return null;
  const byId = DASHBOARD_ROUTES[httpMethod];
  if (!Object.hasOwn(byId, id)) return null;

  const route = byId[id];
  return {
    service: "dashboard",
    operation: route.operation,
    method: route.method,
    routeParams,
  };
}

// ============================================================================
// Document Lock Routes Parser
// ============================================================================

/**
 * Parse advisory document-lock routes.
 *
 *   GET    /api/document-lock → who holds it
 *   POST   /api/document-lock → claim it
 *   PATCH  /api/document-lock → extend a claim
 *   DELETE /api/document-lock → give it up
 *
 * One resource and no id segment: the document is named by `scopeKind`, `slug`
 * and `entryId` together, and a slug carrying the path separator would be a
 * document this could not address. They travel in the query for the read and
 * the body for the rest, which the handler validates through the same function
 * the repository keys rows with.
 *
 * The method table is a closed record rather than a lookup on the URL's own
 * string, so no prototype key can reach it and there is nothing for
 * `Object.hasOwn` to guard.
 */
function parseDocumentLockRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Nothing deeper than the resource exists, so a longer path 404s rather than
  // matching this and silently ignoring its tail.
  if (id !== undefined || subresource !== undefined) return null;

  const method =
    httpMethod === "GET"
      ? "readDocumentLock"
      : httpMethod === "POST"
        ? "acquireDocumentLock"
        : httpMethod === "PATCH"
          ? "renewDocumentLock"
          : httpMethod === "DELETE"
            ? "releaseDocumentLock"
            : null;
  if (method === null) return null;

  return {
    service: "documentLock",
    operation: httpMethod === "GET" ? "single" : "update",
    method,
    routeParams,
  };
}

// ============================================================================
// File Routes Parser
// ============================================================================

/**
 * The file routes of a collection with `files` (@experimental):
 *
 *   POST /files/:slug/uploads               → startFileUpload
 *   POST /files/:slug/uploads/:id/complete  → completeFileUpload
 *   GET  /files/:slug/:id/download          → downloadFile
 *   PUT  /files/local/:token                → receiveLocalFile
 *   GET  /files/local/:token                → sendLocalFile
 *
 * Exact paths only: anything longer or of another method is no route, so a
 * mistyped path 404s rather than being taken for a near one. The handler owns
 * its authentication, which judges staff and signed-in people alike. The two
 * `local` routes are the ends of the local disk's signed private-file links,
 * judged by their token alone; neither shape is one a collection's own routes
 * take, so a collection named `local` keeps all of its routes.
 */
function parseFileRoutes(
  slug: string | undefined,
  subresource: string | undefined,
  uploadId: string | undefined,
  rest: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!slug || subresource === undefined) return null;
  const localLink = parseLocalFileLink(
    slug,
    subresource,
    uploadId,
    rest,
    httpMethod,
    routeParams
  );
  if (localLink !== null) return localLink;
  if (httpMethod === "GET") {
    return uploadId === "download" && rest.length === 0
      ? {
          service: "files",
          operation: "single",
          method: "downloadFile",
          routeParams: { ...routeParams, slug, fileId: subresource },
        }
      : null;
  }
  if (httpMethod !== "POST" || subresource !== "uploads") return null;
  if (uploadId === undefined && rest.length === 0) {
    return {
      service: "files",
      operation: "create",
      method: "startFileUpload",
      routeParams: { ...routeParams, slug },
    };
  }
  if (uploadId !== undefined && rest.length === 1 && rest[0] === "complete") {
    return {
      service: "files",
      operation: "update",
      method: "completeFileUpload",
      routeParams: { ...routeParams, slug, uploadId },
    };
  }
  return null;
}

/**
 * A signed link of the local disk's private store: `PUT` sends a file's
 * bytes, `GET` fetches them, both at `/files/local/:token` exactly.
 */
function parseLocalFileLink(
  slug: string,
  token: string,
  next: string | undefined,
  rest: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (slug !== "local" || next !== undefined || rest.length > 0) return null;
  if (httpMethod === "PUT") {
    return {
      service: "files",
      operation: "update",
      method: "receiveLocalFile",
      routeParams: { ...routeParams, token },
    };
  }
  if (httpMethod === "GET") {
    return {
      service: "files",
      operation: "single",
      method: "sendLocalFile",
      routeParams: { ...routeParams, token },
    };
  }
  return null;
}

// ============================================================================
// Schema Routes Parser
// ============================================================================

/**
 * Parse schema-related routes (F10 PR 4).
 *
 *   GET /api/schema/journal → getSchemaJournal (super-admin only)
 *
 * The journal endpoint returns recent `nextly_migration_journal` rows
 * paginated by a `started_at` cursor. Used by the admin
 * NotificationBell + Dropdown to render audit-log entries.
 *
 * Auth + permission checks live inside the handler itself so the
 * router stays a pure URL → handler-name mapping.
 */
function parseSchemaRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod !== "GET") return null;

  if (id === "journal") {
    return {
      service: "schema",
      operation: "list",
      method: "getSchemaJournal",
      routeParams,
    };
  }

  return null;
}

// ============================================================================
// Main Route Parser
// ============================================================================

/**
 * Parse REST route and return service/operation/method mapping
 *
 * Examples:
 * - GET /api/users → list all users
 * - GET /api/users/123 → get user by id
 * - POST /api/users → create user
 * - PATCH /api/users/123 → update user
 * - DELETE /api/users/123 → delete user
 * - GET /api/roles → list all roles
 * - POST /api/collections/products/entries → create entry
 * - POST /api/forms/contact/submit → submit form
 */
/**
 * A request's search parameters as route params, which the route's own path
 * parts are added to. Read in a function of its own so the route table below
 * holds only route matching.
 */
function routeParamsFromSearch(
  searchParams: URLSearchParams | undefined
): Record<string, string> {
  const routeParams: Record<string, string> = {};
  if (!searchParams) return routeParams;
  const bracketWhere = new URLSearchParams();

  for (const [key, value] of searchParams.entries()) {
    if (key.startsWith("where[")) {
      bracketWhere.append(key, value);
    } else {
      routeParams[key] = value;
    }
  }

  // Bracket notation where params (e.g. where[slug][equals]=value) travel
  // to the dispatcher as written, and are parsed there by parseWhereParam()
  // beside any JSON `where`. Parsing them here would put a refusal outside
  // the dispatcher's error mapping, where it answers 500 instead of 400.
  const brackets = bracketWhere.toString();
  if (brackets) routeParams.whereBrackets = brackets;
  return routeParams;
}

export function parseRestRoute(
  params: string[],
  httpMethod: string,
  searchParams?: URLSearchParams
): ParsedRoute {
  if (params.length === 0) return {};

  const [resource, id, subresource, subId, ...additionalParams] = params;
  const routeParams = routeParamsFromSearch(searchParams);

  // Handle /api/me endpoint for current user
  // For /api/me/permissions, id = "permissions" (sub-resource)
  if (resource === "me") {
    const result = parseMeRoutes(
      httpMethod,
      id,
      params.length > 2,
      routeParams,
      params.slice(2)
    );
    if (result) return result;
  }

  // Handle Users endpoints
  if (resource === "users") {
    const result = parseUserRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Plugin settings. One plugin per request, named in the path, so a caller
  // cannot ask for every plugin's configuration in one go.
  if (resource === "plugins-settings" && id) {
    // A SCOPED name occupies two segments. Taking only the first stored
    // `@acme` as the plugin and left `auth` sitting in `subresource`, so
    // `serviceFor` looked up a plugin by a name no plugin has and answered
    // 404 — for the npm-scoped names this repository's own plugins use.
    routeParams.plugin =
      id.startsWith("@") && subresource ? `${id}/${subresource}` : id;
    if (httpMethod === "GET") {
      return {
        service: "pluginSettings",
        operation: "single",
        method: "getPluginSettings",
        routeParams,
      };
    }
    if (httpMethod === "PATCH") {
      return {
        service: "pluginSettings",
        operation: "update",
        method: "updatePluginSettings",
        routeParams,
      };
    }
  }

  // Handle Roles endpoints
  if (resource === "roles") {
    const result = parseRoleRoutes(
      id,
      subresource,
      subId,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // A document's events, nested under it; matched before the entry and
  // version routes, which would otherwise claim the path.
  const eventResult = parseDocumentEventRoutes(
    resource,
    id,
    subresource,
    subId,
    additionalParams,
    httpMethod,
    routeParams
  );
  if (eventResult) return eventResult;

  // A subject's events by subject (`/content-events?subject=…`): a release's,
  // or a deleted document's, whose entry route no longer exists. Its handler
  // owns its authorization.
  if (resource === "content-events" && !id && httpMethod === "GET") {
    return {
      service: "contentEvents",
      operation: "list",
      method: "listSubjectEvents",
      routeParams,
    };
  }

  // The Activity log (`/activity-log`, `/activity-log/filters`,
  // `/activity-log/export`, `/activity-log/:record/:id`). Read-only but for
  // the record an export leaves; its handler owns its authorization.
  const activityLogRoute = parseActivityLogRoutes(
    resource,
    id,
    subresource,
    subId,
    httpMethod,
    routeParams
  );
  if (activityLogRoute) return activityLogRoute;

  // Whether scheduled work is running, answered by who asks
  // (`/scheduled-work`, optionally naming one document). Its handler owns its
  // authorization.
  if (resource === "scheduled-work" && !id && httpMethod === "GET") {
    return {
      service: "scheduledWork",
      operation: "single",
      method: "readScheduledWork",
      routeParams,
    };
  }

  // Deleted entries (`/trash`, `/trash/restore`, `/trash/empty`). Its handler
  // authenticates; the trash service decides access.
  if (resource === "trash" && !subresource) {
    if (!id && httpMethod === "GET") {
      return {
        service: "trash",
        operation: "list",
        method: "listTrash",
        routeParams,
      };
    }
    if (id === "restore" && httpMethod === "POST") {
      return {
        service: "trash",
        operation: "update",
        method: "restoreFromTrash",
        routeParams,
      };
    }
    if (id === "empty" && httpMethod === "POST") {
      return {
        service: "trash",
        operation: "delete",
        method: "emptyTrash",
        routeParams,
      };
    }
  }

  // Handle Collections endpoints
  if (resource === "collections") {
    // Nested version history is matched first: it sits deeper than the entry
    // routes below, which would otherwise claim the path.
    const versionResult = parseCollectionEntryVersionRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (versionResult) return versionResult;

    const result = parseCollectionRoutes(
      id,
      subresource,
      subId,
      httpMethod,
      routeParams,
      additionalParams
    );
    if (result) return result;
  }

  // Handle Permissions endpoints
  if (resource === "permissions") {
    const result = parsePermissionRoutes(id, httpMethod, routeParams);
    if (result) return result;
  }

  // Handle Singles endpoints (globals)
  if (resource === "singles") {
    // Version history is matched before the schema/document routes so
    // `/singles/{slug}/versions` is not read as a sub-resource of the document.
    const versionResult = parseSingleVersionRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (versionResult) return versionResult;

    const result =
      parseSingleTranslationRoute(
        id,
        params.slice(2),
        httpMethod,
        routeParams
      ) ?? parseSingleRoutes(id, subresource, subId, httpMethod, routeParams);
    if (result) return result;
  }

  // Handle Components endpoints
  if (resource === "field-groups") {
    const result = parseComponentRoutes(
      id,
      httpMethod,
      routeParams,
      subresource,
      subId
    );
    if (result) return result;
  }

  // Handle Email Providers endpoints
  if (resource === "email-providers") {
    const result = parseEmailProviderRoutes(
      id,
      subresource,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle Email Templates endpoints
  if (resource === "email-templates") {
    const result = parseEmailTemplateRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle the Email hub's Activity reads
  if (resource === "email-deliveries") {
    const result = parseEmailDeliveryRoutes(
      id,
      subresource,
      subId,
      httpMethod,
      routeParams,
      additionalParams
    );
    if (result) return result;
  }

  // Handle User Fields endpoints (custom user field definitions)
  if (resource === "user-fields") {
    const result = parseUserFieldRoutes(
      id,
      subresource,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle preview link minting and revocation
  if (resource === "preview-links") {
    const result = parsePreviewLinkRoutes(
      id,
      subresource,
      subId,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle resolving where an entry previews
  if (resource === "preview-url") {
    const result = parsePreviewUrlRoutes(
      id,
      subresource,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle API Keys endpoints
  if (resource === "api-keys") {
    const result = parseApiKeyRoutes(id, subresource, httpMethod, routeParams);
    if (result) return result;
  }

  // The command line's sign-in, and a person's list of their sign-ins.
  if (resource === "cli-sign-in" || resource === "cli-sign-ins") {
    const result = parseCliSignInRoutes(params, httpMethod, routeParams);
    if (result) return result;
  }

  // Review state, steps, assignments and settings under a workflow.
  if (resource === "workflows") {
    const result = parseWorkflowRoutes(
      id,
      subresource,
      subId,
      httpMethod,
      routeParams
    );
    if (result) return { ...result, routeParams };
  }

  // Handle content releases
  if (resource === "releases") {
    const result = parseReleaseRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle Webhook endpoint management
  if (resource === "webhooks") {
    const result = parseWebhookRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // A collection's private files
  if (resource === "files") {
    const result = parseFileRoutes(
      id,
      subresource,
      subId,
      additionalParams,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle the background job trigger
  if (resource === "jobs") {
    const result = parseJobRoutes(
      id,
      subresource,
      subId,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle the AI routes
  if (resource === "ai") {
    const result = parseAIRoutes(
      id,
      [subresource, subId, ...additionalParams],
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle the signed-in person's notices
  if (resource === "notices") {
    const result = parseNoticeRoutes(
      id,
      [subresource, subId, ...additionalParams],
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle the translation worklist and queue. Only a one-segment address is
  // offered (the bare list, or `fields`): a deeper one names a resource this
  // service does not have, and must answer not found rather than parse as the
  // queue — `/api/translations/fields/es` would otherwise quietly serve the
  // whole queue, the same fall-through the worklist refuses for `/es`.
  if (resource === "translations" && subresource === undefined) {
    const result = parseTranslationRoutes(id, httpMethod, routeParams);
    if (result) return result;
  }

  // Handle Dashboard endpoints
  if (resource === "dashboard") {
    const result = parseDashboardRoutes(
      id,
      subresource,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle advisory document locking
  if (resource === "document-lock") {
    const result = parseDocumentLockRoutes(
      id,
      subresource,
      httpMethod,
      routeParams
    );
    if (result) return result;
  }

  // Handle Schema endpoints (F10 PR 4: journal read endpoint)
  if (resource === "schema") {
    const result = parseSchemaRoutes(id, httpMethod, routeParams);
    if (result) return result;
  }

  // The site's content languages, for Settings. Only the bare path: a trailing segment is another
  // address, which must answer not found rather than list or change the languages.
  if (resource === "languages" && id === undefined) {
    const method = httpMethod === "GET" ? "getLanguages" : "changeLanguages";
    const operation = httpMethod === "GET" ? "list" : "update";
    return { service: "languages", operation, method, routeParams };
  }

  // The site's "Share anonymous usage data" switch, for Settings (@experimental). Only the bare
  // path, as for the languages: a trailing segment is another address, which answers not found.
  if (resource === "usage-data" && id === undefined) {
    const method = httpMethod === "GET" ? "getUsageData" : "updateUsageData";
    const operation = httpMethod === "GET" ? "single" : "update";
    return { service: "usageData", operation, method, routeParams };
  }

  // The site's AI access setting, for Settings (@experimental). Only the bare path, as for the
  // usage-data switch: a trailing segment is another address, which answers not found. Named
  // whatever the verb, so the handler answers a verb it does not serve as not allowed.
  if (resource === "ai-access" && id === undefined) {
    const method = httpMethod === "GET" ? "getAIAccess" : "updateAIAccess";
    const operation = httpMethod === "GET" ? "single" : "update";
    return { service: "aiAccess", operation, method, routeParams };
  }

  // The usage data notice for the person asking (@experimental): `/notice` reads it and
  // `/notice/dismiss` keeps their dismissal. Named by path, whatever the verb, so the handler
  // answers a verb it does not serve as not allowed; any other tail is an unknown route.
  if (
    resource === "usage-data" &&
    id === "notice" &&
    subId === undefined &&
    (subresource === undefined || subresource === "dismiss")
  ) {
    return subresource === undefined
      ? {
          service: "usageData",
          operation: "single",
          method: "getUsageNotice",
          routeParams,
        }
      : {
          service: "usageData",
          operation: "update",
          method: "dismissUsageNotice",
          routeParams,
        };
  }

  // The site's environment (@experimental): the held banner's answer and Settings ›
  // Environments. Any other tail is an unknown route.
  if (resource === "environment") {
    const environmentRoute = parseEnvironmentRoutes(
      [id, subresource, subId, ...additionalParams],
      routeParams
    );
    if (environmentRoute) return environmentRoute;
  }

  // Handle General Settings endpoint
  if (resource === "general-settings") {
    const method =
      httpMethod === "GET" ? "getGeneralSettings" : "updateGeneralSettings";
    const operation = httpMethod === "GET" ? "single" : "update";
    return { service: "generalSettings", operation, method, routeParams };
  }

  // Nothing matched: answered as an unknown route. `image-sizes` is among
  // these, since image sizes are no longer made or offered.
  return {};
}

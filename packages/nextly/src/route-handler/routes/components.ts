/**
 * The routes of components and their schemas.
 */

import type { ParsedRoute } from "./parsed-route";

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
export function parseComponentRoutes(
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

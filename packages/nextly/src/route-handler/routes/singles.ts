/**
 * The routes of Singles.
 */

import type { ParsedRoute } from "./parsed-route";
import { SINGLE_SCHEMA_ACTIONS, schemaActionRoute } from "./schema";

export function parseSingleRoutes(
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

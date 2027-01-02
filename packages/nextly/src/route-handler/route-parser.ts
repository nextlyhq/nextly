/**
 * Route Parser Module
 *
 * Handles REST route parsing and mapping to service operations.
 * Extracted from routeHandler.ts for better separation of concerns.
 */

// The parsers for each route area live in `./routes/`, one module per area;
// this file keeps the dispatch and re-exports what it always exported, so
// every import of it keeps working.

import { parseActivityLogRoutes } from "./routes/activity-log";
import { parseAIRoutes } from "./routes/ai";
import { parseApiKeyRoutes, parseCliSignInRoutes } from "./routes/api-access";
import { parseApprovalPageRoutes } from "./routes/approvals";
import { parseCollectionRoutes } from "./routes/collections";
import { parseComponentRoutes } from "./routes/components";
import { parseDashboardRoutes } from "./routes/dashboard";
import { parseDocumentLockRoutes } from "./routes/document-locks";
import {
  parseEmailProviderRoutes,
  parseEmailTemplateRoutes,
  parseEmailDeliveryRoutes,
} from "./routes/email";
import { parseEnvironmentRoutes } from "./routes/environment";
import { parseFileRoutes } from "./routes/files";
import { parseJobRoutes } from "./routes/jobs";
import { parseNoticeRoutes } from "./routes/notices";
import type { ParsedRoute } from "./routes/parsed-route";
import {
  parsePreviewLinkRoutes,
  parsePreviewUrlRoutes,
} from "./routes/preview";
import { parseReleaseRoutes } from "./routes/releases";
import { parseRoleRoutes, parsePermissionRoutes } from "./routes/roles";
import { parseSchemaRoutes } from "./routes/schema";
import { parseSingleRoutes } from "./routes/singles";
import {
  parseSingleTranslationRoute,
  parseTranslationRoutes,
} from "./routes/translations";
import {
  parseMeRoutes,
  parseUserRoutes,
  parseUserFieldRoutes,
} from "./routes/users";
import {
  parseDocumentEventRoutes,
  parseCollectionEntryVersionRoutes,
  parseSingleVersionRoutes,
} from "./routes/versions";
import { parseWebhookRoutes } from "./routes/webhooks";
import { parseWorkflowRoutes } from "./routes/workflows";

export type { ParsedRoute } from "./routes/parsed-route";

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

/**
 * The segments after `connected`, a scoped plugin's source as one of them:
 * `@acme/apps:connections` holds a slash, which an address may carry as it is.
 */
function connectedSegments(rest: readonly string[]): readonly string[] {
  const [first = "", second, ...more] = rest;
  return first.startsWith("@") && !first.includes("/") && second !== undefined
    ? [`${first}/${second}`, ...more]
    : rest;
}

/**
 * The route of "Connected apps and devices" the segments after `connected`
 * name, or undefined for none. The two fixed names are never a source's,
 * whose name holds a colon.
 */
function connectedMethod(rest: readonly string[]): string | undefined {
  const [first, , ...more] = rest;
  if (more.length > 0) return undefined;
  if (first === undefined) return "listConnectionSources";
  if (rest.length === 2) return "endConnection";
  if (first === "ending") return "getConnectionsEnding";
  return first === "end-all" ? "endAllConnections" : "listConnections";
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

  // The Content panel's Views (`/content-views/counts` and one page of
  // `/content-views/{drafts|scheduled|recent}`). Read-only; its handler signs
  // the person in, and refuses a name that is no View.
  if (
    resource === "content-views" &&
    id &&
    !subresource &&
    httpMethod === "GET"
  ) {
    return {
      service: "contentViews",
      operation: "single",
      method: "readContentViews",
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

  // The approval page's read and decision, for the person a request is for.
  if (resource === "approvals") {
    const result = parseApprovalPageRoutes(params, httpMethod, routeParams);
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

  // Who may connect AI apps, beside it; named whatever the verb, as it is.
  if (
    resource === "ai-access" &&
    id === "who-may-connect" &&
    subresource === undefined
  ) {
    const method =
      httpMethod === "GET" ? "getWhoMayConnect" : "updateWhoMayConnect";
    const operation = httpMethod === "GET" ? "single" : "update";
    return { service: "aiAccess", operation, method, routeParams };
  }

  // What is connected to the site, beside them; named whatever the verb, as they are.
  if (resource === "ai-access" && id === "connected") {
    const rest = connectedSegments(params.slice(2));
    const method = connectedMethod(rest);
    if (method !== undefined) {
      if (method === "listConnections" || method === "endConnection") {
        routeParams.source = rest[0] ?? "";
        routeParams.connectionId = rest[1] ?? "";
      }
      const operation = httpMethod === "GET" ? "single" : "update";
      return { service: "aiAccess", operation, method, routeParams };
    }
  }

  // The emails plugins may send the site's owners, for Settings (@experimental). Only the bare
  // path, as for the AI access setting; named whatever the verb, so the handler answers a verb it
  // does not serve as not allowed.
  if (resource === "plugin-super-admin-emails" && id === undefined) {
    const method =
      httpMethod === "GET"
        ? "getPluginSuperAdminEmails"
        : "updatePluginSuperAdminEmail";
    const operation = httpMethod === "GET" ? "list" : "update";
    return {
      service: "pluginSuperAdminEmails",
      operation,
      method,
      routeParams,
    };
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

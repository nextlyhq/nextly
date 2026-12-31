/**
 * The email routes: providers, templates and deliveries.
 */

import type { OperationType } from "@nextly/services/dispatcher";

import type { ParsedRoute } from "./parsed-route";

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

export function parseEmailProviderRoutes(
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
export function parseEmailTemplateRoutes(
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

export function parseEmailDeliveryRoutes(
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

/**
 * Dynamic Route Handler
 *
 * Creates HTTP method handlers for Next.js API routes.
 * This module serves as the main orchestrator, delegating to:
 * - route-handler/route-parser.ts for REST route parsing
 * - route-handler/auth-handler.ts for auth-specific endpoints
 *
 * @example
 * ```typescript
 * // In your Next.js route handler (e.g., app/api/[[...params]]/route.ts)
 * import { createDynamicHandlers } from 'nextly';
 *
 * const handlers = createDynamicHandlers();
 * export const { GET, POST, PUT, PATCH, DELETE, OPTIONS } = handlers;
 * ```
 */

// The request handler's helpers live in `./route-handler/request/`, one module
// per area; this file keeps the entry points, `serveServiceRequest` and the
// verb wrappers, and re-exports what it always exported.

import {
  requireAuthentication,
  carriesNoCredential,
  isErrorResponse,
  type AuthContext,
} from "@nextly/auth/middleware";
import type { DispatchRequest } from "@nextly/services/dispatcher";

import { getAdminSearch } from "./api/admin-search";
import { handleCliSignInRequest } from "./api/cli-sign-in-wiring";
import { serveCommandDoor } from "./api/command-door/route";
import { handleContentEventsRequest } from "./api/content-events";
import { getContentMenu } from "./api/content-menu";
import { handleFileRoute } from "./api/file-routes";
import { listJobsRoute } from "./api/jobs-list-route";
import { runJobsRoute } from "./api/jobs-run-route";
import { withLanguageCodeDeprecation } from "./api/language-code-deprecation";
import { getMyPreferences, patchMyPreferences } from "./api/me-preferences";
import { getMyRecentItems, postMyRecentItem } from "./api/me-recent";
import { getPluginPanelNumbers } from "./api/plugin-panel-numbers";
import {
  listPreviewLinks,
  mintPreviewLink,
  revokePreviewLink,
  revokePreviewLinks,
} from "./api/preview-links";
import { resolveEntryPreviewUrl } from "./api/preview-url";
import { handleReleaseRequest } from "./api/releases";
import { readOrGenerateRequestId, withRequestIdHeader } from "./api/request-id";
// canonical respondX wire shapes (spec §5.1) instead of the
// hand-rolled `{ data: <payload> }` envelope.
import { withSessionCacheHeaders } from "./api/response-shapes";
import { getRolesScreen, setClosedToSuperAdmin } from "./api/roles-screen";
import { handleScheduledWorkRequest } from "./api/scheduled-work";
import {
  emptyTrashRoute,
  listTrashRoute,
  restoreFromTrashRoute,
} from "./api/trash/trash-routes";
import { handleWorkflowRequest } from "./api/workflows";
import { runWithAccessMemo } from "./auth/access/request-memo";
import { apiKeyScopeFrom } from "./auth/authenticated-scope";
import {
  runForRequest,
  runWithCallerScope,
  runWithRequestCaller,
} from "./auth/caller-scope";
import { readAccessTokenCookie } from "./auth/cookies/access-token-cookie";
import { hasAuthRateLimit } from "./auth/handlers/router";
import type { SanitizedNextlyConfig } from "./collections/config/define-config";
import {
  isSampleContentPath,
  sampleContentNotShipped,
} from "./database/seeders/sample-content";
import { withTransactionBoundsDefault } from "./database/transaction-bounds";
import { container } from "./di/container";
import { handleEmailDeliveryRequest } from "./dispatcher/handlers/email-dispatcher";
import {
  roleChangeCallerFor,
  runAsRoleChangeCaller,
} from "./domains/auth/services/role-change-caller";
import { recordIfServerError } from "./domains/health/server-errors";
import {
  appLocalization,
  withCurrentLanguages,
} from "./domains/i18n/configured-locales";
import { offerSiteUsage } from "./domains/usage-data/after-response";
import { NextlyError } from "./errors/nextly-error";
import { retryAfterHeader } from "./errors/retry-after";
import {
  currentFlattenedErrors,
  logFlattenedErrors,
  withSideEffectWarnings,
} from "./hooks/side-effect-warnings";
import { createCorsMiddleware } from "./middleware/cors";
import { defaultRestCallerReaders } from "./middleware/rest-callers";
import {
  openRestLimitGate,
  runWithRestLimitGate,
  type RestLimitTarget,
} from "./middleware/rest-limit-gate";
import { createRestLimits, restLimitCounts } from "./middleware/rest-limits";
import { createSecurityHeadersMiddleware } from "./middleware/security-headers";
import { pluginsBeforeBoot } from "./plugins/allowed-parts";
import { assertDocumentSurfaces } from "./plugins/document-surfaces";
import { pluginConsentFromConfig } from "./plugins/plugin-consent";
import { rewrittenRequest } from "./plugins/proxy/rewritten-request";
import { assertNoRemovedWidgetKeys } from "./plugins/removed-widget-keys";
import { assertClientConfigs } from "./plugins/validate-client-config";
import { assertDocumentViews } from "./plugins/validate-document-views";
import {
  parseRestRoute,
  isPublicEndpoint,
  requiresAuthOnly,
  handleAuthRequest,
  getDispatcher,
  ensureServicesInitialized,
  setHandlerConfig,
} from "./route-handler";
import {
  answerConditional,
  markConditional,
} from "./route-handler/metadata-etag";
import {
  handleAdminMetaWorkspaceRequest,
  handleAdminMetaRequest,
  handleAdminMetaSidebarGroups,
} from "./route-handler/request/admin-meta";
import {
  servesVisitor,
  resolveAuthorization,
  needsResolvedRoles,
} from "./route-handler/request/authorization";
import {
  isDevServerRuntime,
  devReloadStream,
  widgetPreviewsRead,
} from "./route-handler/request/dev-reads";
import {
  handleApiKeyRequest,
  handleLanguagesRequest,
  handleGeneralSettingsRequest,
  handleUsageDataRequest,
  handleAIAccessRequest,
  handlePluginSuperAdminEmailsRequest,
  handleEnvironmentRequest,
  handleDashboardRequest,
  handleDocumentLockRequest,
  handleTranslationsRequest,
  handleNoticesRequest,
  handleAIRequest,
  handleSchemaRequest,
} from "./route-handler/request/direct-dispatch";
import {
  reachPluginRoute,
  withinBuiltInLimit,
  mayReachPluginRoute,
} from "./route-handler/request/plugin-routes";
import {
  refuseRequest,
  refuseKeyWithoutIdentityGrant,
  gateRuleCouldNotRun,
  refuseCrossSiteIdentityWrite,
  SESSION_PRIVATE_METHODS,
} from "./route-handler/request/refusals";
import {
  stripReservedIdentityParams,
  requestCallerFor,
} from "./route-handler/request/request-caller";
import {
  applyGlobalDateFormatting,
  privateToSignedIn,
} from "./route-handler/request/responses";
import {
  builtInRouteBody,
  claimForBuiltIn,
} from "./route-handler/request/session-write-checks";
import {
  bumpSchemaVersion,
  servedSchemaVersion,
} from "./route-handler/schema-version";
import { handleStartupRequest } from "./route-handler/startup-request";
import { handleWebhookRequest } from "./route-handler/webhook-dispatch";
import { registerNextCacheRevalidator } from "./runtime/cache/register";
import type { CollectionsHandler } from "./services/collections-handler";
import { builderRefusal, isBuilderRoute } from "./shared/builder-access";
import { datesFormatted } from "./shared/lib/dates-formatted";

export { _applyGlobalDateFormattingForTest } from "./route-handler/request/responses";

export {
  COLLECTION_ENTRY_METHODS,
  SINGLE_DOCUMENT_METHODS,
  _needsResolvedRolesForTest,
  _resolveAuthorizationForTest,
} from "./route-handler/request/authorization";

export {
  _requestCallerForTest,
  _stripReservedIdentityParamsForTest,
} from "./route-handler/request/request-caller";

export {
  _handleAdminMetaRequestForTest,
  _handleAdminMetaSidebarGroupsForTest,
} from "./route-handler/request/admin-meta";

// ============================================================================
// Schema Version Header
// ============================================================================

// The schema version this copy serves lives in `route-handler/schema-version`,
// so the collection dispatcher marks a schema apply without loading this
// module. Re-exported here for `nextly/runtime`.
export { bumpSchemaVersion };

// Re-exported from its neutral home so the dispatchers that import it from
// here keep working, while the plugin-route dispatch can reach the values
// without importing this module and closing a cycle.
export { withSessionCacheHeaders };

/**
 * Services whose handlers own their auth and body parsing and therefore return
 * before the shared dispatcher path. Kept beside those branches: a service
 * added there without being added here silently loses cold-boot initialisation.
 * Exported, read-only, for a check over every operation a request reaches.
 */
export const DIRECT_DISPATCH_SERVICES: ReadonlySet<string> = new Set<string>([
  "apiKeys",
  "files",
  "webhooks",
  "releases",
  "workflows",
  "notices",
  "ai",
  "jobs",
  "generalSettings",
  // The usage-data switch (`/api/usage-data`).
  "usageData",
  // The AI access setting (`/api/ai-access`).
  "aiAccess",
  // The emails plugins may send the owners (`/api/plugin-super-admin-emails`).
  "pluginSuperAdminEmails",
  // Whether the site is held (`/api/environment/held`).
  "environment",
  "languages",
  "previewLinks",
  "previewUrl",
  // The command line's sign-in and a person's list of their sign-ins.
  "cliSignIn",
  // The approval page's read and decision (`/api/approvals/:id`).
  "approvalPage",
  "dashboard",
  "documentLock",
  "translations",
  "schema",
  "contentEvents",
  "scheduledWork",
  "activityLogRead",
  "rolesScreen",
  // The signed-in person's own preferences (`/api/me/preferences`).
  "mePreferences",
  // The signed-in person's own recent items (`/api/me/recent`).
  "meRecent",
  // Deleted entries; its handler authenticates, the service decides access.
  "trash",
  // The Email hub's Activity reads (`/api/email-deliveries`).
  "email",
]);

// ============================================================================
// Service Request Handler
// ============================================================================

/**
 * Handle service requests with authentication and authorization
 */
/** Serves one REST request with one language list from start to end (`withCurrentLanguages`). */
function handleServiceRequest(
  req: Request,
  params: string[],
  httpMethod: string
): Promise<Response> {
  return withCurrentLanguages(() =>
    serveServiceRequest(req, params, httpMethod)
  );
}

async function serveServiceRequest(
  req: Request,
  params: string[],
  httpMethod: string
): Promise<Response> {
  // Extract search parameters from the request URL
  const url = new URL(req.url);
  const searchParams = url.searchParams;

  // Plugin-contributed routes (D25), namespaced under /plugins/<name>. They own
  // their secure-by-default auth (D28) and are matched BEFORE the built-in REST
  // router (which would 400 on these paths). The verb wrappers' withSecurity()
  // already applies CORS/rate-limit/headers around this.
  const requestPath = "/" + params.join("/");
  const namespacedAnswer = await reachPluginRoute(
    req,
    httpMethod,
    requestPath,
    "plugin"
  );
  if (namespacedAnswer) return namespacedAnswer;

  const { service, operation, method, routeParams } = parseRestRoute(
    params,
    httpMethod,
    searchParams
  );
  // Whether the PATH names one entry. The parsed parameters also carry the
  // query, so a list request with `?entryId=` would otherwise read as naming
  // one; parsed without its query, only a route that names one has an id.
  const entryInPath =
    parseRestRoute(params, httpMethod).routeParams?.entryId !== undefined;

  if (!service || !operation || !method) {
    // Only now. A plugin may claim a top-level path, and this is the point at
    // which the built-in router has said it serves nothing there. Asking
    // earlier would let a plugin answer for `/collections` or `/auth` by
    // declaring the path first, so the ordering IS the guard: there is no list
    // of reserved prefixes to keep in step with the routes core adds later,
    // because core's own answer always comes first.
    // Root routes are consulted for boot HERE too, not alongside the namespaced
    // pass above. Asked earlier, a plugin declaring `/collections/:id` would run
    // database and plugin startup for every anonymous request to core's own
    // `/collections` -- a path it never gets to answer, since this branch is
    // reached only once the built-in router has said it serves nothing.
    const rootAnswer = await reachPluginRoute(
      req,
      httpMethod,
      requestPath,
      "root"
    );
    if (rootAnswer) return rootAnswer;

    // The project's sample-content route, where the project ships none: a
    // missing route, which the setup card's probe reads as "no sample
    // content", rather than a malformed one.
    if (isSampleContentPath(params)) {
      return withinBuiltInLimit(req, () =>
        Promise.resolve(sampleContentNotShipped(req))
      );
    }

    return withinBuiltInLimit(req, () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error:
              "Invalid REST route format. Check supported endpoints: /api/users, /api/roles, /api/permissions",
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );
  }

  // The built-in router serves this request, so its claim holds before any
  // work and before any branch below: the REST limit, the origin of a write
  // the session cookie authenticates, and a JSON body for a route that reads
  // one (`route-handler/request/session-write-checks`). Asked here, after the
  // parse, so every route the router serves is asked it without being named.
  const refusedBuiltIn = await claimForBuiltIn(
    req,
    builtInRouteBody(service, method)
  );
  if (refusedBuiltIn) return refusedBuiltIn;

  // The builder writes DDL straight to the live database, so it is off in
  // production whatever the configuration says, and off wherever showBuilder
  // is false. Refuse its routes here, at the one point every dispatched
  // request passes through — hiding the navigation would still leave these
  // reachable by URL. Entry CRUD is untouched, and boot-time code-first sync
  // goes through the registry services, not this dispatcher.
  //
  // Returned rather than thrown: this runs outside the dispatcher's
  // NextlyError-to-response mapping, so a throw would surface as a 500.
  const builderRefused = isBuilderRoute(service, method)
    ? builderRefusal(`${service}.${method}`)
    : null;
  if (builderRefused) {
    const err = builderRefused;
    const requestId = readOrGenerateRequestId(req);
    return new Response(
      JSON.stringify({ error: err.toResponseJSON(requestId) }),
      {
        status: err.statusCode,
        headers: {
          "content-type": "application/problem+json",
          "x-request-id": requestId,
        },
      }
    );
  }

  // The direct-dispatch handlers below resolve their own services through
  // `getCachedNextly()`, which does not boot anything — it throws when nothing
  // has initialised yet. Ordinary REST requests are saved by `getDispatcher()`
  // further down, but these branches return before reaching it, so an app that
  // cold-boots through `createDynamicHandlers({ config })` with no
  // instrumentation would fail its first request to any of them.
  //
  // Scoped to those services rather than run unconditionally: everything else
  // passes through the authorization block below first, and initialising ahead
  // of it would let an unauthenticated request connect the database and run
  // startup work before being turned away with a 401.
  //
  // Deferred again until the request at least presents a credential. Both
  // credential sources are read without touching the container
  // (`readAccessTokenCookie` is a cookie parse, `authorization` a header read),
  // and a request carrying neither is refused by the handler's own auth without
  // ever resolving a service — so booting for it would hand unauthenticated
  // traffic a cold start it could not otherwise cause. A credential that turns
  // out to be invalid still boots, which only costs the warm-up a valid request
  // would have caused anyway.
  if (
    service !== undefined &&
    DIRECT_DISPATCH_SERVICES.has(service) &&
    (req.headers.get("authorization") !== null ||
      readAccessTokenCookie(req) !== null)
  ) {
    await ensureServicesInitialized();
  }

  // ==================== API KEYS DIRECT DISPATCH ====================
  // API key handlers own their auth + body parsing. Intercepting here (before
  // req.text() is called below) ensures the body stream is still available.
  if (service === "apiKeys") {
    return handleApiKeyRequest(req, method, routeParams);
  }

  // ==================== WEBHOOKS DIRECT DISPATCH ====================
  // Same reasoning as API keys: the handlers own their auth + body parsing, so
  // this must stay above the req.text() below or the body stream is consumed
  // before they can read it.
  if (service === "webhooks") {
    return handleWebhookRequest(req, method, routeParams);
  }

  // ==================== CONTENT RELEASES DIRECT DISPATCH ====================
  // Beside the handlers above and for the same reason: it owns its auth and
  // parses its own JSON, so it must stay above the shared body read below or
  // the stream reaches it consumed.
  if (service === "releases") {
    return handleReleaseRequest(req, method, routeParams);
  }

  // ==================== WORKFLOWS DIRECT DISPATCH ====================
  // Review state, steps, assignments and a workflow's settings. Beside releases and for the same
  // reason: the handler owns its auth and parses its own JSON, so it stays above the shared body
  // read below. The route's params carry the workflow a settings route names.
  if (service === "workflows") {
    return handleWorkflowRequest(req, method, routeParams);
  }

  // ==================== CONTENT EVENTS BY SUBJECT ====================
  // A subject's events read by subject (a release's, or a deleted
  // document's). The handler owns its authorization.
  if (service === "contentEvents") {
    return handleContentEventsRequest(req);
  }

  // ==================== SCHEDULED WORK ====================
  // Whether scheduled work is running, answered by who asks. The handler
  // owns its authorization.
  if (service === "scheduledWork") {
    return handleScheduledWorkRequest(req);
  }

  // ==================== ACTIVITY LOG ====================
  // The Activity log's list, one row and its filters. The handler owns its
  // authorization and dispatches on the parsed method. Loaded when the log is
  // read, not with this module: every route would otherwise load the log's
  // access rules and readers at boot.
  if (service === "activityLogRead") {
    const { handleActivityLogRequest } = await import("./api/activity-log");
    return handleActivityLogRequest(req, method ?? "", routeParams ?? {});
  }

  // ==================== TRASH ====================
  // Deleted entries. Matched by method name both ways, so a name the parser
  // gets wrong fails rather than falling into the removal.
  if (service === "trash") {
    if (method === "listTrash") return listTrashRoute(req);
    if (method === "restoreFromTrash") return restoreFromTrashRoute(req);
    if (method === "emptyTrash") return emptyTrashRoute(req);
    throw NextlyError.notFound({
      message: `Unknown trash operation: ${method}`,
      logContext: { service: "trash", method },
    });
  }

  // ==================== JOBS DIRECT DISPATCH ====================
  // Beside the webhook drain and for the same reason: the handler owns its own
  // authorization, and it must stay above the shared body read below.
  if (service === "jobs") {
    // Branch on the parsed method rather than the HTTP verb: the trigger
    // accepts GET as well, so a verb test would send a list request to the
    // runner and drain the queue as a side effect of reading it.
    // Matched explicitly, both ways. A ternary would make the SIDE-EFFECTING
    // runner the default, so a jobs route added later — or a method name
    // mistyped in the parser — would drain the queue instead of failing. The
    // dangerous operation must never be what an unrecognised name falls into.
    if (method === "listJobs") return listJobsRoute(req);
    if (method === "runJobs") return runJobsRoute(req);
    // A person's Retry or Cancel on one job, named by the path. Imported when
    // asked for: the rule brings the access decision's graph, which no other
    // jobs route needs.
    if (method === "retryJob" || method === "cancelJob") {
      const { jobActionRoute } = await import("./api/jobs-action-route");
      return jobActionRoute(method, routeParams?.jobId ?? "")(req);
    }
    // The "Email system alerts" setting. Imported when asked for, as the
    // person actions are.
    if (method === "readAlertEmails" || method === "changeAlertEmails") {
      const { getSystemAlertEmails, updateSystemAlertEmails } = await import(
        "./api/system-alert-emails"
      );
      return method === "readAlertEmails"
        ? getSystemAlertEmails(req)
        : updateSystemAlertEmails(req);
    }
    throw NextlyError.notFound({
      message: `Unknown jobs operation: ${method}`,
      logContext: { service: "jobs", method },
    });
  }

  // ==================== EMAIL DELIVERIES DIRECT DISPATCH ====================
  // The Email hub's Activity reads. The handler asks `read-email-deliveries`
  // itself, from the system read policy, and reads its filters from the URL.
  if (service === "email") {
    return handleEmailDeliveryRequest(req, method, routeParams);
  }

  // ==================== PREVIEW LINKS DIRECT DISPATCH ====================
  // Above the body read below, like the handlers beside it: these parse their
  // own JSON, and a consumed stream would reach them empty.
  if (service === "previewLinks") {
    // Named per method, with minting the one an unrecognised name would NOT
    // fall into by accident: each is matched exactly, and anything else is
    // not found.
    if (method === "listPreviewLinks") return listPreviewLinks(req);
    if (method === "revokePreviewLink") {
      return revokePreviewLink(req, routeParams ?? {});
    }
    if (method === "revokePreviewLinks") return revokePreviewLinks(req);
    if (method === "mintPreviewLink") return mintPreviewLink(req);
    throw NextlyError.notFound({
      message: `Unknown preview-links operation: ${method}`,
      logContext: { service: "previewLinks", method },
    });
  }

  // ==================== PREVIEW URL DIRECT DISPATCH ====================
  // Beside the handlers above and for the same reason: it parses its own JSON,
  // and the shared body read below would leave the stream empty.
  if (service === "previewUrl") {
    return resolveEntryPreviewUrl(req);
  }

  // ==================== CLI SIGN-IN DIRECT DISPATCH ====================
  // The command line's sign-in (@experimental): its handlers own their auth,
  // a session for the approval pages and the command line's own secret for
  // the rest, and parse their own JSON. The handler boots the site itself.
  if (service === "cliSignIn") {
    return handleCliSignInRequest(req, method, routeParams);
  }

  // ==================== APPROVAL PAGE DIRECT DISPATCH ====================
  // The approval page's read and decision (@experimental): a session only,
  // owned by its handlers, which parse their own JSON. Its own branch, never
  // the command door's, so no bearer reaches a decision by its path. Loaded
  // when asked: the runner reaches the Direct API and the operation list.
  if (service === "approvalPage") {
    const { handleApprovalPageRequest } = await import(
      "./api/approvals/page-wiring"
    );
    return handleApprovalPageRequest(req, method ?? "", routeParams);
  }

  // ==================== LANGUAGES DIRECT DISPATCH ====================
  if (service === "languages") {
    return handleLanguagesRequest(req, httpMethod);
  }

  // ==================== GENERAL SETTINGS DIRECT DISPATCH ====================
  if (service === "generalSettings") {
    return handleGeneralSettingsRequest(req, httpMethod);
  }

  // ==================== USAGE DATA DIRECT DISPATCH ====================
  if (service === "usageData") {
    return handleUsageDataRequest(req, httpMethod, method);
  }

  // ==================== AI ACCESS DIRECT DISPATCH ====================
  // Owns its auth and its body, and takes its two verbs only.
  if (service === "aiAccess") {
    return handleAIAccessRequest(req, httpMethod, method);
  }

  // ============ PLUGIN EMAILS TO OWNERS DIRECT DISPATCH ============
  // Owns its auth and its body, and takes its two verbs only.
  if (service === "pluginSuperAdminEmails") {
    return handlePluginSuperAdminEmailsRequest(req, httpMethod);
  }

  // ==================== ENVIRONMENT DIRECT DISPATCH ====================
  // The held banner's answer and Settings › Environments; each route owns its
  // auth (`api/environment-held`, `api/environment-settings`).
  if (service === "environment") {
    return handleEnvironmentRequest(req, httpMethod, method, routeParams);
  }

  // ==================== DASHBOARD DIRECT DISPATCH ====================
  // Dashboard handlers own their auth (requireAuthentication). Intercepting
  // here keeps the pattern consistent with API keys and general settings; the
  // GET endpoints have no body, and postWidgetQuery and putWidgetLayout read
  // their own via req.json() before anything else touches the stream.
  if (service === "dashboard") {
    return handleDashboardRequest(req, method);
  }

  // ==================== DOCUMENT LOCK DIRECT DISPATCH ====================
  // Owns its auth (requireAuthentication) and reads its own body, so it
  // intercepts here for the same reason dashboard does: before `req.text()`,
  // which the read has no body for.
  if (service === "documentLock") {
    return handleDocumentLockRequest(req, method);
  }

  // A collection's private files: the handler recognises staff and the
  // signed-in people the collection names, and boots the app itself.
  if (service === "files") {
    return handleFileRoute(req, method, routeParams ?? {});
  }

  // ==================== TRANSLATIONS DIRECT DISPATCH ====================
  // Owns its auth (requireAuthentication) and is read-only, so it intercepts
  // here for the same reason dashboard does: before `req.text()`, which a GET
  // has no body for.
  if (service === "translations") {
    return handleTranslationsRequest(req, method);
  }

  // ==================== NOTICES DIRECT DISPATCH ====================
  // Owns its auth (requireAuthentication, refusing API keys) and reads its own
  // body, so it intercepts before `req.text()` for the reason dashboard does.
  if (service === "notices") {
    return handleNoticesRequest(req, method);
  }

  // ==================== AI DIRECT DISPATCH ====================
  // Owns its auth (requireAuthentication) and is read-only, so it intercepts
  // before `req.text()`, as notices does.
  if (service === "ai") {
    return handleAIRequest(req, method);
  }

  // ==================== SCHEMA DIRECT DISPATCH (F10 PR 4) ====================
  // Schema-journal handler owns its auth (requireAuthentication +
  // super-admin gate). Read-only GET — no body to consume.
  if (service === "schema") {
    return handleSchemaRequest(req, method);
  }

  // ==================== ROLES SCREEN DIRECT DISPATCH ====================
  // Each handler owns its auth: the listing asks the `read-roles` permission
  // the roles list asks; the change of a collection's closed-to-super-admin
  // mark asks a super-admin's session, the site's origin and their password,
  // and reads its own body.
  if (service === "rolesScreen") {
    return method === "setClosedToSuperAdmin"
      ? setClosedToSuperAdmin(req)
      : getRolesScreen(req);
  }

  // ==================== MY PREFERENCES DIRECT DISPATCH ====================
  // The handler signs the person in and refuses an API key itself, and the
  // change reads its own bounded body, so it intercepts before `req.text()`
  // and before the `/me` routes' gate, as the roles screen does.
  if (service === "mePreferences") {
    return method === "patchMyPreferences"
      ? patchMyPreferences(req)
      : getMyPreferences(req);
  }
  // The person's recent items, answered the same way and for the same
  // reasons: the handler signs the person in, refuses an API key, and reads
  // its own bounded body.
  if (service === "meRecent") {
    return method === "postMyRecentItem"
      ? postMyRecentItem(req)
      : getMyRecentItems(req);
  }

  // ==================== AUTHENTICATION & AUTHORIZATION ====================
  // Check if endpoint is public
  const isPublic = isPublicEndpoint(service, method);

  let authorizedUser: AuthContext | undefined;

  if (!isPublic) {
    // Check if this is /api/me endpoint - requires auth only
    if (params[0] === "me") {
      const authResult = await requireAuthentication(req);
      if (isErrorResponse(authResult)) {
        return refuseRequest(req, method, authResult);
      }
      // Add user ID to route params for /api/me endpoints
      if (routeParams) {
        routeParams.userId = authResult.userId;
      }
      const keyRefusal = await refuseKeyWithoutIdentityGrant(
        req,
        service,
        method,
        authResult
      );
      if (keyRefusal) return keyRefusal;
      authorizedUser = authResult;
    }
    // Check if endpoint requires auth only (no specific permission)
    else if (requiresAuthOnly(service, method)) {
      const authResult = await requireAuthentication(req);
      if (isErrorResponse(authResult)) {
        return refuseRequest(req, method, authResult);
      }
      authorizedUser = authResult;
    }
    // Require specific permission based on service/method/operation
    else {
      // A request carrying no credential to a route that serves visitors is
      // judged by the Public role, which is read through the app's services,
      // so they are initialised before it is judged, as `getDispatcher()`
      // would only do after. A route that serves no visitor still refuses
      // such a request before anything boots.
      if (servesVisitor(service, method) && carriesNoCredential(req)) {
        await ensureServicesInitialized();
      }
      let authResult: Awaited<ReturnType<typeof resolveAuthorization>>;
      try {
        authResult = await resolveAuthorization(
          req,
          service,
          method,
          operation,
          routeParams,
          httpMethod,
          entryInPath
        );
      } catch (error) {
        return gateRuleCouldNotRun(req, error);
      }
      if (isErrorResponse(authResult)) {
        return refuseRequest(req, method, authResult);
      }
      // `null` is a visitor the gate admitted: dispatched with no caller, so
      // the service judges it as the visitor it is.
      authorizedUser = authResult ?? undefined;
    }
  }

  const crossSite = refuseCrossSiteIdentityWrite(
    req,
    service,
    httpMethod,
    authorizedUser
  );
  if (crossSite) return crossSite;

  // ==================== PARSE REQUEST BODY ====================
  let body: unknown = undefined;
  if (httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH") {
    try {
      const text = await req.text();
      if (text) {
        body = JSON.parse(text);
      }
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON in request body" }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
  }

  // Who may give super-admin authority, and removing the last active
  // super-admin, are both decided by the role and user services themselves,
  // so they hold for every path. The caller they judge is pinned around the
  // dispatch below.

  // ==================== DISPATCH REQUEST ====================
  // The caller travels in request context, never in route params, which a
  // query string also fills. Handlers read it to pass the user into service
  // calls and hook contexts; without it activity-log hooks have no user.
  stripReservedIdentityParams(routeParams);
  const caller = await requestCallerFor(
    authorizedUser,
    needsResolvedRoles(service, method, httpMethod)
  );

  const dispatchRequest: DispatchRequest = {
    service,
    operation,
    method,
    params: routeParams,
    body,
    request: req, // Pass request for accessing headers (IP, user-agent, etc.)
  };

  const dispatcher = await getDispatcher();
  // The key's own scope is pinned for the whole dispatch rather than serialized
  // into route params beside it. The params carry strings, so the scope written
  // there was a lossy copy: it held the stored permission slugs and neither the
  // caller's roles nor the permission rows a rule's list is built from, and
  // every gate underneath that read it judged the key on a scope
  // missing most of itself. Pinning hands the same object to all of them, and a
  // field added to the scope later reaches them without a second edit here.
  const result = await runWithCallerScope(
    authorizedUser?.authMethod === "api-key"
      ? apiKeyScopeFrom(authorizedUser)
      : undefined,
    () =>
      runWithRequestCaller(caller, () =>
        runAsRoleChangeCaller(roleChangeCallerFor(authorizedUser), () =>
          dispatcher.dispatch(dispatchRequest)
        )
      )
  );

  if (result.status === 204 || result.status === 205 || result.status === 304) {
    return new Response(null, { status: result.status });
  }

  // Build response headers with schema version for cross-flow notification.
  // Admin UI reads this header to detect external schema changes.
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // Asked after the dispatch, so a schema apply this request made is the
  // version its response carries.
  const schemaVersion = await servedSchemaVersion();
  if (schemaVersion !== undefined) {
    headers["X-Nextly-Schema-Version"] = String(schemaVersion);
  }

  //
  //   { error: { code, message, messageKey?, data?, requestId } }
  //
  // Pre-Phase-4 the dispatcher emitted plural { errors: [...] } and
  // parseApiError on the admin client only read singular `error`,
  // silently degrading to "Unexpected response from server." See spec §6.4.
  //
  // The original NextlyError flows through DispatchResult.error
  // (propagated, not stringified), so we can rebuild the response
  // with the correct status, code, publicData, and headers (Retry-After
  // for rate limits, X-Request-Id always).
  if (!result.success) {
    const requestId = readOrGenerateRequestId(req);
    // The dispatcher (post-Phase-4) always sets `error` to a NextlyError
    // when `success` is false. The fallback covers a paranoid corner.
    const nextlyErr = NextlyError.is(result.error)
      ? result.error
      : NextlyError.internal();

    // Phase 4 follow-up (post-merge): emit an operator-facing log line
    // mirroring withErrorHandler's pattern (api/with-error-handler.ts).
    // Without this, dispatcher errors leave nothing in the terminal
    // beyond `PATCH ... 500`, making 5xx triage essentially impossible.
    // Skip logging for benign expected errors (NOT_FOUND, RATE_LIMITED,
    // AUTH_REQUIRED) so the log doesn't get flooded by unauth probes.
    const benignCodes = new Set(["NOT_FOUND", "RATE_LIMITED", "AUTH_REQUIRED"]);
    if (!benignCodes.has(String(nextlyErr.code))) {
      try {
        // Lazy-import the logger to avoid pulling it onto the cold path
        // for paths that never error.
        const { getNextlyLogger } = await import("./observability/logger");
        getNextlyLogger().error({
          kind: "dispatcher-error",
          ...nextlyErr.toLogJSON(requestId),
          route: new URL(req.url).pathname,
          method: req.method,
          service: dispatchRequest.service,
          operation: dispatchRequest.operation,
          dispatchMethod: dispatchRequest.method,
        });
      } catch {
        // If the logger itself throws, swallow; we still want to emit
        // the user-facing error response below.
      }
    }

    const errorHeaders: Record<string, string> = {
      "content-type": "application/problem+json",
      "x-request-id": requestId,
    };
    if (schemaVersion !== undefined) {
      errorHeaders["X-Nextly-Schema-Version"] = String(schemaVersion);
    }
    // Any error carrying a retry hint: RATE_LIMITED, DATABASE_BUSY.
    Object.assign(errorHeaders, retryAfterHeader(nextlyErr));
    // A REFUSAL from a session-private read must not be cacheable either. The
    // success path already carries these headers, but a shared cache holding
    // the 404 this produces would replay it to a caller the gate WOULD have
    // allowed -- hiding their own recovery point rather than exposing anyone
    // else's. The failure direction is availability, and it is the one a
    // success-only fix leaves open.
    if (SESSION_PRIVATE_METHODS.has(method)) {
      return withSessionCacheHeaders(
        new Response(
          JSON.stringify({ error: nextlyErr.toResponseJSON(requestId) }),
          { status: nextlyErr.statusCode, headers: errorHeaders }
        )
      );
    }
    return new Response(
      JSON.stringify({ error: nextlyErr.toResponseJSON(requestId) }),
      {
        status: nextlyErr.statusCode,
        headers: errorHeaders,
      }
    );
  }

  // Phase 4: dispatcher handlers migrated via respondX helpers return
  // a Response directly (body + status + content-type already set).
  // Just attach the schema-version header (and any other route-level
  // metadata) and return it.
  if (result.data instanceof Response) {
    const response = result.data;
    if (schemaVersion !== undefined) {
      response.headers.set("X-Nextly-Schema-Version", String(schemaVersion));
    }
    // A metadata read's answer, tagged by its body at the boundary, which
    // answers "unchanged" to a caller already holding it.
    markConditional(service, method, response);
    return response;
  }

  // Legacy path for unmigrated handlers :
  // wrap whatever data they returned in { data, meta }. This is
  // gone after the migration is complete and `respondX` is the only
  // way to build a body in the dispatcher path.
  const successBody: Record<string, unknown> = { data: result.data };
  if (result.meta !== undefined) {
    successBody.meta = result.meta;
  }
  const legacy = new Response(JSON.stringify(successBody), {
    status: result.status,
    headers,
  });
  // As on the migrated path above.
  markConditional(service, method, legacy);
  return legacy;
}

// ============================================================================
// CRUD Handler Wrappers
// ============================================================================

async function handleGet(req: Request, params: string[]): Promise<Response> {
  // Matched before the bare `admin-meta` branch, which would otherwise answer
  // for every path beneath it and serve the public payload from the
  // authenticated route's URL.
  // Each branch the built-in router answers before `handleServiceRequest`
  // passes the REST limit first, as that function's own routes do.
  if (params[0] === "admin-meta" && params[1] === "workspace") {
    return withinBuiltInLimit(req, () => handleAdminMetaWorkspaceRequest(req));
  }
  // One plugin's panel numbers, for the signed-in reader: matched here for the
  // same reason, before the public payload's branch.
  if (
    params.length === 2 &&
    params[0] === "admin-meta" &&
    params[1] === "plugin-panel-numbers"
  ) {
    return withinBuiltInLimit(req, () => getPluginPanelNumbers(req));
  }
  // The signed-in reader's content types, internal ones left out: matched here
  // for the same reason, before the public payload's branch.
  if (
    params.length === 2 &&
    params[0] === "admin-meta" &&
    params[1] === "content-menu"
  ) {
    return withinBuiltInLimit(req, () => getContentMenu(req));
  }
  // The admin's search of entries and Singles by title, for a person's
  // session only: the handler signs the person in and refuses an API key
  // itself, so it is matched here, before the gate, as the content menu is.
  if (
    params.length === 1 &&
    params[0] === "admin-search" &&
    req.method === "GET"
  ) {
    // One language list from start to end, as every REST read: the search
    // reads titles in the site's default language as it is now.
    return withinBuiltInLimit(req, () =>
      withCurrentLanguages(() => getAdminSearch(req))
    );
  }
  if (params[0] === "admin-meta") {
    return withinBuiltInLimit(req, () => handleAdminMetaRequest());
  }
  if (params[0] === "dev-reload" && isDevServerRuntime()) {
    return withinBuiltInLimit(req, () => devReloadStream());
  }
  if (isWidgetPreviewsPath(params) && isDevServerRuntime()) {
    return withinBuiltInLimit(req, () => widgetPreviewsRead(req));
  }
  return handleServiceRequest(req, params, "GET");
}

/**
 * Whether the path is exactly `/_dev/widget-previews`, nothing beneath it.
 * Under `_dev`, the first segment kept for development-only endpoints, which
 * a plugin's root route can never claim (`root-mount-reach`).
 */
function isWidgetPreviewsPath(params: string[]): boolean {
  return (
    params.length === 2 &&
    params[0] === "_dev" &&
    params[1] === "widget-previews"
  );
}

async function handlePost(req: Request, params: string[]) {
  return handleServiceRequest(req, params, "POST");
}

async function handlePut(req: Request, params: string[]) {
  return handleServiceRequest(req, params, "PUT");
}

async function handlePatch(req: Request, params: string[]) {
  // A write the built-in router answers before its route table: its claim
  // holds as every routed write's does, its body read as JSON.
  if (params[0] === "admin-meta" && params[1] === "sidebar-groups") {
    return withinBuiltInLimit(
      req,
      () => handleAdminMetaSidebarGroups(req),
      "json"
    );
  }
  return handleServiceRequest(req, params, "PATCH");
}

async function handleDelete(req: Request, params: string[]) {
  return handleServiceRequest(req, params, "DELETE");
}

// ============================================================================
// Route Detection
// ============================================================================

function isAuthRoute(params: string[]) {
  return params.length > 0 && params[0] === "auth";
}

/**
 * Whether the request is for the command door: `/command` and every path
 * beneath it, whatever the verb (`api/command-door/route`).
 */
function isCommandDoorRoute(params: string[]) {
  return params[0] === "command";
}

/** The methods that only read, after which no milestone can have passed. */
const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

// ============================================================================
// Public API
// ============================================================================

/**
 * Create dynamic HTTP method handlers for Next.js API routes.
 *
 * Pass your nextly config so that plugins (and their collections) are
 * registered automatically on first request. Without a config, services
 * are initialized with default settings only.
 *
 * @param options - Optional configuration
 * @param options.config - The nextly config object (from `defineConfig()`)
 * @returns Object with handlers for GET, POST, PUT, PATCH, DELETE, OPTIONS
 *
 * @example
 * ```typescript
 * import { createDynamicHandlers } from 'nextly';
 * import nextlyConfig from '../../../nextly.config';
 *
 * const handlers = createDynamicHandlers({ config: nextlyConfig });
 * export const { GET, POST, PUT, PATCH, DELETE, OPTIONS } = handlers;
 * ```
 */
export function createDynamicHandlers(options?: {
  config?: SanitizedNextlyConfig;
}) {
  // Store the config so ensureServicesInitialized() can use it
  if (options?.config) {
    // Before the config is stored, so no request can be served against a
    // plugin whose `clientConfig` cannot be delivered. `resolvePlugins` runs
    // the same check, but service initialisation is lazy and `/api/admin-meta`
    // is served WITHOUT it — so on an admin's first request that check has not
    // happened yet, and the failure would land on the branding response
    // instead of at startup. This module runs when the route file is imported,
    // which is the earliest deterministic point the config exists.
    //
    // Read, as every reader before a boot reads them, with the optional parts
    // the app lists each plugin for: a route of such a part must be found by
    // the first request for it, which is what boots the app to serve it.
    const plugins = pluginsBeforeBoot(
      options.config.plugins ?? [],
      pluginConsentFromConfig(options.config)
    );
    assertClientConfigs(plugins);
    // And a plugin still adding widgets through a key Nextly no longer reads,
    // refused at the same point and for the same reason.
    assertNoRemovedWidgetKeys(plugins);
    // And the document views: two screens claiming one address on one
    // document would leave the admin drawing whichever it reached first.
    assertDocumentViews(plugins);
    // And the document actions and panel sections, refused here for the
    // same reason.
    assertDocumentSurfaces(plugins);
    setHandlerConfig(options.config, plugins);
  }

  // Enable Next cache-tag revalidation: every content write now busts the tags
  // a read carries (see `nextly/runtime` `nextlyTags` / `cachedFind`). Runs here
  // because this is the app's Next entry point; idempotent and safe to omit for
  // a non-Next runtime (the write path just no-ops the flush).
  registerNextCacheRevalidator();

  // --- Security middleware (created once at init time, not per-request) ---
  const securityConfig = options?.config?.security;
  const applySecurityHeaders = createSecurityHeadersMiddleware(
    securityConfig?.headers
  );
  const cors = createCorsMiddleware(securityConfig?.cors);

  // --- Rate limiting middleware ---
  // Read from sanitized config (rateLimit is populated by defineConfig() with
  // defaults when the user does not explicitly set `enabled: false`).
  const rateLimitConfig = options?.config?.rateLimit as
    | Parameters<typeof createRestLimits>[0]
    | undefined;
  // The default keyGenerator needs the trust-proxy settings so it
  // can resolve a real client IP rather than blindly trusting
  // X-Forwarded-For. Inject from `security.trustProxy` +
  // TRUSTED_PROXY_IPS env unless the user supplied an override.
  const trustedProxyIpsFromEnv = (process.env.TRUSTED_PROXY_IPS ?? "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
  // The readers can start services, so a request presenting an API key is
  // classified by that key on a cold worker too, as the route would boot for
  // it next anyway.
  const restLimits = createRestLimits(
    {
      enabled: true,
      ...(rateLimitConfig ?? {}),
      // Where core's own limits count, read per call: the services may not
      // be registered yet when the handler is built.
      store: restLimitCounts(rateLimitConfig, ensureServicesInitialized),
      trustProxy:
        rateLimitConfig?.trustProxy ?? securityConfig?.trustProxy ?? false,
      trustedProxyIps:
        rateLimitConfig?.trustedProxyIps ?? trustedProxyIpsFromEnv,
    },
    defaultRestCallerReaders(ensureServicesInitialized)
  );

  /**
   * The REST limit's target when it can be decided before routing, or
   * `null` when a plugin route may take the request and decides it.
   *
   * @param authRouted - Whether this verb sends `/auth/*` to the auth router.
   */
  function limitBeforeRouting(
    params: string[],
    method: string,
    authRouted: boolean
  ): RestLimitTarget | null {
    // Only the auth paths the auth limit judges are left to it; every other
    // `/auth/*` request is held to the REST limit like any request.
    if (authRouted && isAuthRoute(params)) {
      return hasAuthRateLimit(method, params.slice(1).join("/"))
        ? "auth"
        : "core";
    }
    return mayReachPluginRoute(method, params) ? null : "core";
  }

  /**
   * The command door's answer, for any verb and any path under `/command`,
   * or `null` for every other request. The door answers alone, under the
   * security headers and nothing else: no CORS preflight or header, whatever
   * `security.cors` allows, since no browser page may call it, and none of
   * the REST limits, since it counts its own callers. It never reads a
   * session, so the response is never one a cookie shaped.
   */
  function commandDoor(
    req: Request,
    params: string[]
  ): Promise<Response> | null {
    if (!isCommandDoorRoute(params)) return null;
    return serveCommandDoor(req, params).then(applySecurityHeaders);
  }

  /**
   * Wrap a handler with rate limiting, CORS, and security headers.
   *
   * Order:
   * 1. CORS preflight — if OPTIONS, return immediately with security headers
   * 2. Rate limit check — if exceeded, return 429 with security headers.
   *    Decided here when `limitFirst` names a target; otherwise by the
   *    plugin route or built-in branch the request reaches, before its work.
   * 3. Run the actual handler
   * 4. Apply CORS headers to the response
   * 5. Apply security headers to the response
   */
  async function withSecurity(
    req: Request,
    limitFirst: RestLimitTarget | null,
    handler: () => Promise<Response>
  ): Promise<Response> {
    // CORS preflight intercept
    const preflightResponse = cors.handlePreflight(req);
    if (preflightResponse) {
      return applySecurityHeaders(preflightResponse);
    }

    // Rate limit check — before running any handler logic
    const gate = openRestLimitGate(restLimits, req);
    const rateLimitResponse =
      limitFirst === null ? null : await gate.settle(limitFirst);
    if (rateLimitResponse) {
      const corsRateLimited = cors.applyHeaders(req, rateLimitResponse);
      return applySecurityHeaders(corsRateLimited);
    }

    // Run the handler, then layer on CORS + security headers.
    //
    // Wrapped in a side-effect warning scope because this is the one place
    // every verb converges on, and a post-commit hook failure has to reach the
    // response the client is waiting on. The response builders read the scope
    // from inside it, so nothing between here and them has to carry the
    // failures; a request whose hooks all succeed collects an empty array and
    // its body is unchanged.
    // Captured inside the scope, which closes when this returns. The dynamic
    // routes do not pass through `withErrorHandler`, so without this the
    // detail an envelope flattened on the ordinary `/api/...` surface reaches
    // the log only as the boundary's reconstruction, with neither the cause
    // nor the context the thrower attached.
    let flattenedInRequest: NextlyError[] = [];
    const { result: response } = await withSideEffectWarnings(async () => {
      try {
        // One memo of access lookups per request, so every gate, rule and
        // field rule the request reaches asks the database about its caller
        // once rather than each time.
        // And every transaction it opens held to the request bounds, so a
        // save whose process stops part way never keeps its locks for good.
        // And the key it authenticates with, the caller scope of all it runs.
        return await runForRequest(req, () =>
          runWithAccessMemo(() =>
            withTransactionBoundsDefault(() =>
              runWithRestLimitGate(gate, handler)
            )
          )
        );
      } finally {
        flattenedInRequest = currentFlattenedErrors();
      }
    });
    // Settled BEFORE logging and put on the response, so the id an operator
    // reads in the log is one the caller actually received. The response
    // helpers do not set it for a 200 carrying per-item failures, so without
    // this the log would carry an id generated here and shown to nobody,
    // which is the join the diagnostics exist for.
    const effectiveRequestId =
      response.headers.get("x-request-id") ?? readOrGenerateRequestId(req);
    const identifiedResponse = withLanguageCodeDeprecation(
      req,
      withRequestIdHeader(response, effectiveRequestId),
      appLocalization()
    );
    // Every verb's server error, counted toward System health's "errors in
    // the last 24 hours"; once per request, however many boundaries it passed.
    recordIfServerError(req, identifiedResponse.status);
    // Imported here rather than at module scope, matching how this file already
    // reaches the logger, so the route entry point keeps its import graph.
    const { getNextlyLogger: resolveLogger } = await import(
      "./observability/logger"
    );
    logFlattenedErrors(
      flattenedInRequest,
      entry => resolveLogger().error(entry),
      {
        requestId: effectiveRequestId,
        route: new URL(req.url).pathname,
        method: req.method,
      }
    );
    // A path that settled nothing would leave the request uncounted. It is
    // counted now, after the fact, and logged so the path can be found.
    if (gate.pending) {
      await gate.settle("core");
      resolveLogger().warn({
        kind: "rest-limit-settled-late",
        requestId: effectiveRequestId,
        route: new URL(req.url).pathname,
        method: req.method,
      });
    }
    const formattedResponse = await applyGlobalDateFormatting(
      identifiedResponse,
      req,
      datesFormatted(response)
    );
    // Tagged once the body is final, after the formatting above, so the tag
    // is of the bytes the caller receives.
    const answered = await answerConditional(req, formattedResponse);
    const corsResponse = cors.applyHeaders(
      req,
      privateToSignedIn(req, answered)
    );
    // The site's usage data takes its turn once this response has been sent,
    // never before it: told only whether the request could have changed the
    // site. Synchronous, and it never throws.
    offerSiteUsage({ mutating: !READ_METHODS.has(req.method) });
    return applySecurityHeaders(corsResponse);
  }

  const GET = async (
    incoming: Request,
    ctx: { params: Promise<{ params?: string[] }> }
  ): Promise<Response> => {
    const resolvedParams = await ctx.params;
    const paramsList = resolvedParams.params || [];
    // A request the Nextly Proxy rewrote here reaches this route with the
    // visitor's own address; every verb serves it as the address the rewrite
    // named, query included, so a route reads what the rewrite put there.
    const req = rewrittenRequest(incoming, paramsList);
    const door = commandDoor(req, paramsList);
    if (door) return door;
    // The admin's startup request: several of its own GETs answered at once,
    // each sent through this whole GET (security, limits, its own route and
    // checks, date formatting), exactly as the admin sending it would be.
    if (paramsList.length === 1 && paramsList[0] === "startup") {
      return withSecurity(
        req,
        limitBeforeRouting(paramsList, "GET", true),
        () =>
          handleStartupRequest(req, (sub, subParams) =>
            GET(sub, { params: Promise.resolve({ params: subParams }) })
          )
      );
    }
    return withSecurity(
      req,
      limitBeforeRouting(paramsList, "GET", true),
      async () => {
        if (isAuthRoute(paramsList))
          return handleAuthRequest(req, paramsList, "GET");
        return handleGet(req, paramsList);
      }
    );
  };

  /**
   * The handler for a verb that writes: the command door's answer for
   * `/command`, and otherwise the request through `withSecurity`, sent to
   * the auth router when `authRouted` and the path is under `/auth`, and to
   * `serve` when not.
   */
  const writeVerb =
    (
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      authRouted: boolean,
      serve: (req: Request, params: string[]) => Promise<Response>
    ) =>
    async (
      incoming: Request,
      ctx: { params: Promise<{ params?: string[] }> }
    ): Promise<Response> => {
      const paramsList = (await ctx.params).params || [];
      const req = rewrittenRequest(incoming, paramsList);
      return (
        commandDoor(req, paramsList) ??
        withSecurity(
          req,
          limitBeforeRouting(paramsList, method, authRouted),
          () =>
            authRouted && isAuthRoute(paramsList)
              ? handleAuthRequest(req, paramsList, method)
              : serve(req, paramsList)
        )
      );
    };

  return {
    GET,
    POST: writeVerb("POST", true, handlePost),
    PUT: writeVerb("PUT", false, handlePut),
    PATCH: writeVerb("PATCH", true, handlePatch),
    DELETE: writeVerb("DELETE", false, handleDelete),
    OPTIONS: async (
      incoming: Request,
      ctx?: { params: Promise<{ params?: string[] }> }
    ) => {
      // The path, where the framework passes it, so a preflight to the
      // command door is the door's to answer and gets no CORS headers.
      const paramsList = (await ctx?.params)?.params ?? [];
      const door = commandDoor(
        rewrittenRequest(incoming, paramsList),
        paramsList
      );
      if (door) return door;
      // eslint-disable-next-line @typescript-eslint/require-await
      return withSecurity(incoming, "core", async () => {
        return new Response(null, {
          status: 204,
          headers: { Allow: "GET, POST, PUT, PATCH, DELETE, OPTIONS" },
        });
      });
    },
  };
}

/**
 * Get the collections service directly
 * Useful for server-side access to collection operations
 *
 * This function first tries to get the CollectionService from the DI container
 * (set up via getNextly() or registerServices()), which supports dynamic schema
 * registration. Falls back to the dispatcher's container if DI is not set up.
 *
 * Returns undefined if the service is not yet available (DI container not
 * initialized and dispatcher adapter not configured).
 */
export function getCollectionsService() {
  // Get from DI container (supports dynamic schema registration)
  // Services must be initialized via registerServices() first
  try {
    if (container.has("collectionService")) {
      return container.get("collectionService");
    }
  } catch {
    // DI not initialized
  }

  // Services not initialized yet, return undefined
  return undefined;
}

/**
 * Get the collections handler directly
 *
 * This function returns the CollectionsHandler from the DI container,
 * which is the same instance used by the ServiceDispatcher. This ensures
 * that dynamic schemas registered here will be available to API route handlers.
 *
 * Use this when you need to register dynamic schemas for collection entries.
 *
 * Returns undefined if the handler is not yet available (DI container not
 * initialized and dispatcher adapter not configured). This is safe to check
 * before registering dynamic schemas.
 *
 * @example
 * ```typescript
 * import { getCollectionsHandler } from 'nextly';
 * import * as dynamicSchemas from '@/db/schemas/dynamic';
 *
 * const handler = getCollectionsHandler();
 * if (handler) {
 *   handler.registerDynamicSchemas(dynamicSchemas);
 * }
 * ```
 */
export function getCollectionsHandler(): CollectionsHandler | undefined {
  // Get from DI container (this is what the dispatcher uses)
  // Services must be initialized via registerServices() first
  try {
    if (container.has("collectionsHandler")) {
      return container.get<CollectionsHandler>("collectionsHandler");
    }
  } catch {
    // DI not initialized
  }

  // Services not initialized yet, return undefined
  // The caller should check for this and handle accordingly
  return undefined;
}

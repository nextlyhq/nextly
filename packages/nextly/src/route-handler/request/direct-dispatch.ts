/**
 * The services answered directly, before the shared dispatcher: API keys,
 * languages, settings, the environment, usage data, AI access, the dashboard,
 * document locks, AI, notices, translations and the schema.
 */

import {
  getAIAccess,
  getWhoMayConnect,
  updateAIAccess,
  updateWhoMayConnect,
} from "../../api/ai-access";
import { getAIStatus } from "../../api/ai-status";
import {
  listApiKeys,
  getApiKeyById,
  createApiKey,
  updateApiKey,
  revokeApiKey,
  getApiKeyAbilities,
} from "../../api/api-keys";
import {
  endAllConnections,
  endConnection,
  getConnectionsEnding,
  listConnections,
  listConnectionSources,
} from "../../api/connected";
import {
  getDashboardStats,
  getDashboardContent,
  getDashboardRecentEntries,
  getDashboardActivity,
} from "../../api/dashboard";
import { getDashboardDiagnostics } from "../../api/dashboard-diagnostics";
import { getDashboardGallery } from "../../api/dashboard-gallery";
import {
  getDashboardNewTypes,
  postDashboardNewType,
} from "../../api/dashboard-new-types";
import {
  deleteDashboardPin,
  getDashboardPins,
  postDashboardPin,
} from "../../api/dashboard-pins";
import {
  getDashboardSetup,
  putDashboardSetup,
} from "../../api/dashboard-setup";
import { getDashboardSummary } from "../../api/dashboard-summary";
import {
  acquireLock,
  readLock,
  releaseLock,
  renewLock,
} from "../../api/document-lock";
import { getHeldSite } from "../../api/environment-held";
import {
  discardHeldSendRoute,
  getEnvironmentSettings,
  releaseHeldSendRoute,
  updateTestInbox,
} from "../../api/environment-settings";
import { buildErrorResponse } from "../../api/error-response";
import {
  getGeneralSettings,
  updateGeneralSettings,
} from "../../api/general-settings";
import { changeLanguages, getLanguages } from "../../api/languages";
import {
  getNoticeCount,
  getNoticeKinds,
  getNoticeSettings,
  getNotices,
  markNoticesRead,
  markNoticesUnread,
  markNoticesDone,
  markNoticesUndone,
  resetNoticeSettings,
  updateNoticeSetting,
} from "../../api/notices";
import {
  getPluginSuperAdminEmails,
  updatePluginSuperAdminEmail,
} from "../../api/plugin-super-admin-emails";
import { readOrGenerateRequestId } from "../../api/request-id";
import { getSchemaJournal } from "../../api/schema-journal";
import { getTranslationQueue } from "../../api/translation-queue";
import { getTranslationWorklist } from "../../api/translations";
import {
  dismissUsageNotice,
  getUsageData,
  getUsageNotice,
  updateUsageData,
} from "../../api/usage-data";
import {
  deleteWidgetLayout,
  getWidgetLayout,
  putWidgetLayout,
} from "../../api/widget-layout";
import { postWidgetQuery } from "../../api/widget-query";
import { genericPublicMessage } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";

// ============================================================================
// API Key Direct Dispatch
// ============================================================================

/**
 * Delegate an API key request directly to the named handler.
 *
 * API key handlers manage their own auth + body parsing — they must NOT flow
 * through the standard resolveAuthorization() + body-read + dispatcher pipeline
 * because (a) they own their auth checks internally, and (b) consuming req.text()
 * before the handler runs would exhaust the body stream.
 */
export async function handleApiKeyRequest(
  req: Request,
  method: string,
  routeParams: Record<string, string> | undefined
): Promise<Response> {
  const id = routeParams?.apiKeyId ?? "";
  switch (method) {
    case "listApiKeys":
      return listApiKeys(req);
    case "getApiKeyById":
      return getApiKeyById(req, id);
    case "getApiKeyAbilities":
      return getApiKeyAbilities(req);
    case "createApiKey":
      return createApiKey(req);
    case "updateApiKey":
      return updateApiKey(req, id);
    case "revokeApiKey":
      return revokeApiKey(req, id);
    default:
      return new Response(
        JSON.stringify({ error: "Unknown API key operation" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
  }
}

/** Delegate a languages request to its handler, which manages its own auth and body. */
export async function handleLanguagesRequest(
  req: Request,
  httpMethod: string
): Promise<Response> {
  switch (httpMethod) {
    case "GET":
      return getLanguages(req);
    case "POST":
      return changeLanguages(req);
    default:
      return methodNotAllowed(req, ["GET", "POST"]);
  }
}

/**
 * The canonical refusal for a verb a route does not serve, with the `Allow` header HTTP requires.
 *
 * Built and RETURNED rather than thrown, for the reason the builder gate is: this runs outside
 * the dispatcher's NextlyError-to-response mapping, so a throw would surface as a 500. Serialized
 * by the same `buildErrorResponse` every error boundary uses, so the body carries the code, the
 * sentence and the request id Nextly's own error parser reads.
 */
function methodNotAllowed(req: Request, allowed: readonly string[]): Response {
  const response = buildErrorResponse(
    new NextlyError({
      code: "METHOD_NOT_ALLOWED",
      publicMessage: genericPublicMessage("METHOD_NOT_ALLOWED"),
    }),
    { requestId: readOrGenerateRequestId(req) }
  );
  response.headers.set("allow", allowed.join(", "));
  return response;
}

/**
 * Delegate a general settings request directly to the named handler.
 * Handlers manage their own auth + body parsing.
 */
export async function handleGeneralSettingsRequest(
  req: Request,
  httpMethod: string
): Promise<Response> {
  switch (httpMethod) {
    case "GET":
      return getGeneralSettings(req);
    case "PATCH": {
      return updateGeneralSettings(req);
    }
    default:
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json" },
      });
  }
}

/**
 * Delegate a usage-data request to its handler, which manages its own auth
 * and body (`/api/usage-data` and its notice, @experimental). The notice's
 * two paths are told apart by the parsed method, then each takes one verb;
 * the bare path keeps the switch's two.
 */
/** The environment routes, each by its path's method and the verb it serves. */
export async function handleEnvironmentRequest(
  req: Request,
  httpMethod: string,
  method: string | undefined,
  routeParams: Record<string, string> | undefined
): Promise<Response> {
  switch (method) {
    case "getEnvironmentSettings":
      return httpMethod === "GET"
        ? getEnvironmentSettings(req)
        : methodNotAllowed(req, ["GET"]);
    case "updateTestInbox":
      return httpMethod === "PATCH"
        ? updateTestInbox(req)
        : methodNotAllowed(req, ["PATCH"]);
    case "releaseHeldSend":
    case "discardHeldSend": {
      if (httpMethod !== "POST") return methodNotAllowed(req, ["POST"]);
      const id = routeParams?.id ?? "";
      return method === "releaseHeldSend"
        ? releaseHeldSendRoute(req, id)
        : discardHeldSendRoute(req, id);
    }
    default:
      return httpMethod === "GET"
        ? getHeldSite(req)
        : methodNotAllowed(req, ["GET"]);
  }
}

export async function handleUsageDataRequest(
  req: Request,
  httpMethod: string,
  method: string | undefined
): Promise<Response> {
  if (method === "getUsageNotice") {
    return httpMethod === "GET"
      ? getUsageNotice(req)
      : methodNotAllowed(req, ["GET"]);
  }
  if (method === "dismissUsageNotice") {
    return httpMethod === "POST"
      ? dismissUsageNotice(req)
      : methodNotAllowed(req, ["POST"]);
  }
  switch (httpMethod) {
    case "GET":
      return getUsageData(req);
    case "PATCH":
      return updateUsageData(req);
    default:
      return methodNotAllowed(req, ["GET", "PATCH"]);
  }
}

/**
 * Delegate an AI access request to its handler, which manages its own auth
 * and body (`/api/ai-access` and `/api/ai-access/who-may-connect`,
 * @experimental): GET reads the setting and PATCH changes it. What is
 * connected to the site, under `/api/ai-access/connected`, takes one verb on
 * each of its paths.
 */
export async function handleAIAccessRequest(
  req: Request,
  httpMethod: string,
  method: string,
  routeParams: Record<string, string> = {}
): Promise<Response> {
  const { source = "", connectionId = "" } = routeParams;
  const connected: Record<string, [string, () => Promise<Response>]> = {
    listConnectionSources: ["GET", () => listConnectionSources(req)],
    listConnections: ["GET", () => listConnections(req, source)],
    getConnectionsEnding: ["GET", () => getConnectionsEnding(req)],
    endConnection: ["DELETE", () => endConnection(req, source, connectionId)],
    endAllConnections: ["POST", () => endAllConnections(req)],
  };
  if (Object.hasOwn(connected, method)) {
    const [verb, handle] = connected[method];
    return httpMethod === verb ? handle() : methodNotAllowed(req, [verb]);
  }
  const who = method === "getWhoMayConnect" || method === "updateWhoMayConnect";
  switch (httpMethod) {
    case "GET":
      return who ? getWhoMayConnect(req) : getAIAccess(req);
    case "PATCH":
      return who ? updateWhoMayConnect(req) : updateAIAccess(req);
    default:
      return methodNotAllowed(req, ["GET", "PATCH"]);
  }
}

/**
 * Delegate a request about the emails plugins may send the site's owners to
 * its handler, which manages its own auth and body
 * (`/api/plugin-super-admin-emails`, @experimental): GET lists them and
 * PATCH turns one off or on.
 */
export async function handlePluginSuperAdminEmailsRequest(
  req: Request,
  httpMethod: string
): Promise<Response> {
  switch (httpMethod) {
    case "GET":
      return getPluginSuperAdminEmails(req);
    case "PATCH":
      return updatePluginSuperAdminEmail(req);
    default:
      return methodNotAllowed(req, ["GET", "PATCH"]);
  }
}

// ============================================================================
// Dashboard Direct Dispatch
// ============================================================================

/**
 * Delegate a dashboard request directly to the named handler.
 *
 * Dashboard handlers manage their own auth (requireAuthentication) and read
 * their own bodies (the layout's, a pin's and the setup card's). Intercepting here — before
 * req.text() — keeps the pattern consistent with API keys and general settings.
 */
export async function handleDashboardRequest(
  req: Request,
  method: string
): Promise<Response> {
  switch (method) {
    case "getDashboardStats":
      return getDashboardStats(req);
    case "getDashboardContent":
      return getDashboardContent(req);
    case "getDashboardRecentEntries":
      return getDashboardRecentEntries(req);
    case "getDashboardActivity":
      return getDashboardActivity(req);
    case "postWidgetQuery":
      return postWidgetQuery(req);
    case "getWidgetLayout":
      return getWidgetLayout(req);
    case "getDashboardGallery":
      return getDashboardGallery(req);
    case "getDashboardSummary":
      return getDashboardSummary(req);
    case "putWidgetLayout":
      return putWidgetLayout(req);
    case "deleteWidgetLayout":
      return deleteWidgetLayout(req);
    case "getDashboardPins":
      return getDashboardPins(req);
    case "postDashboardPin":
      return postDashboardPin(req);
    case "deleteDashboardPin":
      return deleteDashboardPin(req);
    case "getDashboardNewTypes":
      return getDashboardNewTypes(req);
    case "postDashboardNewType":
      return postDashboardNewType(req);
    case "getDashboardSetup":
      return getDashboardSetup(req);
    case "getDashboardDiagnostics":
      return getDashboardDiagnostics(req);
    case "putDashboardSetup":
      return putDashboardSetup(req);
    default:
      return new Response(
        JSON.stringify({ error: "Unknown dashboard operation" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
  }
}

/**
 * Delegate a document-lock request to its handler.
 *
 * Advisory locking: every one of these reports a claim and none of them refuses
 * a write, so nothing on the mutation path consults this.
 */
export async function handleDocumentLockRequest(
  req: Request,
  method: string
): Promise<Response> {
  switch (method) {
    case "readDocumentLock":
      return readLock(req);
    case "acquireDocumentLock":
      return acquireLock(req);
    case "renewDocumentLock":
      return renewLock(req);
    case "releaseDocumentLock":
      return releaseLock(req);
    default:
      // Reached only if the parser and this switch disagree, which is a new or
      // mistyped route rather than anything the caller did. A canonical error
      // carries the code and request id a client needs to report it; an ad hoc
      // `{ error }` body is unreadable exactly when someone is debugging.
      throw NextlyError.notFound({
        logContext: { service: "documentLock", method },
      });
  }
}

// ============================================================================
// AI Direct Dispatch
// ============================================================================

/** The AI routes. */
export async function handleAIRequest(
  req: Request,
  method: string
): Promise<Response> {
  switch (method) {
    case "getAIStatus":
      return getAIStatus(req);
    default:
      // Thrown, so the shared handler supplies the canonical envelope.
      throw NextlyError.notFound({
        message: `Unknown AI operation: ${method}`,
        logContext: { reason: "unknown-ai-operation", method },
      });
  }
}

// ============================================================================
// Notices Direct Dispatch
// ============================================================================

/** The signed-in person's notices. */
export async function handleNoticesRequest(
  req: Request,
  method: string
): Promise<Response> {
  switch (method) {
    case "getNotices":
      return getNotices(req);
    case "getNoticeCount":
      return getNoticeCount(req);
    case "getNoticeKinds":
      return getNoticeKinds(req);
    case "getNoticeSettings":
      return getNoticeSettings(req);
    case "updateNoticeSetting":
      return updateNoticeSetting(req);
    case "resetNoticeSettings":
      return resetNoticeSettings(req);
    case "markNoticesRead":
      return markNoticesRead(req);
    case "markNoticesUnread":
      return markNoticesUnread(req);
    case "markNoticesDone":
      return markNoticesDone(req);
    case "markNoticesUndone":
      return markNoticesUndone(req);
    default:
      // Thrown, not answered by hand, so the shared handler supplies the
      // canonical envelope, request id and status, as for the jobs routes.
      throw NextlyError.notFound({
        message: `Unknown notices operation: ${method}`,
        logContext: { reason: "unknown-notices-operation", method },
      });
  }
}

// ============================================================================
// Translations Direct Dispatch
// ============================================================================

/**
 * Delegate a translation-worklist request to its handler.
 *
 * One method today. Kept as a switch rather than a direct call so a second
 * read (a per-language count, say) lands beside it instead of growing another
 * dispatch branch above.
 */
export async function handleTranslationsRequest(
  req: Request,
  method: string
): Promise<Response> {
  switch (method) {
    case "getTranslationWorklist":
      return getTranslationWorklist(req);
    case "getTranslationQueue":
      return getTranslationQueue(req);
    default:
      return new Response(
        JSON.stringify({ error: "Unknown translations operation" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
  }
}

// ============================================================================
// Schema Direct Dispatch (F10 PR 4)
// ============================================================================

/**
 * Delegate a schema request directly to the named handler.
 *
 * Schema handlers own their auth (requireAuthentication + super-admin
 * gate). Read-only GET endpoints — no body to consume. Same intercept
 * pattern as dashboard / api-keys / general settings.
 */
export async function handleSchemaRequest(
  req: Request,
  method: string
): Promise<Response> {
  switch (method) {
    case "getSchemaJournal":
      return getSchemaJournal(req);
    default:
      return new Response(
        JSON.stringify({ error: "Unknown schema operation" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
  }
}

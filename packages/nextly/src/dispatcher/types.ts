/**
 * Public types for the service dispatcher.
 *
 * The dispatcher routes API requests to the appropriate service method,
 * normalizes responses, and maps error messages to HTTP status codes.
 * Consumers (route handlers) import `ServiceDispatcher` plus these
 * types to build and interpret dispatch requests.
 */

import type { NextlyError } from "../errors/nextly-error";

export type ServiceType =
  | "users"
  | "releases"
  // Review state, steps and assignments under a workflow.
  | "workflows"
  | "rbac"
  | "auth"
  | "posts"
  | "collections"
  | "singles"
  | "field-groups"
  | "userFields"
  | "emailProviders"
  | "emailTemplates"
  | "apiKeys"
  | "webhooks"
  | "jobs"
  | "generalSettings"
  // The site's "Share anonymous usage data" switch; its handler owns its auth
  // (@experimental).
  | "usageData"
  // The site's AI access setting; its handler owns its auth (@experimental).
  | "aiAccess"
  // The emails plugins may send the site's owners; its handler owns its auth
  // (@experimental).
  | "pluginSuperAdminEmails"
  // Whether the site is held, for the admin's held banner; its handler owns
  // its auth (@experimental).
  | "environment"
  | "languages"
  | "pluginSettings"
  | "previewLinks"
  | "previewUrl"
  | "dashboard"
  | "documentLock"
  // A collection's private files: upload start and confirm (@experimental).
  | "files"
  | "translations"
  | "notices"
  // Whether AI is configured and what the caller may do with it; its handler
  // owns its auth.
  | "ai"
  | "email"
  | "schema"
  // A subject's content events read by subject; its handler owns its auth.
  | "contentEvents"
  // A user's own external identities, listed and unlinked; gated by the
  // user-management permissions the route gate asks.
  | "identities"
  // What the roles screen shows for each collection and Single; its handler
  // owns its auth.
  | "rolesScreen"
  // The signed-in person's own interface preferences, read and changed; its
  // handler owns its auth and reads its own body.
  | "mePreferences"
  // The signed-in person's own recent items, read and recorded; its handler
  // owns its auth and reads its own body.
  | "meRecent"
  // The Content panel's Views, their pages and numbers; its handler owns its
  // auth (@experimental).
  | "contentViews"
  // Whether scheduled work is running, answered by who asks; its handler owns
  // its auth (@experimental).
  | "scheduledWork"
  // The Activity log's read: its list, one row and its filters; its handler
  // owns its auth (@experimental).
  | "activityLogRead"
  // The command line's sign-in to a site and a person's list of them
  // (@experimental); its handler owns its auth.
  | "cliSignIn"
  // The approval page's read and decision of a held request (@experimental);
  // its handler owns its auth, a session only.
  | "approvalPage"
  // Deleted entries: list, restore, empty (@experimental); its handler
  // authenticates and the trash service decides access.
  | "trash";

export type OperationType =
  | "single"
  | "list"
  | "create"
  | "update"
  | "delete"
  | "count";

export interface DispatchRequest {
  service: ServiceType;
  operation: OperationType;
  method: string;
  params?: Record<string, unknown>;
  body?: unknown;
  userId?: string;
  /** Optional request object for accessing headers. */
  request?: Request;
}

export interface DispatchResult {
  success: boolean;
  data?: unknown;
  /**
   * Carries the original NextlyError (not a stringified message) so the
   * route wrapper can rebuild the response with correct statusCode, code,
   * publicData, and headers (Retry-After for rate limits, etc.). See spec
   * §6.4.
   */
  error?: NextlyError;
  status: number;
  message?: string;
  meta?: unknown;
}

/** Type-safe params record shared by every handler. */
export type Params = Record<string, string>;

/**
 * Method handler contract used by every domain dispatcher's method map.
 * `TService` is the concrete type of the service object passed at runtime
 * (e.g. `UsersService`, `CollectionsHandler`).
 */
export interface MethodHandler<TService> {
  execute: (
    service: TService,
    params: Params,
    body: unknown,
    request?: Request
  ) => Promise<unknown>;
}

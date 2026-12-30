import { isAdminRelativePath } from "nextly/config";

import * as ROUTES from "./route-paths";

export { ROUTES };

/**
 * Type representing all possible route values
 */
export type RouteValue = (typeof ROUTES)[keyof typeof ROUTES];

/**
 * Routes reachable without a session.
 *
 * Declared once here because three places need this answer and they cannot all
 * ask the router:
 *
 * - the page registry pairs each path with its component and marks it public,
 *   which is what wraps the page in `PublicRoute`;
 * - the refresh interceptor suppresses its redirect to login on these paths,
 *   because a 401 from a background query is expected while nobody is signed
 *   in, and redirecting produces a loop;
 * - the pages themselves live under `pages/(auth)/`.
 *
 * The interceptor cannot import the registry to find out. The registry imports
 * every page, each page reaches `lib/api/fetcher`, and `fetcher` imports the
 * interceptor, so that dependency closes a cycle. This module imports nothing,
 * so both sides can depend on it.
 *
 * Adding a route here is not enough to make it reachable, and that is
 * deliberate: the registry owns which component answers, and its public entries
 * are keyed by {@link PublicRoutePath}, so a path added here without a page
 * fails to compile rather than becoming a silently unguarded URL.
 */
export const PUBLIC_ROUTE_PATHS: readonly [
  "/admin/setup",
  "/admin/login",
  "/admin/register",
  "/admin/forgot-password",
  "/admin/reset-password",
  "/admin/verify-email",
  "/admin/accept-invite",
] = [
  ROUTES.SETUP,
  ROUTES.LOGIN,
  ROUTES.REGISTER,
  ROUTES.FORGOT_PASSWORD,
  ROUTES.RESET_PASSWORD,
  ROUTES.VERIFY_EMAIL,
  ROUTES.ACCEPT_INVITE,
] as const;

/** A route from {@link PUBLIC_ROUTE_PATHS}. */
export type PublicRoutePath = (typeof PUBLIC_ROUTE_PATHS)[number];

/**
 * Helper to build dynamic routes with parameters
 *
 * @example
 * ```typescript
 * // For user edit route
 * buildRoute(ROUTES.USERS_EDIT, { id: "123" })
 * // Returns: "/admin/users/edit/123"
 *
 * // For routes with multiple params
 * buildRoute("/admin/posts/[postId]/comments/[commentId]", {
 *   postId: "456",
 *   commentId: "789"
 * })
 * // Returns: "/admin/posts/456/comments/789"
 * ```
 */
export function buildRoute(
  route: string,
  params: Record<string, string | number>
): string {
  let builtRoute = route;

  // Replace all [param] placeholders with actual values
  Object.entries(params).forEach(([key, value]) => {
    builtRoute = builtRoute.replace(`[${key}]`, String(value));
  });

  return builtRoute;
}

/**
 * Helper to add query parameters to a route
 *
 * @example
 * ```typescript
 * withQuery(ROUTES.USERS, { page: 2, search: "john" })
 * // Returns: "/admin/users?page=2&search=john"
 * ```
 */
export function withQuery(
  route: string,
  query: Record<string, string | number | boolean | undefined>
): string {
  const params = new URLSearchParams();

  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  });

  const queryString = params.toString();
  return queryString ? `${route}?${queryString}` : route;
}

/**
 * The href of a path a plugin wrote relative to the admin, such as
 * `"collections/orders"`, or `undefined` when the path is not one.
 *
 * 🔴 The one place such a path becomes an href, so wherever the admin is served
 * changes here alone. The rule is startup's own, the one `isAdminRelativePath`
 * both ask: no scheme (so never `javascript:`), no leading slash (so never
 * `//host`), no backslash, and no segment that climbs out of the admin
 * (`../logout`). A path that breaks it is not drawn as a link at all, whatever
 * startup let through.
 */
export function adminHref(relative: string): string | undefined {
  return isAdminRelativePath(relative)
    ? `${ROUTES.DASHBOARD}/${relative}`
    : undefined;
}

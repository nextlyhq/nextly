import { isAdminRelativePath } from "nextly/config";

export const ROUTES = {
  // Public routes
  SETUP: "/admin/setup",
  LOGIN: "/admin/login",
  REGISTER: "/admin/register",
  FORGOT_PASSWORD: "/admin/forgot-password",
  RESET_PASSWORD: "/admin/reset-password",
  VERIFY_EMAIL: "/admin/verify-email",
  ACCEPT_INVITE: "/admin/accept-invite",

  // Dashboard route (homepage)
  DASHBOARD: "/admin",

  // Users routes
  USERS: "/admin/users",
  USERS_CREATE: "/admin/users/create",
  USERS_EDIT: "/admin/users/edit/[id]",
  /** The signed-in person's own account page. */
  ACCOUNT: "/admin/account",
  /** The signed-in person's own Inbox: every item, paged and filtered. */
  INBOX: "/admin/inbox",

  // Where a person approves a command line's sign-in (experimental): from the
  // browser `nextly login` opens, and by the code `nextly login --device` shows.
  CLI_SIGN_IN: "/admin/cli-sign-in",
  CLI_SIGN_IN_CODE: "/admin/cli-sign-in/code",
  // Where a person approves or refuses what an agent, or their own command
  // line, asked to do on the site (experimental): the link a held run prints.
  APPROVAL: "/admin/approvals/[id]",

  // Media routes
  MEDIA: "/admin/media",

  // Translations
  TRANSLATIONS: "/admin/translations",
  // One document in one language: an entry by its id, or a Single. Outside
  // /admin/collections and /admin/singles, whose third segment is a plugin's
  // document view.
  TRANSLATION_ENTRY: "/admin/translations/collections/[slug]/[id]",
  TRANSLATION_SINGLE: "/admin/translations/singles/[slug]",

  // Content releases: a batch of documents that goes live at one instant.
  // Top-level rather than nested under a collection, because a release spans
  // collections and Singles and is the only shape that answers "what is going
  // live on Friday?" without starting from a document.
  RELEASES: "/admin/releases",
  RELEASES_DETAIL: "/admin/releases/[id]",

  // ============================================================
  // Builder routes (schema management)
  //
  // Why the /admin/builder/* prefix cleanly separates
  // schema-management surfaces from content-management surfaces. The
  // primary sidebar's "Builder" icon lands here; the secondary
  // "Builders" sidebar shows Collections, Singles and Field Groups links
  // pointing into this prefix.
  // ============================================================
  BUILDER_COLLECTIONS: "/admin/builder/collections",
  BUILDER_COLLECTIONS_NEW: "/admin/builder/collections/new",
  BUILDER_COLLECTIONS_EDIT: "/admin/builder/collections/[slug]",
  BUILDER_SINGLES: "/admin/builder/singles",
  BUILDER_SINGLES_NEW: "/admin/builder/singles/new",
  BUILDER_SINGLES_EDIT: "/admin/builder/singles/[slug]",
  BUILDER_FIELD_GROUPS: "/admin/builder/field-groups",
  BUILDER_FIELD_GROUPS_NEW: "/admin/builder/field-groups/new",
  BUILDER_FIELD_GROUPS_EDIT: "/admin/builder/field-groups/[slug]",
  // The schema-change history. The Builders panel links to it only once a
  // page is registered here.
  BUILDER_SCHEMA_CHANGES: "/admin/builder/schema-changes",

  // Content's own address: it sends the reader where a click on Content lands
  // (the list, Single or View they last opened, or the panel's first item),
  // or says there is nothing they can open. COLLECTIONS and SINGLES below
  // lead to the same place.
  CONTENT: "/admin/content",
  // What waits for the reader's review across every collection and Single a workflow holds: the
  // Content panel's first link where a workflow holds any content.
  CONTENT_WAITING: "/admin/content/waiting",
  // The Content panel's other Views, each across every collection and Single the reader may read:
  // each document's latest save by anyone, the drafts, and what scheduled releases will still do.
  CONTENT_RECENT: "/admin/content/recent",
  CONTENT_DRAFTS: "/admin/content/drafts",
  CONTENT_SCHEDULED: "/admin/content/scheduled",

  // ============================================================
  // Section landing pages.
  //
  // /admin/collections and /admin/singles lead where a click on Content
  // lands, as /admin/content does. Field groups have no content surface, so
  // /admin/field-groups is a static redirect to /admin/builder/field-groups.
  // ============================================================
  COLLECTIONS: "/admin/collections",
  SINGLES: "/admin/singles",
  FIELD_GROUPS: "/admin/field-groups",

  // ============================================================
  // Collection entries routes (dynamic collections).
  //
  // Why plural (/admin/collections/[slug] not the older singular
  // /admin/collection/[slug] form, PR-6b): industry-standard REST
  // convention. Payload, the framework
  // most often compared to Nextly, uses the plural form throughout.
  // The path reads "in the collections section, this collection's
  // entries" instead of the awkward "the (singular) collection... 'posts'".
  // ============================================================
  COLLECTION_ENTRIES: "/admin/collections/[slug]",
  COLLECTION_ENTRY_CREATE: "/admin/collections/[slug]/create",
  COLLECTION_ENTRY_EDIT: "/admin/collections/[slug]/[id]",
  COLLECTION_ENTRY_API: "/admin/collections/[slug]/api",
  // A comparison is addressable: the pair being compared lives in the query
  // (`?from=&to=`), so a reader can send a colleague the exact comparison
  // rather than a description of how to reach it.
  COLLECTION_ENTRY_VERSIONS: "/admin/collections/[slug]/[id]/versions",
  // A plugin's full-screen view of one entry. Any segment matches here, and
  // the resolver keeps only a view the collection actually has; `versions` is
  // registered first and so keeps its address, which is why the server
  // reserves it.
  COLLECTION_ENTRY_VIEW: "/admin/collections/[slug]/[id]/[view]",

  // Security & Roles routes
  SECURITY_ROLES: "/admin/security/roles",
  SECURITY_ROLES_CREATE: "/admin/security/roles/create",
  SECURITY_ROLES_EDIT: "/admin/security/roles/edit/[id]",

  // Single content routes (single document editing surface — these are
  // CONTENT urls, not Builder urls; they stay under /admin/singles/*).
  SINGLE_EDIT: "/admin/singles/[slug]",
  SINGLE_API: "/admin/singles/[slug]/api",
  SINGLE_VERSIONS: "/admin/singles/[slug]/versions",
  // A plugin's full-screen view of a Single, on the same terms as the entry
  // one above: `api` and `versions` are registered first and keep winning.
  SINGLE_VIEW: "/admin/singles/[slug]/[view]",

  // Settings routes
  SETTINGS: "/admin/settings",
  // The user fields pages, under Builders beside the entities they sit with.
  USERS_FIELDS: "/admin/builder/user-fields",
  USERS_FIELDS_CREATE: "/admin/builder/user-fields/create",
  USERS_FIELDS_EDIT: "/admin/builder/user-fields/edit/[id]",
  // Where the user fields pages were, under Users: each redirects to its
  // address under Builders, so old links and bookmarks still arrive.
  USERS_FIELDS_LEGACY: "/admin/users/fields",
  USERS_FIELDS_CREATE_LEGACY: "/admin/users/fields/create",
  USERS_FIELDS_EDIT_LEGACY: "/admin/users/fields/edit/[id]",
  // The Email hub, a Settings destination: Messages (the hub's landing page),
  // Design, Sending and Activity, each a tab, with the editors under the tab
  // they belong to.
  EMAIL: "/admin/settings/email",
  EMAIL_DESIGN: "/admin/settings/email/design",
  EMAIL_SENDING: "/admin/settings/email/sending",
  EMAIL_ACTIVITY: "/admin/settings/email/activity",
  EMAIL_MESSAGES_CREATE: "/admin/settings/email/messages/create",
  EMAIL_MESSAGES_EDIT: "/admin/settings/email/messages/edit/[id]",
  EMAIL_SENDING_CREATE: "/admin/settings/email/sending/create",
  EMAIL_SENDING_EDIT: "/admin/settings/email/sending/edit/[id]",
  // Where the hub lived when it had a rail entry of its own. Every address
  // under it redirects to the same page under Settings, so bookmarks and links
  // keep working.
  OLD_EMAIL_HUB: "/admin/email",
  OLD_EMAIL_HUB_PAGE: "/admin/email/[...rest]",
  // Where email lived under Settings before the hub. Each redirects to its
  // place in the hub, so bookmarks and links keep working.
  SETTINGS_EMAIL_PROVIDERS: "/admin/settings/email-providers",
  SETTINGS_EMAIL_PROVIDERS_CREATE: "/admin/settings/email-providers/create",
  SETTINGS_EMAIL_PROVIDERS_EDIT: "/admin/settings/email-providers/edit/[id]",
  SETTINGS_EMAIL_TEMPLATES: "/admin/settings/email-templates",
  SETTINGS_EMAIL_TEMPLATES_CREATE: "/admin/settings/email-templates/create",
  SETTINGS_EMAIL_TEMPLATES_EDIT: "/admin/settings/email-templates/edit/[id]",
  SETTINGS_PERMISSIONS: "/admin/settings/permissions",
  SETTINGS_API_KEYS: "/admin/settings/api-keys",
  SETTINGS_API_KEYS_CREATE: "/admin/settings/api-keys/create",
  SETTINGS_API_KEYS_EDIT: "/admin/settings/api-keys/edit/[id]",
  // Webhook endpoint management (Settings → Webhooks): list, create, and edit.
  SETTINGS_WEBHOOKS: "/admin/settings/webhooks",
  SETTINGS_WEBHOOKS_CREATE: "/admin/settings/webhooks/create",
  SETTINGS_WEBHOOKS_EDIT: "/admin/settings/webhooks/edit/[id]",
  // Delivery log for one endpoint, and one delivery's attempt history.
  SETTINGS_WEBHOOKS_DELIVERIES: "/admin/settings/webhooks/[id]/deliveries",
  SETTINGS_WEBHOOKS_DELIVERY_DETAIL:
    "/admin/settings/webhooks/[id]/deliveries/[deliveryId]",
  // Background jobs: the queue's recent history, read-only. Under settings
  // rather than in the rail because it is machinery an operator watches, not
  // editorial work — the same reasoning that puts webhooks there.
  SETTINGS_BACKGROUND_JOBS: "/admin/settings/background-jobs",
  // Workflows: each workflow the code defines, read-only, with the choices
  // admins own about it (who takes each step, default reviewers, labels and
  // emails) on its own page.
  SETTINGS_WORKFLOWS: "/admin/settings/workflows",
  SETTINGS_WORKFLOW_DETAIL: "/admin/settings/workflows/[slug]",
  // Languages: the languages content is written in, their order and the
  // default, changed here unless the configuration declares them.
  SETTINGS_LANGUAGES: "/admin/settings/languages",
  // Settings › Environments: which copy of the site this is, and what it does
  // differently outside production.
  SETTINGS_ENVIRONMENTS: "/admin/settings/environments",
  // Activity log: every row of the activity and security records the reader
  // may see, newest first, with its filters kept in the address.
  SETTINGS_ACTIVITY_LOG: "/admin/settings/activity-log",
  // Plugin emails: the emails plugins may send the site's owners, each
  // turned off or on by an owner. Owners only.
  SETTINGS_PLUGIN_EMAILS: "/admin/settings/plugin-emails",
  // Settings › AI › Access: how far AI agents and apps may reach the site,
  // read by anyone who may use the admin and changed by who manages AI access.
  SETTINGS_AI_ACCESS: "/admin/settings/ai/access",

  // Plugin routes
  PLUGINS: "/admin/plugins",
  // Outside the `/admin/plugins/` namespace on purpose. A plugin's detail
  // address is `/admin/plugins/<slug>`, and a slug is derived from a package
  // name that may be any string, so a sibling static page there is a page a
  // plugin can be named after — and whichever of the two wins, the other
  // becomes unreachable. A different parent removes the collision instead of
  // ranking it.
  PLUGIN_BROWSE: "/admin/plugin-directory",
  PLUGIN_DETAIL: "/admin/plugins/[slug]",
  PLUGIN_SETTINGS: "/admin/plugins/[slug]/settings",
} as const;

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

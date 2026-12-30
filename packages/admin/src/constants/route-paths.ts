/**
 * The admin's addresses, each an export of its own and read together as
 * `ROUTES` (`./routes`). Apart, a page carries the addresses it uses; as one
 * object's properties, every address and its name would load with any of them.
 *
 * @module constants/route-paths
 */
// Public routes
export const SETUP = "/admin/setup";
export const LOGIN = "/admin/login";
export const REGISTER = "/admin/register";
export const FORGOT_PASSWORD = "/admin/forgot-password";
export const RESET_PASSWORD = "/admin/reset-password";
export const VERIFY_EMAIL = "/admin/verify-email";
export const ACCEPT_INVITE = "/admin/accept-invite";

// Dashboard route (homepage)
export const DASHBOARD = "/admin";

// Users routes
export const USERS = "/admin/users";
export const USERS_CREATE = "/admin/users/create";
export const USERS_EDIT = "/admin/users/edit/[id]";
/** The signed-in person's own account page. */
export const ACCOUNT = "/admin/account";
/** The signed-in person's own Inbox: every item, paged and filtered. */
export const INBOX = "/admin/inbox";

// Where a person approves a command line's sign-in (experimental): from the
// browser `nextly login` opens, and by the code `nextly login --device` shows.
export const CLI_SIGN_IN = "/admin/cli-sign-in";
export const CLI_SIGN_IN_CODE = "/admin/cli-sign-in/code";
// Where a person approves or refuses what an agent, or their own command
// line, asked to do on the site (experimental): the link a held run prints.
export const APPROVAL = "/admin/approvals/[id]";

// Media routes
export const MEDIA = "/admin/media";

// Translations
export const TRANSLATIONS = "/admin/translations";
// One document in one language: an entry by its id, or a Single. Outside
// /admin/collections and /admin/singles, whose third segment is a plugin's
// document view.
export const TRANSLATION_ENTRY = "/admin/translations/collections/[slug]/[id]";
export const TRANSLATION_SINGLE = "/admin/translations/singles/[slug]";

// Content releases: a batch of documents that goes live at one instant.
// Top-level rather than nested under a collection, because a release spans
// collections and Singles and is the only shape that answers "what is going
// live on Friday?" without starting from a document.
export const RELEASES = "/admin/releases";
export const RELEASES_DETAIL = "/admin/releases/[id]";

// ============================================================
// Builder routes (schema management)
//
// Why the /admin/builder/* prefix cleanly separates
// schema-management surfaces from content-management surfaces. The
// primary sidebar's "Builder" icon lands here; the secondary
// "Builders" sidebar shows Collections, Singles and Field Groups links
// pointing into this prefix.
// ============================================================
export const BUILDER_COLLECTIONS = "/admin/builder/collections";
export const BUILDER_COLLECTIONS_NEW = "/admin/builder/collections/new";
export const BUILDER_COLLECTIONS_EDIT = "/admin/builder/collections/[slug]";
export const BUILDER_SINGLES = "/admin/builder/singles";
export const BUILDER_SINGLES_NEW = "/admin/builder/singles/new";
export const BUILDER_SINGLES_EDIT = "/admin/builder/singles/[slug]";
export const BUILDER_FIELD_GROUPS = "/admin/builder/field-groups";
export const BUILDER_FIELD_GROUPS_NEW = "/admin/builder/field-groups/new";
export const BUILDER_FIELD_GROUPS_EDIT = "/admin/builder/field-groups/[slug]";
// The schema-change history. The Builders panel links to it only once a
// page is registered here.
export const BUILDER_SCHEMA_CHANGES = "/admin/builder/schema-changes";

// Content's own address: it sends the reader where a click on Content lands
// (the list, Single or View they last opened, or the panel's first item),
// or says there is nothing they can open. COLLECTIONS and SINGLES below
// lead to the same place.
export const CONTENT = "/admin/content";
// What waits for the reader's review across every collection and Single a workflow holds: the
// Content panel's first link where a workflow holds any content.
export const CONTENT_WAITING = "/admin/content/waiting";
// The Content panel's other Views, each across every collection and Single the reader may read:
// each document's latest save by anyone, the drafts, and what scheduled releases will still do.
export const CONTENT_RECENT = "/admin/content/recent";
export const CONTENT_DRAFTS = "/admin/content/drafts";
export const CONTENT_SCHEDULED = "/admin/content/scheduled";

// ============================================================
// Section landing pages.
//
// /admin/collections and /admin/singles lead where a click on Content
// lands, as /admin/content does. Field groups have no content surface, so
// /admin/field-groups is a static redirect to /admin/builder/field-groups.
// ============================================================
export const COLLECTIONS = "/admin/collections";
export const SINGLES = "/admin/singles";
export const FIELD_GROUPS = "/admin/field-groups";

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
export const COLLECTION_ENTRIES = "/admin/collections/[slug]";
export const COLLECTION_ENTRY_CREATE = "/admin/collections/[slug]/create";
export const COLLECTION_ENTRY_EDIT = "/admin/collections/[slug]/[id]";
export const COLLECTION_ENTRY_API = "/admin/collections/[slug]/api";
// A comparison is addressable: the pair being compared lives in the query
// (`?from=&to=`), so a reader can send a colleague the exact comparison
// rather than a description of how to reach it.
export const COLLECTION_ENTRY_VERSIONS =
  "/admin/collections/[slug]/[id]/versions";
// A plugin's full-screen view of one entry. Any segment matches here, and
// the resolver keeps only a view the collection actually has; `versions` is
// registered first and so keeps its address, which is why the server
// reserves it.
export const COLLECTION_ENTRY_VIEW = "/admin/collections/[slug]/[id]/[view]";

// Security & Roles routes
export const SECURITY_ROLES = "/admin/security/roles";
export const SECURITY_ROLES_CREATE = "/admin/security/roles/create";
export const SECURITY_ROLES_EDIT = "/admin/security/roles/edit/[id]";

// Single content routes (single document editing surface — these are
// CONTENT urls, not Builder urls; they stay under /admin/singles/*).
export const SINGLE_EDIT = "/admin/singles/[slug]";
export const SINGLE_API = "/admin/singles/[slug]/api";
export const SINGLE_VERSIONS = "/admin/singles/[slug]/versions";
// A plugin's full-screen view of a Single, on the same terms as the entry
// one above: `api` and `versions` are registered first and keep winning.
export const SINGLE_VIEW = "/admin/singles/[slug]/[view]";

// Settings routes
export const SETTINGS = "/admin/settings";
// The user fields pages, under Builders beside the entities they sit with.
export const USERS_FIELDS = "/admin/builder/user-fields";
export const USERS_FIELDS_CREATE = "/admin/builder/user-fields/create";
export const USERS_FIELDS_EDIT = "/admin/builder/user-fields/edit/[id]";
// Where the user fields pages were, under Users: each redirects to its
// address under Builders, so old links and bookmarks still arrive.
export const USERS_FIELDS_LEGACY = "/admin/users/fields";
export const USERS_FIELDS_CREATE_LEGACY = "/admin/users/fields/create";
export const USERS_FIELDS_EDIT_LEGACY = "/admin/users/fields/edit/[id]";
// The Email hub, a Settings destination: Messages (the hub's landing page),
// Design, Sending and Activity, each a tab, with the editors under the tab
// they belong to.
export const EMAIL = "/admin/settings/email";
export const EMAIL_DESIGN = "/admin/settings/email/design";
export const EMAIL_SENDING = "/admin/settings/email/sending";
export const EMAIL_ACTIVITY = "/admin/settings/email/activity";
export const EMAIL_MESSAGES_CREATE = "/admin/settings/email/messages/create";
export const EMAIL_MESSAGES_EDIT = "/admin/settings/email/messages/edit/[id]";
export const EMAIL_SENDING_CREATE = "/admin/settings/email/sending/create";
export const EMAIL_SENDING_EDIT = "/admin/settings/email/sending/edit/[id]";
// Where the hub lived when it had a rail entry of its own. Every address
// under it redirects to the same page under Settings, so bookmarks and links
// keep working.
export const OLD_EMAIL_HUB = "/admin/email";
export const OLD_EMAIL_HUB_PAGE = "/admin/email/[...rest]";
// Where email lived under Settings before the hub. Each redirects to its
// place in the hub, so bookmarks and links keep working.
export const SETTINGS_EMAIL_PROVIDERS = "/admin/settings/email-providers";
export const SETTINGS_EMAIL_PROVIDERS_CREATE =
  "/admin/settings/email-providers/create";
export const SETTINGS_EMAIL_PROVIDERS_EDIT =
  "/admin/settings/email-providers/edit/[id]";
export const SETTINGS_EMAIL_TEMPLATES = "/admin/settings/email-templates";
export const SETTINGS_EMAIL_TEMPLATES_CREATE =
  "/admin/settings/email-templates/create";
export const SETTINGS_EMAIL_TEMPLATES_EDIT =
  "/admin/settings/email-templates/edit/[id]";
export const SETTINGS_PERMISSIONS = "/admin/settings/permissions";
export const SETTINGS_API_KEYS = "/admin/settings/api-keys";
export const SETTINGS_API_KEYS_CREATE = "/admin/settings/api-keys/create";
export const SETTINGS_API_KEYS_EDIT = "/admin/settings/api-keys/edit/[id]";
// Webhook endpoint management (Settings → Webhooks): list, create, and edit.
export const SETTINGS_WEBHOOKS = "/admin/settings/webhooks";
export const SETTINGS_WEBHOOKS_CREATE = "/admin/settings/webhooks/create";
export const SETTINGS_WEBHOOKS_EDIT = "/admin/settings/webhooks/edit/[id]";
// Delivery log for one endpoint, and one delivery's attempt history.
export const SETTINGS_WEBHOOKS_DELIVERIES =
  "/admin/settings/webhooks/[id]/deliveries";
export const SETTINGS_WEBHOOKS_DELIVERY_DETAIL =
  "/admin/settings/webhooks/[id]/deliveries/[deliveryId]";
// Background jobs: the queue's recent history, read-only. Under settings
// rather than in the rail because it is machinery an operator watches, not
// editorial work — the same reasoning that puts webhooks there.
export const SETTINGS_BACKGROUND_JOBS = "/admin/settings/background-jobs";
// Workflows: each workflow the code defines, read-only, with the choices
// admins own about it (who takes each step, default reviewers, labels and
// emails) on its own page.
export const SETTINGS_WORKFLOWS = "/admin/settings/workflows";
export const SETTINGS_WORKFLOW_DETAIL = "/admin/settings/workflows/[slug]";
// Languages: the languages content is written in, their order and the
// default, changed here unless the configuration declares them.
export const SETTINGS_LANGUAGES = "/admin/settings/languages";
// Settings › Environments: which copy of the site this is, and what it does
// differently outside production.
export const SETTINGS_ENVIRONMENTS = "/admin/settings/environments";
// Activity log: every row of the activity and security records the reader
// may see, newest first, with its filters kept in the address.
export const SETTINGS_ACTIVITY_LOG = "/admin/settings/activity-log";
// Plugin emails: the emails plugins may send the site's owners, each
// turned off or on by an owner. Owners only.
export const SETTINGS_PLUGIN_EMAILS = "/admin/settings/plugin-emails";
// Settings › AI › Access: how far AI agents and apps may reach the site,
// read by anyone who may use the admin and changed by who manages AI access.
export const SETTINGS_AI_ACCESS = "/admin/settings/ai/access";

// Plugin routes
export const PLUGINS = "/admin/plugins";
// Outside the `/admin/plugins/` namespace on purpose. A plugin's detail
// address is `/admin/plugins/<slug>`, and a slug is derived from a package
// name that may be any string, so a sibling static page there is a page a
// plugin can be named after — and whichever of the two wins, the other
// becomes unreachable. A different parent removes the collision instead of
// ranking it.
export const PLUGIN_BROWSE = "/admin/plugin-directory";
export const PLUGIN_DETAIL = "/admin/plugins/[slug]";
export const PLUGIN_SETTINGS = "/admin/plugins/[slug]/settings";

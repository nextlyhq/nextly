/**
 * Which permission a request needs, by service and method, and the
 * authorization a request resolves to before it is served.
 */

import {
  authorizeCaller,
  authorizeCallerForAny,
  requireAuthentication,
  requirePermission,
  requireAllPermissions,
  requireAnyPermission,
  requireCollectionAccess,
  requireCollectionWriteAccess,
  requireGrantAccess,
  requireLifecycleAccess,
  isErrorResponse,
  type AuthContext,
  type ErrorResponse,
  type RefusalTarget,
} from "@nextly/auth/middleware";

import {
  getActionFromMethod,
  getActionFromOperation,
  ensureServicesInitialized,
  getHandlerConfig,
} from "..";
import { COLLECTION_DEFINITION_PERMISSIONS } from "../../auth/collection-definition-policy";
import { LIST_READ_GATES, requireListRead } from "../../auth/list-read-gates";
import { container } from "../../di/container";
import { readServiceConfig } from "../../dispatcher/dispatcher";
import {
  SCHEMA_CHANGE_PERMISSIONS,
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
  type RouteGrant,
} from "../../domains/auth/system-write-policy";
import { collectionTableName } from "../../domains/collections/services/collection-utils";
import { resolveSingleTableName } from "../../domains/singles/services/resolve-single-table-name";
import { hasLifecycle } from "../../domains/versions/recorded-status";
import { awaitBootSeeding } from "../../init/seed-permissions";
import { writeGateFor } from "../../lib/immutable-system-fields";
import { settingsWritePermission } from "../../plugins/settings-permission";

// ============================================================================
// Authorization Helpers
// ============================================================================

/**
 * Collection entry methods that operate on collection data (not definitions).
 *
 * Membership decides which permission a method resolves to, and the fallthrough
 * is not a refusal: a method absent from this set lands on the definition branch
 * and demands every schema change permission. That denies the editors who hold
 * `update-{slug}` and grants the request to a caller who holds settings but no
 * access to the collection, so an omission fails in both directions at once.
 * Exported so the route-parser suite can assert every entry route's method
 * against it rather than restating the list.
 */
/**
 * The collection entry methods whose dispatcher handler reads through the
 * query service's filtered read: a list, a count and a read by id, which
 * answers an entry outside a read rule's filter as missing, and what changed
 * in a translation's source, which is asked through that read.
 */
const FILTERED_READ_METHODS: ReadonlySet<string> = new Set([
  "listEntries",
  "countEntries",
  "getEntry",
  "getEntrySourceChange",
  "getEntryTranslationUnits",
]);

/**
 * The entry writes whose service matches the entry against a write rule's
 * filter: an update, a delete, the writes an editor makes through an entry's
 * versions, each judged as an update of the entry, and the bulk writes, which
 * judge each entry they name or match as the single writes do.
 */
const FILTERED_WRITE_METHODS: ReadonlySet<string> = new Set([
  "updateEntry",
  "deleteEntry",
  "restoreEntryVersion",
  "discardWorkingDraft",
  "takeLiveSharedValues",
  "discardSharedChanges",
  "autosaveEntry",
  "keepEntryTranslation",
  "acceptEntrySuggestion",
  "dismissEntrySuggestion",
  "bulkUpdateEntries",
  "bulkDeleteEntries",
  "bulkUpdateByQuery",
]);

/**
 * The writes whose route asks the grant alone, as their languages are known
 * only once their entries are read: a restore, which writes the restored
 * version's language, and a delete, which removes each language its entry
 * holds. The write asks the rule in those languages, before it writes.
 */
const GRANT_ONLY_WRITE_METHODS: ReadonlySet<string> = new Set([
  "restoreEntryVersion",
  "restoreSingleVersion",
  "deleteEntry",
  "bulkDeleteEntries",
]);

export const COLLECTION_ENTRY_METHODS = new Set([
  "listEntries",
  "createEntry",
  "getEntry",
  "updateEntry",
  "deleteEntry",
  "bulkDeleteEntries",
  "bulkUpdateEntries",
  "bulkUpdateByQuery",
  "countEntries",
  "duplicateEntry",
  "publishAllLocales",
  "unpublishAllLocales",
  "publishParts",
  "unpublishParts",
  // What publishing every language would do. A read, but admitted on the
  // publish grant as the publish is (LIFECYCLE_ROUTE_ACTIONS).
  "previewPublishAllLocales",
  // Version history is guarded by the same per-collection read permission as
  // the entry itself; the document-level rules run inside the methods.
  "listEntryVersions",
  // The entry's content events, guarded the same way.
  "listEntryEvents",
  "getEntryVersion",
  "getEntryVersionDiff",
  // Restoring writes the document, so the route parser marks it an `update`
  // operation and this resolves to the `update-{slug}` permission.
  "restoreEntryVersion",
  // Naming a version writes history rather than the document, but it is still
  // a write and resolves to the same permission.
  "setEntryVersionLabel",
  // Marking a version seen changes only the caller's own marker; the route
  // parser marks it a `read`, so it resolves to `read-{slug}`.
  "markEntryVersionSeen",
  // Discarding the working draft reverts the document to its live row; the
  // route parser marks it an `update` operation, so it resolves to the
  // `update-{slug}` permission rather than a definition mutation's settings grants.
  "discardWorkingDraft",
  // Taking the live shared values rewrites the pending change, as a discard
  // does, so it is authorized as an update of the entry too.
  "takeLiveSharedValues",
  // Discarding the shared changes in a language's pending work only removes
  // pending work: an update of the entry, as a discard is.
  "discardSharedChanges",
  // Storing a recovery point writes the entry's content into history, so it is
  // authorized as an update of the entry like a discard is.
  "autosaveEntry",
  // Reading one back is a read of the entry's own content.
  "getEntryAutosave",
  // What changed in a translated field's source is a read of the entry's own
  // content; keeping its translation is authorized as an update of it.
  "getEntrySourceChange",
  "keepEntryTranslation",
  // The entry's translatable texts are a read of it; accepting a suggestion
  // writes one of them, and dismissing one decides about it, so each is
  // authorized as an update.
  "getEntryTranslationUnits",
  "acceptEntrySuggestion",
  "dismissEntrySuggestion",
]);

/**
 * Single document methods (read/update content, not schema definitions).
 *
 * Carries the same fallthrough hazard as `COLLECTION_ENTRY_METHODS` above.
 */
export const SINGLE_DOCUMENT_METHODS = new Set([
  "getSingleDocument",
  "updateSingleDocument",
  // Read-only history for the document, guarded by the same read permission.
  "listSingleVersions",
  // The document's content events, guarded the same way.
  "listSingleEvents",
  "getSingleVersion",
  "getSingleVersionDiff",
  // A write, authorized as an update of the document.
  "restoreSingleVersion",
  // Changes only the caller's own marker, so it is named in the read branch
  // below and resolves to `read`.
  "markSingleVersionSeen",
  // Also a write. Deliberately absent from the read allowlist below, so the
  // action resolves to `update` by default.
  "setSingleVersionLabel",
  // A write for the same reason as the collection entry's autosave, and left
  // out of the read branch below so it resolves to `update`.
  "autosaveSingle",
  // The matching read. Named in the read branch below, so it resolves to
  // `read` rather than demanding update permission by sharing this set.
  "getSingleAutosave",
  // Publishing every language writes the document's status, so the route parser
  // marks it an `update` and this resolves it to `update-{slug}` rather than a
  // definition mutation's settings grants. The service checks `publish-{slug}`
  // on top, which no route-level gate can express.
  "publishAllSingleLocales",
  // What publishing every language would do, without doing it. A read, but
  // admitted on the publish grant as the publish is (LIFECYCLE_ROUTE_ACTIONS).
  "previewPublishAllSingleLocales",
  // Publishing or unpublishing chosen parts of the Single: admitted on the grant of that action,
  // as a collection entry's are (LIFECYCLE_ROUTE_ACTIONS), never on a definition's.
  "publishSingleParts",
  "unpublishSingleParts",
  // Discarding the working draft reverts the document to its live row. Left out
  // of the read branch below so it resolves to `update-{slug}`: a caller who may
  // not update the document may not throw away its pending edits either.
  "discardSingleWorkingDraft",
  // Taking the live shared values rewrites the pending change: an update too.
  "takeLiveSingleSharedValues",
  // Discarding the shared changes in a language's pending work: an update too.
  "discardSingleSharedChanges",
  // A read, named in the read branch below; keeping a translation is an update.
  "getSingleSourceChange",
  "keepSingleTranslation",
  // The same for its translatable texts, and for a suggestion for one.
  "getSingleTranslationUnits",
  "acceptSingleSuggestion",
  "dismissSingleSuggestion",
]);

/**
 * Read methods that still need resolved role slugs, even though reads normally
 * skip the lookup.
 *
 * Every method here runs the caller through `checkCollectionAccess`, whose
 * RBAC gate matches the caller's permissions against the roles forwarded in
 * the request context. A caller arriving without roles is therefore treated
 * as holding no roles, so a role-based rule denies a legitimately permitted
 * reader. Super-admin authority is not among them: the gate looks it up.
 *
 * The version methods surface that denial as a 404, since their gate does not
 * disclose existence, and the two version `get*` methods additionally return a
 * snapshot redacted by field-level `access.read`, which reads the same set.
 *
 * The entry and Single document reads are here because they forward the caller
 * into their query service, which evaluates the entity's stored read rules for
 * them.
 * Resolving roles costs a permissions lookup on every entry read; a read that
 * silently ignores the rule it was configured with is the worse tradeoff.
 */
const ROLE_AWARE_READ_METHODS = new Set([
  // The autosave reads run through the same gate the version reads use, so
  // they need resolved roles for the same reason: without them a caller arrives
  // holding no roles, and the gate answers not-found for the author whose own
  // recovery point it is.
  "getEntryAutosave",
  "getSingleAutosave",
  // Marking a version seen runs the same document gate as reading it.
  "markEntryVersionSeen",
  "markSingleVersionSeen",
  // The preview of a publish of every language runs the publish's own gate,
  // which reads roles as the publish's does.
  "previewPublishAllSingleLocales",
  "previewPublishAllLocales",
  "listEntries",
  "getEntry",
  "countEntries",
  "getSingleDocument",
  "listEntryVersions",
  "getEntryVersion",
  "getEntryVersionDiff",
  "listSingleVersions",
  "getSingleVersion",
  "getSingleVersionDiff",
  // A document's events run the same document gate, which reads roles.
  "listEntryEvents",
  "listSingleEvents",
  // What changed in a field's source is read through the document's own read,
  // and so are its translatable texts.
  "getEntrySourceChange",
  "getSingleSourceChange",
  "getEntryTranslationUnits",
  "getSingleTranslationUnits",
  // Where a field group is used, and the field-group list's use counts, name
  // only the collections and Singles the reader may read, by the read
  // decision that reads roles: without them a role-admitted owner is left out
  // and the field group looks used less, or not at all.
  "listComponents",
  "getComponentUsedBy",
]);

/**
 * Decide whether a request needs its role slugs resolved before dispatch.
 *
 * Resolving roles costs a permissions query for session auth, so it is opt-in:
 * collection and single mutations consume them for hook context and access
 * rules, and the reads in {@link ROLE_AWARE_READ_METHODS} consume them to run
 * the access gate. Every other route reads no roles and must not pay for
 * the lookup.
 */
export function needsResolvedRoles(
  service: string,
  method: string,
  httpMethod: string
): boolean {
  if (ROLE_AWARE_READ_METHODS.has(method)) return true;
  if (service !== "collections" && service !== "singles") return false;
  return (
    httpMethod !== "GET" && httpMethod !== "HEAD" && httpMethod !== "OPTIONS"
  );
}

export const _needsResolvedRolesForTest = needsResolvedRoles;

/**
 * What a refused read of permissions names, whichever of the grants it
 * accepts the caller lacked.
 */
const READING_PERMISSIONS: RefusalTarget = LIST_READ_GATES.permissions.names;

/**
 * Centralized permission resolver for all API service endpoints.
 *
 * Determines the correct permission check for each service/method combination
 * and delegates to the appropriate middleware function.
 *
 * @returns Auth result — either `{ user }` on success or `ErrorResponse` on failure.
 */
/**
 * The write routes a caller may reach on update, or on publish or unpublish
 * alone ({@link requireCollectionWriteAccess}): the service judges a write
 * that changes only the status by that gate, and any other by update.
 */
const STATUS_WRITE_METHODS: ReadonlySet<string> = new Set([
  "updateEntry",
  "bulkUpdateEntries",
  "bulkUpdateByQuery",
  "updateSingleDocument",
]);

/** The table a Single's document is stored in, as its record names it. */
function singleTableNameOf(record: unknown, slug: string): string {
  const stored =
    typeof record === "object" && record !== null
      ? (record as { tableName?: unknown }).tableName
      : undefined;
  return typeof stored === "string" && stored.length > 0
    ? stored
    : resolveSingleTableName({ slug });
}

/**
 * The action a status write route's request asks, read only once every
 * action has refused it, so the refusal names that action: the gate the
 * services judge the write by ({@link writeGateFor}). A bulk route carries
 * the write as its body's `data`. The body is read from a copy, and a body or
 * lookup that cannot be read is answered as update, since only the refusal's
 * words depend on it.
 */
function actionAskedBy(
  req: Request,
  method: string,
  entity: "collection" | "single",
  slug: string
): () => Promise<"update" | "publish" | "unpublish"> {
  return async () => {
    try {
      const body: unknown = JSON.parse(await req.clone().text());
      const write =
        method === "bulkUpdateEntries" || method === "bulkUpdateByQuery"
          ? (body as { data?: unknown } | null)?.data
          : body;
      if (typeof write !== "object" || write === null || Array.isArray(write)) {
        return "update";
      }
      // The entity's record, as the services read it: its lifecycle, and the table whose
      // contributed columns the write may name, which the gate leaves out as the write does.
      const record =
        entity === "single"
          ? await container
              .get<{
                getSingleBySlug(slug: string): Promise<unknown>;
              }>("singleRegistryService")
              .getSingleBySlug(slug)
          : await container
              .get<{
                getCollectionBySlug(slug: string): Promise<unknown>;
              }>("collectionRegistryService")
              .getCollectionBySlug(slug);
      return await writeGateFor(
        write as Record<string, unknown>,
        entity,
        entity === "single"
          ? singleTableNameOf(record, slug)
          : collectionTableName(record, slug),
        () => hasLifecycle(record)
      );
    } catch {
      return "update";
    }
  };
}

/**
 * The routes that change only the status of every language, each admitted on
 * its own action's grant rather than update; the service asks that action's
 * rule in each language the change puts live.
 */
const LIFECYCLE_ROUTE_ACTIONS: Readonly<
  Record<string, "publish" | "unpublish">
> = {
  publishAllLocales: "publish",
  unpublishAllLocales: "unpublish",
  publishParts: "publish",
  unpublishParts: "unpublish",
  publishAllSingleLocales: "publish",
  previewPublishAllSingleLocales: "publish",
  publishSingleParts: "publish",
  unpublishSingleParts: "unpublish",
  previewPublishAllLocales: "publish",
};

/**
 * The collection entry and Single document methods a visitor, a request
 * carrying no credential, may reach: reading, counting and the plain writes of
 * one entry or document, judged by the Public role. A version, an event, an
 * autosave, a bulk write and every lifecycle route still need a signed-in
 * caller: a visitor reads published content only and never publishes.
 */
const VISITOR_METHODS: ReadonlySet<string> = new Set([
  "listEntries",
  "countEntries",
  "getEntry",
  "createEntry",
  "updateEntry",
  "deleteEntry",
  "getSingleDocument",
  "updateSingleDocument",
]);

/** Whether a route serves a visitor: an entry or document method it admits one at. */
export function servesVisitor(service: string, method: string): boolean {
  return VISITOR_SERVICES.has(service) && VISITOR_METHODS.has(method);
}

/** The services whose entry and document routes serve a visitor. */
const VISITOR_SERVICES: ReadonlySet<string> = new Set([
  "collections",
  "singles",
]);

export async function resolveAuthorization(
  req: Request,
  service: string,
  method: string,
  operation: string,
  routeParams: Record<string, string> | undefined,
  httpMethod: string,
  // Whether the request's path names one entry; see the caller.
  entryInPath = false
): Promise<AuthContext | ErrorResponse | null> {
  // --- Collection endpoints ---
  if (service === "collections") {
    if (COLLECTION_ENTRY_METHODS.has(method)) {
      // Entry operations → {action}-{collectionSlug}
      const slug = routeParams?.collectionName || "";
      const route = {
        method,
        params: routeParams ?? {},
        namesOne: entryInPath,
        // A list, a count and a read by id read through the query service's
        // filtered read, which applies a read rule's filter; every other entry
        // route refuses a caller whose rule answers one.
        appliesReadFilter: FILTERED_READ_METHODS.has(method),
        // The entry writes whose service matches the entry against a write
        // rule's filter let such a caller through on it the same way.
        appliesWriteFilter: FILTERED_WRITE_METHODS.has(method),
        admitsVisitor: VISITOR_METHODS.has(method),
      };
      if (STATUS_WRITE_METHODS.has(method)) {
        return requireCollectionWriteAccess(
          req,
          slug,
          route,
          actionAskedBy(req, method, "collection", slug)
        );
      }
      const lifecycle = LIFECYCLE_ROUTE_ACTIONS[method];
      if (lifecycle) {
        return requireLifecycleAccess(req, lifecycle, slug, route);
      }
      if (GRANT_ONLY_WRITE_METHODS.has(method)) {
        return requireGrantAccess(
          req,
          getActionFromOperation(operation),
          slug,
          route
        );
      }
      return requireCollectionAccess(
        req,
        getActionFromOperation(operation),
        slug,
        route
      );
    }
    if (method === "getCollection") {
      const slug = routeParams?.collectionName || "";
      return requireCollectionAccess(req, "read", slug, {
        method,
        params: routeParams ?? {},
      });
    }
    // Definition mutations (create/update/delete collection). The grant is
    // declared once, in `auth/collection-definition-policy`, because the
    // setup card asks the same question to decide whether to OFFER
    // the step -- and a copy there would go on asking for a grant this route
    // had stopped requiring.
    return requireAllPermissions(req, COLLECTION_DEFINITION_PERMISSIONS);
  }

  // --- Singles endpoints ---
  if (service === "singles") {
    if (SINGLE_DOCUMENT_METHODS.has(method)) {
      // Document operations → {action}-{singleSlug}. The read-only methods
      // must not demand update permission just by sharing this set.
      const action =
        method === "getSingleDocument" ||
        method === "listSingleVersions" ||
        method === "listSingleEvents" ||
        method === "getSingleVersion" ||
        method === "getSingleVersionDiff" ||
        method === "getSingleAutosave" ||
        method === "getSingleSourceChange" ||
        method === "getSingleTranslationUnits" ||
        method === "markSingleVersionSeen"
          ? "read"
          : "update";
      const slug = routeParams?.slug || "";
      const route = {
        method,
        params: routeParams ?? {},
        // A Single is its one document, named by its slug.
        namesOne: true,
        admitsVisitor: VISITOR_METHODS.has(method),
      };
      if (STATUS_WRITE_METHODS.has(method)) {
        return requireCollectionWriteAccess(
          req,
          slug,
          route,
          actionAskedBy(req, method, "single", slug)
        );
      }
      const lifecycle = LIFECYCLE_ROUTE_ACTIONS[method];
      if (lifecycle) {
        return requireLifecycleAccess(req, lifecycle, slug, route);
      }
      if (GRANT_ONLY_WRITE_METHODS.has(method)) {
        return requireGrantAccess(req, action, slug, route);
      }
      return requireCollectionAccess(req, action, slug, route);
    }
    if (method === "getSingleSchema") {
      const slug = routeParams?.slug || "";
      return requireCollectionAccess(req, "read", slug, {
        method,
        params: routeParams ?? {},
      });
    }
    // Definition mutations (create/delete single, update schema) are schema
    // changes: create, update and delete on settings, all three.
    return requireAllPermissions(req, SCHEMA_CHANGE_PERMISSIONS);
  }

  // --- Plugin settings → the SETTINGS permissions ---
  //
  // Without this branch these routes fell through to the default mapping,
  // which asks for `read-pluginSettings` / `update-pluginSettings`. Neither is
  // seeded — settings are granted by their plain permissions on `settings` —
  // so every settings administrator got a 403 and only the super-admin bypass
  // could use the API at all.
  if (service === "pluginSettings") {
    // A plugin may name its own permission for its settings in place of
    // `update-settings` (`contributes.settingsPermission`), checked at boot to
    // be one it declares.
    //
    // Services are booted before the declaration is read, as the dispatch
    // after this gate boots them anyway. On a cold process neither config
    // answered for the boot: the registered one did not exist yet, and the
    // handler's still held the plugins as declared, before a `setup`
    // transformer could change one's `settingsPermission`. Either way the
    // first request was judged against a permission the dispatch would not
    // serve under. Booted, the registered config is the plugin list the
    // dispatch reads; the handler's config stays the fallback for a process
    // that registered without one.
    //
    // The caller is authenticated first. A request this gate refuses for want
    // of a session or key must not make the process boot, run its startup
    // migrations or start plugins, which is why the dispatch path keeps
    // authorization ahead of boot too. Authentication boots only for a session
    // token whose signature verified, to read whether its account may still
    // use it; anything else is refused without a booted service.
    //
    // The permission is judged on that same caller rather than by
    // authenticating the request again: each authentication of an API key
    // spends a slot of its rate limit, so a second one counted every settings
    // request twice and refused a key with one request left.
    //
    // So the caller is read once the grants it carries are settled. A boot
    // already in flight may still be seeding the plugin's permission and
    // granting it as it goes, and a key's grants read before it finished lack
    // what the boot gave them. This waits only for a boot another request
    // started, and never starts one itself.
    await awaitBootSeeding();
    const caller = await requireAuthentication(req);
    if (isErrorResponse(caller)) return caller;
    await ensureServicesInitialized();
    const write = settingsWritePermission(
      readServiceConfig()?.plugins ?? getHandlerConfig()?.plugins,
      routeParams?.plugin
    );
    if (httpMethod === "GET") {
      // Whoever may change the settings may also read them: a grant of the
      // plugin's permission alone would otherwise open a page that cannot load.
      return authorizeCallerForAny(caller, [
        ...SYSTEM_READ_POLICY.settings.read.anyOf,
        write,
      ]);
    }
    // A write to a plugin's configuration is a settings change, so it takes
    // the same permission a settings change takes anywhere else, unless the
    // plugin named its own: then that one alone, so a settings role does not
    // reach settings the plugin kept to a narrower role.
    return authorizeCaller(caller, write.action, write.resource);
  }

  // --- Email providers → their own action on email-providers ---
  if (service === "emailProviders") {
    // The provider catalog is the one read a CREATOR also needs. The
    // permissions are seeded independently, so a role holding only
    // create-email-providers can POST a provider and would otherwise be denied
    // the descriptors describing which fields that provider requires --
    // leaving the grant unusable for exactly the contributed providers the
    // catalog exists to describe. It exposes definitions, never stored records.
    return requireListRead(
      req,
      emailGrant("emailProviders", method, httpMethod)
    );
  }

  // --- Email templates → their own action on email-templates ---
  if (service === "emailTemplates") {
    return requireListRead(
      req,
      emailGrant("emailTemplates", method, httpMethod)
    );
  }

  // --- User fields → their own action on settings ---
  if (service === "userFields") {
    const action = getActionFromMethod(httpMethod);
    return requireAnyPermission(req, [{ action, resource: "settings" }]);
  }

  // --- Field groups → their own action on settings ---
  if (service === "field-groups") {
    // 🔴 The HTTP verb is a PROXY for the action, and these two methods are where the proxy is
    // wrong: both travel over POST while rewriting an EXISTING definition. Verb-derived
    // authorization therefore demands `create` from a principal who may only update — and, in the
    // direction that matters, lets a create-only principal rewrite definitions they may not touch.
    // The route parser already classifies both as `update`; this map is what makes the permission
    // agree with that classification rather than re-deriving a second, contradictory answer.
    const FIELD_GROUP_ACTION_OVERRIDES: Readonly<Record<string, string>> = {
      applyComponentSchemaChanges: "update",
      reconcileComponent: "update",
      // The one entry here that makes the requirement STRICTER than its verb rather than merely
      // correcting it: a GET would otherwise resolve to `read`. The repair plan exposes live
      // column shapes and the drift against the stored definition, so it takes the permission the
      // repair takes — a principal who may only read definitions must not enumerate that.
      previewComponentReconcile: "update",
    };
    const action =
      FIELD_GROUP_ACTION_OVERRIDES[method] ?? getActionFromMethod(httpMethod);
    return requireAnyPermission(req, [{ action, resource: "settings" }]);
  }

  // --- RBAC: roles and permissions ---
  if (service === "rbac") {
    // listRolePermissions: allow read-roles or read-permissions
    // (role edit form needs this to populate the PermissionMatrix)
    if (method === "listRolePermissions") {
      return requireAnyPermission(
        req,
        [
          { action: "read", resource: "roles" },
          { action: "read", resource: "permissions" },
        ],
        READING_PERMISSIONS
      );
    }

    // The permissions and roles lists: the gates the dashboard's counts of
    // them read too.
    if (method === "listPermissions") {
      return requireListRead(req, LIST_READ_GATES.permissions);
    }
    if (method === "listRoles") {
      return requireListRead(req, LIST_READ_GATES.roles);
    }

    // addPermissionToRole, removePermissionFromRole → update-roles
    // (assigning/removing permissions from a role is a role update operation)
    if (
      method === "addPermissionToRole" ||
      method === "removePermissionFromRole"
    ) {
      return requirePermission(req, "update", "roles");
    }

    // addRoleInheritance, removeRoleInheritance → update-roles
    // (managing role hierarchy is a role update operation)
    if (method === "addRoleInheritance" || method === "removeRoleInheritance") {
      return requirePermission(req, "update", "roles");
    }

    // assignRoleToUser, unassignRoleFromUser → update-users
    // (role assignment is performed from the user edit form — a user management workflow)
    if (method === "assignRoleToUser" || method === "unassignRoleFromUser") {
      return requirePermission(req, "update", "users");
    }

    // getPermissionById: allow read-roles or read-permissions
    // (reading a single permission is needed for display and role editing)
    if (method === "getPermissionById") {
      return requireAnyPermission(
        req,
        [
          { action: "read", resource: "roles" },
          { action: "read", resource: "permissions" },
        ],
        READING_PERMISSIONS
      );
    }

    // ensurePermission, updatePermission, deletePermissionById → manage-permissions (or CRUD)
    // (creating/modifying/deleting permissions requires the manage-permissions grant)
    if (
      method === "ensurePermission" ||
      method === "updatePermission" ||
      method === "deletePermissionById"
    ) {
      const action = getActionFromMethod(httpMethod);
      return requireAnyPermission(req, [
        { action, resource: "permissions" },
        { action: "manage", resource: "permissions" },
      ]);
    }

    // Default role CRUD: map HTTP method to action against "roles" resource
    // (listRoles, getRoleById, createRole, updateRole, deleteRole, etc.)
    const action = getActionFromMethod(httpMethod);
    return requirePermission(req, action, "roles");
  }

  // The users list: the gate the dashboard's user count reads too.
  if (service === "users" && method === "listUsers") {
    return requireListRead(req, LIST_READ_GATES.users);
  }

  // --- A user's external identities: the user-management gates ---
  // Listed with the user read every other per-user view takes; unlinked
  // with the user update the role-assignment routes take, for the same
  // reason they do — an identity is managed from the user's own edit
  // surface, a user-management workflow, not a deletion of the user.
  if (service === "identities") {
    if (method === "listUserIdentities") {
      return requirePermission(req, "read", "users");
    }
    if (method === "unlinkUserIdentity") {
      return requirePermission(req, "update", "users");
    }
  }

  // --- Default: {action}-{service} (e.g., read-users, create-users) ---
  const action = getActionFromMethod(httpMethod);
  return requirePermission(req, action, service);
}

/**
 * The permission gate, reachable without a session or a database: what it
 * asks of a caller is the decision under test, and the checks it delegates
 * to are covered where they are defined.
 */
export const _resolveAuthorizationForTest = resolveAuthorization;

/**
 * The catch-all Email routes whose grant is not their verb's action, each the
 * system policy's entry for what it does, as the standalone routes ask it:
 * choosing a provider type is a read or a create, making a provider the
 * default updates it, a test send through a provider or a template preview
 * creates nothing stored and asks create, and checking a saved provider takes
 * the edit grant, because it is an edit's first step and tries the provider's
 * stored secrets.
 */
const EMAIL_METHOD_GRANTS: Readonly<Record<string, RouteGrant>> = {
  listProviderTypes: SYSTEM_READ_POLICY.emailProviders.readTypes,
  // A saved provider's check travels over POST, but it is an edit's first
  // step and tries the provider's stored secrets, so it takes the grant an
  // edit takes: read from the verb, a person who may only add providers
  // could point another provider's stored sign-in at a server of their own.
  checkSavedProvider: SYSTEM_WRITE_POLICY.emailProviders.update,
  setDefault: SYSTEM_WRITE_POLICY.emailProviders.makeDefault,
  testProvider: SYSTEM_WRITE_POLICY.emailProviders.sendTest,
  previewTemplate: SYSTEM_WRITE_POLICY.emailTemplates.preview,
};

/**
 * The grant a catch-all Email route asks, read from the system policies:
 * its method's own entry where it has one, else the entry for the action its
 * verb names.
 */
function emailGrant(
  resource: "emailProviders" | "emailTemplates",
  method: string,
  httpMethod: string
): RouteGrant {
  const named = EMAIL_METHOD_GRANTS[method];
  if (named) return named;
  const action = getActionFromMethod(httpMethod);
  if (action === "create" || action === "update" || action === "delete") {
    return SYSTEM_WRITE_POLICY[resource][action];
  }
  return SYSTEM_READ_POLICY[resource].read;
}

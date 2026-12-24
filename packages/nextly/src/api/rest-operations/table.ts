/**
 * The REST operations under `/collections`, `/singles`, `/me` and `/api-keys`, declared as data:
 * every route the router answers under those four resources, each once, at its real shape. The
 * router matches requests against these rows (`match.ts`) and the OpenAPI document is built from
 * the same rows, so what is answered and what is documented are one list.
 *
 * Each row's `service`, `method`, `operation` and `:name` segments are what the route parsers in
 * `route-handler/routes/` answered for the same request, so moving a resource onto the table
 * changes no answer. The few answers the parsers give that a path of exact length cannot express
 * are listed at the end of this file rather than imitated.
 *
 * @module api/rest-operations/table
 * @experimental
 */
import { PublishPartsBody } from "../../dispatcher/handlers/publish-parts-body";
import {
  CreateApiKeySchema,
  UpdateApiKeySchema,
} from "../../schemas/_zod/api-keys";

import type { RestAuth, RestOperation } from "./operation";

// ============================================================================
// Who may call, as the access step judges it
// ============================================================================

/** Any signed-in person or API key, holding no particular permission. */
const SIGNED_IN: RestAuth = { kind: "signed-in" };

/** A signed-in person, never an API key. */
const PERSON: RestAuth = { kind: "person" };

/**
 * The internal schema routes' auth, as far as `RestAuth` can say it. Their gate asks every schema
 * change permission at once (create, update and delete on `settings`, `SCHEMA_CHANGE_PERMISSIONS`),
 * which the type has no way to spell, and the document leaves internal rows out, so their auth is
 * not documented: only that the caller is signed in.
 */
const SCHEMA_CHANGE: RestAuth = { kind: "signed-in" };

/** Reading the collection or Single the path names, signed in. */
const READ: RestAuth = { kind: "permission", action: "read", target: "entity" };

/** Reading it, with a caller carrying no credential judged by the Public role. */
const READ_OR_VISITOR: RestAuth = {
  kind: "permission",
  action: "read",
  target: "entity",
  visitor: true,
};

/** Updating the collection or Single the path names, signed in. */
const UPDATE: RestAuth = {
  kind: "permission",
  action: "update",
  target: "entity",
};

/**
 * A write that may change only the status (`requireCollectionWriteAccess`): admitted on update,
 * or on publish or unpublish alone, and the service then judges the write by the gate it needs.
 */
const STATUS_WRITE: RestAuth = {
  kind: "permission",
  action: "update",
  target: "entity",
  anyOf: ["publish", "unpublish"],
};

/** The same, with a visitor judged on update alone by the Public role: it never publishes. */
const STATUS_WRITE_OR_VISITOR: RestAuth = {
  kind: "permission",
  action: "update",
  target: "entity",
  anyOf: ["publish", "unpublish"],
  visitor: true,
};

/**
 * A publish of every language or of chosen parts (`requireLifecycleAccess`): admitted on publish,
 * or on update, since a target with no lifecycle has nothing to publish and its service says so.
 */
const PUBLISH: RestAuth = {
  kind: "permission",
  action: "publish",
  target: "entity",
  anyOf: ["update"],
};

/** The matching unpublish, admitted on unpublish or on update. */
const UNPUBLISH: RestAuth = {
  kind: "permission",
  action: "unpublish",
  target: "entity",
  anyOf: ["update"],
};

/** Reading API keys: `read-api-keys`, or `update-api-keys`, which admits every key operation. */
const READ_API_KEYS: RestAuth = {
  kind: "permission",
  action: "read",
  target: "api-keys",
  anyOf: ["update"],
};

// ============================================================================
// The operations
// ============================================================================

/**
 * The resources whose every route is a row below: the router answers a path under any of them
 * from this table alone.
 */
export const REST_OPERATION_RESOURCES: ReadonlySet<string> = new Set([
  "collections",
  "singles",
  "me",
  "api-keys",
]);

export const REST_OPERATIONS: readonly RestOperation[] = [
  // --------------------------------------------------------------------------
  // Collection definitions: the Schema Builder's own routes, so internal. The
  // reads are gated as a read of the collection, or as any signed-in caller
  // for the list the sidebar draws; the writes as a schema change.
  // --------------------------------------------------------------------------
  {
    id: "listCollections",
    verb: "GET",
    path: ["collections"],
    service: "collections",
    method: "listCollections",
    operation: "list",
    summary: "List the collections, as the admin's sidebar reads them.",
    auth: SIGNED_IN,
    envelope: "list",
    stability: "stable",
    internal: true,
  },
  {
    id: "createCollection",
    verb: "POST",
    path: ["collections"],
    service: "collections",
    method: "createCollection",
    operation: "create",
    summary: "Create a collection from the Schema Builder.",
    auth: SCHEMA_CHANGE,
    envelope: "mutation",
    stability: "stable",
    internal: true,
  },
  {
    id: "getCollection",
    verb: "GET",
    path: ["collections", ":collectionName"],
    service: "collections",
    method: "getCollection",
    operation: "single",
    summary: "Read a collection's definition.",
    auth: READ,
    envelope: "document",
    stability: "stable",
    internal: true,
  },
  {
    id: "updateCollection",
    verb: "PATCH",
    path: ["collections", ":collectionName"],
    service: "collections",
    method: "updateCollection",
    operation: "update",
    summary: "Change a collection's definition.",
    auth: SCHEMA_CHANGE,
    envelope: "mutation",
    stability: "stable",
    internal: true,
  },
  {
    id: "deleteCollection",
    verb: "DELETE",
    path: ["collections", ":collectionName"],
    service: "collections",
    method: "deleteCollection",
    operation: "delete",
    summary: "Delete a collection.",
    auth: SCHEMA_CHANGE,
    envelope: "mutation",
    stability: "stable",
    internal: true,
  },
  {
    id: "checkCollectionAddress",
    verb: "POST",
    path: ["collections", "schema", "address-check"],
    service: "collections",
    method: "checkCollectionAddress",
    operation: "single",
    summary:
      "Say what creating a collection under an address would answer, before it is created.",
    auth: SCHEMA_CHANGE,
    envelope: "data",
    stability: "stable",
    internal: true,
  },
  {
    id: "getCollectionSchema",
    verb: "GET",
    path: ["collections", "schema", ":collectionName"],
    service: "collections",
    method: "getCollection",
    operation: "single",
    summary:
      "Read a collection's definition with its field groups' fields filled in, for the Schema Builder.",
    auth: READ,
    envelope: "document",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "previewCollectionDelete",
    verb: "GET",
    path: ["collections", "schema", ":collectionName", "delete-impact"],
    service: "collections",
    method: "previewCollectionDelete",
    operation: "single",
    summary:
      "Say what deleting a collection would take with it, without deleting it.",
    auth: SCHEMA_CHANGE,
    envelope: "data",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "previewCollectionSchemaChanges",
    verb: "POST",
    path: ["collections", "schema", ":collectionName", "preview"],
    service: "collections",
    method: "previewSchemaChanges",
    operation: "single",
    summary:
      "Say what a change to a collection's fields would do to its stored values, without making it.",
    auth: SCHEMA_CHANGE,
    envelope: "data",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "collectionTypeChangeTargets",
    verb: "POST",
    path: ["collections", "schema", ":collectionName", "type-change-targets"],
    service: "collections",
    method: "typeChangeTargets",
    operation: "single",
    summary:
      "List the types a saved field of a collection could change to, and what each would do to its values.",
    auth: SCHEMA_CHANGE,
    envelope: "list",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "applyCollectionSchemaChanges",
    verb: "POST",
    path: ["collections", "schema", ":collectionName", "apply"],
    service: "collections",
    method: "applySchemaChanges",
    operation: "update",
    summary: "Apply a confirmed change to a collection's fields.",
    auth: SCHEMA_CHANGE,
    envelope: "action",
    stability: "stable",
    internal: true,
    trailing: true,
  },

  // --------------------------------------------------------------------------
  // Collection entries: reads, writes, counts and bulk changes. A visitor is
  // judged by the Public role on the plain reads and writes of one entry and
  // on the list and count; the bulk writes need a signed-in caller.
  // --------------------------------------------------------------------------
  {
    id: "listCollectionEntries",
    verb: "GET",
    path: ["collections", ":collectionName", "entries"],
    service: "collections",
    method: "listEntries",
    operation: "list",
    summary: "List a collection's entries.",
    auth: READ_OR_VISITOR,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "createCollectionEntry",
    verb: "POST",
    path: ["collections", ":collectionName", "entries"],
    service: "collections",
    method: "createEntry",
    operation: "create",
    summary: "Create an entry in a collection.",
    auth: {
      kind: "permission",
      action: "create",
      target: "entity",
      visitor: true,
    },
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "updateCollectionEntriesByQuery",
    verb: "PATCH",
    path: ["collections", ":collectionName", "entries"],
    service: "collections",
    method: "bulkUpdateByQuery",
    operation: "update",
    summary:
      "Update every entry of a collection that the body's `where` filter matches.",
    auth: STATUS_WRITE,
    envelope: "bulk",
    stability: "stable",
  },
  {
    id: "countCollectionEntries",
    verb: "GET",
    path: ["collections", ":collectionName", "entries", "count"],
    service: "collections",
    method: "countEntries",
    operation: "count",
    summary: "Count a collection's entries.",
    auth: READ_OR_VISITOR,
    envelope: "count",
    stability: "stable",
    trailing: true,
  },
  {
    id: "bulkDeleteCollectionEntries",
    verb: "POST",
    path: ["collections", ":collectionName", "entries", "bulk-delete"],
    service: "collections",
    method: "bulkDeleteEntries",
    operation: "delete",
    summary: "Delete several entries of a collection, named by id.",
    // Asked on the grant alone: the service asks the rule in each language
    // the entries it deletes hold, before it deletes.
    auth: { kind: "permission", action: "delete", target: "entity" },
    envelope: "bulk",
    stability: "stable",
    trailing: true,
  },
  {
    id: "bulkUpdateCollectionEntries",
    verb: "POST",
    path: ["collections", ":collectionName", "entries", "bulk-update"],
    service: "collections",
    method: "bulkUpdateEntries",
    operation: "update",
    summary: "Update several entries of a collection, named by id.",
    auth: STATUS_WRITE,
    envelope: "bulk",
    stability: "stable",
    trailing: true,
  },
  {
    id: "getCollectionEntry",
    verb: "GET",
    path: ["collections", ":collectionName", "entries", ":entryId"],
    service: "collections",
    method: "getEntry",
    operation: "single",
    summary: "Read one entry of a collection.",
    auth: READ_OR_VISITOR,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "updateCollectionEntry",
    verb: "PATCH",
    path: ["collections", ":collectionName", "entries", ":entryId"],
    service: "collections",
    method: "updateEntry",
    operation: "update",
    summary: "Update one entry of a collection.",
    auth: STATUS_WRITE_OR_VISITOR,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "deleteCollectionEntry",
    verb: "DELETE",
    path: ["collections", ":collectionName", "entries", ":entryId"],
    service: "collections",
    method: "deleteEntry",
    operation: "delete",
    summary: "Delete one entry of a collection.",
    // Asked on the grant alone, as the bulk delete is.
    auth: {
      kind: "permission",
      action: "delete",
      target: "entity",
      visitor: true,
    },
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "duplicateCollectionEntry",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "duplicate",
    ],
    service: "collections",
    method: "duplicateEntry",
    operation: "create",
    summary: "Create a copy of one entry of a collection.",
    auth: { kind: "permission", action: "create", target: "entity" },
    envelope: "mutation",
    stability: "stable",
    trailing: true,
  },

  // --------------------------------------------------------------------------
  // Collection entries: publishing and unpublishing. Each is admitted on its
  // own action's grant, or on update; a preview of a publish is admitted as
  // the publish is, so a caller who may not publish is not told what it would
  // do.
  // --------------------------------------------------------------------------
  {
    id: "publishCollectionEntryAllLocales",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "publish-all",
    ],
    service: "collections",
    method: "publishAllLocales",
    operation: "update",
    summary: "Publish an entry in every language at once.",
    auth: PUBLISH,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "previewPublishCollectionEntryAllLocales",
    verb: "GET",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "publish-all",
    ],
    service: "collections",
    method: "previewPublishAllLocales",
    operation: "single",
    summary:
      "Say what publishing an entry in every language would do, language by language, without doing it.",
    auth: PUBLISH,
    envelope: "data",
    stability: "stable",
  },
  {
    id: "unpublishCollectionEntryAllLocales",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "unpublish-all",
    ],
    service: "collections",
    method: "unpublishAllLocales",
    operation: "update",
    summary: "Unpublish an entry in every language at once.",
    auth: UNPUBLISH,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "publishCollectionEntryParts",
    verb: "POST",
    path: ["collections", ":collectionName", "entries", ":entryId", "publish"],
    service: "collections",
    method: "publishParts",
    operation: "update",
    summary:
      "Publish the languages of an entry, and its shared part, that the body chooses.",
    auth: PUBLISH,
    body: PublishPartsBody,
    envelope: "mutation",
    stability: "experimental",
  },
  {
    id: "unpublishCollectionEntryParts",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "unpublish",
    ],
    service: "collections",
    method: "unpublishParts",
    operation: "update",
    summary:
      "Unpublish the languages of an entry, and its shared part, that the body chooses.",
    auth: UNPUBLISH,
    body: PublishPartsBody,
    envelope: "mutation",
    stability: "experimental",
  },

  // --------------------------------------------------------------------------
  // Collection entries: history. Nested under the entry, so the entry's own
  // read permission guards its events and versions; a write to history, or
  // through it to the entry, is judged as an update of the entry.
  // --------------------------------------------------------------------------
  {
    id: "listCollectionEntryEvents",
    verb: "GET",
    path: ["collections", ":collectionName", "entries", ":entryId", "events"],
    service: "collections",
    method: "listEntryEvents",
    operation: "list",
    summary: "List what has happened to an entry: its content events.",
    auth: READ,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "listCollectionEntryVersions",
    verb: "GET",
    path: ["collections", ":collectionName", "entries", ":entryId", "versions"],
    service: "collections",
    method: "listEntryVersions",
    operation: "list",
    summary: "List an entry's saved versions.",
    auth: READ,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "getCollectionEntryVersionDiff",
    verb: "GET",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      "diff",
    ],
    service: "collections",
    method: "getEntryVersionDiff",
    operation: "single",
    summary:
      "Compare two saved versions of an entry, named by `from` and `to` in the query.",
    auth: READ,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "getCollectionEntryAutosave",
    verb: "GET",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      "autosave",
    ],
    service: "collections",
    method: "getEntryAutosave",
    operation: "single",
    summary: "Read the caller's own recovery point for an entry.",
    auth: READ,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "autosaveCollectionEntry",
    verb: "PUT",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      "autosave",
    ],
    service: "collections",
    method: "autosaveEntry",
    operation: "update",
    summary: "Save the caller's rolling recovery point for an entry.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "discardCollectionEntryWorkingDraft",
    verb: "DELETE",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      "working-draft",
    ],
    service: "collections",
    method: "discardWorkingDraft",
    operation: "update",
    summary: "Discard an entry's pending changes, back to what is live.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "discardCollectionEntrySharedChanges",
    verb: "DELETE",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      "working-draft",
      "shared-changes",
    ],
    service: "collections",
    method: "discardSharedChanges",
    operation: "update",
    summary:
      "Discard the shared changes in one language's pending changes to an entry, so that language can be published alone.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "takeCollectionEntryLiveSharedValues",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      "working-draft",
      "take-live",
    ],
    service: "collections",
    method: "takeLiveSharedValues",
    operation: "update",
    summary:
      "Bring one language's pending change to an entry up to date with the live shared values.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "getCollectionEntryVersion",
    verb: "GET",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      ":versionNo",
    ],
    service: "collections",
    method: "getEntryVersion",
    operation: "single",
    summary: "Read one saved version of an entry.",
    auth: READ,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "setCollectionEntryVersionLabel",
    verb: "PATCH",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      ":versionNo",
    ],
    service: "collections",
    method: "setEntryVersionLabel",
    operation: "update",
    summary: "Name a saved version of an entry.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "markCollectionEntryVersionSeen",
    verb: "PUT",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      ":versionNo",
      "seen",
    ],
    service: "collections",
    method: "markEntryVersionSeen",
    operation: "single",
    summary:
      "Record that the caller has been shown a saved version of an entry.",
    // It changes only the caller's own marker, so reading the entry is what
    // it needs.
    auth: READ,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "restoreCollectionEntryVersion",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "versions",
      ":versionNo",
      "restore",
    ],
    service: "collections",
    method: "restoreEntryVersion",
    operation: "update",
    summary: "Restore an entry to one of its saved versions.",
    // Asked on the grant alone: the service asks the rule in the restored
    // version's language, before it writes.
    auth: UPDATE,
    envelope: "action",
    stability: "stable",
  },

  // --------------------------------------------------------------------------
  // Collection entries: translation work. Reading what changed in a source,
  // or the units of work, is a read of the entry; keeping a translation and
  // deciding a suggestion are updates of it.
  // --------------------------------------------------------------------------
  {
    id: "getCollectionEntrySourceChange",
    verb: "GET",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "source-change",
    ],
    service: "collections",
    method: "getEntrySourceChange",
    operation: "single",
    summary:
      "Say what changed in the source of one translated field of an entry, named by `locale` and `field` in the query.",
    auth: READ,
    envelope: "data",
    stability: "experimental",
  },
  {
    id: "getCollectionEntryTranslationUnits",
    verb: "GET",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "translation-units",
    ],
    service: "collections",
    method: "getEntryTranslationUnits",
    operation: "single",
    summary:
      "List an entry's units of translation work in the language `locale` names in the query.",
    auth: READ,
    envelope: "data",
    stability: "experimental",
  },
  {
    id: "keepCollectionEntryTranslation",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "keep-current",
    ],
    service: "collections",
    method: "keepEntryTranslation",
    operation: "update",
    summary:
      "Keep a translated field of an entry as it is after its source changed.",
    auth: UPDATE,
    envelope: "action",
    stability: "experimental",
  },
  {
    id: "acceptCollectionEntrySuggestion",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "suggestions",
      ":suggestionId",
      "accept",
    ],
    service: "collections",
    method: "acceptEntrySuggestion",
    operation: "update",
    summary:
      "Accept a translation suggestion for an entry, as suggested or as changed.",
    auth: UPDATE,
    envelope: "action",
    stability: "experimental",
  },
  {
    id: "dismissCollectionEntrySuggestion",
    verb: "POST",
    path: [
      "collections",
      ":collectionName",
      "entries",
      ":entryId",
      "suggestions",
      ":suggestionId",
      "dismiss",
    ],
    service: "collections",
    method: "dismissEntrySuggestion",
    operation: "update",
    summary: "Dismiss a translation suggestion for an entry.",
    auth: UPDATE,
    envelope: "action",
    stability: "experimental",
  },

  // --------------------------------------------------------------------------
  // Single definitions: the Schema Builder's own routes, so internal, as the
  // collection definitions are. `DELETE /singles/:slug` deletes the Single
  // itself, not its document. A Single's definition is read at
  // `/singles/:slug/schema` and its schema actions at `/singles/schema/:slug`.
  // --------------------------------------------------------------------------
  {
    id: "listSingles",
    verb: "GET",
    path: ["singles"],
    service: "singles",
    method: "listSingles",
    operation: "list",
    summary: "List the Singles, as the admin's sidebar reads them.",
    auth: SIGNED_IN,
    envelope: "list",
    stability: "stable",
    internal: true,
  },
  {
    id: "createSingle",
    verb: "POST",
    path: ["singles"],
    service: "singles",
    method: "createSingle",
    operation: "create",
    summary: "Create a Single from the Schema Builder.",
    auth: SCHEMA_CHANGE,
    envelope: "mutation",
    stability: "stable",
    internal: true,
  },
  {
    id: "deleteSingle",
    verb: "DELETE",
    path: ["singles", ":slug"],
    service: "singles",
    method: "deleteSingle",
    operation: "delete",
    summary: "Delete a Single made in the Schema Builder.",
    auth: SCHEMA_CHANGE,
    envelope: "action",
    stability: "stable",
    internal: true,
  },
  {
    id: "getSingleSchema",
    verb: "GET",
    path: ["singles", ":slug", "schema"],
    service: "singles",
    method: "getSingleSchema",
    operation: "single",
    summary: "Read a Single's definition.",
    auth: READ,
    envelope: "document",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "updateSingleSchema",
    verb: "PATCH",
    path: ["singles", ":slug", "schema"],
    service: "singles",
    method: "updateSingleSchema",
    operation: "update",
    summary: "Change a Single's definition from the Schema Builder.",
    auth: SCHEMA_CHANGE,
    envelope: "mutation",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "checkSingleAddress",
    verb: "POST",
    path: ["singles", "schema", "address-check"],
    service: "singles",
    method: "checkSingleAddress",
    operation: "single",
    summary:
      "Say what creating a Single under an address would answer, before it is created.",
    auth: SCHEMA_CHANGE,
    envelope: "data",
    stability: "stable",
    internal: true,
  },
  {
    id: "previewSingleSchemaChanges",
    verb: "POST",
    path: ["singles", "schema", ":slug", "preview"],
    service: "singles",
    method: "previewSingleSchemaChanges",
    operation: "single",
    summary:
      "Say what a change to a Single's fields would do to its stored values, without making it.",
    auth: SCHEMA_CHANGE,
    envelope: "data",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "singleTypeChangeTargets",
    verb: "POST",
    path: ["singles", "schema", ":slug", "type-change-targets"],
    service: "singles",
    method: "singleTypeChangeTargets",
    operation: "single",
    summary:
      "List the types a saved field of a Single could change to, and what each would do to its value.",
    auth: SCHEMA_CHANGE,
    envelope: "list",
    stability: "stable",
    internal: true,
    trailing: true,
  },
  {
    id: "applySingleSchemaChanges",
    verb: "POST",
    path: ["singles", "schema", ":slug", "apply"],
    service: "singles",
    method: "applySingleSchemaChanges",
    operation: "update",
    summary: "Apply a confirmed change to a Single's fields.",
    auth: SCHEMA_CHANGE,
    envelope: "action",
    stability: "stable",
    internal: true,
    trailing: true,
  },

  // --------------------------------------------------------------------------
  // Single documents: reading and updating a Single's one document, a visitor
  // judged by the Public role, and publishing it, admitted as a collection
  // entry's publish is.
  // --------------------------------------------------------------------------
  {
    id: "getSingleDocument",
    verb: "GET",
    path: ["singles", ":slug"],
    service: "singles",
    method: "getSingleDocument",
    operation: "single",
    summary: "Read a Single's document.",
    auth: READ_OR_VISITOR,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "updateSingleDocument",
    verb: "PATCH",
    path: ["singles", ":slug"],
    service: "singles",
    method: "updateSingleDocument",
    operation: "update",
    summary: "Update a Single's document.",
    auth: STATUS_WRITE_OR_VISITOR,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "publishAllSingleLocales",
    verb: "POST",
    path: ["singles", ":slug", "publish-all"],
    service: "singles",
    method: "publishAllSingleLocales",
    operation: "update",
    summary: "Publish a Single's document in every language at once.",
    auth: PUBLISH,
    envelope: "action",
    stability: "stable",
  },
  {
    id: "previewPublishAllSingleLocales",
    verb: "GET",
    path: ["singles", ":slug", "publish-all"],
    service: "singles",
    method: "previewPublishAllSingleLocales",
    operation: "single",
    summary:
      "Say what publishing a Single's document in every language would do, language by language, without doing it.",
    auth: PUBLISH,
    envelope: "data",
    stability: "stable",
  },
  {
    id: "publishSingleParts",
    verb: "POST",
    path: ["singles", ":slug", "publish"],
    service: "singles",
    method: "publishSingleParts",
    operation: "update",
    summary:
      "Publish the languages of a Single's document, and its shared part, that the body chooses.",
    auth: PUBLISH,
    body: PublishPartsBody,
    envelope: "mutation",
    stability: "experimental",
  },
  {
    id: "unpublishSingleParts",
    verb: "POST",
    path: ["singles", ":slug", "unpublish"],
    service: "singles",
    method: "unpublishSingleParts",
    operation: "update",
    summary:
      "Unpublish the languages of a Single's document, and its shared part, that the body chooses.",
    auth: UNPUBLISH,
    body: PublishPartsBody,
    envelope: "mutation",
    stability: "experimental",
  },

  // --------------------------------------------------------------------------
  // Single documents: history, nested under the Single as an entry's is under
  // the entry, and judged the same way.
  // --------------------------------------------------------------------------
  {
    id: "listSingleEvents",
    verb: "GET",
    path: ["singles", ":slug", "events"],
    service: "singles",
    method: "listSingleEvents",
    operation: "list",
    summary:
      "List what has happened to a Single's document: its content events.",
    auth: READ,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "listSingleVersions",
    verb: "GET",
    path: ["singles", ":slug", "versions"],
    service: "singles",
    method: "listSingleVersions",
    operation: "list",
    summary: "List a Single's saved versions.",
    auth: READ,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "getSingleVersionDiff",
    verb: "GET",
    path: ["singles", ":slug", "versions", "diff"],
    service: "singles",
    method: "getSingleVersionDiff",
    operation: "single",
    summary:
      "Compare two saved versions of a Single, named by `from` and `to` in the query.",
    auth: READ,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "getSingleAutosave",
    verb: "GET",
    path: ["singles", ":slug", "versions", "autosave"],
    service: "singles",
    method: "getSingleAutosave",
    operation: "single",
    summary: "Read the caller's own recovery point for a Single.",
    auth: READ,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "autosaveSingle",
    verb: "PUT",
    path: ["singles", ":slug", "versions", "autosave"],
    service: "singles",
    method: "autosaveSingle",
    operation: "update",
    summary: "Save the caller's rolling recovery point for a Single.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "discardSingleWorkingDraft",
    verb: "DELETE",
    path: ["singles", ":slug", "versions", "working-draft"],
    service: "singles",
    method: "discardSingleWorkingDraft",
    operation: "update",
    summary: "Discard a Single's pending changes, back to what is live.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "discardSingleSharedChanges",
    verb: "DELETE",
    path: ["singles", ":slug", "versions", "working-draft", "shared-changes"],
    service: "singles",
    method: "discardSingleSharedChanges",
    operation: "update",
    summary:
      "Discard the shared changes in one language's pending changes to a Single, so that language can be published alone.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "takeLiveSingleSharedValues",
    verb: "POST",
    path: ["singles", ":slug", "versions", "working-draft", "take-live"],
    service: "singles",
    method: "takeLiveSingleSharedValues",
    operation: "update",
    summary:
      "Bring one language's pending change to a Single up to date with the live shared values.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "getSingleVersion",
    verb: "GET",
    path: ["singles", ":slug", "versions", ":versionNo"],
    service: "singles",
    method: "getSingleVersion",
    operation: "single",
    summary: "Read one saved version of a Single.",
    auth: READ,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "setSingleVersionLabel",
    verb: "PATCH",
    path: ["singles", ":slug", "versions", ":versionNo"],
    service: "singles",
    method: "setSingleVersionLabel",
    operation: "update",
    summary: "Name a saved version of a Single.",
    auth: UPDATE,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "markSingleVersionSeen",
    verb: "PUT",
    path: ["singles", ":slug", "versions", ":versionNo", "seen"],
    service: "singles",
    method: "markSingleVersionSeen",
    operation: "single",
    summary:
      "Record that the caller has been shown a saved version of a Single.",
    auth: READ,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "restoreSingleVersion",
    verb: "POST",
    path: ["singles", ":slug", "versions", ":versionNo", "restore"],
    service: "singles",
    method: "restoreSingleVersion",
    operation: "update",
    summary: "Restore a Single to one of its saved versions.",
    // Asked on the grant alone, as an entry's restore is.
    auth: UPDATE,
    envelope: "action",
    stability: "stable",
  },

  // --------------------------------------------------------------------------
  // Single documents: translation work, as for a collection entry.
  // --------------------------------------------------------------------------
  {
    id: "getSingleSourceChange",
    verb: "GET",
    path: ["singles", ":slug", "source-change"],
    service: "singles",
    method: "getSingleSourceChange",
    operation: "single",
    summary:
      "Say what changed in the source of one translated field of a Single, named by `locale` and `field` in the query.",
    auth: READ,
    envelope: "data",
    stability: "experimental",
  },
  {
    id: "getSingleTranslationUnits",
    verb: "GET",
    path: ["singles", ":slug", "translation-units"],
    service: "singles",
    method: "getSingleTranslationUnits",
    operation: "single",
    summary:
      "List a Single's units of translation work in the language `locale` names in the query.",
    auth: READ,
    envelope: "data",
    stability: "experimental",
  },
  {
    id: "keepSingleTranslation",
    verb: "POST",
    path: ["singles", ":slug", "keep-current"],
    service: "singles",
    method: "keepSingleTranslation",
    operation: "update",
    summary:
      "Keep a translated field of a Single as it is after its source changed.",
    auth: UPDATE,
    envelope: "action",
    stability: "experimental",
  },
  {
    id: "acceptSingleSuggestion",
    verb: "POST",
    path: ["singles", ":slug", "suggestions", ":suggestionId", "accept"],
    service: "singles",
    method: "acceptSingleSuggestion",
    operation: "update",
    summary:
      "Accept a translation suggestion for a Single, as suggested or as changed.",
    auth: UPDATE,
    envelope: "action",
    stability: "experimental",
  },
  {
    id: "dismissSingleSuggestion",
    verb: "POST",
    path: ["singles", ":slug", "suggestions", ":suggestionId", "dismiss"],
    service: "singles",
    method: "dismissSingleSuggestion",
    operation: "update",
    summary: "Dismiss a translation suggestion for a Single.",
    auth: UPDATE,
    envelope: "action",
    stability: "experimental",
  },

  // --------------------------------------------------------------------------
  // The person asking (`/me`). The request handler names the account from the
  // caller (`userId` in the route params), never from the path, and admits
  // any signed-in caller. The preferences and recent items are internal: they
  // are what the admin remembers for the person between visits (its panels,
  // folds, views and the editor's recently opened items), shaped by its
  // screens, and their handlers refuse an API key, since a key has none.
  // --------------------------------------------------------------------------
  {
    id: "getCurrentUser",
    verb: "GET",
    path: ["me"],
    service: "users",
    method: "getCurrentUser",
    operation: "single",
    summary: "Read the signed-in account's profile.",
    auth: SIGNED_IN,
    envelope: "document",
    stability: "stable",
  },
  {
    id: "updateCurrentUser",
    verb: "PATCH",
    path: ["me"],
    service: "users",
    method: "updateCurrentUser",
    operation: "update",
    summary: "Update the signed-in account's profile.",
    auth: SIGNED_IN,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "getCurrentUserPermissions",
    verb: "GET",
    path: ["me", "permissions"],
    service: "users",
    method: "getCurrentUserPermissions",
    operation: "list",
    summary: "Read the signed-in caller's resolved permissions.",
    auth: SIGNED_IN,
    envelope: "data",
    stability: "stable",
    trailing: true,
  },
  {
    id: "getCurrentUserCapabilities",
    verb: "GET",
    path: ["me", "capabilities"],
    service: "users",
    method: "getCurrentUserCapabilities",
    operation: "list",
    summary:
      "Read what the signed-in caller may do with each collection, Single and system resource.",
    auth: SIGNED_IN,
    envelope: "data",
    stability: "experimental",
  },
  {
    id: "listMyIdentities",
    verb: "GET",
    path: ["me", "identities"],
    service: "identities",
    method: "listUserIdentities",
    operation: "list",
    summary:
      "List the external sign-in identities linked to the signed-in account (an API key also needs read-users).",
    // TODO(auth): a person needs no permission here, but an API key is also
    // asked `read-users` (`refuseKeyWithoutIdentityGrant`), which `RestAuth`
    // cannot say beside `signed-in`; it is in the summary for now.
    auth: SIGNED_IN,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "unlinkMyIdentity",
    verb: "DELETE",
    path: ["me", "identities", ":identityId"],
    service: "identities",
    method: "unlinkUserIdentity",
    operation: "delete",
    summary:
      "Unlink one external sign-in identity from the signed-in account (an API key also needs update-users).",
    // TODO(auth): as for the list, with `update-users` asked of an API key.
    auth: SIGNED_IN,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "getMyPreferences",
    verb: "GET",
    path: ["me", "preferences"],
    service: "mePreferences",
    method: "getMyPreferences",
    operation: "single",
    summary:
      "Read the admin interface preferences kept for the signed-in person.",
    auth: PERSON,
    envelope: "document",
    stability: "experimental",
    internal: true,
  },
  {
    id: "patchMyPreferences",
    verb: "PATCH",
    path: ["me", "preferences"],
    service: "mePreferences",
    method: "patchMyPreferences",
    operation: "update",
    summary:
      "Change some of the admin interface preferences kept for the signed-in person.",
    auth: PERSON,
    envelope: "mutation",
    stability: "experimental",
    internal: true,
  },
  {
    id: "getMyRecentItems",
    verb: "GET",
    path: ["me", "recent"],
    service: "meRecent",
    method: "getMyRecentItems",
    operation: "list",
    summary:
      "List the entries and Singles the signed-in person opened last in the editor.",
    auth: PERSON,
    envelope: "list",
    stability: "stable",
    internal: true,
  },
  {
    id: "postMyRecentItem",
    verb: "POST",
    path: ["me", "recent"],
    service: "meRecent",
    method: "postMyRecentItem",
    operation: "create",
    summary:
      "Record that the signed-in person opened an entry or a Single in the editor.",
    auth: PERSON,
    envelope: "action",
    stability: "stable",
    internal: true,
  },

  // --------------------------------------------------------------------------
  // API keys. Their handlers own their auth: reading keys takes
  // `read-api-keys` or `update-api-keys`, from a person or a key; creating,
  // changing and revoking one is a signed-in person's alone, never a key's,
  // with the permission named in each summary. The abilities read is
  // internal: it is the key form's summary before a key is created, and its
  // shape follows that screen.
  // --------------------------------------------------------------------------
  {
    id: "listApiKeys",
    verb: "GET",
    path: ["api-keys"],
    service: "apiKeys",
    method: "listApiKeys",
    operation: "list",
    summary: "List every API key, without its secret.",
    auth: READ_API_KEYS,
    envelope: "list",
    stability: "stable",
  },
  {
    id: "createApiKey",
    verb: "POST",
    path: ["api-keys"],
    service: "apiKeys",
    method: "createApiKey",
    operation: "create",
    summary:
      "Create an API key, whose secret is answered this once (needs create-api-keys or update-api-keys).",
    auth: PERSON,
    body: CreateApiKeySchema,
    envelope: "mutation",
    stability: "stable",
  },
  {
    id: "getApiKeyAbilities",
    verb: "GET",
    path: ["api-keys", "abilities"],
    service: "apiKeys",
    method: "getApiKeyAbilities",
    operation: "single",
    summary:
      "Say what a key of the asked type and role would be able to do, before it is created (needs create-api-keys or update-api-keys).",
    auth: PERSON,
    envelope: "list",
    stability: "experimental",
    internal: true,
  },
  {
    id: "getApiKeyById",
    verb: "GET",
    path: ["api-keys", ":apiKeyId"],
    service: "apiKeys",
    method: "getApiKeyById",
    operation: "single",
    summary: "Read one API key, without its secret.",
    auth: READ_API_KEYS,
    envelope: "document",
    stability: "stable",
    trailing: true,
  },
  {
    id: "updateApiKey",
    verb: "PATCH",
    path: ["api-keys", ":apiKeyId"],
    service: "apiKeys",
    method: "updateApiKey",
    operation: "update",
    summary: "Change an API key's name or description (needs update-api-keys).",
    auth: PERSON,
    body: UpdateApiKeySchema,
    envelope: "mutation",
    stability: "stable",
    trailing: true,
  },
  {
    id: "revokeApiKey",
    verb: "DELETE",
    path: ["api-keys", ":apiKeyId"],
    service: "apiKeys",
    method: "revokeApiKey",
    operation: "delete",
    summary:
      "Revoke an API key, keeping its record (needs delete-api-keys or update-api-keys).",
    auth: PERSON,
    envelope: "action",
    stability: "stable",
    trailing: true,
  },
];

// ============================================================================
// Paths answered with further segments, and the answers that changed
// ============================================================================
//
// The parsers were written as branches, and a number of them answer a path of
// any length past their own route: `GET /me/permissions/…`, the API key reads
// and writes by id, the Single schema read and update, the schema actions and
// the delete-impact read of both collections and Singles, the collection schema
// read, the entry count, the two bulk writes and the duplicate. Those rows are
// marked `trailing`, so the router answers those paths as it always has. A
// trailing route answers a longer path only where no route of that path's own
// length does, which keeps the order the branches gave in every case but the
// two below.
//
// Four answers are not kept, each to a path that names no route of its own:
//
// - `GET /collections/schema/entries/:entryId` read the schema of a
//   collection named `entries`, since the schema branch ignored what followed
//   the name. It now reads the entry `:entryId` of a collection named
//   `schema`, as the path says.
// - `POST /collections/:collectionName/entries/{bulk-delete|bulk-update}/…`
//   followed by an entry's own action (`duplicate`, `publish`, `unpublish`,
//   `publish-all`, `unpublish-all`, `keep-current`,
//   `suggestions/:suggestionId/{accept|dismiss}`) ran the bulk write, since
//   the bulk branches came first and ignored what followed. It now runs that
//   action on an entry whose id is the word, which finds none.
// - `POST /collections/:collectionName/entries/:entryId/<member>`, where
//   `<member>` is a name every object inherits (`constructor`, `toString`,
//   `__proto__`, …), answered with that inherited member as its method, since
//   the parser read its all-locales routes from a plain object by the path's
//   segment. It named no route; the table answers nothing there, so the
//   request is refused as an unknown route.
// - The Single version routes' lookups upper-cased the verb, so a lower-case
//   verb reached them. The route handler always passes the verb in upper case,
//   so no request ever arrived that way; the table compares verbs as given.
//
// Every route param the parsers set under these resources is a path segment
// here: none sets a fixed value. The `/me` routes' `userId` is added by the
// request handler from the caller, after parsing, not by the parser.

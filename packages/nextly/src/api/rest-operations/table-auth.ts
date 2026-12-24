/**
 * Who may call each REST operation, as the access step judges it: the auth values the rows in
 * `table-collections.ts`, `table-singles.ts` and `table-account.ts` share, so one rule is
 * spelled once.
 *
 * @module api/rest-operations/table-auth
 * @experimental
 */
import type { RestAuth } from "./operation";

/** Any signed-in person or API key, holding no particular permission. */
export const SIGNED_IN: RestAuth = { kind: "signed-in" };

/** A signed-in person, never an API key. */
export const PERSON: RestAuth = { kind: "person" };

/**
 * The internal schema routes' auth, as far as `RestAuth` can say it. Their gate asks every schema
 * change permission at once (create, update and delete on `settings`, `SCHEMA_CHANGE_PERMISSIONS`),
 * which the type has no way to spell, and the document leaves internal rows out, so their auth is
 * not documented: only that the caller is signed in.
 */
export const SCHEMA_CHANGE: RestAuth = { kind: "signed-in" };

/** Reading the collection or Single the path names, signed in. */
export const READ: RestAuth = {
  kind: "permission",
  action: "read",
  target: "entity",
};

/** Reading it, with a caller carrying no credential judged by the Public role. */
export const READ_OR_VISITOR: RestAuth = {
  kind: "permission",
  action: "read",
  target: "entity",
  visitor: true,
};

/** Updating the collection or Single the path names, signed in. */
export const UPDATE: RestAuth = {
  kind: "permission",
  action: "update",
  target: "entity",
};

/**
 * A write that may change only the status (`requireCollectionWriteAccess`): admitted on update,
 * or on publish or unpublish alone, and the service then judges the write by the gate it needs.
 */
export const STATUS_WRITE: RestAuth = {
  kind: "permission",
  action: "update",
  target: "entity",
  anyOf: ["publish", "unpublish"],
};

/** The same, with a visitor judged on update alone by the Public role: it never publishes. */
export const STATUS_WRITE_OR_VISITOR: RestAuth = {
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
export const PUBLISH: RestAuth = {
  kind: "permission",
  action: "publish",
  target: "entity",
  anyOf: ["update"],
};

/** The matching unpublish, admitted on unpublish or on update. */
export const UNPUBLISH: RestAuth = {
  kind: "permission",
  action: "unpublish",
  target: "entity",
  anyOf: ["update"],
};

/** Reading API keys: `read-api-keys`, or `update-api-keys`, which admits every key operation. */
export const READ_API_KEYS: RestAuth = {
  kind: "permission",
  action: "read",
  target: "api-keys",
  anyOf: ["update"],
};

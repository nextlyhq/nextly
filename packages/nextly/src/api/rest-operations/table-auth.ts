/**
 * Who may call each REST operation, as the access step judges it: the auth values the rows in
 * `table-collections.ts`, `table-singles.ts` and `table-account.ts` share, so one rule is
 * spelled once.
 *
 * @module api/rest-operations/table-auth
 * @experimental
 */
import {
  API_KEY_ACTION_POLICY,
  API_KEY_RESOURCE,
  type ApiKeyOperation,
} from "../../domains/auth/api-key-policy";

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

/**
 * An API key operation's auth, read from `API_KEY_ACTION_POLICY`, the policy its handlers enforce
 * (`api/api-keys.ts`), so the document cannot name other permissions than the endpoint asks: the
 * operation's own action, then the others that admit it (`update-api-keys` admits every one).
 * `person` for the writes, which a handler refuses to an API key.
 */
function apiKeyAuth(operation: ApiKeyOperation, person?: true): RestAuth {
  const [action, ...anyOf] = API_KEY_ACTION_POLICY[operation];
  return {
    kind: "permission",
    action,
    target: API_KEY_RESOURCE,
    ...(anyOf.length === 0 ? {} : { anyOf }),
    ...(person === undefined ? {} : { person }),
  };
}

/** Reading API keys, from a person or a key. */
export const READ_API_KEYS = apiKeyAuth("read");

/** Creating an API key, and asking what one would be able to do first: a person's alone. */
export const CREATE_API_KEYS = apiKeyAuth("create", true);

/** Changing an API key: a person's alone. */
export const UPDATE_API_KEYS = apiKeyAuth("update", true);

/** Revoking an API key: a person's alone. */
export const DELETE_API_KEYS = apiKeyAuth("delete", true);

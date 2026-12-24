/**
 * The REST operations under `/me` and `/api-keys`: the person asking, and the API keys. One part
 * of the table `table.ts` assembles.
 *
 * @module api/rest-operations/table-account
 * @experimental
 */
import {
  CreateApiKeySchema,
  UpdateApiKeySchema,
} from "../../schemas/_zod/api-keys";

import type { RestOperation } from "./operation";
import {
  CREATE_API_KEYS,
  DELETE_API_KEYS,
  PERSON,
  READ_API_KEYS,
  SIGNED_IN,
  UPDATE_API_KEYS,
} from "./table-auth";
import { PROFILE_BODY } from "./table-bodies";

export const ACCOUNT_OPERATIONS: readonly RestOperation[] = [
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
    summary: "Current user profile.",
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
    summary: "Update current user profile: name, image, interfaceLanguage.",
    auth: SIGNED_IN,
    body: PROFILE_BODY,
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
    summary: "Resolved permissions for current user.",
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
  // API keys. Their handlers own their auth, and the rows read it from the
  // same policy (`table-auth.ts`): reading keys takes `read-api-keys` or
  // `update-api-keys`, from a person or a key; creating, changing and revoking
  // one takes its own permission or `update-api-keys`, from a signed-in person
  // alone, never a key. The abilities read is internal: it is the key form's
  // summary before a key is created, judged as creation is, and its shape
  // follows that screen.
  // --------------------------------------------------------------------------
  {
    id: "listApiKeys",
    verb: "GET",
    path: ["api-keys"],
    service: "apiKeys",
    method: "listApiKeys",
    operation: "list",
    summary: "List every API key, to anyone who may read keys.",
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
    summary: 'Create API key; "forAgent": true marks it as an agent\'s.',
    auth: CREATE_API_KEYS,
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
    auth: CREATE_API_KEYS,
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
    summary: "Get API key metadata.",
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
    summary: "Update any key's name, description or agent mark (forAgent).",
    auth: UPDATE_API_KEYS,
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
    summary: "Revoke any API key.",
    auth: DELETE_API_KEYS,
    envelope: "action",
    stability: "stable",
    trailing: true,
  },
];

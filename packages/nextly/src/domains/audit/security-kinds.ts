/**
 * Every kind of row core writes to the security log (`audit_log.kind`), and
 * what each declares: its Type, its label in plain words, and the facts its
 * rows may carry.
 *
 * The one home of these kinds. `AuditEventKind` is the keys of
 * {@link SECURITY_KINDS}, and the core kinds holding a dot are the keys that
 * hold one, so a kind added here is a kind the writer accepts, is filed under
 * its Type and keeps exactly its facts, with no second list to update.
 *
 * Imports nothing but types, so the resolution of a plugin's configuration,
 * which reads the dotted kinds, loads only this.
 *
 * @module domains/audit/security-kinds
 */
import type { ActivityKindDeclaration } from "./activity-types";

/**
 * The only `logContext` keys an audit row may carry.
 *
 * A `NextlyError`'s `logContext` is an open channel written for operator triage,
 * and the auth failures put an attempted email address and a user id in it. Both
 * identify a person, and a failure event is recorded with NO actor precisely so
 * it cannot say which account was reached — so nothing links such a row to
 * anyone, and the deletion that erases a person's other rows cannot find it.
 * Storing the identifier and then trying to erase it later is the wrong order:
 * it never enters.
 *
 * Default-deny, mirroring how webhook payloads are projected. The keys kept are
 * the ones that describe WHAT happened rather than TO WHOM.
 *
 * Here, beside the kinds, because a failed sign-in's facts are these keys:
 * `login-failed` spreads them rather than listing them again, so a key the
 * failure projection keeps is a fact the row keeps.
 */
export const AUDIT_METADATA_KEYS = [
  "reason",
  "originalCode",
  "legacyCode",
  "strategy",
] as const;

/** The facts that place a preview link: what it opens, and in which language. */
const PREVIEW_SCOPE_FACTS = [
  "scope",
  "single",
  "collection",
  "entryId",
  "locale",
] as const;

/**
 * What a row about an API key says: the key by id and name, its access, and
 * whether an admin marked it as an agent's (`forAgent`).
 */
const API_KEY_FACTS = [
  "apiKeyId",
  "name",
  "tokenType",
  "roleId",
  "expiresAt",
  "forAgent",
  "actorApiKeyId",
] as const;

/**
 * Core's security kinds.
 *
 * `satisfies` rather than an annotation, so the keys stay the literal union
 * `AuditEventKind` is read from, while every entry is still checked against
 * the declaration's shape.
 */
export const SECURITY_KINDS = {
  /**
   * A request was refused by the CSRF check. No actor: the request named
   * nobody it could be trusted about. Facts: the `path` and `method` asked.
   */
  "csrf-failed": {
    type: "security",
    label: "Cross-site request blocked",
    facts: ["path", "method"],
  },
  /**
   * A sign-in failed. No actor, so the row cannot say which account was
   * reached. Facts: the canonical `code`, the projected diagnostic keys
   * ({@link AUDIT_METADATA_KEYS}), and `via` for a Direct API sign-in.
   */
  "login-failed": {
    type: "security",
    label: "Failed sign-in",
    facts: ["code", ...AUDIT_METADATA_KEYS, "via"],
  },
  /** A person signed in. Facts: the `strategy` used, and `via` for the Direct API. */
  "login-succeeded": {
    type: "security",
    label: "Signed in",
    facts: ["strategy", "via"],
  },
  /**
   * A password was changed: by its person, or set for them by someone else,
   * who is then named, with `apiKeyId` when a key did it.
   */
  "password-changed": {
    type: "security",
    label: "Password changed",
    facts: ["apiKeyId"],
  },
  /**
   * A preview link was signed, handing its holder draft read access to one
   * document under the MINTER's permissions.
   *
   * A security event rather than a content one, which is why it belongs here
   * and not in the activity log beside creates and updates: nothing about the
   * document changed, and what was produced is a bearer credential that works
   * for anyone holding it until it expires or the generation moves. Facts:
   * what it opens, the link's id, the generation and when it expires; never
   * the token.
   */
  "preview-link-minted": {
    type: "security",
    label: "Preview link created",
    facts: [...PREVIEW_SCOPE_FACTS, "linkId", "generation", "expiresAt"],
  },
  /**
   * One preview link was revoked, by id, ending it on its next opening and on
   * every page of a session it already opened.
   */
  "preview-link-revoked": {
    type: "security",
    label: "Preview link revoked",
    facts: [...PREVIEW_SCOPE_FACTS, "linkId"],
  },
  /**
   * Preview links were invalidated, including live sessions: every link of
   * one document when the row names one, otherwise every link ever issued.
   * Facts: the document and how many were revoked, or, site-wide, the new
   * generation, how the caller signed in and the key's id.
   */
  "preview-links-revoked": {
    type: "security",
    label: "Preview links revoked",
    facts: [
      ...PREVIEW_SCOPE_FACTS,
      "revoked",
      "generation",
      "authMethod",
      "apiKeyId",
    ],
  },
  /**
   * A role was given to a person. Names who gave it and the person, with the
   * role in metadata: `roleId`, `role` (its slug) and `expiresAt` where the
   * assignment ends, plus `apiKeyId` when a key made the change.
   */
  "role-assigned": {
    type: "people",
    label: "Role given",
    facts: ["roleId", "role", "expiresAt", "apiKeyId"],
  },
  /**
   * A role was taken from a person, with the same parties and metadata as
   * `role-assigned`, less the expiry.
   */
  "role-revoked": {
    type: "people",
    label: "Role taken away",
    facts: ["roleId", "role", "apiKeyId"],
  },
  /**
   * An API key was created. Metadata: `apiKeyId`, `name`, `tokenType` (its
   * access), `roleId` for a role-based key, `expiresAt` (null for a key
   * that never expires), and `forAgent`, whether it is marked as an agent's.
   * Never the key, its hash or its prefix.
   */
  "api-key-created": {
    type: "people",
    label: "API key created",
    facts: API_KEY_FACTS,
  },
  /**
   * An API key's name, description or agent mark was changed. The same metadata as
   * `api-key-created`, with `name` as it is now and `changed`, the names of
   * the fields the request set. Never a description's text.
   */
  "api-key-updated": {
    type: "people",
    label: "API key changed",
    facts: [...API_KEY_FACTS, "changed"],
  },
  /** An API key was revoked, with the same metadata as `api-key-created`. */
  "api-key-revoked": {
    type: "people",
    label: "API key revoked",
    facts: API_KEY_FACTS,
  },
  /**
   * A collection was closed to super-admin, or opened to it again: from the
   * admin, by the super-admin who re-entered their password, or from the
   * configuration, recorded by the `nextly migrate` or development start
   * that first applied it. Metadata: `collection`, `before` and `after`
   * (`"closed"` or `"open"`), and `source` (`"admin"` or `"code"`).
   */
  "collection-super-admin-access-changed": {
    type: "people",
    label: "Owner access to a collection changed",
    facts: ["collection", "before", "after", "source"],
  },
  /**
   * A private file was handed to a caller through the checked download, by
   * stream or by a short link. Names who (staff, an API key's maker with
   * `actorKind: "apiKey"`, or a signed-in person) and, in metadata,
   * `collection`, `id` and `delivery` (`"stream"` or `"redirect"`), plus
   * `apiKeyId` for a key. Never the link or where the file is stored.
   */
  "file.downloaded": {
    type: "security",
    label: "Private file downloaded",
    facts: ["collection", "id", "delivery", "apiKeyId"],
  },
  /**
   * A private file's upload was settled by its confirm: the bytes were
   * checked and the file made ready, or rejected. Names who confirmed it, as
   * `file.downloaded` names who opened one, and in metadata `collection`,
   * `id`, `outcome` (`"ready"` or `"rejected"`), `reason` for a rejection
   * (`size-mismatch`, `type-mismatch`, `abandoned`), and `apiKeyId` for a
   * key. Never the file's name, its digest or where it is stored.
   */
  "file.uploaded": {
    type: "security",
    label: "Private file uploaded",
    facts: ["collection", "id", "outcome", "reason", "apiKeyId"],
  },
  /**
   * An account was created ready to sign in. Names who created it and the
   * account, never its address. Facts: `via`, how it came to be (`admin` for
   * a person or a key in the admin or the API, `signup` for a person
   * registering themselves, `setup` for the install's first administrator,
   * `external` for a first sign-in through a login provider, `plugin` for a
   * plugin's own creation, `server` for the site's own code), and `apiKeyId`
   * when a key did it. Someone registering themselves, or arriving through a
   * provider, is named as who did it.
   */
  "user-created": {
    type: "people",
    label: "User added",
    facts: ["via", "apiKeyId"],
  },
  /**
   * An account was created without a password, with a link for its person
   * to set one. Names who invited them and the account, never its address.
   */
  "user-invited": {
    type: "people",
    label: "User invited",
    facts: ["apiKeyId"],
  },
  /**
   * An invited person set their password through the link and the account
   * became usable. Names the person as both who did it and whom it is about.
   */
  "user-invite-accepted": {
    type: "people",
    label: "Invitation accepted",
    // Taken up through the link by the person, never by a key; declared as
    // every kind the people-change writer records is.
    facts: ["apiKeyId"],
  },
  /**
   * An account's details were changed, by someone else or by its person.
   * Facts: `changed`, the names of the fields that moved (never a value, and
   * never the password, roles or activation, which have rows of their own),
   * and `apiKeyId` when a key did it.
   */
  "user-updated": {
    type: "people",
    label: "User changed",
    facts: ["changed", "apiKeyId"],
  },
  /** An account was switched off: it can no longer sign in. */
  "user-deactivated": {
    type: "people",
    label: "User deactivated",
    facts: ["apiKeyId"],
  },
  /** A switched-off account was switched on again. */
  "user-reactivated": {
    type: "people",
    label: "User reactivated",
    facts: ["apiKeyId"],
  },
  /**
   * A role was created. Facts: the role by `roleId` and `role` (its slug),
   * `permissions` and `inherits`, the slugs it was created holding and the
   * roles it was created inheriting, and `apiKeyId` when a key did it.
   */
  "role-created": {
    type: "people",
    label: "Role created",
    facts: ["roleId", "role", "permissions", "inherits", "apiKeyId"],
  },
  /**
   * A role's own details or the roles it inherits were changed. Facts: the
   * role, `changed` (the names of the details that moved), `inheritsAdded`
   * and `inheritsRemoved` (role slugs), and `apiKeyId`.
   */
  "role-updated": {
    type: "people",
    label: "Role changed",
    facts: [
      "roleId",
      "role",
      "changed",
      "inheritsAdded",
      "inheritsRemoved",
      "apiKeyId",
    ],
  },
  /**
   * What a role grants was changed, in one save: one row naming every
   * permission the save gave (`added`) and took (`removed`), by slug.
   */
  "role-permissions-changed": {
    type: "people",
    label: "Role's permissions changed",
    facts: ["roleId", "role", "added", "removed", "apiKeyId"],
  },
  /**
   * A role was deleted, and with it every assignment of it. Facts: the role,
   * and `holders`, how many people held it.
   */
  "role-deleted": {
    type: "people",
    label: "Role deleted",
    facts: ["roleId", "role", "holders", "apiKeyId"],
  },
  /**
   * A permission's own definition was made through the API: one a role can
   * then be given. Facts: the permission by `permissionId` and `permission`
   * (its slug), and `apiKeyId` when a key did it. Never its name or
   * description, which are text a person wrote. The site's own seeding of
   * the permissions it declares writes none.
   */
  "permission-created": {
    type: "people",
    label: "Permission created",
    facts: ["permissionId", "permission", "apiKeyId"],
  },
  /**
   * A permission's own definition was changed through the API. Facts: the
   * permission, `changed`, the names of the details that moved, and
   * `apiKeyId`.
   */
  "permission-updated": {
    type: "people",
    label: "Permission changed",
    facts: ["permissionId", "permission", "changed", "apiKeyId"],
  },
  /** A permission's own definition was deleted through the API. */
  "permission-deleted": {
    type: "people",
    label: "Permission deleted",
    facts: ["permissionId", "permission", "apiKeyId"],
  },
  /**
   * An account's sign-in through a login provider was unlinked from it.
   * Names who unlinked it and the account. Facts: `identityId`, the link's
   * own id, `provider`, the provider's key as the site configures it, and
   * `apiKeyId`. Never the provider's subject or the address it named.
   */
  "identity-unlinked": {
    type: "people",
    label: "Sign-in provider unlinked",
    facts: ["identityId", "provider", "apiKeyId"],
  },
  /**
   * An account was deleted. Names who deleted it and the deleted account's
   * id, and nothing that identifies the person; `apiKeyId` when a key did it.
   */
  "user-deleted": {
    type: "people",
    label: "User deleted",
    facts: ["apiKeyId"],
  },
  /**
   * The site started with retention windows other than the ones it last
   * started with, so the retention pass now deletes on the new ones. Written
   * by the start itself, as the System (`retention-window-check`). Facts: each
   * window before and after, as a number of days or `"forever"`, for the
   * activity log (`activity…`), the security log (`auth…`) and agents' read
   * rows (`agentReads…`). The `…Before` facts are absent on the first start
   * that records windows at all.
   */
  "audit-retention-changed": {
    type: "data",
    label: "Log retention changed",
    facts: [
      "activityBefore",
      "activityAfter",
      "authBefore",
      "authAfter",
      "agentReadsBefore",
      "agentReadsAfter",
    ],
  },
  /**
   * A person began exporting the Activity log. Written once, before the
   * file's first byte leaves, so an export stopped or cut short by its host
   * still leaves its trace. Names who exported, with the request's IP
   * address and browser. Facts: the `format` (`csv` or `json`) and the
   * `filters` the export was made under, as the read parsed them (ids, never
   * names). No row count and no outcome: the row is written before either is
   * known, and a written row is never changed.
   */
  "activity-log-exported": {
    type: "data",
    label: "Activity log exported",
    facts: ["format", "filters"],
  },
} as const satisfies Record<string, ActivityKindDeclaration>;

/** A kind of row core writes to the security log. */
export type SecurityKind = keyof typeof SECURITY_KINDS;

/** Whether `kind` is one of core's security kinds. Own keys only. */
export function isSecurityKind(kind: unknown): kind is SecurityKind {
  return (
    typeof kind === "string" &&
    Object.prototype.hasOwnProperty.call(SECURITY_KINDS, kind)
  );
}

/** What one of core's security kinds declares. */
export function securityKindDeclaration(
  kind: SecurityKind
): ActivityKindDeclaration {
  return SECURITY_KINDS[kind];
}

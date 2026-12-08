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

/** What a row about an API key says: the key by id and name, and its access. */
const API_KEY_FACTS = [
  "apiKeyId",
  "name",
  "tokenType",
  "roleId",
  "expiresAt",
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
  /** A person changed their password, or set their first one. No facts. */
  "password-changed": {
    type: "security",
    label: "Password changed",
    facts: [],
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
   * access), `roleId` for a role-based key, and `expiresAt` (null for a key
   * that never expires). Never the key, its hash or its prefix.
   */
  "api-key-created": {
    type: "people",
    label: "API key created",
    facts: API_KEY_FACTS,
  },
  /**
   * An API key's name or description was changed. The same metadata as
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

/**
 * The label of every core table, column and stored setting.
 *
 * Anything that writes a site's data somewhere else asks these labels what
 * may go (`outgoing-filter.ts` acts on them; `labels.ts` says where each
 * label may go). Every core table is here, and every column of a table is
 * labelled one of two ways:
 *
 * - by name, in `columns`, for a table whose values may leave in an export.
 *   Every column is named, so a column added later has no label until
 *   someone gives it one, and `schemas/__tests__/core-tables-carry-labels.test.ts`
 *   fails until then;
 * - by `rest`, for a table that is credentials, secrets or the site's own
 *   working state as a whole. Only a label that never leaves in an export can
 *   be a `rest`, so a column added later to such a table stays home.
 *
 * Settings are columns too (`site_settings`, `email_brand`), or rows whose
 * key decides (`nextly_meta`, a plugin's settings), labelled by `rows`.
 *
 * Text that something outside core wrote verbatim (a plugin's error, a webhook
 * receiver's reply, a mail provider's message, a job's input) may quote a
 * credential back, so every table that keeps such text is `runtime`: it stays
 * with the site. The activity and security logs, each entry's history and
 * the trash are `runtime` too, and are the only runtime tables a backup
 * carries (`keptInBackups`), because a restore adds their rows back.
 *
 * Names are the tables' and columns' names in the database (`token_hash`,
 * not `tokenHash`), because those are what a portable archive carries.
 *
 * @module domains/data/secrets/core-labels
 */

import { SETUP_CLAIM_META_KEY } from "../../../auth/setup-token/setup-gate";
import { SETUP_TOKEN_META_KEY } from "../../../auth/setup-token/setup-token";
import { digestKeyMetaKey } from "../../../plugins/security/keyed-digest";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { PRINCIPAL_DIGEST_KEY_META_KEY } from "../../audit/principal-digest";

import type { DataLabel, HomeLabel } from "./labels";

/**
 * What a row rule answers for one row: one of the six labels, or a runtime
 * row a backup carries for a restore to add back, which is what a table's
 * `keptInBackups` says of every row, said of this one: in a backup, never
 * in an export.
 */
export type RowLabel =
  | DataLabel
  | { readonly label: "runtime"; readonly keptInBackups: true };

/** A whole row labelled by one of its columns' values. */
export interface RowLabels {
  /** The column whose value decides. */
  readonly decidedBy: string;
  /**
   * The label of a row with this value in `decidedBy`, which stands for every
   * column of that row; `undefined` leaves the row to its columns' labels;
   * `null` says nobody labelled this row, so it stays home and the writer is
   * told. Handed the whole row too, for a rule another column also decides.
   */
  readonly labelFor: (
    value: unknown,
    row: Readonly<Record<string, unknown>>
  ) => RowLabel | null | undefined;
  /**
   * What a warning calls a row `labelFor` left unlabelled. Absent, the row
   * is called by its value in `decidedBy`.
   */
  readonly nameOf?: (row: Readonly<Record<string, unknown>>) => string;
}

/** How one table is labelled. */
export interface TableLabels {
  /** Why the table is labelled as it is, for the person reading this list. */
  readonly why: string;
  /** The label of every column not named in `columns`. */
  readonly rest?: HomeLabel;
  /** Columns by name. Without `rest`, every column must be named. */
  readonly columns?: Readonly<Record<string, DataLabel>>;
  /** Rows whose label one of their columns decides. */
  readonly rows?: RowLabels;
  /**
   * Columns that describe this site rather than its content (its address,
   * who administers it). They travel only in a backup of the same site; an
   * export to another site leaves them out whatever their label.
   */
  readonly siteSpecific?: readonly string[];
  /** A runtime table whose rows a backup carries, for a restore to add back. */
  readonly keptInBackups?: boolean;
}

/**
 * How the entries of one collection or Single are labelled, by field name,
 * as a plugin labels its own. An entry holds values core adds (its id, its
 * dates, its status) beside its fields, and an entity's labels say what each
 * may do, with what a table's labels say: a label per field or a label for
 * all, the fields that describe this site, and whether a runtime entity is
 * carried in backups.
 */
export interface EntityLabels
  extends Pick<TableLabels, "why" | "siteSpecific" | "keptInBackups"> {
  /** The label of every value `fields` does not name. */
  readonly label?: DataLabel;
  /** Fields by name. */
  readonly fields?: Readonly<Record<string, DataLabel>>;
  /**
   * The fields the entity's owner declares. Without `label`, one of these
   * that `fields` does not name stays home and the writer is told; any other
   * value (core's own, or a field another owner adds) travels as content, as
   * an entity nobody labelled does.
   */
  readonly declared: readonly string[];
}

/** The label of one column, or `undefined` when nothing labels it. */
export function labelOfColumn(
  labels: TableLabels,
  column: string
): DataLabel | undefined {
  return labels.columns?.[column] ?? labels.rest;
}

/** The same label for every named column. */
function each(
  label: DataLabel,
  names: readonly string[]
): Record<string, DataLabel> {
  return Object.fromEntries(names.map(name => [name, label]));
}

/**
 * A table that is this site's own setup as a whole (who may do what on it,
 * how its workflows are staffed, the shape of its people's accounts): every
 * column carries `label` and travels in a backup of this site, and none goes
 * to another site, so a copy into a site never changes them there.
 */
function ofThisSite(
  why: string,
  label: DataLabel,
  names: readonly string[]
): TableLabels {
  return { why, columns: each(label, names), siteSpecific: names };
}

/**
 * A stored flag read as set unless it plainly says otherwise.
 *
 * The three dialects hand a boolean back as `true`, `1` or `"1"` depending on
 * the driver and on whether the row came through Drizzle. Only the spellings
 * of false count as unset, so a value nobody expected (a null, a new
 * spelling) keeps the row back rather than letting it through.
 */
function flagged(value: unknown): boolean {
  return !(
    value === false ||
    value === 0 ||
    value === "0" ||
    value === "false"
  );
}

/** The `nextly_meta` keys whose value is a credential or a key. */
export const SECRET_META_KEYS: ReadonlySet<string> = new Set([
  SETUP_TOKEN_META_KEY,
  SETUP_CLAIM_META_KEY,
  PRINCIPAL_DIGEST_KEY_META_KEY,
]);

/**
 * The starts of `nextly_meta` keys that hold one secret per owner: each
 * plugin's digest key. Taken from the function that names those keys, with
 * an empty owner, so the two cannot spell the prefix differently.
 */
export const SECRET_META_KEY_PREFIXES: readonly string[] = [
  digestKeyMetaKey(""),
];

/** Whether a `nextly_meta` row's key names a secret. */
function isSecretMetaKey(value: unknown): boolean {
  if (typeof value !== "string") return true;
  return (
    SECRET_META_KEYS.has(value) ||
    SECRET_META_KEY_PREFIXES.some(prefix => value.startsWith(prefix))
  );
}

const CREDENTIALS = (why: string): TableLabels => ({ rest: "credential", why });
const RUNTIME = (why: string): TableLabels => ({ rest: "runtime", why });

/** The schema registries for collections, Singles and field groups. */
const REGISTRY_SHARED = [
  "id",
  "slug",
  "table_name",
  "description",
  "fields",
  "admin",
  "source",
  "locked",
  "localized",
  "config_path",
  "schema_hash",
  "schema_version",
  "migration_status",
  "last_migration_id",
  "created_by",
  "created_at",
  "updated_at",
] as const;

/**
 * The labels of every core table, keyed by its name in the database.
 *
 * The field-group registry is keyed by its default name; a filter built for a
 * database that names it otherwise maps that name onto this entry.
 */
export const CORE_LABELS: Readonly<Record<string, TableLabels>> = {
  users: {
    why: "people's accounts: personal, with the password hash a credential and the sign-in state the site's own",
    columns: {
      ...each("personal", [
        "id",
        "name",
        "email",
        "email_verified",
        "email_verified_via",
        "password_updated_at",
        "image",
        "interface_language",
        "is_active",
        "deactivated_at",
        "must_change_password",
        "created_at",
        "updated_at",
      ]),
      password_hash: "credential",
      ...each("runtime", [
        "session_epoch",
        "failed_login_attempts",
        "locked_until",
      ]),
    },
  },
  password_reset_tokens: CREDENTIALS("each row is a live password-reset token"),
  user_invite_tokens: CREDENTIALS("each row is a live invitation token"),
  email_verification_tokens: CREDENTIALS(
    "each row is a live email-verification token"
  ),
  refresh_tokens: CREDENTIALS(
    "each row is a signed-in session's refresh token"
  ),
  // Who may do what on this site: its roles, their permissions and who holds
  // them never go to another site, so a copy keeps the target's own staff
  // able to sign in and work, and people a copy brings arrive with no role.
  roles: ofThisSite(
    "the site's roles, which shape who may do what on it",
    "settings",
    [
      "id",
      "name",
      "slug",
      "description",
      "level",
      "is_system",
      "created_at",
      "updated_at",
    ]
  ),
  permissions: ofThisSite("the permissions roles are given", "settings", [
    "id",
    "name",
    "slug",
    "action",
    "resource",
    "description",
    "owner",
    "orphaned_at",
    "permission_group",
    "danger",
    "created_at",
    "updated_at",
  ]),
  role_permissions: ofThisSite(
    "which permissions each role holds",
    "settings",
    ["id", "role_id", "permission_id", "created_at"]
  ),
  user_roles: ofThisSite("which person holds which role", "personal", [
    "id",
    "user_id",
    "role_id",
    "created_at",
    "expires_at",
  ]),
  role_inherits: ofThisSite(
    "which role inherits another's permissions",
    "settings",
    ["id", "parent_role_id", "child_role_id"]
  ),
  api_keys: CREDENTIALS(
    "each row is an API key, which works wherever its hash is stored"
  ),
  audit_log: {
    rest: "runtime",
    keptInBackups: true,
    why: "the security log: caller-written text (a user agent, plugin metadata) stays with the site, and a backup carries it for a restore to add back",
  },
  activity_log: {
    rest: "runtime",
    keptInBackups: true,
    why: "the activity log, which a backup carries for a restore to add back",
  },
  media: {
    why: "uploaded files' records",
    columns: each("content", [
      "id",
      "filename",
      "original_filename",
      "mime_type",
      "size",
      "width",
      "height",
      "duration",
      "url",
      "thumbnail_url",
      "thumbnail_96_url",
      "thumbnail_320_url",
      "sha256",
      "focal_x",
      "focal_y",
      "alt_text",
      "caption",
      "tags",
      "folder_id",
      "uploaded_by",
      "uploaded_at",
      "updated_at",
      "main_color",
    ]),
  },
  media_folders: {
    why: "the folders media is filed in",
    columns: each("content", [
      "id",
      "name",
      "description",
      "parent_id",
      "created_by",
      "created_at",
      "updated_at",
    ]),
  },
  nextly_meta: {
    rest: "runtime",
    rows: {
      decidedBy: "key",
      labelFor: key => (isSecretMetaKey(key) ? "secret" : undefined),
    },
    why: "the site's own markers and settings that never move, such as its environment's stamp, the catch-all address a staging site sends email to and its AI access level, beside the setup token, the setup claim, the audit digest key and each plugin's digest key, which are secrets",
  },
  nextly_field_group_lock: RUNTIME("a migration's lock row"),
  nextly_schema_lock: RUNTIME("the schema change lock row"),
  nextly_document_lock: RUNTIME(
    "who is editing what right now, with the token that proves it"
  ),
  nextly_rbac_epoch: RUNTIME("the counter that invalidates cached permissions"),
  nextly_deleted_principals: RUNTIME(
    "digests of plugin-defined people reported deleted, kept by this site"
  ),
  nextly_plugin_settings: {
    why: "each plugin's settings; the ones a plugin declared secret are sealed under the site's secret",
    columns: each("settings", [
      "owner",
      "key",
      "value",
      "is_secret",
      "updated_at",
      "updated_by",
    ]),
    rows: {
      decidedBy: "is_secret",
      labelFor: value => (flagged(value) ? "secret" : undefined),
    },
  },
  nextly_one_time_secrets: CREDENTIALS(
    "each row is a one-time link or code a plugin issued"
  ),
  nextly_received_webhooks: RUNTIME(
    "which incoming webhooks this site has handled"
  ),
  nextly_plugin_events: RUNTIME(
    "what plugins recorded with their events, which core cannot read"
  ),
  nextly_plugin_event_deliveries: RUNTIME(
    "subscribers' delivery state and their own error text"
  ),
  nextly_limit_store: RUNTIME("rate-limit counters"),
  nextly_cli_credentials: CREDENTIALS(
    "each row is a command-line or agent sign-in"
  ),
  // Its secrets are hashes, but a row is a sign-in in progress: labelled as the
  // sign-ins it becomes, so it never leaves the site with an export or copy.
  nextly_cli_sign_in_requests: CREDENTIALS(
    "each row is a command-line sign-in waiting to be approved, for ten minutes"
  ),
  nextly_cache_tag_expiries: RUNTIME("cache invalidation marks"),
  nextly_cache_tag_stale_marks: RUNTIME("cache stale-while-revalidate marks"),
  nextly_spent_challenges: RUNTIME("sign-in challenges already used"),
  nextly_schema_owners: RUNTIME(
    "which plugin owns which table or column on this database"
  ),
  nextly_widget_layout: {
    why: "how each person's dashboard is laid out, keyed by who it belongs to",
    columns: each("personal", [
      "id",
      "scope_kind",
      "scope_id",
      "layout",
      "version",
      "updated_at",
    ]),
  },
  dynamic_collections: {
    why: "the collections' schema, which an import checks against",
    columns: each("settings", [
      ...REGISTRY_SHARED,
      "labels",
      "timestamps",
      "status",
      "versions",
      "revalidate",
      "webhooks",
      "hooks",
      "workflow",
    ]),
  },
  dynamic_singles: {
    why: "the Singles' schema, which an import checks against",
    columns: each("settings", [
      ...REGISTRY_SHARED,
      "label",
      "status",
      "versions",
      "revalidate",
      "webhooks",
      "workflow",
    ]),
  },
  // Named through the storage catalog, which owns the registry's on-disk
  // spelling, so a later rename of that table moves this label with it.
  [STORAGE_FORMAT.registryTable]: {
    why: "the field groups' schema, which an import checks against",
    columns: each("settings", [...REGISTRY_SHARED, "label"]),
  },
  site_settings: {
    why: "the site's general settings; its address and admin email describe this site",
    columns: {
      ...each("settings", [
        "id",
        "application_name",
        "site_url",
        "timezone",
        "date_format",
        "time_format",
        "logo_url",
        "logo_url_dark",
        "custom_sidebar_groups",
        "plugin_placements",
        "updated_at",
      ]),
      admin_email: "personal",
      preview_token_generation: "runtime",
    },
    siteSpecific: ["site_url", "admin_email"],
  },
  // The shape of people's accounts is schema, which reaches a site through
  // its deploy, never through a copy of another site's content.
  user_field_definitions: ofThisSite(
    "the extra fields people's accounts have: the schema of this site's accounts, which reaches a site through its deploy and never moves",
    "settings",
    [
      "id",
      "name",
      "label",
      "type",
      "required",
      "default_value",
      "options",
      "plugin_options",
      "has_many",
      "min_length",
      "max_length",
      "min_value",
      "max_value",
      "placeholder",
      "description",
      "sort_order",
      "source",
      "is_active",
      "created_at",
      "updated_at",
    ]
  ),
  email_providers: {
    rest: "secret",
    why: "a mail provider's settings, its password or API key sealed among them, and this site's own sender",
  },
  email_templates: {
    why: "the emails the site sends, as content",
    columns: each("settings", [
      "id",
      "name",
      "slug",
      "subject",
      "html_content",
      "plain_text_content",
      "preheader",
      "format",
      "blocks",
      "kind",
      "layout_id",
      "variables",
      "use_layout",
      "is_active",
      "provider_id",
      "from_override",
      "reply_to",
      "cc",
      "bcc",
      "attachments",
      "owner_kind",
      "owner_name",
      "overridden",
      "base_digest",
      "base_version",
      "carries_secret",
      "description",
      "created_at",
      "updated_at",
    ]),
    // The provider a template sends through is one of this site's own email
    // providers, which never move: a copied template keeps the target's
    // choice, or the target's default where the target never had it.
    siteSpecific: ["provider_id"],
  },
  email_deliveries: RUNTIME(
    "sent emails' records, with the provider's own message about a failure"
  ),
  email_brand: {
    why: "how the site's emails look",
    columns: each("settings", [
      "id",
      "logo_url",
      "logo_width",
      "accent_color",
      "background_color",
      "content_color",
      "font_family",
      "footer_text",
      "footer_links",
      "updated_at",
    ]),
  },
  nextly_external_identities: {
    why: "which outside sign-in belongs to which person; the digest is a key",
    columns: {
      ...each("personal", [
        "id",
        "provider_key",
        "issuer",
        "subject",
        "address",
        "user_id",
        "created_at",
      ]),
      key_digest: "secret",
    },
  },
  email_send_claims: RUNTIME("which sends are claimed right now"),
  email_queue: RUNTIME(
    "queued emails, sealed, which may carry a sign-in or reset link"
  ),
  email_queue_recipients: RUNTIME("who a queued email goes to"),
  nextly_schema_events: RUNTIME(
    "schema changes applied here, with a driver's own failure text"
  ),
  nextly_i18n_archive: {
    why: "translations kept when a field stopped being translated",
    columns: each("content", [
      "id",
      "collection",
      "entity_kind",
      "entry_id",
      "locale",
      "field",
      "value",
      "archived_at",
    ]),
  },
  nextly_versions: {
    why: "entries' version history",
    columns: each("content", [
      "id",
      "scope_kind",
      "scope_slug",
      "entry_id",
      "version_no",
      "status",
      "is_autosave",
      "snapshot",
      "label",
      "locale",
      "source_version_no",
      "draft_key",
      "created_by",
      "created_at",
      "updated_at",
      "revision",
      "base_version_no",
      "base_draft_revision",
      "field_sources",
      "changed_locales",
      "shared_changed",
      // The restore or import run that recorded the version, read with it.
      "import_run_id",
    ]),
  },
  nextly_version_views: RUNTIME("which version each person last looked at"),
  nextly_review_states: {
    why: "where each entry stands in its review",
    columns: each("content", [
      "id",
      "scope_kind",
      "scope_slug",
      "entry_id",
      "part",
      "part_key",
      "stage",
      "entered_at",
      "entered_by",
      "assignee_kind",
      "assignee_id",
      "due_at",
      "approved_version_no",
      "approved_digest",
      "approved_by",
      "approved_at",
      "definition_hash",
      "workflow",
      "revision",
      "created_at",
      "updated_at",
    ]),
  },
  // What admins set for a workflow on this site: each stage's default
  // reviewer, a person or a role of this site, beside its labels and emails.
  nextly_workflow_settings: ofThisSite(
    "how each workflow is set up on this site: its stages' default reviewers are this site's own user and role ids",
    "settings",
    [
      "id",
      "workflow",
      "settings",
      "revision",
      "updated_by",
      "created_at",
      "updated_at",
    ]
  ),
  nextly_translation_provenance: {
    why: "where each translated value came from",
    columns: each("content", [
      "id",
      "scope_kind",
      "scope_slug",
      "entry_id",
      "locale",
      "part_state",
      "field_path",
      "value_fingerprint",
      "origin",
      "engine",
      "actor_kind",
      "actor_id",
      "actor_principal_kind",
      "source_locale",
      "source_fingerprint",
      "origin_row_id",
      "written_at",
    ]),
  },
  nextly_translation_sources: {
    why: "the source text each translation was made from",
    columns: each("content", [
      "id",
      "scope_kind",
      "scope_slug",
      "entry_id",
      "source_locale",
      "field_path",
      "fingerprint",
      "content",
      "recorded_at",
    ]),
  },
  nextly_translation_suggestions: {
    why: "suggested translations waiting for a person",
    columns: each("content", [
      "id",
      "scope_kind",
      "scope_slug",
      "entry_id",
      "target_locale",
      "source_locale",
      "field_path",
      "unit_key",
      "unit_address",
      "value",
      "origin",
      "engine",
      "model",
      "source_fingerprint",
      "created_by_kind",
      "created_by_id",
      "created_by_principal_kind",
      "created_at",
    ]),
  },
  nextly_schedule_windows: RUNTIME("which scheduled windows have run"),
  nextly_content_events: {
    rest: "runtime",
    keptInBackups: true,
    why: "the history of what happened to each entry, with people's own notes; a backup carries it for a restore to add back",
  },
  nextly_content_event_parts: {
    rest: "runtime",
    keptInBackups: true,
    why: "which parts each history event touched",
  },
  nextly_preview_links: RUNTIME("live preview links and who opened them"),
  nextly_trash: {
    rest: "runtime",
    keptInBackups: true,
    why: "deleted entries waiting to be restored or removed for good, each kept whole in one JSON column, hidden values included, that no column label can filter: an export, copy or pull never carries one; the site's own encrypted backup, which already holds password hashes and secrets, does, so a restore does not lose entries that could still be brought back (a restore only adds, and each record is still removed 30 days after its own trash date)",
  },
  nextly_languages: {
    why: "the site's languages",
    columns: each("settings", [
      "code",
      "label",
      "direction",
      "fallback",
      "position",
      "is_default",
      "active",
      "revision",
      "created_at",
      "updated_at",
    ]),
  },
  nextly_releases: {
    why: "releases of content",
    columns: each("content", [
      "id",
      "title",
      "description",
      "scheduled_at",
      "timezone",
      "state",
      "kind",
      "published_at",
      "created_by",
      "created_at",
      "updated_at",
      "revision",
    ]),
  },
  nextly_release_members: {
    why: "what each release holds",
    columns: each("content", [
      "id",
      "release_id",
      "scope_kind",
      "scope_slug",
      "entry_id",
      "locale",
      "action",
      "member_key",
      "single_slot",
      "applied_revision",
      "created_by",
      "created_at",
    ]),
  },
  nextly_version_pins: RUNTIME("versions held by something in progress"),
  nextly_jobs: RUNTIME(
    "background jobs, with what each was given and its handler's own error text"
  ),
  nextly_data_runs: RUNTIME(
    "long data runs, with what each was given, where it stands and a step's own error text"
  ),
  nextly_held_writes: RUNTIME(
    "what a running data run's writes held back until it ends, removed when it does"
  ),
  nextly_approval_requests: RUNTIME(
    "runs held for a person's approval, with the inputs they would run with until they end, so no backup or copy carries a pending request"
  ),
  nextly_events: RUNTIME(
    "the event outbox, with plugins' own payloads, which core cannot read"
  ),
  // Every column stays home, the staging switch ("Send from this staging
  // site") among them: it belongs to the staging site that set it, so no
  // export or copy to another site carries it. This site's own backup keeps
  // it with the rest of the row, for a restore of this site to put back.
  nextly_webhooks: {
    rest: "secret",
    why: "where this site sends webhooks: the address often carries the receiver's key, the headers its credentials, beside the signing secrets and whether this staging site sends each one",
  },
  nextly_webhook_deliveries: RUNTIME(
    "webhook deliveries, with transport errors and the receiver's own reply"
  ),
  nextly_notices: RUNTIME("each person's Inbox items"),
  nextly_notice_settings: {
    why: "how each person wants to be told",
    columns: each("personal", [
      "id",
      "user_id",
      "kind",
      "in_app",
      "email",
      "updated_at",
    ]),
  },
  nextly_dashboard_pins: {
    why: "what each person pinned",
    columns: each("personal", [
      "id",
      "user_id",
      "target_type",
      "target_slug",
      "entry_id",
      "pinned_at",
    ]),
  },
  nextly_recent_items: {
    why: "what each person opened last",
    columns: each("personal", [
      "id",
      "user_id",
      "target_type",
      "target_slug",
      "entry_id",
      "opened_at",
    ]),
  },
  nextly_dashboard_preferences: {
    why: "each person's dashboard preferences",
    columns: each("personal", [
      "id",
      "user_id",
      "preference_key",
      "value",
      "updated_at",
    ]),
  },
  nextly_media_usage: RUNTIME(
    "where media is used, rebuilt from content after a restore"
  ),
};

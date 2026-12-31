import { APPROVAL_REQUESTS_TABLE } from "../schemas/approval-requests/table-name";
import { CACHE_TAG_EXPIRIES_TABLE } from "../schemas/cache-tag-expiries/table-name";
import { CACHE_TAG_STALE_MARKS_TABLE } from "../schemas/cache-tag-stale-marks/table-name";
import { CLI_CREDENTIALS_TABLE } from "../schemas/cli-credentials/table-name";
import { CLI_SIGN_IN_REQUESTS_TABLE } from "../schemas/cli-sign-in-requests/table-name";
import { DASHBOARD_PINS_TABLE } from "../schemas/dashboard-pins/table-name";
import { DASHBOARD_PREFERENCES_TABLE } from "../schemas/dashboard-preferences/table-name";
import { DATA_RUNS_TABLE } from "../schemas/data-runs/table-name";
import { EMAIL_BRAND_TABLE } from "../schemas/email-brand/table-name";
import { EMAIL_QUEUE_TABLE } from "../schemas/email-queue/table-name";
import { EMAIL_QUEUE_RECIPIENTS_TABLE } from "../schemas/email-queue-recipients/table-name";
import { EMAIL_SEND_CLAIMS_TABLE } from "../schemas/email-send-claims/table-name";
import { EXTERNAL_IDENTITIES_TABLE } from "../schemas/external-identities/table-name";
import { HELD_WRITES_TABLE } from "../schemas/held-writes/table-name";
import { LANGUAGES_TABLE } from "../schemas/languages/table-name";
import { LIMIT_STORE_TABLE } from "../schemas/limit-store/table-name";
import { MEDIA_USAGE_TABLE } from "../schemas/media-usage/table-name";
import { NOTICE_SETTINGS_TABLE } from "../schemas/notice-settings/table-name";
import { NOTICES_TABLE } from "../schemas/notices/table-name";
import { RBAC_EPOCH_TABLE } from "../schemas/rbac-epoch/table-name";
import { RECENT_ITEMS_TABLE } from "../schemas/recent-items/table-name";
import { SCHEMA_OWNERS_TABLE } from "../schemas/schema-owners/table-name";
import { SPENT_CHALLENGES_TABLE } from "../schemas/spent-challenges/table-name";
import { STORAGE_FORMAT } from "../schemas/storage-format";

// Raw CREATE TABLE IF NOT EXISTS DDL for all Nextly core SQLite tables.
//
// Kept here (not in cli/commands/dev.ts where it used to live) so that any
// caller that needs to bootstrap a SQLite database can reuse the exact same
// table definitions without reaching into the dev command internals. Today
// the callers are:
//
//   1. `ensureCoreTables` in `cli/commands/dev.ts` — used as a fallback when
//      drizzle-kit pushSchema fails (e.g., non-TTY environment).
//   2. The integration test in
//      `services/users/__tests__/user-mutation-service.transaction.integration.test.ts`
//      — bootstraps a fresh in-test SQLite DB so it can exercise the real
//      onboarding code path (createLocalUser → ensureSuperAdminRole →
//      assignRoleToUser) end-to-end against live tables.
//
// These definitions must agree with the canonical Drizzle schemas under
// `schemas/*/sqlite.ts`. Nothing derives one from the other — drizzle-kit's
// push path needs a TTY, which the fallback above exists to survive — so the
// agreement is asserted instead: `sqlite-core-tables.test.ts` compares every
// column of every table here against the schema that defines it. A column
// added to a schema and not here is a column the ORM writes and the table does
// not have, and every insert naming it fails.

/**
 * Return SQLite CREATE TABLE IF NOT EXISTS statements for all core Nextly
 * tables in foreign-key-safe order.
 *
 * Run them sequentially against a better-sqlite3 connection (or any SQLite
 * adapter's executeQuery) to bootstrap a fresh database.
 */
export function generateSqliteCoreTableStatements(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS "users" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT,
      "email" TEXT NOT NULL UNIQUE,
      "email_verified" INTEGER,
      "email_verified_via" TEXT,
      "password_updated_at" INTEGER,
      "image" TEXT,
      "interface_language" TEXT,
      "password_hash" TEXT,
      "is_active" INTEGER NOT NULL DEFAULT 0,
      "deactivated_at" INTEGER,
      "failed_login_attempts" INTEGER NOT NULL DEFAULT 0,
      "locked_until" INTEGER,
      "must_change_password" INTEGER,
      "session_epoch" INTEGER,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "updated_at" INTEGER NOT NULL DEFAULT (unixepoch())
    )`,
    `CREATE INDEX IF NOT EXISTS "users_created_at_idx"
      ON "users" ("created_at")`,
    `CREATE INDEX IF NOT EXISTS "users_image_idx"
      ON "users" ("image")`,
    `CREATE TABLE IF NOT EXISTS "password_reset_tokens" (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "identifier" TEXT NOT NULL,
      "user_id" TEXT REFERENCES "users"("id") ON DELETE CASCADE,
      "token_hash" TEXT NOT NULL,
      "expires" INTEGER NOT NULL,
      "used_at" INTEGER,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE("identifier", "token_hash")
    )`,
    // Its own statement, as the other indexes are. On a database whose table
    // predates "user_id" it fails and is skipped, until the core reconcile
    // adds the column and the index with it.
    `CREATE INDEX IF NOT EXISTS "prt_user_id_idx"
      ON "password_reset_tokens" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "prt_expires_idx"
      ON "password_reset_tokens" ("expires")`,
    `CREATE INDEX IF NOT EXISTS "prt_used_at_idx"
      ON "password_reset_tokens" ("used_at")`,
    `CREATE INDEX IF NOT EXISTS "prt_token_hash_idx"
      ON "password_reset_tokens" ("token_hash")`,
    `CREATE TABLE IF NOT EXISTS "email_verification_tokens" (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "identifier" TEXT NOT NULL,
      "user_id" TEXT REFERENCES "users"("id") ON DELETE CASCADE,
      "token_hash" TEXT NOT NULL,
      "expires" INTEGER NOT NULL,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE("identifier", "token_hash")
    )`,
    `CREATE INDEX IF NOT EXISTS "evt_user_id_idx"
      ON "email_verification_tokens" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "evt_expires_idx"
      ON "email_verification_tokens" ("expires")`,
    `CREATE INDEX IF NOT EXISTS "evt_token_hash_idx"
      ON "email_verification_tokens" ("token_hash")`,
    `CREATE TABLE IF NOT EXISTS "refresh_tokens" (
      "id" TEXT PRIMARY KEY,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "token_hash" TEXT NOT NULL,
      "user_agent" TEXT,
      "ip_address" TEXT,
      "expires_at" INTEGER NOT NULL,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch())
    )`,
    `CREATE INDEX IF NOT EXISTS "refresh_tokens_token_hash_idx"
      ON "refresh_tokens" ("token_hash")`,
    `CREATE INDEX IF NOT EXISTS "refresh_tokens_user_id_idx"
      ON "refresh_tokens" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "refresh_tokens_expires_at_idx"
      ON "refresh_tokens" ("expires_at")`,
    `CREATE TABLE IF NOT EXISTS "roles" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT NOT NULL UNIQUE,
      "slug" TEXT NOT NULL UNIQUE,
      "description" TEXT,
      "level" INTEGER NOT NULL DEFAULT 0,
      "is_system" INTEGER NOT NULL DEFAULT 0,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "updated_at" INTEGER NOT NULL DEFAULT (unixepoch())
    )`,
    `CREATE INDEX IF NOT EXISTS "roles_level_idx"
      ON "roles" ("level")`,
    `CREATE INDEX IF NOT EXISTS "roles_is_system_idx"
      ON "roles" ("is_system")`,
    `CREATE TABLE IF NOT EXISTS "permissions" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT NOT NULL,
      "slug" TEXT NOT NULL UNIQUE,
      "action" TEXT NOT NULL,
      "resource" TEXT NOT NULL,
      "description" TEXT,
      "owner" TEXT,
      "orphaned_at" INTEGER,
      "permission_group" TEXT,
      "danger" INTEGER,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "updated_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE("action", "resource")
    )`,
    `CREATE INDEX IF NOT EXISTS "permissions_resource_idx"
      ON "permissions" ("resource")`,
    `CREATE INDEX IF NOT EXISTS "permissions_action_idx"
      ON "permissions" ("action")`,
    `CREATE TABLE IF NOT EXISTS "role_permissions" (
      "id" TEXT PRIMARY KEY,
      "role_id" TEXT NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
      "permission_id" TEXT NOT NULL REFERENCES "permissions"("id") ON DELETE CASCADE,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE("role_id", "permission_id")
    )`,
    `CREATE INDEX IF NOT EXISTS "role_permissions_role_id_idx"
      ON "role_permissions" ("role_id")`,
    `CREATE TABLE IF NOT EXISTS "user_roles" (
      "id" TEXT PRIMARY KEY,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "role_id" TEXT NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "expires_at" INTEGER,
      UNIQUE("user_id", "role_id")
    )`,
    `CREATE INDEX IF NOT EXISTS "user_roles_user_id_idx"
      ON "user_roles" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "user_roles_role_id_idx"
      ON "user_roles" ("role_id")`,
    `CREATE INDEX IF NOT EXISTS "user_roles_expires_at_idx"
      ON "user_roles" ("expires_at")`,
    `CREATE TABLE IF NOT EXISTS "role_inherits" (
      "id" TEXT PRIMARY KEY,
      "parent_role_id" TEXT NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
      "child_role_id" TEXT NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
      UNIQUE("parent_role_id", "child_role_id")
    )`,
    `CREATE INDEX IF NOT EXISTS "role_inherits_child_idx"
      ON "role_inherits" ("child_role_id")`,
    `CREATE INDEX IF NOT EXISTS "role_inherits_parent_idx"
      ON "role_inherits" ("parent_role_id")`,
    // row_level_security_policies table was removed in the RLS cleanup
    // (refactor(nextly): remove RLS, commits 8c61348f + 433927f9).
    // A folder's creator may be empty and empties itself when its user is
    // deleted, as in schemas/media/sqlite.ts: the folder and what is filed in
    // it stay.
    `CREATE TABLE IF NOT EXISTS "media_folders" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT NOT NULL,
      "description" TEXT,
      "parent_id" TEXT REFERENCES "media_folders"("id") ON DELETE CASCADE,
      "created_by" TEXT REFERENCES "users"("id") ON DELETE SET NULL,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "updated_at" INTEGER NOT NULL DEFAULT (unixepoch())
    )`,
    `CREATE INDEX IF NOT EXISTS "media_folders_parent_id_idx"
      ON "media_folders" ("parent_id")`,
    `CREATE INDEX IF NOT EXISTS "media_folders_created_by_idx"
      ON "media_folders" ("created_by")`,
    `CREATE INDEX IF NOT EXISTS "media_folders_created_at_idx"
      ON "media_folders" ("created_at")`,
    // The uploader empties itself when its user is deleted, keeping the file,
    // as in schemas/media/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "media" (
      "id" TEXT PRIMARY KEY,
      "filename" TEXT NOT NULL,
      "original_filename" TEXT NOT NULL,
      "mime_type" TEXT NOT NULL,
      "size" INTEGER NOT NULL,
      "width" INTEGER,
      "height" INTEGER,
      "duration" INTEGER,
      "url" TEXT NOT NULL,
      "thumbnail_url" TEXT,
      "alt_text" TEXT,
      "focal_x" INTEGER,
      "focal_y" INTEGER,
      "caption" TEXT,
      "tags" TEXT,
      "folder_id" TEXT REFERENCES "media_folders"("id") ON DELETE SET NULL,
      "uploaded_by" TEXT REFERENCES "users"("id") ON DELETE SET NULL,
      "uploaded_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "updated_at" INTEGER NOT NULL DEFAULT (unixepoch()),
      "sha256" TEXT,
      "thumbnail_96_url" TEXT,
      "thumbnail_320_url" TEXT,
      "main_color" TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS "media_uploaded_by_idx"
      ON "media" ("uploaded_by")`,
    `CREATE INDEX IF NOT EXISTS "media_mime_type_idx"
      ON "media" ("mime_type")`,
    `CREATE INDEX IF NOT EXISTS "media_uploaded_at_idx"
      ON "media" ("uploaded_at")`,
    `CREATE INDEX IF NOT EXISTS "media_folder_id_idx"
      ON "media" ("folder_id")`,
    `CREATE INDEX IF NOT EXISTS "media_sha256_idx"
      ON "media" ("sha256")`,
    // The counter every instance reads to decide whether a cached
    // authorization answer is still current. One row, keyed `global`: the
    // primary key is what makes a second counter unrepresentable, so nothing
    // has to keep "there is exactly one" true.
    //
    // Reached by an existing installation because this whole bootstrap is
    // re-run as a reconciliation, and `IF NOT EXISTS` adds only what is absent.
    // That is why the epoch is a TABLE rather than a column on the rows above:
    // SQLite skips a `CREATE TABLE` wholesale once the table exists, so a new
    // column there would never arrive.
    `CREATE TABLE IF NOT EXISTS "${RBAC_EPOCH_TABLE}" (
      "id" TEXT PRIMARY KEY,
      "revision" INTEGER NOT NULL,
      "generation" TEXT NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    // Bootstrapped rather than exempted. A database built from this fallback
    // without it has no ownership record at all, and the rule that keeps
    // data — "a table with no owner row is never dropped" — would then be
    // true of EVERY table, which quietly disables the protection rather than
    // failing.
    // The primary key is COMPOSITE, matching the canonical schema: ownership
    // is element-granular, so one table can carry a row for itself and a row
    // per column or index somebody else contributed. A lone
    // `table_name PRIMARY KEY` would reject the second row for any table with
    // a contributed element.
    `CREATE TABLE IF NOT EXISTS "${SCHEMA_OWNERS_TABLE}" (
      "table_name" TEXT NOT NULL,
      "element_kind" TEXT NOT NULL DEFAULT 'table',
      "element_name" TEXT NOT NULL DEFAULT '',
      "owner_kind" TEXT NOT NULL,
      "owner_id" TEXT NOT NULL,
      "migrated_by" TEXT NOT NULL,
      "owner_version" TEXT,
      "schema_version" INTEGER,
      "state" TEXT NOT NULL,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL,
      PRIMARY KEY ("table_name", "element_kind", "element_name")
    )`,
    `CREATE TABLE IF NOT EXISTS "content_schema_events" (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "op" TEXT NOT NULL,
      "table_name" TEXT NOT NULL,
      "sql" TEXT NOT NULL,
      "meta" TEXT,
      "created_at" INTEGER NOT NULL DEFAULT (unixepoch())
    )`,
    // The three schema-registry tables. Every collection, single and component
    // Nextly knows about is a row in one of these, so a database built from
    // this fallback without them cannot describe its own content: boot reads
    // the registry before it can load a dynamic table. They were listed as
    // known gaps rather than written, and their fifteen indexes were declared
    // on all three dialects and created on none. Their own statements, for the
    // reason the versions indexes above give: SQLite skips a CREATE TABLE
    // wholesale once the table exists, so an index folded into one is never
    // added to a database that predates it.
    `CREATE TABLE IF NOT EXISTS "dynamic_collections" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "slug" TEXT NOT NULL UNIQUE,
      "labels" TEXT NOT NULL,
      "table_name" TEXT NOT NULL UNIQUE,
      "description" TEXT,
      "fields" TEXT NOT NULL,
      "timestamps" INTEGER NOT NULL DEFAULT 1,
      "status" INTEGER NOT NULL DEFAULT 0,
      "localized" INTEGER NOT NULL DEFAULT 0,
      "versions" TEXT,
      "revalidate" TEXT,
      "webhooks" TEXT,
      "admin" TEXT,
      "hooks" TEXT,
      "workflow" TEXT,
      "source" TEXT NOT NULL DEFAULT 'ui',
      "locked" INTEGER NOT NULL DEFAULT 0,
      "config_path" TEXT,
      "schema_hash" TEXT NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" TEXT NOT NULL DEFAULT 'pending',
      "last_migration_id" TEXT,
      "created_by" TEXT REFERENCES "users"("id"),
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "dynamic_collections_source_idx"
      ON "dynamic_collections" ("source")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_collections_migration_status_idx"
      ON "dynamic_collections" ("migration_status")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_collections_created_by_idx"
      ON "dynamic_collections" ("created_by")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_collections_created_at_idx"
      ON "dynamic_collections" ("created_at")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_collections_updated_at_idx"
      ON "dynamic_collections" ("updated_at")`,
    `CREATE TABLE IF NOT EXISTS "dynamic_singles" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "slug" TEXT NOT NULL UNIQUE,
      "label" TEXT NOT NULL,
      "table_name" TEXT NOT NULL UNIQUE,
      "description" TEXT,
      "fields" TEXT NOT NULL,
      "admin" TEXT,
      "source" TEXT NOT NULL DEFAULT 'ui',
      "locked" INTEGER NOT NULL DEFAULT 0,
      "workflow" TEXT,
      "status" INTEGER NOT NULL DEFAULT 0,
      "localized" INTEGER NOT NULL DEFAULT 0,
      "versions" TEXT,
      "revalidate" TEXT,
      "webhooks" TEXT,
      "config_path" TEXT,
      "schema_hash" TEXT NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" TEXT NOT NULL DEFAULT 'pending',
      "last_migration_id" TEXT,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "dynamic_singles_source_idx"
      ON "dynamic_singles" ("source")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_singles_migration_status_idx"
      ON "dynamic_singles" ("migration_status")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_singles_created_by_idx"
      ON "dynamic_singles" ("created_by")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_singles_created_at_idx"
      ON "dynamic_singles" ("created_at")`,
    `CREATE INDEX IF NOT EXISTS "dynamic_singles_updated_at_idx"
      ON "dynamic_singles" ("updated_at")`,
    `CREATE TABLE IF NOT EXISTS "${STORAGE_FORMAT.registryTable}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "slug" TEXT NOT NULL UNIQUE,
      "label" TEXT NOT NULL,
      "table_name" TEXT NOT NULL UNIQUE,
      "description" TEXT,
      "fields" TEXT NOT NULL,
      "admin" TEXT,
      "source" TEXT NOT NULL DEFAULT 'ui',
      "locked" INTEGER NOT NULL DEFAULT 0,
      "localized" INTEGER NOT NULL DEFAULT 0,
      "config_path" TEXT,
      "schema_hash" TEXT NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" TEXT NOT NULL DEFAULT 'pending',
      "last_migration_id" TEXT,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_source_idx"
      ON "${STORAGE_FORMAT.registryTable}" ("source")`,
    `CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_migration_status_idx"
      ON "${STORAGE_FORMAT.registryTable}" ("migration_status")`,
    `CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_created_by_idx"
      ON "${STORAGE_FORMAT.registryTable}" ("created_by")`,
    `CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_created_at_idx"
      ON "${STORAGE_FORMAT.registryTable}" ("created_at")`,
    `CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_updated_at_idx"
      ON "${STORAGE_FORMAT.registryTable}" ("updated_at")`,
    // Content-version store. Columns match schemas/versions/sqlite.ts. The
    // durable-sequence unique index is created here too, not just the table:
    // once a fallback-created DB exists, later boots skip ensureCoreTables and
    // getCoreSchema's TableSpec does not track indexes, so a normal reconcile
    // would consider the table in sync and never add the index - leaving
    // duplicate durable version_no possible.
    `CREATE TABLE IF NOT EXISTS "nextly_versions" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "version_no" INTEGER,
      "status" TEXT NOT NULL,
      "is_autosave" INTEGER NOT NULL DEFAULT 0,
      "snapshot" TEXT NOT NULL,
      "label" TEXT,
      "locale" TEXT,
      "source_version_no" INTEGER,
      "draft_key" TEXT,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL,
      "revision" INTEGER NOT NULL DEFAULT 0,
      "base_version_no" INTEGER,
      "base_draft_revision" INTEGER,
      "field_sources" TEXT,
      "changed_locales" TEXT,
      "shared_changed" INTEGER,
      "import_run_id" TEXT
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_versions_seq_uidx"
      ON "nextly_versions" ("scope_kind", "scope_slug", "entry_id", "version_no")`,
    // Its own statement, guarded with IF NOT EXISTS, so re-running this
    // bootstrap restores the index if it is ever missing. The CREATE TABLE
    // above cannot do the same for the column: SQLite skips that statement
    // wholesale once the table exists.
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_versions_working_draft_uidx"
      ON "nextly_versions" ("draft_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_versions_doc_recent_idx"
      ON "nextly_versions" ("scope_kind", "scope_slug", "entry_id", "created_at")`,
    // The dashboard's pending-edit cards. Its columns are the WHERE clause of
    // `findPendingEditRows` followed by that read's own ordering; every index
    // above leads with "scope_kind", which that query never constrains, so
    // without this one both cards scan the whole version history.
    `CREATE INDEX IF NOT EXISTS "nextly_versions_pending_edits_idx"
      ON "nextly_versions" ("is_autosave", "status", "version_no", "scope_slug", "updated_at", "id")`,
    // "Last looked at" markers. Columns match schemas/version-views/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_version_views" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "user_id" TEXT NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "part" TEXT,
      "view_key" TEXT NOT NULL,
      "version_no" INTEGER NOT NULL,
      "previous_version_no" INTEGER,
      "viewed_at" INTEGER NOT NULL,
      "visit_started_at" INTEGER NOT NULL,
      "created_at" INTEGER NOT NULL
    )`,
    // Over "view_key" alone: the digest is what one marker per person,
    // document and part is enforced on.
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_version_views_key_uidx"
      ON "nextly_version_views" ("view_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_version_views_doc_idx"
      ON "nextly_version_views" ("scope_kind", "scope_slug", "entry_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_version_views_user_idx"
      ON "nextly_version_views" ("user_id")`,
    // A workflow's review state per document and part. Columns match
    // schemas/review-states/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_review_states" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "part" TEXT,
      "part_key" TEXT NOT NULL,
      "stage" TEXT NOT NULL,
      "entered_at" INTEGER NOT NULL,
      "entered_by" TEXT,
      "assignee_kind" TEXT,
      "assignee_id" TEXT,
      "due_at" INTEGER,
      "approved_version_no" INTEGER,
      "approved_digest" TEXT,
      "approved_by" TEXT,
      "approved_at" INTEGER,
      "definition_hash" TEXT NOT NULL,
      "workflow" TEXT,
      "revision" INTEGER NOT NULL,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_review_states_key_uidx"
      ON "nextly_review_states" ("part_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_review_states_doc_idx"
      ON "nextly_review_states" ("scope_kind", "scope_slug", "entry_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_review_states_stage_idx"
      ON "nextly_review_states" ("scope_kind", "scope_slug", "stage")`,
    `CREATE INDEX IF NOT EXISTS "nextly_review_states_waiting_idx"
      ON "nextly_review_states" ("scope_kind", "scope_slug", "stage", "entered_at", "part_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_review_states_assignee_idx"
      ON "nextly_review_states" ("assignee_kind", "assignee_id")`,
    // Where each translated value came from, per field and language. Columns
    // match schemas/translation-provenance/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_translation_provenance" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "locale" TEXT NOT NULL,
      "part_state" TEXT NOT NULL,
      "field_path" TEXT NOT NULL,
      "value_fingerprint" TEXT NOT NULL,
      "origin" TEXT NOT NULL,
      "engine" TEXT,
      "actor_kind" TEXT,
      "actor_id" TEXT,
      "actor_principal_kind" TEXT,
      "source_locale" TEXT,
      "source_fingerprint" TEXT,
      "origin_row_id" TEXT,
      "written_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_translation_provenance_uidx"
      ON "nextly_translation_provenance" ("scope_kind", "scope_slug", "entry_id", "locale", "part_state", "field_path")`,
    `CREATE INDEX IF NOT EXISTS "nextly_translation_provenance_field_idx"
      ON "nextly_translation_provenance" ("scope_kind", "scope_slug", "entry_id", "field_path", "part_state")`,
    // The source text each translation was made from. Columns match
    // schemas/translation-sources/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_translation_sources" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "source_locale" TEXT NOT NULL,
      "field_path" TEXT NOT NULL,
      "fingerprint" TEXT NOT NULL,
      "content" TEXT NOT NULL,
      "recorded_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_translation_sources_uidx"
      ON "nextly_translation_sources" ("scope_kind", "scope_slug", "entry_id", "source_locale", "field_path", "fingerprint")`,
    // Deleted items, kept until restored or removed for good. Columns match
    // schemas/trash/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_trash" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "collection_id" TEXT,
      "item_id" TEXT NOT NULL,
      "label" TEXT,
      "stored" TEXT NOT NULL,
      "storage_key" TEXT,
      "made_private" INTEGER NOT NULL DEFAULT 0,
      "trashed_by_kind" TEXT,
      "trashed_by_id" TEXT,
      "trashed_by_name" TEXT,
      "deleted_event_id" TEXT,
      "trashed_at" INTEGER NOT NULL,
      "purge_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "nextly_trash_item_idx"
      ON "nextly_trash" ("scope_slug", "item_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_trash_purge_idx"
      ON "nextly_trash" ("purge_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_trash_trashed_at_idx"
      ON "nextly_trash" ("trashed_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_trash_deleted_event_idx"
      ON "nextly_trash" ("deleted_event_id")`,
    // The translation suggested for each text. Columns match
    // schemas/translation-suggestions/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_translation_suggestions" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "target_locale" TEXT NOT NULL,
      "source_locale" TEXT NOT NULL,
      "field_path" TEXT NOT NULL,
      "unit_key" TEXT NOT NULL,
      "unit_address" TEXT NOT NULL,
      "value" TEXT NOT NULL,
      "origin" TEXT NOT NULL,
      "engine" TEXT,
      "model" TEXT,
      "source_fingerprint" TEXT NOT NULL,
      "created_by_kind" TEXT,
      "created_by_id" TEXT,
      "created_by_principal_kind" TEXT,
      "created_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_translation_suggestions_uidx"
      ON "nextly_translation_suggestions" ("scope_kind", "scope_slug", "entry_id", "target_locale", "unit_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_translation_suggestions_field_idx"
      ON "nextly_translation_suggestions" ("scope_kind", "scope_slug", "field_path")`,
    // What admins change for each workflow. Columns match schemas/workflow-settings/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_workflow_settings" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "workflow" TEXT NOT NULL,
      "settings" TEXT NOT NULL,
      "revision" INTEGER NOT NULL,
      "updated_by" TEXT,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_workflow_settings_workflow_uidx"
      ON "nextly_workflow_settings" ("workflow")`,
    // A plugin schedule's windows. Columns match schemas/schedule-windows/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_schedule_windows" (
      "schedule_key" TEXT NOT NULL,
      "window_at" INTEGER NOT NULL,
      "job_id" TEXT,
      "created_at" INTEGER NOT NULL,
      PRIMARY KEY ("schedule_key", "window_at")
    )`,
    `CREATE INDEX IF NOT EXISTS "nextly_schedule_windows_window_idx"
      ON "nextly_schedule_windows" ("window_at")`,
    // The record of content events. Columns match
    // schemas/content-events/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_content_events" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "subject_kind" TEXT NOT NULL,
      "subject_slug" TEXT,
      "subject_id" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "ends_subject" INTEGER NOT NULL DEFAULT 0,
      "ended_by" TEXT,
      "actor_kind" TEXT NOT NULL,
      "actor_id" TEXT,
      "actor_principal_kind" TEXT,
      "actor_name" TEXT,
      "actor_agent_name" TEXT,
      "occurred_at" INTEGER NOT NULL,
      "from_state" TEXT,
      "to_state" TEXT,
      "note" TEXT,
      "version_no" INTEGER,
      "payload" TEXT,
      "definition_hash" TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS "nextly_content_events_subject_idx"
      ON "nextly_content_events" ("subject_kind", "subject_slug", "subject_id", "id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_content_events_ends_idx"
      ON "nextly_content_events" ("ends_subject", "occurred_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_content_events_ended_by_idx"
      ON "nextly_content_events" ("ended_by")`,
    `CREATE TABLE IF NOT EXISTS "nextly_content_event_parts" (
      "event_id" TEXT NOT NULL,
      "part" TEXT NOT NULL,
      PRIMARY KEY ("event_id", "part")
    )`,
    // Recorded preview links. Columns match schemas/preview-links/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_preview_links" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "document_kind" TEXT NOT NULL,
      "document_slug" TEXT NOT NULL,
      "entry_id" TEXT,
      "locale" TEXT,
      "created_by" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "created_at" INTEGER NOT NULL,
      "expires_at" INTEGER NOT NULL,
      "generation" INTEGER NOT NULL,
      "revoked_at" INTEGER,
      "revoked_by" TEXT REFERENCES "users"("id") ON DELETE SET NULL,
      "open_count" INTEGER NOT NULL DEFAULT 0,
      "last_opened_at" INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS "nextly_preview_links_document_idx"
      ON "nextly_preview_links" ("document_kind", "document_slug", "entry_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_preview_links_expires_idx"
      ON "nextly_preview_links" ("expires_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_preview_links_created_by_idx"
      ON "nextly_preview_links" ("created_by")`,
    `CREATE INDEX IF NOT EXISTS "nextly_preview_links_revoked_by_idx"
      ON "nextly_preview_links" ("revoked_by")`,
    `CREATE INDEX IF NOT EXISTS "nextly_preview_links_revoked_idx"
      ON "nextly_preview_links" ("revoked_at")`,
    // The site's stored content languages. Columns match schemas/languages/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "${LANGUAGES_TABLE}" (
      "code" TEXT PRIMARY KEY NOT NULL,
      "label" TEXT NOT NULL,
      "direction" TEXT NOT NULL DEFAULT 'ltr',
      "fallback" TEXT NOT NULL DEFAULT '[]',
      "position" INTEGER NOT NULL,
      "is_default" INTEGER NOT NULL DEFAULT 0,
      "active" INTEGER NOT NULL DEFAULT 1,
      "revision" INTEGER NOT NULL DEFAULT 1,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    // Content releases. Columns match schemas/releases/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_releases" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "title" TEXT NOT NULL,
      "description" TEXT,
      "scheduled_at" INTEGER,
      "timezone" TEXT,
      "state" TEXT NOT NULL,
      "published_at" INTEGER,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL,
      "revision" INTEGER NOT NULL DEFAULT 0,
      "kind" TEXT NOT NULL DEFAULT 'release'
    )`,
    `CREATE TABLE IF NOT EXISTS "nextly_release_members" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "release_id" TEXT NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "locale" TEXT,
      "action" TEXT NOT NULL,
      "member_key" TEXT NOT NULL,
      "single_slot" INTEGER,
      "applied_revision" INTEGER,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL
    )`,
    // Each index is its OWN statement, guarded with IF NOT EXISTS, for the
    // reason the versions indexes above are: SQLite skips a CREATE TABLE
    // wholesale once the table exists, so an index folded into it would never
    // appear on a database built by an earlier boot.
    `CREATE INDEX IF NOT EXISTS "nextly_releases_due_idx"
      ON "nextly_releases" ("state", "scheduled_at")`,
    // A release is placed in time by its scheduled instant, or by the instant
    // it went out once published; the calendar reads ranges of both.
    `CREATE INDEX IF NOT EXISTS "nextly_releases_scheduled_idx"
      ON "nextly_releases" ("scheduled_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_releases_published_idx"
      ON "nextly_releases" ("published_at")`,
    // Over "member_key" alone: "locale" is nullable and SQLite treats NULL as
    // distinct from NULL, so a composite index over the source columns would
    // permit any number of unlocalized members for one document in one release.
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_release_members_key_uidx"
      ON "nextly_release_members" ("member_key")`,
    // The one-member rule of a single release: a slot that is 1 for its
    // member and NULL for every other, unique per release.
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_release_members_single_uidx"
      ON "nextly_release_members" ("release_id", "single_slot")`,
    `CREATE INDEX IF NOT EXISTS "nextly_release_members_doc_idx"
      ON "nextly_release_members" ("scope_kind", "scope_slug", "entry_id", "locale")`,
    // The walk of shared documents' pages, in document then id order (`dueHoldersOf`).
    `CREATE INDEX IF NOT EXISTS "nextly_release_members_doc_walk_idx"
      ON "nextly_release_members" ("scope_kind", "scope_slug", "entry_id", "id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_release_members_release_idx"
      ON "nextly_release_members" ("release_id")`,
    // Version pins. Columns match schemas/version-pins/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_version_pins" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "holder" TEXT NOT NULL,
      "slot" TEXT NOT NULL,
      "version_no" INTEGER NOT NULL,
      "pin_key" TEXT NOT NULL,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    // Over "pin_key" alone, for the reason "member_key" above is: the digest
    // is what one slot per document per holder is enforced on.
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_version_pins_key_uidx"
      ON "nextly_version_pins" ("pin_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_version_pins_doc_idx"
      ON "nextly_version_pins" ("scope_kind", "scope_slug", "entry_id")`,
    // Background jobs. Columns match schemas/jobs/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_jobs" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "slug" TEXT NOT NULL,
      "input" TEXT,
      "state" TEXT NOT NULL,
      "run_at" INTEGER,
      "run_as_user_id" TEXT,
      "dedupe_key" TEXT,
      "attempt_count" INTEGER NOT NULL DEFAULT 0,
      "next_attempt_at" INTEGER,
      "locked_by" TEXT,
      "locked_until" INTEGER,
      "last_error" TEXT,
      "cancel_requested_at" INTEGER,
      "person_actions" TEXT,
      "released_dedupe_key" TEXT,
      "error_fingerprint" TEXT,
      "stuck_since" INTEGER,
      "alerted_fingerprint" TEXT,
      "alerted_at" INTEGER,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    // Separate statements for the reason the release indexes above are: SQLite
    // skips a CREATE TABLE wholesale once the table exists, so an index folded
    // into it would never appear on a database built by an earlier boot.
    `CREATE INDEX IF NOT EXISTS "nextly_jobs_due_idx"
      ON "nextly_jobs" ("state", "run_at")`,
    // The recent-jobs read sorts the whole table by `updated_at` before its
    // small limit applies. The due index above cannot serve that sort — its
    // leading column is `state` — so without this every monitoring request is
    // a full scan and sort that degrades with queue volume.
    `CREATE INDEX IF NOT EXISTS "nextly_jobs_recent_idx"
      ON "nextly_jobs" ("updated_at")`,
    // Nullable and unique: SQLite treats NULL as distinct from NULL, so jobs
    // that name no dedupe key are never deduplicated, while a job that names
    // one can be enqueued exactly once. That is what makes duplicate
    // suppression a constraint rather than a read-then-write two writers can
    // interleave with.
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_jobs_dedupe_idx"
      ON "nextly_jobs" ("dedupe_key")`,
    `CREATE TABLE IF NOT EXISTS "nextly_document_lock" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "owner_id" TEXT NOT NULL,
      "claim_token" TEXT NOT NULL,
      "owner_label" TEXT,
      "acquired_at" INTEGER NOT NULL,
      "expires_at" INTEGER NOT NULL,
      "waiting_until" INTEGER
    )`,
    // Separate statements for the reason the ones above are: SQLite skips a
    // CREATE TABLE wholesale once the table exists, so an index folded into it
    // would never appear on a database built by an earlier boot.
    `CREATE INDEX IF NOT EXISTS "ndl_expires_at_idx"
      ON "nextly_document_lock" ("expires_at")`,
    `CREATE INDEX IF NOT EXISTS "ndl_scope_idx"
      ON "nextly_document_lock" ("scope_kind", "slug")`,
    // One reader's dashboard arrangement. Declared here and not only in the
    // Drizzle bundle, because this fallback is what builds the database when
    // `freshPushSchema` cannot run -- the non-TTY path -- and a table missing
    // from it is a table every read and write fails against, on exactly the
    // installs where nobody is watching the boot.
    // Keyed by (owner, key) so a plugin cannot hold two values for one
    // setting, and one plugin's settings can never be written under another's
    // name.
    `CREATE TABLE IF NOT EXISTS "nextly_plugin_settings" (
      "owner" TEXT NOT NULL,
      "key" TEXT NOT NULL,
      "value" TEXT NOT NULL,
      "is_secret" INTEGER NOT NULL DEFAULT 0,
      "updated_at" INTEGER NOT NULL,
      "updated_by" TEXT,
      PRIMARY KEY ("owner", "key")
    )`,
    `CREATE TABLE IF NOT EXISTS "nextly_one_time_secrets" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "owner" TEXT NOT NULL,
      "purpose" TEXT NOT NULL,
      "subject" TEXT NOT NULL,
      "subject_key" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "secret_hash" TEXT NOT NULL,
      "live_key" TEXT,
      "issue_seq" INTEGER,
      "data" TEXT,
      "expires_at" INTEGER NOT NULL,
      "spent_at" INTEGER,
      "voided_at" INTEGER,
      "wrong_tries" INTEGER NOT NULL DEFAULT 0,
      "max_wrong_tries" INTEGER,
      "created_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_one_time_secrets_live_key_unique"
      ON "nextly_one_time_secrets" ("live_key")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_one_time_secrets_issue_unique"
      ON "nextly_one_time_secrets" ("subject_key", "purpose", "kind", "issue_seq")`,
    `CREATE INDEX IF NOT EXISTS "nextly_one_time_secrets_hash_idx"
      ON "nextly_one_time_secrets" ("secret_hash")`,
    `CREATE INDEX IF NOT EXISTS "nextly_one_time_secrets_subject_key_idx"
      ON "nextly_one_time_secrets" ("subject_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_one_time_secrets_expires_idx"
      ON "nextly_one_time_secrets" ("expires_at")`,
    // The webhooks plugins have received, one claim per plugin, provider and
    // delivery. Columns match schemas/received-webhooks/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_received_webhooks" (
      "delivery_key" TEXT PRIMARY KEY NOT NULL,
      "owner" TEXT NOT NULL,
      "provider" TEXT NOT NULL,
      "delivery_id" TEXT,
      "freshness" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "claim_token" TEXT NOT NULL,
      "lease_until" INTEGER,
      "received_at" INTEGER NOT NULL,
      "completed_at" INTEGER,
      "prune_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "nextly_received_webhooks_prune_idx"
      ON "nextly_received_webhooks" ("prune_at")`,
    // Durable plugin events and their deliveries. Columns match
    // schemas/plugin-events/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "nextly_plugin_events" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "owner" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "payload" TEXT NOT NULL,
      "created_at" INTEGER NOT NULL,
      "fanned_out_at" INTEGER,
      "finished_at" INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS "nextly_plugin_events_fan_out_idx"
      ON "nextly_plugin_events" ("fanned_out_at", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_plugin_events_finished_idx"
      ON "nextly_plugin_events" ("finished_at")`,
    `CREATE TABLE IF NOT EXISTS "nextly_plugin_event_deliveries" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "event_id" TEXT NOT NULL,
      "subscriber" TEXT NOT NULL,
      "subscriber_key" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "attempt_count" INTEGER NOT NULL DEFAULT 0,
      "next_attempt_at" INTEGER NOT NULL,
      "locked_by" TEXT,
      "locked_until" INTEGER,
      "last_error" TEXT,
      "created_at" INTEGER NOT NULL,
      "finished_at" INTEGER
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_plugin_event_deliveries_event_subscriber_unique"
      ON "nextly_plugin_event_deliveries" ("event_id", "subscriber_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_plugin_event_deliveries_due_idx"
      ON "nextly_plugin_event_deliveries" ("status", "next_attempt_at")`,
    // The database limit store's counts, used when a site selects it. An
    // integer of milliseconds for the expiry, as the Drizzle bundle declares.
    `CREATE TABLE IF NOT EXISTS "${LIMIT_STORE_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "value" TEXT,
      "expires_at" INTEGER NOT NULL,
      "generation" TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "nls_expires_at_idx"
      ON "${LIMIT_STORE_TABLE}" ("expires_at")`,
    `CREATE INDEX IF NOT EXISTS "nls_generation_idx"
      ON "${LIMIT_STORE_TABLE}" ("generation")`,
    // When each cache tag last expired, read by every instance's cache
    // handlers. An integer of milliseconds, as the Drizzle bundle declares.
    `CREATE TABLE IF NOT EXISTS "${CACHE_TAG_EXPIRIES_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "tag" TEXT NOT NULL,
      "expired_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "ncte_expired_at_idx"
      ON "${CACHE_TAG_EXPIRIES_TABLE}" ("expired_at")`,
    // The cache tags a revalidate profile marked stale, read beside the
    // expiry ledger. Integers of milliseconds, as the Drizzle bundle declares.
    `CREATE TABLE IF NOT EXISTS "${CACHE_TAG_STALE_MARKS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "tag" TEXT NOT NULL,
      "stale_at" INTEGER NOT NULL,
      "stale_expires_at" INTEGER NOT NULL,
      "gone_before" INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS "nctsm_stale_at_idx"
      ON "${CACHE_TAG_STALE_MARKS_TABLE}" ("stale_at")`,
    // The sign-ins and passes the command line and agents hold. Columns match
    // schemas/cli-credentials/sqlite.ts; times are integers of milliseconds.
    `CREATE TABLE IF NOT EXISTS "${CLI_CREDENTIALS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "purpose" TEXT NOT NULL,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "family_id" TEXT NOT NULL,
      "parent_id" TEXT,
      "agent_name" TEXT,
      "door" TEXT NOT NULL,
      "machine" TEXT,
      "refresh_token_hash" TEXT,
      "refresh_generation" INTEGER NOT NULL DEFAULT 0,
      "session_epoch" INTEGER NOT NULL DEFAULT 0,
      "created_at" INTEGER NOT NULL,
      "last_used_at" INTEGER,
      "idle_ends_at" INTEGER,
      "ends_at" INTEGER NOT NULL,
      "revoked_at" INTEGER,
      "revoked_reason" TEXT,
      "connection_id" TEXT,
      "allowed_by_roles" TEXT,
      "audience" TEXT,
      "client_id" TEXT,
      "redirect_uri" TEXT,
      "code_challenge" TEXT,
      "scope" TEXT,
      "ceiling" TEXT,
      "issued_by" TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS "ncc_user_id_idx"
      ON "${CLI_CREDENTIALS_TABLE}" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "ncc_family_id_idx"
      ON "${CLI_CREDENTIALS_TABLE}" ("family_id")`,
    `CREATE INDEX IF NOT EXISTS "ncc_ends_at_idx"
      ON "${CLI_CREDENTIALS_TABLE}" ("ends_at")`,
    // Unique: an AI-app connection has one pass. NULL on every other
    // credential, which a unique index allows many of.
    `CREATE UNIQUE INDEX IF NOT EXISTS "ncc_connection_id_unique"
      ON "${CLI_CREDENTIALS_TABLE}" ("connection_id")`,
    // The command line's sign-ins waiting to be approved. Columns match
    // schemas/cli-sign-in-requests/sqlite.ts; times are integers of
    // milliseconds, and every secret is a hash.
    `CREATE TABLE IF NOT EXISTS "${CLI_SIGN_IN_REQUESTS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "flow" TEXT NOT NULL,
      "code_challenge" TEXT,
      "redirect_uri" TEXT,
      "state" TEXT,
      "user_code_hash" TEXT,
      "poll_token_hash" TEXT,
      "machine" TEXT,
      "system" TEXT,
      "place" TEXT,
      "created_at" INTEGER NOT NULL,
      "expires_at" INTEGER NOT NULL,
      "approved_by" TEXT REFERENCES "users"("id") ON DELETE CASCADE,
      "approved_at" INTEGER,
      "approver_session_epoch" INTEGER,
      "denied_at" INTEGER,
      "exchange_code_hash" TEXT,
      "spent_at" INTEGER
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ncsr_user_code_hash_unique"
      ON "${CLI_SIGN_IN_REQUESTS_TABLE}" ("user_code_hash")`,
    `CREATE INDEX IF NOT EXISTS "ncsr_expires_at_idx"
      ON "${CLI_SIGN_IN_REQUESTS_TABLE}" ("expires_at")`,
    // One row per long data run. Columns match schemas/data-runs/sqlite.ts;
    // JSON is text and times are integer timestamps, as on nextly_jobs.
    `CREATE TABLE IF NOT EXISTS "${DATA_RUNS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "kind" TEXT NOT NULL,
      "state" TEXT NOT NULL,
      "stage" TEXT,
      "counts" TEXT,
      "position" TEXT,
      "input" TEXT,
      "step" INTEGER NOT NULL DEFAULT 0,
      "plan_digest" TEXT,
      "started_by" TEXT,
      "on_behalf_of" TEXT,
      "site_role" TEXT,
      "backup_id" TEXT,
      "runs_in" TEXT NOT NULL,
      "runner_id" TEXT,
      "held_until" INTEGER,
      "cancel_requested_at" INTEGER,
      "error" TEXT,
      "result" TEXT,
      "queued_at" INTEGER NOT NULL,
      "started_at" INTEGER,
      "ended_at" INTEGER,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "ndr_state_queued_idx"
      ON "${DATA_RUNS_TABLE}" ("state", "queued_at")`,
    `CREATE INDEX IF NOT EXISTS "ndr_kind_queued_idx"
      ON "${DATA_RUNS_TABLE}" ("kind", "queued_at")`,
    // What a data run's writes held back until it ends, one row per document
    // written. Columns match schemas/held-writes/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "${HELD_WRITES_TABLE}" (
      "run_id" TEXT NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "action" TEXT NOT NULL,
      "expires" TEXT,
      "created_at" INTEGER NOT NULL,
      PRIMARY KEY ("run_id", "scope_kind", "scope_slug", "entry_id")
    )`,
    // The runs held for a person's approval. Columns match
    // schemas/approval-requests/sqlite.ts; JSON is text and times are
    // integer milliseconds.
    `CREATE TABLE IF NOT EXISTS "${APPROVAL_REQUESTS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "state" TEXT NOT NULL,
      "person_id" TEXT NOT NULL,
      "caller_kind" TEXT NOT NULL,
      "credential_id" TEXT NOT NULL,
      "credential_family_id" TEXT NOT NULL,
      "agent_name" TEXT,
      "door" TEXT NOT NULL,
      "machine" TEXT,
      "environment" TEXT NOT NULL,
      "items" TEXT NOT NULL,
      "summary" TEXT NOT NULL,
      "dedupe_key" TEXT,
      "run_id" TEXT,
      "created_at" INTEGER NOT NULL,
      "ends_at" INTEGER NOT NULL,
      "decided_at" INTEGER,
      "decided_by" TEXT,
      "decided_via" TEXT,
      "decided_device" TEXT,
      "decided_place" TEXT,
      "pass_at_approval" TEXT,
      "result" TEXT,
      "error_code" TEXT,
      "ran_at" INTEGER,
      "inputs_cleared_at" INTEGER,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nar_dedupe_key_unique"
      ON "${APPROVAL_REQUESTS_TABLE}" ("dedupe_key")`,
    `CREATE INDEX IF NOT EXISTS "nar_person_state_created_idx"
      ON "${APPROVAL_REQUESTS_TABLE}" ("person_id", "state", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "nar_family_created_idx"
      ON "${APPROVAL_REQUESTS_TABLE}" ("credential_family_id", "created_at")`,
    // The two-factor challenges already answered, so an answer is accepted
    // once on every instance. An integer of milliseconds for the expiry, as
    // the Drizzle bundle declares.
    `CREATE TABLE IF NOT EXISTS "${SPENT_CHALLENGES_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "expires_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "nsc_expires_at_idx"
      ON "${SPENT_CHALLENGES_TABLE}" ("expires_at")`,
    // Each person's own notices. Columns match schemas/notices/sqlite.ts; each
    // index is its own statement so a database built by an earlier boot still
    // gains it.
    `CREATE TABLE IF NOT EXISTS "${NOTICES_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "kind" TEXT NOT NULL,
      "subject_type" TEXT NOT NULL,
      "subject_id" TEXT NOT NULL,
      "occurrence" TEXT NOT NULL,
      "dedupe_key" TEXT NOT NULL,
      "data" TEXT,
      "created_at" INTEGER NOT NULL,
      "read_at" INTEGER,
      "intent" TEXT NOT NULL DEFAULT 'activity',
      "group_key" TEXT,
      "resolved_at" INTEGER,
      "done_at" INTEGER,
      "updated_at" INTEGER,
      "critical" INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_notices_dedupe_uidx"
      ON "${NOTICES_TABLE}" ("dedupe_key")`,
    `CREATE INDEX IF NOT EXISTS "nextly_notices_user_idx"
      ON "${NOTICES_TABLE}" ("user_id", "read_at", "created_at", "id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_notices_inbox_idx"
      ON "${NOTICES_TABLE}" ("user_id", "created_at", "id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_notices_subject_idx"
      ON "${NOTICES_TABLE}" ("subject_type", "subject_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_notices_created_idx"
      ON "${NOTICES_TABLE}" ("created_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_notices_tab_idx"
      ON "${NOTICES_TABLE}" ("user_id", "intent", "done_at", "updated_at", "id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_notices_open_idx"
      ON "${NOTICES_TABLE}" ("user_id", "intent", "resolved_at")`,
    // What each person changed about how a kind of notice reaches them.
    // Columns match schemas/notice-settings/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "${NOTICE_SETTINGS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "kind" TEXT NOT NULL,
      "in_app" INTEGER,
      "email" INTEGER,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_notice_settings_user_kind_uidx"
      ON "${NOTICE_SETTINGS_TABLE}" ("user_id", "kind")`,
    // Each reader's pinned entries and Singles. Columns match
    // schemas/dashboard-pins/sqlite.ts; a Single's `entry_id` is "" so the
    // unique index holds without a partial index.
    `CREATE TABLE IF NOT EXISTS "${DASHBOARD_PINS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "target_type" TEXT NOT NULL,
      "target_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "pinned_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_dashboard_pins_target_uidx"
      ON "${DASHBOARD_PINS_TABLE}" ("user_id", "target_type", "target_slug", "entry_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_dashboard_pins_user_idx"
      ON "${DASHBOARD_PINS_TABLE}" ("user_id", "pinned_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_dashboard_pins_entry_idx"
      ON "${DASHBOARD_PINS_TABLE}" ("target_type", "target_slug", "entry_id")`,
    // Each reader's remembered dashboard choices. Columns match
    // schemas/dashboard-preferences/sqlite.ts.
    `CREATE TABLE IF NOT EXISTS "${DASHBOARD_PREFERENCES_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "preference_key" TEXT NOT NULL,
      "value" TEXT NOT NULL,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_dashboard_preferences_key_uidx"
      ON "${DASHBOARD_PREFERENCES_TABLE}" ("user_id", "preference_key")`,
    // The entries and Singles each person opened in their editor. Columns
    // match schemas/recent-items/sqlite.ts; a Single's `entry_id` is "" so the
    // unique index holds without a partial index.
    `CREATE TABLE IF NOT EXISTS "${RECENT_ITEMS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "target_type" TEXT NOT NULL,
      "target_slug" TEXT NOT NULL,
      "entry_id" TEXT NOT NULL,
      "opened_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_recent_items_target_uidx"
      ON "${RECENT_ITEMS_TABLE}" ("user_id", "target_type", "target_slug", "entry_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_recent_items_user_idx"
      ON "${RECENT_ITEMS_TABLE}" ("user_id", "opened_at")`,
    `CREATE INDEX IF NOT EXISTS "nextly_recent_items_target_idx"
      ON "${RECENT_ITEMS_TABLE}" ("target_type", "target_slug", "entry_id")`,
    // Which media items each document uses. Columns match
    // schemas/media-usage/sqlite.ts; a Single's `document_id` and a shared
    // value's `locale` are "" so the unique index holds without a partial
    // index.
    `CREATE TABLE IF NOT EXISTS "${MEDIA_USAGE_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "media_id" TEXT NOT NULL REFERENCES "media"("id") ON DELETE CASCADE,
      "subject_kind" TEXT NOT NULL,
      "subject_slug" TEXT NOT NULL,
      "document_id" TEXT NOT NULL,
      "field_path" TEXT NOT NULL,
      "locale" TEXT NOT NULL,
      "address" TEXT
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_media_usage_uidx"
      ON "${MEDIA_USAGE_TABLE}" ("subject_kind", "subject_slug", "document_id", "field_path", "locale", "media_id")`,
    `CREATE INDEX IF NOT EXISTS "nextly_media_usage_media_idx"
      ON "${MEDIA_USAGE_TABLE}" ("media_id")`,
    // The site's email brand settings, one row. Columns match
    // schemas/email-brand/sqlite.ts; each setting is nullable, null being its
    // starting value.
    `CREATE TABLE IF NOT EXISTS "${EMAIL_BRAND_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "logo_url" TEXT,
      "logo_width" INTEGER,
      "accent_color" TEXT,
      "background_color" TEXT,
      "content_color" TEXT,
      "font_family" TEXT,
      "footer_text" TEXT,
      "footer_links" TEXT,
      "updated_at" INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS "nextly_widget_layout" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "scope_kind" TEXT NOT NULL,
      "scope_id" TEXT NOT NULL,
      "layout" TEXT NOT NULL,
      "version" INTEGER NOT NULL DEFAULT 1,
      "updated_at" INTEGER NOT NULL
    )`,
    // No REFERENCES to "email_providers": that table is not bootstrapped here,
    // and SQLite resolves a foreign key at insert time rather than at CREATE,
    // so declaring one would turn every recorded delivery into a failure on a
    // database built from this fallback. The column is nullable and the
    // service already tolerates a provider it cannot point at.
    `CREATE TABLE IF NOT EXISTS "email_deliveries" (
      "id" TEXT PRIMARY KEY,
      "provider_id" TEXT,
      "provider_type" TEXT NOT NULL,
      "template_slug" TEXT,
      "recipient_hash" TEXT NOT NULL,
      "recipient_kind" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "attempt_count" INTEGER NOT NULL DEFAULT 1,
      "next_attempt_at" INTEGER,
      "error" TEXT,
      "message_id" TEXT,
      "retention_class" TEXT NOT NULL,
      "principal_kind" TEXT,
      "principal_id" TEXT,
      "key_digest" TEXT,
      "queued_id" TEXT,
      "template_owner" TEXT,
      "template_overridden" INTEGER,
      "template_digest" TEXT,
      "failure_kind" TEXT,
      "failure_status" INTEGER,
      "provider_origin" TEXT,
      "created_at" INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_created_idx"
      ON "email_deliveries" ("created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_recipient_idx"
      ON "email_deliveries" ("recipient_hash", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_status_created_idx"
      ON "email_deliveries" ("status", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_provider_idx"
      ON "email_deliveries" ("provider_id", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_retention_idx"
      ON "email_deliveries" ("retention_class", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_principal_idx"
      ON "email_deliveries" ("principal_kind", "principal_id")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_key_idx"
      ON "email_deliveries" ("key_digest")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_queued_idx"
      ON "email_deliveries" ("queued_id")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_provider_origin_idx"
      ON "email_deliveries" ("provider_origin", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_provider_type_idx"
      ON "email_deliveries" ("provider_type", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_template_idx"
      ON "email_deliveries" ("template_slug", "status", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_deliveries_template_created_idx"
      ON "email_deliveries" ("template_slug", "created_at", "id")`,
    `CREATE TABLE IF NOT EXISTS "${EMAIL_SEND_CLAIMS_TABLE}" (
      "id" TEXT PRIMARY KEY,
      "scope" TEXT NOT NULL,
      "key_digest" TEXT,
      "message_digest" TEXT,
      "state" TEXT NOT NULL,
      "holder" TEXT NOT NULL,
      "result" TEXT,
      "claimed_at" INTEGER NOT NULL,
      "lease_expires_at" INTEGER NOT NULL,
      "settled_at" INTEGER
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "email_send_claims_key_idx"
      ON "${EMAIL_SEND_CLAIMS_TABLE}" ("key_digest")`,
    `CREATE INDEX IF NOT EXISTS "email_send_claims_state_idx"
      ON "${EMAIL_SEND_CLAIMS_TABLE}" ("state", "settled_at")`,
    `CREATE INDEX IF NOT EXISTS "email_send_claims_lease_idx"
      ON "${EMAIL_SEND_CLAIMS_TABLE}" ("lease_expires_at")`,
    `CREATE TABLE IF NOT EXISTS "${EMAIL_QUEUE_TABLE}" (
      "id" TEXT PRIMARY KEY,
      "scope" TEXT NOT NULL,
      "state" TEXT NOT NULL,
      "job_id" TEXT,
      "message" TEXT,
      "principal_kind" TEXT,
      "principal_id" TEXT,
      "failure" TEXT,
      "template_slug" TEXT,
      "message_kind" TEXT,
      "recipient_kinds" TEXT,
      "provider_type" TEXT,
      "provider_id" TEXT,
      "provider_origin" TEXT,
      "created_at" INTEGER NOT NULL,
      "updated_at" INTEGER NOT NULL,
      "settled_at" INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS "email_queue_state_idx"
      ON "${EMAIL_QUEUE_TABLE}" ("state", "settled_at")`,
    `CREATE INDEX IF NOT EXISTS "email_queue_principal_idx"
      ON "${EMAIL_QUEUE_TABLE}" ("principal_kind", "principal_id")`,
    `CREATE INDEX IF NOT EXISTS "email_queue_created_idx"
      ON "${EMAIL_QUEUE_TABLE}" ("created_at", "id")`,
    `CREATE INDEX IF NOT EXISTS "email_queue_template_idx"
      ON "${EMAIL_QUEUE_TABLE}" ("template_slug", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_queue_provider_type_idx"
      ON "${EMAIL_QUEUE_TABLE}" ("provider_type", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "email_queue_provider_origin_idx"
      ON "${EMAIL_QUEUE_TABLE}" ("provider_origin", "created_at")`,
    `CREATE TABLE IF NOT EXISTS "${EMAIL_QUEUE_RECIPIENTS_TABLE}" (
      "queued_id" TEXT NOT NULL,
      "recipient_hash" TEXT NOT NULL,
      "recipient_kind" TEXT NOT NULL,
      PRIMARY KEY ("queued_id", "recipient_hash")
    )`,
    `CREATE INDEX IF NOT EXISTS "email_queue_recipients_hash_idx"
      ON "${EMAIL_QUEUE_RECIPIENTS_TABLE}" ("recipient_hash")`,
    // The external identities a person signed in with. Columns match
    // schemas/external-identities/sqlite.ts; uniqueness holds by the
    // key_digest column, the plain SHA-256 of the provider key, issuer and
    // subject, computed by `externalIdentityKeyDigest`.
    `CREATE TABLE IF NOT EXISTS "${EXTERNAL_IDENTITIES_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "provider_key" TEXT NOT NULL,
      "issuer" TEXT NOT NULL,
      "subject" TEXT NOT NULL,
      "key_digest" TEXT NOT NULL,
      "address" TEXT,
      "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "created_at" INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "nextly_external_identities_key_uidx"
      ON "${EXTERNAL_IDENTITIES_TABLE}" ("key_digest")`,
    `CREATE INDEX IF NOT EXISTS "nextly_external_identities_user_idx"
      ON "${EXTERNAL_IDENTITIES_TABLE}" ("user_id")`,
  ];
}

/**
 * The bootstrap statements for one database, given the registry it actually
 * uses.
 *
 * The field-group registry has two spellings, and `chooseRegistryTable`
 * prefers the LEGACY one whenever it is present — so creating
 * `dynamic_components` beside a populated `dynamic_field_groups` does not add
 * a table, it makes every reader switch to an empty one and every migrated
 * component unreachable. Two rules follow, and they are different.
 *
 * **The registry's CREATE TABLE.** Emitted only for a database that may still
 * need one AND is not already using the migrated spelling. A replay over an
 * established database never gets it: a point-in-time probe cannot make that
 * statement safe, because a migration renaming the table between the probe and
 * the replay puts the empty legacy table back, and the exclusion that would
 * prevent that cannot be held here — its own lock table is one of the core
 * tables this bootstrap creates. An established database gets its registry
 * from the fresh path or from `SystemTableService`.
 *
 * **The registry's INDEXES.** Always emitted, retargeted to the registry this
 * database really uses. Dropping them would mean a migrated installation never
 * has its indexes reconciled — one created by the older fallback has none of
 * the five, and the rename carries that gap across. An index statement naming
 * a table a concurrent rename has moved fails harmlessly rather than
 * resurrecting anything.
 */
export function sqliteCoreStatementsFor(options: {
  /**
   * The registry table this database uses, resolved through the canonical
   * resolver so this and the readers cannot disagree about case folding or
   * preference order.
   */
  registryTable: string;
  /**
   * Whether this database may still have its registry TABLE created — true on
   * the fresh path, false for a replay over a database that already exists.
   */
  mayCreateRegistryTable: boolean;
}): string[] {
  const legacy = STORAGE_FORMAT.registryTable;
  const createsRegistry =
    options.mayCreateRegistryTable && options.registryTable === legacy;

  const statements: string[] = [];
  for (const statement of generateSqliteCoreTableStatements()) {
    if (statement.includes(`CREATE TABLE IF NOT EXISTS "${legacy}"`)) {
      if (createsRegistry) statements.push(statement);
      continue;
    }
    statements.push(
      statement.includes(`ON "${legacy}"`)
        ? statement.replace(`ON "${legacy}"`, `ON "${options.registryTable}"`)
        : statement
    );
  }
  return statements;
}

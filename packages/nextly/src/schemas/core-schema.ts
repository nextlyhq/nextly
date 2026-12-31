/**
 * The framework's core schema: which tables Nextly manages and the shape each
 * should have, for one dialect.
 *
 * Apart from `schemas/index.ts` so the package's own code can ask it without
 * loading what that public entry also re-exports for direct-query callers,
 * PostgreSQL's tables among them. Every table here comes from the loaded
 * dialect's bundle, so asking about one dialect imports only its files.
 *
 * @module schemas/core-schema
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { isTable, type Table } from "drizzle-orm";

import { loadedDialect } from "../database/dialect-tables";
import { buildFieldGroupRegistryTable } from "../domains/field-groups/storage/registry-schemas";
import type { NextlySchemaSnapshot } from "../domains/schema/pipeline/diff/types";
import { MANAGED_TABLE_PREFIXES } from "../domains/schema/pipeline/managed-tables";
import { NextlyError } from "../errors/nextly-error";

import { drizzleTableToTableSpec } from "./_internal/drizzle-to-tablespec";
import { apiKeyTables } from "./api-keys";
import { approvalRequestsTables } from "./approval-requests";
import { auditTables } from "./audit";
import { authTokenTables } from "./auth-tokens";
import { cacheTagExpiriesTables } from "./cache-tag-expiries";
import { cacheTagStaleMarksTables } from "./cache-tag-stale-marks";
import { cliCredentialsTables } from "./cli-credentials";
import { cliSignInRequestsTables } from "./cli-sign-in-requests";
import { contentEventsTables } from "./content-events";
import { CORE_TABLE_NAMES } from "./core-table-names";
import { dashboardPinsTables } from "./dashboard-pins";
import { dashboardPreferencesTables } from "./dashboard-preferences";
import { dataRunsTables } from "./data-runs";
import { deletedPrincipalsTables } from "./deleted-principals";
import { documentLockTables } from "./document-lock";
import { emailBrandTables } from "./email-brand";
import { externalIdentitiesTables } from "./external-identities";
import { fieldGroupLockTables, schemaLockTables } from "./field-group-lock";
import { heldWritesTables } from "./held-writes";
import { jobsTables } from "./jobs";
import { languagesTables } from "./languages";
import { limitStoreTables } from "./limit-store";
import { mediaTables } from "./media";
import { mediaUsageTables } from "./media-usage";
import { nextlyI18nArchiveTables } from "./nextly-i18n-archive";
import { nextlyMetaTables } from "./nextly-meta";
import { noticeSettingsTables } from "./notice-settings";
import { noticesTables } from "./notices";
import { oneTimeSecretsTables } from "./one-time-secrets";
import { pluginEventsTables } from "./plugin-events";
import { pluginSettingsTables } from "./plugin-settings";
import { previewLinksTables } from "./preview-links";
import { rbacTables } from "./rbac";
import { rbacEpochTables } from "./rbac-epoch";
import { receivedWebhooksTables } from "./received-webhooks";
import { recentItemsTables } from "./recent-items";
import { releasesTables } from "./releases";
import { reviewStatesTables } from "./review-states";
import { scheduleWindowsTables } from "./schedule-windows";
import { schemaEventsTables } from "./schema-events";
import { schemaOwnersTables } from "./schema-owners";
import { spentChallengesTables } from "./spent-challenges";
import { STORAGE_FORMAT } from "./storage-format";
import { translationProvenanceTables } from "./translation-provenance";
import { translationSourcesTables } from "./translation-sources";
import { translationSuggestionsTables } from "./translation-suggestions";
import { trashTables } from "./trash";
import { userTables } from "./users";
import { versionPinsTables } from "./version-pins";
import { versionViewsTables } from "./version-views";
import { versionsTables } from "./versions";
import { webhookTables } from "./webhooks";
import { widgetLayoutTables } from "./widget-layout";
import { workflowSettingsTables } from "./workflow-settings";

// =============================================================================
// Public API — populated incrementally by Plan A tasks 4–14.
// =============================================================================

/**
 * Which field-group registry a particular database holds.
 *
 * 🔴 The core schema is a DESIRED shape, and a desired shape that names a table
 * the database does not have is an instruction to create it. The storage
 * migration renames the registry, so a caller holding a real database resolves
 * the name from the catalog and passes it here; omitting it keeps the legacy
 * spelling, which is correct for a fresh database and for every caller that has
 * no database to ask.
 *
 * Without this, reconciling a migrated database creates an EMPTY legacy
 * registry beside the populated migrated one — and every reader prefers the
 * legacy name when it is present, so the site's field groups silently vanish.
 */
export interface CoreSchemaOptions {
  /** Defaults to the legacy spelling this release's DDL writes. */
  fieldGroupRegistryTable?: string;
}

/**
 * The field-group registry object for a dialect, under whichever name applies.
 *
 * Returns the module-level constant unchanged for the legacy name so the common
 * path keeps object identity, and builds one only when a database really has
 * been migrated.
 */
function fieldGroupRegistryFor(
  dialect: SupportedDialect,
  options?: CoreSchemaOptions
): Table {
  const name = options?.fieldGroupRegistryTable;
  if (name === undefined || name === STORAGE_FORMAT.registryTable) {
    // The loaded dialect's own registry, so only that dialect's files are
    // imported; `createAdapter` loads them.
    return loadedDialect(dialect).tables.dynamicFieldGroups;
  }
  const built = buildFieldGroupRegistryTable(dialect, name);
  // The builder is typed `unknown` across dialects; what it builds is a table,
  // and anything else would reach the schema as a hole rather than an error.
  if (!isTable(built)) {
    throw NextlyError.internal({
      logContext: {
        reason: "the field-group registry builder returned no table",
        dialect,
        table: name,
      },
    });
  }
  return built;
}

/**
 * Snake-case names of every core table the framework manages.
 *
 * Takes the same options as {@link getCoreSchema} for the same reason: the two
 * are read together — one names the tables to introspect, the other the shape to
 * compare them against — so a mismatch between them asks the database about a
 * table that is not there and then diffs the answer against one that is.
 */
export function getCoreTableNames(options?: CoreSchemaOptions): string[] {
  return CORE_TABLE_NAMES.map(name =>
    name === STORAGE_FORMAT.registryTable
      ? (options?.fieldGroupRegistryTable ?? name)
      : name
  );
}

/**
 * Canonical core schema snapshot for the given dialect.
 *
 * Consumed by every pipeline entry point (boot-apply, db:sync, migrate Phase 1,
 * migrate:check) to drive introspect-and-diff.
 *
 * @param dialect - the runtime dialect to compile the snapshot for
 * @param options - which field-group registry this database actually holds
 * @returns a frozen snapshot of all framework-managed tables for that dialect
 */
export function getCoreSchema(
  dialect: SupportedDialect,
  options?: CoreSchemaOptions
): NextlySchemaSnapshot {
  const tables: Table[] = [
    ...Object.values(userTables(dialect)),
    ...Object.values(authTokenTables(dialect)),
    ...Object.values(rbacTables(dialect)),
    ...Object.values(mediaTables(dialect)),
    ...Object.values(auditTables(dialect)),
    ...Object.values(nextlyMetaTables(dialect)),
    // `nextly_field_group_lock` — the storage migration's mutual-exclusion row. Bootstrapped
    // out-of-band by the migration session (it must exist before anything can contend for it),
    // and declared here so it is RECONCILABLE: the bootstrap is `CREATE TABLE IF NOT EXISTS`, so
    // without this a column could never be added to an existing installation's copy. Same reasoning
    // as `nextly_schema_events` and `nextly_i18n_archive` below.
    ...Object.values(fieldGroupLockTables(dialect)),
    // `nextly_schema_lock` — the one schema lock every schema change holds. Bootstrapped by the
    // first run that contends for it, from the same declaration, and declared here for the reason
    // the field-group lock above is: so a reconcile can carry a later change onto it.
    ...Object.values(schemaLockTables(dialect)),
    // `nextly_document_lock` — one row per document being edited right now.
    // Declared here because it is the set `nextly migrate` pushes: a table
    // outside it is never created on a real installation, however completely
    // its own module declares it.
    ...Object.values(documentLockTables(dialect)),
    // `nextly_rbac_epoch` — the one counter every instance reads to decide
    // whether a cached authorization answer is still current. Declared here for
    // the same reason as the lock above: a table outside this set is never
    // created on a real installation, however completely its own module
    // declares it.
    ...Object.values(rbacEpochTables(dialect)),
    // `nextly_deleted_principals` — the plugin-defined people reported
    // deleted, by a keyed digest. Declared here for the same reason as its
    // neighbours: a table outside this set is never created on a real
    // installation.
    ...Object.values(deletedPrincipalsTables(dialect)),
    // `nextly_plugin_settings` — where a plugin's configuration lives, with
    // the keys it declared as secrets encrypted at rest. Declared here for the
    // same reason as its neighbours: a table outside this set is never created
    // on a real installation, however completely its own module declares it.
    ...Object.values(pluginSettingsTables(dialect)),
    // `nextly_one_time_secrets` — the one-purpose links and codes plugins
    // mint, each stored only as a keyed hash. Declared here for the same
    // reason as its neighbours.
    ...Object.values(oneTimeSecretsTables(dialect)),
    // `nextly_received_webhooks` — the webhooks plugins have received, one
    // claim per plugin, provider and delivery, with no payload kept. Declared
    // here for the same reason as its neighbours.
    ...Object.values(receivedWebhooksTables(dialect)),
    // `nextly_plugin_events` and `nextly_plugin_event_deliveries` — the
    // durable events plugins record, and one delivery of each to each
    // subscriber, apart from the webhook outbox. Declared here for the same
    // reason as their neighbours.
    ...Object.values(pluginEventsTables(dialect)),
    // `nextly_limit_store` — the counts of the database limit store, used only
    // when a site selects it. Declared here for the same reason as its
    // neighbours: a table outside this set is never created on a real
    // installation, however completely its own module declares it.
    ...Object.values(limitStoreTables(dialect)),
    // `nextly_cache_tag_expiries` — when each cache tag last expired, written by
    // every process that changes content and read by every instance's cache
    // handlers. Declared here for the same reason as its neighbours: a table
    // outside this set is never created on a real installation.
    ...Object.values(cacheTagExpiriesTables(dialect)),
    // `nextly_cache_tag_stale_marks` — the cache tags a revalidate profile such
    // as "max" marked stale, read beside the expiry ledger by every instance's
    // cache handlers. Declared here for the same reason as its neighbours: a
    // table outside this set is never created on a real installation.
    ...Object.values(cacheTagStaleMarksTables(dialect)),
    // `nextly_cli_credentials` — the sign-ins and passes the command line and
    // agents hold. Declared here for the same reason as its neighbours: a table
    // outside this set is never created on a real installation.
    ...Object.values(cliCredentialsTables(dialect)),
    // `nextly_cli_sign_in_requests` — the command line's sign-ins waiting to
    // be approved. Declared here for the same reason as its neighbours: a
    // table outside this set is never created on a real installation.
    ...Object.values(cliSignInRequestsTables(dialect)),
    // `nextly_data_runs` — one row per long data run, its progress and the
    // position its next step starts from. Declared here for the same reason
    // as its neighbours: a table outside this set is never created on a real
    // installation.
    ...Object.values(dataRunsTables(dialect)),
    // `nextly_held_writes` — what a data run's writes held back until it
    // ends, one row per document written. Declared here for the same reason
    // as its neighbours: a table outside this set is never created on a real
    // installation.
    ...Object.values(heldWritesTables(dialect)),
    // `nextly_approval_requests` — the runs held for a person's approval on
    // the approval page, and what each ended with. Declared here for the
    // same reason as its neighbours: a table outside this set is never
    // created on a real installation.
    ...Object.values(approvalRequestsTables(dialect)),
    // `nextly_spent_challenges` — the two-factor challenges already answered,
    // so an answer is accepted once on every instance. Declared here for the
    // same reason as its neighbours: a table outside this set is never created
    // on a real installation, however completely its own module declares it.
    ...Object.values(spentChallengesTables(dialect)),
    // `nextly_schema_owners` — which owner each table belongs to, and which
    // migration stream carries it. A table with no row here is never dropped
    // by any path, so absence is the safe answer rather than an invitation.
    ...Object.values(schemaOwnersTables(dialect)),
    ...Object.values(apiKeyTables(dialect)),
    // `nextly_schema_events` (the migration ledger) is a first-class managed
    // table. It is still bootstrapped out-of-band via `getSchemaEventsDdl` so
    // it exists before `nextly migrate` records into it, but it now round-trips
    // cleanly against this definition (NOT NULL PK; no SQLite partial index —
    // drizzle-kit 0.31.10 can't round-trip one, drizzle-team/drizzle-orm#4688),
    // so declaring it here is a no-op when the on-disk table already matches.
    ...Object.values(schemaEventsTables(dialect)),
    // `nextly_i18n_archive` — holds non-default-locale translations removed when
    // localization is disabled (recoverable backup). Bootstrapped out-of-band via
    // `getI18nArchiveDdl` for existing DBs; declared here for fresh installs.
    ...Object.values(nextlyI18nArchiveTables(dialect)),
    // `nextly_versions` is a first-class managed system table. It has no
    // bootstrap-ordering constraint (nothing records into it before it exists,
    // unlike the migration ledger), so declaring it here is sufficient:
    // core-reconcile creates it on fresh and existing databases.
    ...Object.values(versionsTables(dialect)),
    // `nextly_version_views` — each person's "last looked at" marker per
    // document and part. Nothing marks before the table exists, so
    // core-reconcile creating it is sufficient, as for `nextly_versions`.
    ...Object.values(versionViewsTables(dialect)),
    // A workflow's review state per document and part, and what admins change for each workflow.
    // Nothing writes them before they exist, so core-reconcile creating them is sufficient, as for
    // `nextly_versions`.
    ...Object.values(reviewStatesTables(dialect)),
    ...Object.values(workflowSettingsTables(dialect)),
    // Where each translated value came from, per field and language. Nothing
    // records into it before it exists, so core-reconcile creating it is
    // sufficient, as for `nextly_versions`.
    ...Object.values(translationProvenanceTables(dialect)),
    // The source text each translation was made from. Nothing keeps any in it
    // before it exists, so core-reconcile creating it is sufficient, as for
    // `nextly_versions`.
    ...Object.values(translationSourcesTables(dialect)),
    // Deleted items. Nothing is trashed before the table exists (a delete is
    // then permanent, as before), so core-reconcile creating it is sufficient.
    ...Object.values(trashTables(dialect)),
    // The translation suggested for each text. Nothing keeps one in it before
    // it exists, so core-reconcile creating it is sufficient, as for
    // `nextly_versions`.
    ...Object.values(translationSuggestionsTables(dialect)),
    // A plugin schedule's windows. Nothing writes them before they exist, so
    // core-reconcile creating them is sufficient.
    ...Object.values(scheduleWindowsTables(dialect)),
    // The record of content events and the parts each one involved. Nothing
    // records into them before they exist, so core-reconcile creating them is
    // sufficient, as for `nextly_versions`.
    ...Object.values(contentEventsTables(dialect)),
    // Recorded preview links. Nothing records into it before it exists: a
    // mint finding it missing refuses with the migrate remedy, so
    // core-reconcile creating it is sufficient, as for `nextly_versions`.
    ...Object.values(previewLinksTables(dialect)),
    // The site's content languages when Settings manages them. Created empty and read as "no
    // stored languages" when missing, so a site that never adds a language is unchanged.
    ...Object.values(languagesTables(dialect)),
    // The release tables are first-class managed system tables, declared here
    // for the same reason `nextly_versions` is: nothing records into them
    // before they exist, so core-reconcile creating them on fresh and existing
    // databases is sufficient. Declaring the Drizzle tables alone would not be
    // — a table absent from this snapshot is never created by db:sync, and the
    // SQLite bootstrap fallback would hide that on one dialect only.
    ...Object.values(releasesTables(dialect)),
    // `nextly_version_pins` — the versions a feature holds against retention.
    // Here for the same reason as the release tables: nothing pins before the
    // table exists, so core-reconcile creating it is sufficient.
    ...Object.values(versionPinsTables(dialect)),
    ...Object.values(jobsTables(dialect)),
    ...Object.values(webhookTables(dialect)),
    // `nextly_widget_layout` — one row per reader who has arranged the
    // dashboard. Declared here for the same reason as every table above: the
    // snapshot is the set `nextly migrate` pushes, so a table outside it is
    // never created on a real installation however completely its own module
    // declares it.
    ...Object.values(widgetLayoutTables(dialect)),
    // `nextly_notices` — each person's own notices. In the snapshot for the
    // reason every table above is: it is the set `nextly migrate` creates.
    ...Object.values(noticesTables(dialect)),
    // `nextly_notice_settings` — what each person changed about how a kind of
    // notice reaches them. In the snapshot for the reason every table above
    // is: it is the set `nextly migrate` creates.
    ...Object.values(noticeSettingsTables(dialect)),
    // `nextly_dashboard_pins` and `nextly_dashboard_preferences` — each
    // reader's pinned entries and remembered dashboard choices. In the
    // snapshot for the reason every table above is.
    ...Object.values(dashboardPinsTables(dialect)),
    ...Object.values(dashboardPreferencesTables(dialect)),
    // `nextly_media_usage` — which media items each document uses. In the
    // snapshot for the reason every table above is.
    ...Object.values(mediaUsageTables(dialect)),
    // `nextly_recent_items` — the entries and Singles each person opened in
    // their editor, their last 20. In the snapshot for the reason every table
    // above is.
    ...Object.values(recentItemsTables(dialect)),
    // `email_brand` — the site's email brand settings, one row. In the
    // snapshot for the reason every table above is.
    ...Object.values(emailBrandTables(dialect)),
    // `nextly_external_identities` — the external identities a person signed
    // in with, unique by provider key and by subject within the issuer that
    // asserted it. Nothing writes them before the table exists, so
    // core-reconcile creating it on fresh and existing databases is
    // sufficient, as for its neighbours.
    ...Object.values(externalIdentitiesTables(dialect)),
  ];

  const fieldGroupRegistry = fieldGroupRegistryFor(dialect, options);

  // The rest of the core tables, from the loaded dialect's bundle, which
  // re-exports each dialect's own definitions under these names: only that
  // dialect's files are imported.
  const loaded = loadedDialect(dialect).tables;
  tables.push(
    loaded.dynamicCollections,
    loaded.dynamicSingles,
    fieldGroupRegistry,
    loaded.siteSettings,
    loaded.userFieldDefinitions,
    loaded.emailProviders,
    loaded.emailTemplates,
    loaded.emailDeliveries,
    loaded.emailSendClaims,
    loaded.emailQueue,
    loaded.emailQueueRecipients
  );

  return {
    // 🔴 An arrow, not a bare reference. `map` passes the ARRAY INDEX as the
    // second argument, which this function now reads as a dialect -- so
    // `tables.map(drizzleTableToTableSpec)` would hand table 0 the dialect `0`
    // and silently drop every table's indexes but one.
    tables: tables.map(table => drizzleTableToTableSpec(table, dialect)),
  };
}

// The list of names lives in `./core-table-names`, which loads no table's
// definition; re-exported here for this module's callers.
export { CORE_TABLE_NAMES } from "./core-table-names";

/**
 * Prefixes that identify managed user tables.
 *
 * Derived from the pipeline's own filter rather than restated, so the two
 * cannot disagree about what Nextly manages. They did: this list named three
 * prefixes while the filter named four, and a table the filter manages but this
 * list does not is one the CLI treats as foreign.
 */
export const CORE_TABLE_PREFIXES: readonly string[] = MANAGED_TABLE_PREFIXES;

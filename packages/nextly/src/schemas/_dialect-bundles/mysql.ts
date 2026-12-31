/**
 * Flat MySQL dialect bundle.
 *
 * Replaces the legacy `database/schema/mysql.ts` runtime surface deleted in
 * Plan A Task 17. See `./postgres.ts` for the rationale — including why
 * relations are sourced from `<feature>/mysql-relations.ts` rather than
 * re-exported by the table modules (avoids a table↔relations import cycle).
 *
 * @module schemas/_dialect-bundles/mysql
 * @since v0.0.3-alpha (Plan A Task 17 — replaces database/schema/mysql.ts)
 */
// Every dialect's bundle exports its own tables under the same names, by
// design: one is chosen by dialect at runtime.
// fallow-ignore-file duplicate-export

export { users } from "../users/mysql";

// The field-group storage migration's mutual-exclusion row. Present here, and not only in
// `getCoreSchema`, because this bundle is what decides whether the table EXISTS: it is what
// `reconcileCore` hands drizzle-kit.
export { nextlyFieldGroupLock } from "../field-group-lock/mysql";
// The one schema lock every schema change takes; the field-group lock above is held beside it
// for processes of an earlier version.
export { nextlySchemaLock } from "../field-group-lock/mysql";
export { nextlyDocumentLock } from "../document-lock/mysql";
export { nextlyRbacEpoch } from "../rbac-epoch/mysql";
export { nextlyDeletedPrincipals } from "../deleted-principals/mysql";
// Where a plugin's configuration lives. In the bundle as well as in
// CORE_TABLE_NAMES: the manifest decides what is EXPECTED, this decides what
// is CREATED, and a table in one but not the other is never made.
export { nextlyPluginSettings } from "../plugin-settings/mysql";
export { nextlyOneTimeSecrets } from "../one-time-secrets/mysql";
export { nextlyReceivedWebhooks } from "../received-webhooks/mysql";
export {
  nextlyPluginEvents,
  nextlyPluginEventDeliveries,
} from "../plugin-events/mysql";
export { nextlyLimitStore } from "../limit-store/mysql";
export { nextlyCacheTagExpiries } from "../cache-tag-expiries/mysql";
export { nextlyCacheTagStaleMarks } from "../cache-tag-stale-marks/mysql";
export { nextlyCliCredentialsMysql as nextlyCliCredentials } from "../cli-credentials/mysql";
export { nextlyCliSignInRequestsMysql as nextlyCliSignInRequests } from "../cli-sign-in-requests/mysql";
export { nextlyDataRunsMysql as nextlyDataRuns } from "../data-runs/mysql";
export { nextlyApprovalRequestsMysql as nextlyApprovalRequests } from "../approval-requests/mysql";
export { nextlyHeldWritesMysql as nextlyHeldWrites } from "../held-writes/mysql";
export { nextlySpentChallenges } from "../spent-challenges/mysql";
export { nextlySchemaOwners } from "../schema-owners/mysql";
export { nextlyWidgetLayout } from "../widget-layout/mysql";

export {
  emailVerificationTokens,
  passwordResetTokens,
  userInviteTokens,
  refreshTokens,
} from "../auth-tokens/mysql";

export {
  roles,
  permissions,
  rolePermissions,
  userRoles,
  roleInherits,
} from "../rbac/mysql";

export { apiKeys } from "../api-keys/mysql";

export { auditLog, activityLog } from "../audit/mysql";

export { media, mediaFolders } from "../media/mysql";

export { nextlyMeta } from "../nextly-meta/mysql";

export { dynamicCollectionsMysql as dynamicCollections } from "../dynamic-collections/mysql";
export { dynamicSinglesMysql as dynamicSingles } from "../dynamic-singles/mysql";
export { dynamicFieldGroupsMysql as dynamicFieldGroups } from "../dynamic-field-groups/mysql";

export { siteSettingsMysql as siteSettings } from "../site-settings/mysql";
export { userFieldDefinitionsMysql as userFieldDefinitions } from "../user-field-definitions/mysql";
export { emailProvidersMysql as emailProviders } from "../email-providers/mysql";
export { emailDeliveriesMysql as emailDeliveries } from "../email-deliveries/mysql";
export { emailSendClaimsMysql as emailSendClaims } from "../email-send-claims/mysql";
export { emailQueueMysql as emailQueue } from "../email-queue/mysql";
export { emailQueueRecipientsMysql as emailQueueRecipients } from "../email-queue-recipients/mysql";
export { emailTemplatesMysql as emailTemplates } from "../email-templates/mysql";

export { nextlySchemaEventsMysql as nextlySchemaEvents } from "../schema-events/mysql";

// Content-version store; in the bundle so the adapter table resolver can
// resolve `nextly_versions` (a managed core table) for runtime CRUD.
export { nextlyVersionsMysql as nextlyVersions } from "../versions/mysql";

// Localization archive; in the bundle so freshPushSchema creates it. Being in
// getCoreSchema alone only makes it diffable: the apply pushes this map, so a
// table missing here is proposed on every reconcile and created by none.
export { nextlyI18nArchive } from "../nextly-i18n-archive/mysql";

// Webhook + event system tables. Must be in this flat bundle (not just
// getCoreSchema) so freshPushSchema creates them on a fresh database.
export {
  nextlyEvents,
  nextlyWebhooks,
  nextlyWebhookDeliveries,
} from "../webhooks/mysql";

// Content releases; in the bundle so freshPushSchema creates them on a fresh
// database. Being in getCoreSchema alone only makes a table diffable — the
// apply pushes THIS map, so one missing here is proposed on every reconcile
// and created by none.
export {
  nextlyReleasesMysql as nextlyReleases,
  nextlyReleaseMembersMysql as nextlyReleaseMembers,
} from "../releases/mysql";

// Version pins; in the bundle so freshPushSchema creates the table on a fresh
// database, for the reason the release tables above give.
export { nextlyVersionPinsMysql as nextlyVersionPins } from "../version-pins/mysql";

// Background jobs; see the releases note above for why the bundle entry is
// required and not merely tidy.
export { nextlyJobsMysql as nextlyJobs } from "../jobs/mysql";

// Each person's own notices; in the bundle for the reason the releases note
// above gives — this map is what the push creates.
export { nextlyNoticesMysql as nextlyNotices } from "../notices/mysql";
export { nextlyNoticeSettingsMysql as nextlyNoticeSettings } from "../notice-settings/mysql";
// Each reader's pinned entries and dashboard preferences; in the bundle for
// the reason the releases note above gives — this map is what the push
// creates.
export { nextlyDashboardPinsMysql as nextlyDashboardPins } from "../dashboard-pins/mysql";
export { nextlyDashboardPreferencesMysql as nextlyDashboardPreferences } from "../dashboard-preferences/mysql";
// The entries and Singles each person opened in their editor; in the bundle
// for the reason the releases note above gives — this map is what the push
// creates.
export { nextlyRecentItemsMysql as nextlyRecentItems } from "../recent-items/mysql";
// Which media items each document uses; in the bundle for the reason the
// releases note above gives — this map is what the push creates.
export { nextlyMediaUsageMysql as nextlyMediaUsage } from "../media-usage/mysql";

// The site's email brand settings; in the bundle for the reason the releases
// note above gives — this map is what the push creates.
export { nextlyEmailBrandMysql as nextlyEmailBrand } from "../email-brand/mysql";

// The external identities a person signed in with; in the bundle for the
// reason the email brand above gives — this map is what the push creates.
export { nextlyExternalIdentitiesMysql as nextlyExternalIdentities } from "../external-identities/mysql";

// Version view markers; in the bundle so freshPushSchema creates the table on
// a fresh database, for the reason the release tables above give.
export { nextlyVersionViewsMysql as nextlyVersionViews } from "../version-views/mysql";
export { nextlyReviewStatesMysql as nextlyReviewStates } from "../review-states/mysql";
export { nextlyTranslationProvenanceMysql as nextlyTranslationProvenance } from "../translation-provenance/mysql";
export { nextlyTranslationSourcesMysql as nextlyTranslationSources } from "../translation-sources/mysql";
export { nextlyTranslationSuggestionsMysql as nextlyTranslationSuggestions } from "../translation-suggestions/mysql";
export { nextlyWorkflowSettingsMysql as nextlyWorkflowSettings } from "../workflow-settings/mysql";
export { nextlyScheduleWindowsMysql as nextlyScheduleWindows } from "../schedule-windows/mysql";
// The record of content events; in the bundle so freshPushSchema creates the
// tables on a fresh database, for the reason the release tables above give.
export {
  nextlyContentEventsMysql as nextlyContentEvents,
  nextlyContentEventPartsMysql as nextlyContentEventParts,
} from "../content-events/mysql";
// Recorded preview links; in the bundle so freshPushSchema creates the table on
// a fresh database, for the reason the release tables above give.
export { nextlyPreviewLinksMysql as nextlyPreviewLinks } from "../preview-links/mysql";
export { nextlyLanguagesMysql as nextlyLanguages } from "../languages/mysql";
// Deleted items, kept until restored or removed for good.
export { nextlyTrashMysql as nextlyTrash } from "../trash/mysql";

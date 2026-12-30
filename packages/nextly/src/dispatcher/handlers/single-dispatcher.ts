/**
 * Singles (global document) dispatch handlers.
 *
 * Routes 7 operations against `SingleRegistryService` and
 * `SingleEntryService`:
 * - CRUD on single definitions (list/create/delete)
 * - CRUD on single documents (get/update)
 * - Schema management (getSingleSchema/updateSingleSchema) with
 *   runtime ALTER TABLE migration execution
 *
 * The create/update schema flows run SQL migrations directly against
 * the DI-registered adapter so that UI-edited Singles immediately have
 * a usable backing table (sandbox dev-db semantics).
 *
 * Every handler returns a Response built via the respondX helpers in
 * `../../api/response-shapes.ts`. The dispatcher passes the Response
 * through unchanged. See spec §5.1 for the canonical shape contract.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import {
  assertBuilderFieldNames,
  assertTopLevelFieldsNamed,
  assertValidFieldsPayload,
  assertValidPluginFieldOptions,
  readRequestedLifecycle,
} from "../../api/fields-payload";
import {
  respondAction,
  respondData,
  respondDoc,
  respondList,
  respondMutation,
  withSessionCacheHeaders,
} from "../../api/response-shapes";
import {
  assertComparisonRequest,
  resolveSingleDocumentId,
} from "../../api/versions-access";
import { nextlyValidationFromZod } from "../../api/zod-to-nextly-error";
import type { FieldConfig } from "../../collections/fields/types";
import { container } from "../../di/container";
import {
  refuseFieldGroupFieldsChangedInHost,
  withFieldGroupCopiesJudged,
} from "../../domains/field-groups/field-group-fields-read-only";
import { assertLocalizationConfigured } from "../../domains/i18n/config/require-app-config";
import {
  appLanguageOrder,
  appLocalization,
} from "../../domains/i18n/configured-locales";
import {
  archiveFieldsLeavingTranslation,
  fieldsAsFirstPushed,
  fieldsWithLeavingSettingsDeferred,
} from "../../domains/i18n/migration/archive-preflight";
import { resolveCompanionRename } from "../../domains/i18n/migration/companion-rename";
import { isProvenanceNotMoved } from "../../domains/i18n/migration/held-leaving-drops";
import {
  storesPerLanguage,
  translationLayoutChange,
} from "../../domains/i18n/per-language-storage";
import type { TranslatedDocument } from "../../domains/i18n/pipeline/document-access";
import { buildCompanionRuntimeTable } from "../../domains/i18n/runtime/companion-registration";
import { assertLanguageStatesAgreeWithEntry } from "../../domains/i18n/runtime/language-states-agree";
import { singlePreviewLinkLanguage } from "../../domains/preview/single-link-language";
import {
  FirstQuestionWatch,
  landingPush,
  nextSteps,
} from "../../domains/schema/builder-save/landing-push";
import {
  type PushAnswers,
  refusePerLanguageDeletes,
  settleKeptPerLanguage,
} from "../../domains/schema/builder-save/per-language-answers";
import { pushCarriesValues } from "../../domains/schema/builder-save/push-carries-values";
import {
  renamedFieldsOf,
  type SchemaChangeAnswers,
} from "../../domains/schema/builder-save/schema-change-save";
import { entityRelations } from "../../domains/schema/builder-save/single-relations";
import {
  dialogRowAnswers,
  reviewWithRowFillsSettled,
} from "../../domains/schema/builder-save/single-row-fills";
import { singleEntity } from "../../domains/schema/builder-save/stored-entity";
import { adminAfterUpdate } from "../../domains/schema/builder-save/update-save";
import { refuseMovesOffTheFile } from "../../domains/schema/field-moves/moves-road";
import { refuseTranslatedMovesBeside } from "../../domains/schema/field-moves/plan-moves";
import {
  parseFieldRenameAnswers,
  withFieldRenameAnswers,
} from "../../domains/schema/field-rename-answers";
import { refuseCompanionRenameSwitch } from "../../domains/schema/pipeline/companion-shape-switches";
import { extractDatabaseNameFromUrl } from "../../domains/schema/pipeline/database-url";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";
import type { BrowserRenameResolution } from "../../domains/schema/pipeline/prompt-dispatcher/browser";
import type { Resolution } from "../../domains/schema/pipeline/resolution/types";
import type { DesiredSingle } from "../../domains/schema/pipeline/types";
import { refuseRenamedFieldOntoTakenColumn } from "../../domains/schema/rename-target";
import {
  fieldsAsStored,
  recordedFieldsOf,
} from "../../domains/schema/services/collection-schema-apply";
import { getSingleRowColumnDescriptor } from "../../domains/schema/services/field-column-descriptor";
import { generateRuntimeSchema } from "../../domains/schema/services/runtime-schema-generator";
import { withSchemaChangeExcluded } from "../../domains/schema/services/schema-change-exclusion";
import type { FieldResolution } from "../../domains/schema/services/schema-change-types";
import { calculateSchemaHash } from "../../domains/schema/services/schema-hash";
import { assertNoNewSiblingClashes } from "../../domains/schema/sibling-fields";
import { resolveSingleTableName } from "../../domains/singles/services/resolve-single-table-name";
import type { SingleEntryService } from "../../domains/singles/services/single-entry-service";
import type {
  SingleMetadataService,
  UpdateSingleSchemaResult,
} from "../../domains/singles/services/single-metadata-service";
import type { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import { resolveBuilderVersions } from "../../domains/versions/builder-versions";
import {
  draftSplitResponseFields,
  schemaDraftSplit,
} from "../../domains/versions/draft-split-eligibility";
import { resolveBuilderWebhooks } from "../../domains/webhooks/builder-webhooks";
import { isConfigOwnedSource } from "../../domains/webhooks/recording-provenance";
import { schemaReadWorkflow } from "../../domains/workflows/stage-presentation";
import { NextlyError } from "../../errors";
import { transformRichTextFields } from "../../lib/field-transform";
import { resolveBuilderRevalidate } from "../../revalidation/builder-revalidate";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import type { DynamicSingleRecord } from "../../schemas/dynamic-singles/types";
import { readableSlugAllowlist } from "../../services/lib/readable-slug-allowlist";
import { assertGlobalResourceSlugAvailable } from "../../services/lib/resource-slug-guard";
import { assertAddressAllowed } from "../../shared/address-rule";
import { appDatabaseUrl } from "../../shared/lib/database-url";
import { SKIP_TIMEZONE_FORMAT_HEADER } from "../../shared/lib/date-formatting";
import { consoleLogger } from "../../shared/types";
import {
  registryInFileTransaction,
  writeAppliedFieldsRow,
} from "../helpers/applied-fields-row";
import {
  readAuthenticatedActor,
  readAuthenticatedScope,
  routeAdmittedUpdate,
} from "../helpers/authenticated-actor";
import {
  readAuthenticatedUser,
  requireAuthenticatedUser,
} from "../helpers/authenticated-user";
import {
  builderSaveDeps,
  checkBuilderSaveHistory,
  entityDialogQuestions,
  entityPushReason,
  fieldsWithoutMoves,
  reviewBuilderSchemaChange,
  writeBuilderSchemaChange,
} from "../helpers/builder-save-change";
import { builderSchemaPreviewBody } from "../helpers/builder-schema-preview";
import {
  builderSchemaPush,
  leavingSettingsStep,
  pushAndReconcileCompanion,
  refuseBuilderCompanionTakingOthersElements,
  reconcileBuilderCompanion,
  refuseRefusedLeavingSettings,
  type BuilderCompanionReconcile,
} from "../helpers/builder-schema-push";
import {
  confirmedDeletionsAnswer,
  readConfirmedDeletions,
  withCountedDrops,
} from "../helpers/confirmed-deletions";
import { withContentMenuGroups } from "../helpers/content-menu-groups";
import { refuseChangeDefinedInCode } from "../helpers/defined-in-code";
import { buildFullDesiredSchema } from "../helpers/desired-schema";
import {
  getAdapterFromDI,
  getComponentRegistryFromDI,
  getLoggerFromDI,
  getSchemaRegistryFromDI,
  getSingleEntryServiceFromDI,
  getSingleMetadataServiceFromDI,
  getSingleRegistryFromDI,
} from "../helpers/di";
import { movesRefusedFirst } from "../helpers/readable-field-owners";
import { readRequestLocalized } from "../helpers/request-localized";
import { readRequestedMoves } from "../helpers/request-moves";
import {
  offsetPaginationToMeta,
  unwrapServiceResult,
} from "../helpers/service-envelope";
import { respondTypeChangeTargets } from "../helpers/type-change-targets";
import {
  parseRichTextFormat,
  parseRichTextStyles,
  isTruthyParam,
  parseFallbackParam,
  parseStatusParam,
  parseTranslationsParam,
  requireParam,
  toNumber,
} from "../helpers/validation";
import {
  restoreFieldsOf,
  versionInputOf,
  versionInputOfQuery,
} from "../helpers/version-input";
import type { MethodHandler, Params } from "../types";

import { respondAddressCheck } from "./address-check-route";
import { readListOffset } from "./list-offset";
import { readListOwner, slugListsForOwner } from "./list-owner";
import { PublishPartsBody } from "./publish-parts-body";
import { readAccessCallerForDispatch } from "./read-access-caller";
import { assertSchemaVersionMatch } from "./schema-version-guard";
import { assertSingleTablesUnowned } from "./single-table-family";
import {
  respondKeepCurrent,
  respondSourceChange,
} from "./source-review-handlers";
import {
  respondAcceptSuggestion,
  respondDismissSuggestion,
  respondTranslationUnits,
} from "./translation-units-handlers";
import {
  assertLabelRequestValid,
  autosaveForDocument,
  discardSharedChangesForDocument,
  discardWorkingDraftForDocument,
  takeLiveSharedValuesForDocument,
  getAutosaveForDocument,
  requireSnapshotBody,
  getVersionDiffForDocument,
  getVersionForDocument,
  restoreVersionForDocument,
  markVersionSeenForDocument,
  setVersionLabelForDocument,
  respondSubjectEvents,
  respondVersionPage,
  readComparisonParams,
} from "./versions-methods";

// ============================================================
// Default field helpers
// ============================================================

interface SingleField {
  name: string;
  type: string;
  label?: string;
  required?: boolean;
  unique?: boolean;
  /** See the synthetic declarations below: system columns set this false. */
  localized?: boolean;
  admin?: Record<string, unknown>;
  validation?: { pattern: string; message: string };
}

interface SingleWithFields {
  source?: string;
  fields?: SingleField[];
  [key: string]: unknown;
}

/** Synthetic title field added to every UI-created Single. */
const SINGLE_TITLE_FIELD: SingleField = {
  name: "title",
  type: "text",
  label: "Title",
  required: true,
  // A main-table system column, not content. Text-like fields localize by
  // default, so without this the column the entity is titled by would be
  // classified translatable on a localized single and dropped from the main
  // table's desired shape. Collections declare their synthetic title the
  // same way.
  localized: false,
  admin: { placeholder: "Enter title" },
};

/** Synthetic slug field added to every UI-created Single. */
const SINGLE_SLUG_FIELD: SingleField = {
  name: "slug",
  type: "text",
  label: "Slug",
  required: true,
  unique: true,
  // Main-table system column — see SINGLE_TITLE_FIELD.
  localized: false,
  admin: { placeholder: "my-entry-slug" },
  validation: {
    pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
    message: "Slug must be lowercase with hyphens only (e.g., my-entry-slug)",
  },
};

/**
 * The version history, cache-revalidation and webhook settings a Single's schema save asks for,
 * as the registry columns that hold them.
 */
function requestedSettings(b: {
  revalidate?: boolean;
  webhooks?: boolean;
  workflow?: string | null;
}): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  // The version history is settled under the schema lock, from the row the write replaces
  // (`settleSingleUnderLock`).
  // Cache-revalidation toggle, normalized to the resolved config the write
  // path reads; on writes null (standard tags), off writes the disable config.
  if (b.revalidate !== undefined) {
    settings.revalidate = resolveBuilderRevalidate(b.revalidate);
  }
  // Webhook recording toggle, normalized to the resolved policy boot reads;
  // on writes null (record), off writes the stored opt-out.
  if (b.webhooks !== undefined) {
    settings.webhooks = resolveBuilderWebhooks(b.webhooks);
  }
  // The review workflow the Single names, by slug; null removes it.
  if (b.workflow !== undefined) {
    settings.workflow = b.workflow;
  }
  return settings;
}

/**
 * What a Single's schema save answers: thrown where its leaving settings were refused or its
 * migration failed past its main change (its row written either way), else the toast's copy.
 */
function schemaSaveAnswer(
  slug: string,
  saved: Pick<
    UpdateSingleSchemaResult,
    "migrationStatus" | "refusedSettings" | "failure"
  >
): string {
  // Leaving settings the database refused: the admin is told which setting on which field.
  refuseRefusedLeavingSettings(slug, saved.refusedSettings);
  // This save's migration failed past its main change: told as a failure, never as pending.
  if (saved.failure) throw failedSingleMigration(slug, saved.failure);
  // The status drives the toast copy, so admins see "applied" vs "pending" at once. A save asking
  // nothing of the schema keeps the status the last migration reached.
  if (saved.migrationStatus === "applied") {
    return `Single "${slug}" schema updated and migration applied successfully`;
  }
  return saved.migrationStatus === "failed"
    ? `Single "${slug}" updated. Its last schema change is still recorded as failed.`
    : `Single "${slug}" schema updated. Migration pending - run migrations to apply changes.`;
}

/**
 * A Single's schema save whose migration failed past its main change: its row was written, so a
 * retry has one describing the table, and the admin is told why it failed and what to do. Where
 * the writer kept the save's files, recorded applied nowhere, the steps that finish the change
 * (`nextSteps`); else the save tried again.
 */
function failedSingleMigration(
  slug: string,
  failure: {
    reason: string;
    keptFiles: readonly string[];
    checked?: string | null;
    next?: string;
  }
): NextlyError {
  const { reason, keptFiles, checked, next: instead } = failure;
  const one = keptFiles.length === 1;
  const next =
    keptFiles.length === 0
      ? (instead ?? "Save it again to retry.")
      : `Its migration ${one ? "file" : "files"} ${keptFiles.join(", ")} ${one ? "was" : "were"} kept and not recorded applied. ${nextSteps(keptFiles, checked)}`;
  return new NextlyError({
    code: "NEXTLY_MIGRATION_APPLY_FAILED",
    publicMessage: `Single "${slug}" was saved, but its migration failed: ${reason}. ${next}`,
    logContext: { op: "updateSingleSchema", slug, keptFiles: [...keptFiles] },
  });
}

/**
 * Inject synthetic title/slug fields into UI-created Singles so the
 * Admin UI always has a title and slug to render. Code-first singles
 * already declare their own schema and are returned unchanged.
 */
function injectSingleDefaultFields<T extends SingleWithFields | null>(
  single: T
): T {
  if (!single) return single;
  const isCodeFirst =
    isConfigOwnedSource(single.source) || single.source === "built-in";
  if (isCodeFirst) return single;
  const baseFields = single.fields ?? [];
  // Filter out any existing title/slug fields to prevent duplicates.
  // These may exist in stored data from before the save-side filtering.
  const reservedNames = ["title", "slug"];
  const userFields = baseFields.filter(f => !reservedNames.includes(f.name));
  return {
    ...single,
    fields: [SINGLE_TITLE_FIELD, SINGLE_SLUG_FIELD, ...userFields],
  };
}

// ============================================================
// Singles services bundle
// ============================================================

interface SinglesServices {
  registry: SingleRegistryService;
  entry: SingleEntryService;
  /** Owns the pairing of a table change with the registry write that records it. */
  metadata: SingleMetadataService;
}

// ============================================================
// Method definitions
// ============================================================

/**
 * Version-history reads for a Single document.
 *
 * A Single's URL carries no entry id — there is only ever one document — so the
 * id is resolved from the live row rather than taken from params. Trusting a
 * client-supplied value would defeat the check that stops a Single recreated
 * under a new id from exposing its predecessor's snapshots.
 */
export const SINGLE_VERSION_METHODS: Record<
  string,
  MethodHandler<SinglesServices>
> = {
  // The Single's content events, behind the same read gate as its history,
  // for the live document only: its id comes from the live row.
  listSingleEvents: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      const id = await requireLiveSingleId(slug);
      return respondSubjectEvents({ kind: "single", slug, id }, p);
    },
  },
  listSingleVersions: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      const entryId = await requireLiveSingleId(slug);
      return respondVersionPage({ scopeKind: "single", slug, entryId }, p);
    },
  },
  restoreSingleVersion: {
    execute: async (_svc, p, body, request) => {
      const slug = String(p.slug ?? "");
      // The document id comes from the live row, never from the URL: a Single
      // has exactly one document and the client must not name which.
      const entryId = await requireLiveSingleId(slug);
      const result = await restoreVersionForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        actor: readAuthenticatedActor(),
        versionNo: Number(p.versionNo),
        params: p,
        // A restore replays a snapshot through the ordinary update, so its
        // hooks are told about the caller the same way an edit's are.
        request,
        // The version the restore was made from, judged as its update is.
        version: versionInputOf(body),
        // The fields chosen; every field the version holds when none are.
        fields: restoreFieldsOf(body),
      });
      return respondAction("Version restored.", result);
    },
  },
  getSingleVersion: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      const entryId = await requireLiveSingleId(slug);
      const row = await getVersionForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        authenticatedScope: readAuthenticatedScope(),
        versionNo: Number(p.versionNo),
      });
      return respondDoc(row);
    },
  },
  getSingleVersionDiff: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      const comparison = readComparisonParams(p);
      // Validate the request before resolving the live Single, so a malformed
      // comparison fails as a validation error whether or not the Single has
      // been materialized.
      assertComparisonRequest(comparison);
      const entryId = await requireLiveSingleId(slug);
      const diff = await getVersionDiffForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        authenticatedScope: readAuthenticatedScope(),
        ...comparison,
      });
      // Private to the caller: a comparison from where this person last
      // looked differs from one person to the next.
      return withSessionCacheHeaders(respondDoc(diff));
    },
  },
  markSingleVersionSeen: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      // The live id comes from the server, never the request, as for every
      // version operation on a Single.
      const entryId = await requireLiveSingleId(slug);
      const seen = await markVersionSeenForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        authenticatedScope: readAuthenticatedScope(),
        versionNo: Number(p.versionNo),
      });
      return respondMutation("Marked as seen.", seen);
    },
  },
  setSingleVersionLabel: {
    execute: async (_svc, p, body) => {
      const slug = String(p.slug ?? "");
      // Validate before resolving anything. Otherwise the same malformed
      // request answers 404 for an unmaterialized Single and 400 for a
      // materialized one, and performs a lookup it was never going to use.
      assertLabelRequestValid(Number(p.versionNo), body);
      // The live id comes from the server, never the request: a Single has one
      // document and a client-supplied id would be a way to reach another.
      const entryId = await requireLiveSingleId(slug);
      const row = await setVersionLabelForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        versionNo: Number(p.versionNo),
        // See the collection handler: the body goes through whole.
        body,
        params: p,
      });
      return respondMutation("Version renamed.", row);
    },
  },
  autosaveSingle: {
    execute: async (_svc, p, body) => {
      const slug = String(p.slug ?? "");
      // Validate the body BEFORE resolving the live document. Otherwise one
      // malformed request answers 404 for an unmaterialized Single and 400 for
      // a materialized one, which tells a caller whose per-document rule has
      // not been evaluated yet whether the document exists. Same ordering the
      // label handler uses, and for the same reason.
      const snapshot = requireSnapshotBody(body);
      // As everywhere in this handler, the document id comes from the live row
      // rather than the URL: a Single has exactly one document and the client
      // must not name which one it is writing a recovery point for.
      const entryId = await requireLiveSingleId(slug);
      const item = await autosaveForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        params: p,
        // The body IS the snapshot. See the collection handler.
        snapshot,
        locale: typeof p.locale === "string" && p.locale ? p.locale : null,
      });
      return respondMutation("Draft recovery point saved.", item);
    },
  },
  getSingleAutosave: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      const entryId = await requireLiveSingleId(slug);
      const item = await getAutosaveForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        params: p,
      });
      // Private, never shared. This returns one author's unpublished snapshot
      // under a session cookie, so a shared HTTP cache holding it could serve
      // it to a different authenticated user without authorization running
      // again. Uses the same helper the session-bearing routes in the route
      // handler use rather than restating the header pair.
      // Opaque to the timezone pass. The snapshot is the author's raw form
      // values, so a TEXT field whose literal content happens to look like an
      // ISO timestamp would be shifted by the global rewrite and come back
      // different from what they typed -- a recovery point that does not
      // recover. The row's own metadata is UTC and the client formats it.
      return withSessionCacheHeaders(
        respondDoc(item, {
          headers: { [SKIP_TIMEZONE_FORMAT_HEADER]: "1" },
        })
      );
    },
  },
  discardSingleWorkingDraft: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      // The document id comes from the live row rather than the URL, as
      // everywhere in this handler: it is what the authorization checks are
      // made against, and a client-supplied one would let a caller aim them at
      // a document other than the one being written.
      const entryId = await requireLiveSingleId(slug);
      const item = await discardWorkingDraftForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        params: p,
        // `?locale=` names the language whose pending change is being thrown
        // away. An empty value is the same as none: the request named no
        // language, which a localized Single resolves to its default.
        locale: typeof p.locale === "string" && p.locale ? p.locale : null,
        // `?part=shared` asks for the shared part's pending change alone. It is
        // forwarded so the discard can refuse it where the Single keeps no such
        // draft, rather than reading it as a discard of the default language's.
        shared: p.part === "shared",
        // The version the change was read at, from the query: a DELETE
        // carries no body to read it from.
        version: versionInputOfQuery(p),
      });
      return respondMutation("Working draft discarded.", item);
    },
  },
  discardSingleSharedChanges: {
    execute: async (_svc, p) => {
      const slug = String(p.slug ?? "");
      // The document id comes from the live row, as for a discard: it is what the authorization
      // checks are made against.
      const entryId = await requireLiveSingleId(slug);
      const item = await discardSharedChangesForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        // `?locale=` names the language whose pending work it is; empty is the default language.
        locale: typeof p.locale === "string" && p.locale ? p.locale : null,
        // The version the pending work was read at, from the query: a DELETE carries no body.
        version: versionInputOfQuery(p),
      });
      return respondMutation("Shared changes discarded.", item);
    },
  },
  takeLiveSingleSharedValues: {
    execute: async (_svc, p, body) => {
      const slug = String(p.slug ?? "");
      // The document id comes from the live row, as for a discard: it is what
      // the authorization checks are made against.
      const entryId = await requireLiveSingleId(slug);
      const item = await takeLiveSharedValuesForDocument({
        scopeKind: "single",
        slug,
        entryId,
        user: requireAuthenticatedUser(),
        // `?locale=` names the language whose pending change takes the live
        // values. An empty value is the same as none: the default language.
        locale: typeof p.locale === "string" && p.locale ? p.locale : null,
        // The version the change was read at, judged as a save of it.
        version: versionInputOf(body),
      });
      return respondMutation("Live values taken.", item);
    },
  },
};

/**
 * The live document's id, or a not-found error when the Single has never been
 * materialized — in which case it has no history to show either.
 */
async function requireLiveSingleId(slug: string): Promise<string> {
  const id = await resolveSingleDocumentId(slug);
  if (id === null) {
    throw NextlyError.notFound({
      logContext: { reason: "single-not-materialized", slug },
    });
  }
  return id;
}

/**
 * Whether a Single's dialog save takes the push road (`pushCarriesValues`) rather than its own
 * migration file: asked by the save (its `pushWhen`) and by its review, which on that road still
 * asks about what the push leaves to the person (`dialogRowAnswers`' `settledOnPush`). No
 * `singleRow`: the file fills the Single's row, so no fill keeps the push.
 */
async function singleSaveTakesPush(args: {
  oldFields: readonly FieldDefinition[];
  newFields: readonly FieldDefinition[];
  layout: ReturnType<typeof translationLayoutChange>;
  companionRename: Parameters<typeof pushCarriesValues>[0]["renamed"];
  renameResolutions: readonly BrowserRenameResolution[] | undefined;
  db: Parameters<typeof introspectLiveSnapshot>[0];
  dialect: Parameters<typeof introspectLiveSnapshot>[1];
  tableName: string;
  /** The fields the save moves, whose values its own file carries. */
  moved?: Parameters<typeof pushCarriesValues>[0]["moved"];
}): Promise<boolean> {
  return pushCarriesValues({
    oldFields: args.oldFields,
    newFields: args.newFields,
    wasStored: args.layout.wasStored,
    isStored: args.layout.isStored,
    renamed: args.companionRename,
    liveTable: async () =>
      (await introspectLiveSnapshot(args.db, args.dialect, [args.tableName]))
        .tables[0],
    columnOf: field =>
      getSingleRowColumnDescriptor(field, args.dialect, "collection"),
    renames: renamedFieldsOf(args.renameResolutions ?? []),
    ...(args.moved === undefined ? {} : { moved: args.moved }),
  });
}

/**
 * The fields a Single's dialog review settles, as its save will: every field the row is filled for
 * on the file road; on the push road (`singleSaveTakesPush`) only those the push answers for itself
 * (`settledOnPush`). A companion rename still to be answered is judged as the push road, which asks
 * the most.
 */
async function settledInReview(
  args: Omit<Parameters<typeof singleSaveTakesPush>[0], "companionRename"> & {
    filled: readonly string[];
    settledOnPush: ReadonlySet<string>;
  }
): Promise<ReadonlySet<string>> {
  const companion = await resolveCompanionRename(args.renameResolutions, {
    tableName: args.tableName,
    oldFields: args.oldFields,
    newFields: args.newFields,
    wasLocalized: args.layout.wasStored,
    isLocalized: args.layout.isStored,
    dialect: args.dialect,
    // A Single's table is built by the collection's generator.
    builtBy: "collection",
  }).then(
    rename => ({ rename }),
    () => undefined
  );
  const onPush =
    companion === undefined ||
    (await singleSaveTakesPush({ ...args, companionRename: companion.rename }));
  return onPush ? args.settledOnPush : new Set(args.filled);
}

/** The Single a translation route names. */
function singleOf(p: Params): TranslatedDocument {
  return { kind: "single", slug: requireParam(p, "slug", "Single slug") };
}

/**
 * Publishing or unpublishing the parts of a Single the body chooses (@experimental): the Single's
 * counterpart of a collection entry's, read from the same body and forwarded the same way, with
 * the caller's identity and scope, `routeAuthorized` false, and the version the move was made
 * from.
 */
function singlePartsLifecycle(
  direction: "publish" | "unpublish",
  successMessage: string
): MethodHandler<SinglesServices> {
  return {
    execute: async (svc, p, body, request) => {
      const slug = requireParam(p, "slug", "Single slug");
      let parts: z.infer<typeof PublishPartsBody>;
      try {
        parts = PublishPartsBody.parse(body ?? {});
      } catch (error) {
        if (error instanceof z.ZodError) throw nextlyValidationFromZod(error);
        throw error;
      }
      const result = await svc.entry.publishParts(
        {
          slug,
          user: readAuthenticatedUser(),
          request,
          actor: readAuthenticatedActor(),
          overrideAccess: false,
          routeAuthorized: false,
          authenticatedScope: readAuthenticatedScope(),
          data: versionInputOf(body),
          ...(parts.withoutReview === undefined
            ? {}
            : { withoutReview: parts.withoutReview }),
        },
        {
          direction,
          locales: parts.locales,
          shared: parts.shared,
          describe: parts.describe,
        }
      );
      const answer = unwrapServiceResult(result, { slug });
      return respondMutation(result.message ?? successMessage, answer);
    },
  };
}

const SINGLES_METHODS: Record<string, MethodHandler<SinglesServices>> = {
  ...SINGLE_VERSION_METHODS,
  listSingles: {
    // Permission filtering is pushed into the registry as a slug allowlist
    // so the SQL count and the row results share the same scope. This keeps
    // `meta.total` and `meta.hasNext` honest for non-super-admin callers and
    // stops clients (e.g. the sidebar's auto-paginated walk) from chasing
    // hasNext through pages that filter down to zero rows.
    execute: async (svc, p) => {
      // Read first, so an owner it does not know is refused before any work.
      const owner = readListOwner(p.owner);
      const limit = toNumber(p.limit);
      // Accept both `offset` (canonical) and `page` (1-based, what the
      // admin UI's shared buildQuery helper emits). `offset` wins when
      // both are supplied.
      const offset = readListOffset(p, limit);

      // Resolved BEFORE the registry call, through the SHARED resolver the
      // collections listing asks too, and handed the SAME caller every other
      // read decision takes -- so a Single a code rule admits is listed here
      // exactly when the dashboard offers a card for it. Session super admins
      // and unauthenticated callers (gated at the route layer) pass through
      // with `undefined`, which means "no filter"; anyone else gets an
      // explicit list, possibly empty, which the registry short-circuits to a
      // zero-row, zero-total response.
      const user = readAuthenticatedUser();
      const readable = await readableSlugAllowlist(
        user ? readAccessCallerForDispatch(user) : undefined,
        "single"
      );
      // The site's own Singles or the plugins', as conditions on the same
      // query: the plugins' list only narrows what the reader may read.
      const slugLists = slugListsForOwner(owner, "singles", readable);

      const result = await svc.registry.listSingles({
        source: p.source as "code" | "ui" | "built-in" | undefined,
        search: p.search,
        limit,
        offset,
        ...slugLists,
      });

      const items = result.data.map(s =>
        injectSingleDefaultFields(s as unknown as SingleWithFields)
      );
      // A Single removed from code stays listed, marked, so the admin can say
      // so and name the step that retires it. The mark is loaded on first use
      // rather than with the dispatcher, so a module that imports the
      // dispatcher and never lists does not load it.
      const { withRemovedFromCodeMarks } = await import(
        "../helpers/removed-from-code-marks"
      );
      return respondList(
        await withRemovedFromCodeMarks(
          "single",
          // Each Single's `admin.group` answered as the one Content menu
          // group it is listed under, so the admin never reads `sidebarGroup`.
          await withContentMenuGroups(
            items as unknown as Record<string, unknown>[]
          )
        ),
        offsetPaginationToMeta({
          total: result.total,
          limit,
          offset,
        })
      );
    },
  },

  // What creating a Single under an address would answer, for the Builder's new-entity dialog;
  // writes nothing.
  checkSingleAddress: {
    execute: (_svc, _p, body) => respondAddressCheck("single", body),
  },
  createSingle: {
    execute: async (svc, _, body) => {
      const b = body as
        | {
            slug?: string;
            label?: string;
            fields?: FieldConfig[];
            description?: string;
            admin?: Record<string, unknown>;
            // Draft/Published opt-in; persists to dynamic_singles.status.
            status?: boolean;
            // i18n: Internationalization opt-in; persists to dynamic_singles.localized and
            // provisions the companion single_<slug>_locales table.
            localized?: boolean;
            // Version history opt-in; persists to dynamic_singles.versions.
            versions?: boolean;
            // Retention: durable versions kept per document (`false` = unlimited,
            // a number = keep that many, undefined = the default 50).
            versionsMaxPerDoc?: number | false;
            // Cache-revalidation opt-out; persists to dynamic_singles.revalidate.
            revalidate?: boolean;
            // Webhook recording opt-out; persists to dynamic_singles.webhooks.
            webhooks?: boolean;
            // The review workflow it names, by slug; persists to dynamic_singles.workflow.
            workflow?: string;
          }
        | undefined;

      // Judged by the one address rule every road shares, before the DDL below runs, so a refused
      // address leaves no `single_<slug>` table behind. A system resource's name is among its
      // refusals: it seeds the same permission rows that resource's routes check. A missing or
      // empty address is the rule's refusal too, so a save answers it as the Builder's address
      // check does, with the rule's reason.
      assertAddressAllowed("single", b?.slug);
      if (!b?.slug) throw new Error("Single slug is required");
      if (!b?.label) throw new Error("Single label is required");
      if (!b?.fields || !Array.isArray(b.fields))
        throw new Error("Single fields array is required");

      // This create path persists and runs DDL without the schema
      // preview/apply handlers. It keeps its own field rules, but nothing here
      // can judge a plugin type's own options, so an unsatisfiable declaration
      // would be stored and then fail on every write to the single.
      assertValidPluginFieldOptions(b.fields);

      const schemaHash = calculateSchemaHash(b.fields);
      // Canonical resolver keeps the UI-create path in sync with registry
      // and DDL so every call site writes and reads the same physical table.
      const tableName = resolveSingleTableName({ slug: b.slug });

      // Refused for a slug a COLLECTION already owns, one reserved by a system resource, or one
      // with the same snake_case form as another collection's or Single's address; asked before
      // the table-family check below so that refusal names both addresses. `registerSingle` makes
      // this check too, but it makes it after the table has been created, so a conflicting slug
      // rejected the request and left `single_<slug>` behind with nothing describing it. Checked
      // here, the rejection costs nothing and creates nothing. The registry keeps its own call
      // because other callers reach it without passing through this handler.
      const conflictAdapter = container.has("adapter")
        ? container.get<DrizzleAdapter>("adapter")
        : undefined;
      if (conflictAdapter) {
        await assertGlobalResourceSlugAvailable(conflictAdapter, b.slug, {
          addressKind: "single",
        });
      }

      // Refused before any DDL runs, by the table family another Single holds; the Builder's
      // address check asks the same function.
      await assertSingleTablesUnowned(svc.registry, b.slug, tableName);

      // i18n: a localized single stores translatable values via the app's
      // `localization` config; creating one without that config would split
      // the tables into a shape the runtime cannot write to. Rejected here for
      // the same reason as the refusals above — the create below applies the
      // DDL and provisions the companion, so a rejection afterwards would
      // leave both behind.
      if (b.localized === true) {
        assertLocalizationConfigured("single", b.slug);
      }

      // The table change and the registry row are one operation, so they are issued as one:
      // the service persists the intent, applies the DDL, provisions the localized companion
      // and records the outcome. Splitting them here is what left a created table with no row
      // describing it whenever the process stopped in between.
      // A field group's fields are changed only in its own editor, a new Single's too: the
      // service judges the save's copies under its schema lock.
      const request: Parameters<typeof svc.metadata.createSingle>[0] = {
        slug: b.slug,
        label: b.label,
        tableName,
        description: b.description,
        fields: b.fields,
        admin: b.admin,
        source: "ui",
        locked: false,
        // Forward the Draft/Published flag so admin-created Singles that
        // opt in light up the Save Draft / Publish split.
        status: b.status === true,
        // i18n: persist the Internationalization flag so the single reads/writes per language.
        localized: b.localized === true,
        // Persist version history from the create payload; without it a Single
        // created with the switch on is written unversioned and the switch
        // reads as off the moment the editor loads. Retention rides along.
        versions: resolveBuilderVersions(
          b.versions,
          b.versionsMaxPerDoc,
          b.workflow
        ),
        // Cache-revalidation opt-out from the create payload (null = standard
        // tags, { disable: true } = off), so the write path reads it back.
        revalidate: resolveBuilderRevalidate(b.revalidate),
        // Webhook recording opt-out from the create payload (null = record,
        // { record: false } = off), so boot reads it back after a restart.
        webhooks: resolveBuilderWebhooks(b.webhooks),
        // The review workflow it names; the registry writes the column only where it names one.
        workflow: b.workflow,
        schemaHash,
      };
      const { record: single, migrationStatus } =
        await withFieldGroupCopiesJudged(getComponentRegistryFromDI(), () =>
          svc.metadata.createSingle(request)
        );

      // Auto-seed read/update permissions for the new single.
      if (container.has("permissionSeedService")) {
        try {
          const seedService = container.get<{
            seedSinglePermissions: (
              slug: string
            ) => Promise<{ newPermissionIds: string[] }>;
            assignNewPermissionsToSuperAdmin: (
              ids: string[]
            ) => Promise<unknown>;
          }>("permissionSeedService");
          const seedResult = await seedService.seedSinglePermissions(b.slug);
          if (seedResult.newPermissionIds.length > 0) {
            await seedService.assignNewPermissionsToSuperAdmin(
              seedResult.newPermissionIds
            );
          }
        } catch (e) {
          consoleLogger.warn(
            `[Singles] Failed to seed permissions for "${b.slug}"`,
            { e }
          );
        }
      }

      // Migration status drives the toast copy so admins see "table
      // applied" vs "run migrations" without an extra round-trip.
      // 🔴 Three outcomes, not two. `failed` used to be rare enough to hide behind the pending
      // wording; the shape verification makes it a routine answer, and "run migrations" is then
      // advice that cannot work — no migration repairs a table whose columns do not match. Telling
      // an admin their Single was created when it cannot be read is the worst of the three.
      //
      // Still 201, and still carrying the row: the Single WAS registered, `migrationStatus` rides
      // in the body for a client that branches on it, and keeping the record is what makes the
      // retry a resume rather than a duplicate.
      const message =
        migrationStatus === "applied"
          ? `Single "${b.slug}" created and table applied!`
          : migrationStatus === "failed"
            ? `Single "${b.slug}" was created but its table could not be applied. It cannot be read until the schema change succeeds.`
            : `Single "${b.slug}" created. Run migrations to apply the table.`;
      return respondMutation(message, single, { status: 201 });
    },
  },

  getSingleDocument: {
    // Bare doc body. The legacy SingleResult envelope is unwrapped here
    // so a service-side failure throws a NextlyError which the
    // dispatcher's error path canonicalises.
    execute: async (svc, p, _body, request) => {
      const slug = requireParam(p, "slug", "Single slug");
      const richTextFormat = parseRichTextFormat(p.richTextFormat);
      // `?richTextStyles=none`: class-only rich text HTML for a site's own CSS.
      const richTextStyles = parseRichTextStyles(p.richTextStyles);
      // Absent → undefined so the service applies its published-only default
      // (an untrusted read must not leak a draft Single); pass
      // `?status=all|draft|published` to widen. An invalid value is rejected
      // with 400 rather than silently widened.
      const status = parseStatusParam(p.status);
      // Forward the caller so the service can evaluate the Single's stored read
      // rules for them. Without it those rules cannot run at all: a rule that
      // asks who is reading has no one to judge, so the admin's read setting
      // silently did nothing over HTTP. `routeAuthorized` attests the route
      // already ran the coarse RBAC gate, so only that re-check is skipped.
      const user = readAuthenticatedUser();

      const result = await svc.entry.get(slug, {
        // The request this read's hooks are told about.
        request,
        user,
        routeAuthorized: !!user,
        // A scoped API key is judged on its own read grant rather than on the
        // permissions of the account that issued it.
        authenticatedScope: readAuthenticatedScope(),
        depth: toNumber(p.depth),
        // `?locale=` selects the content language; `?fallback-locale=none`
        // disables fallback so an untranslated field reads empty (admin editor relies on
        // this); `?translation-status=1` attaches the per-locale `_translations` map for
        // the language pills. All no-op for non-localized singles.
        locale: p.locale,
        fallbackLocale: p["fallback-locale"],
        // `?fallback=document`: answer in the first published language of the
        // chain where the Single is not published in the requested one.
        wholeDocumentFallback: parseFallbackParam(p.fallback),
        // `?source-locales=1` attaches `_sources`, each translatable value's language.
        sourceLocales: isTruthyParam(p["source-locales"]),
        // `?translations=all` attaches every language's values (`_allLocales`).
        translations: parseTranslationsParam(p.translations),
        translationStatus: p["translation-status"] === "1",
        // `?draft=1` opts into the working-draft overlay, matching the entry
        // read. Gated server-side on an actual update-capability probe, so a
        // read-only caller passing it still sees the published document.
        includeWorkingDraft: isTruthyParam(p.draft),
        status,
        // `?details=1` attaches `_details` (who changed it, where it is
        // served), only for a signed-in admin user: anyone else gets the
        // plain Single.
        details:
          isTruthyParam(p.details) && readAuthenticatedActor()?.type === "user",
      });

      // Transform rich text fields to requested format when not JSON.
      // Mutates result.data in place; unwrap below sees the transformed
      // payload.
      if (
        result.success &&
        result.data &&
        richTextFormat &&
        richTextFormat !== "json"
      ) {
        const single = await svc.registry.getSingleBySlug(slug);
        if (single?.fields && Array.isArray(single.fields)) {
          result.data = transformRichTextFields(
            result.data,
            single.fields,
            richTextFormat,
            richTextStyles
          ) as typeof result.data;
        }
      }

      const doc = unwrapServiceResult(result, { slug });
      return respondDoc(doc);
    },
  },

  updateSingleDocument: {
    // Service returns the legacy SingleResult envelope; unwrap propagates
    // failure as a NextlyError.
    execute: async (svc, p, body, request) => {
      const slug = requireParam(p, "slug", "Single slug");
      if (!body) throw new Error("Update data is required");
      const user = readAuthenticatedUser();
      const result = await svc.entry.update(
        slug,
        body as Record<string, unknown>,
        {
          locale: p.locale,
          user,
          // The request this write's hooks are told about.
          request,
          // Who performed the write, recorded on the outbox event: an API-key
          // caller attributes to the key itself rather than the user that owns
          // it. Mirrors the collection update handler.
          actor: readAuthenticatedActor(),
          // Where route auth admitted the caller on update, `routeAuthorized`
          // skips only that re-check while field-level write access + response
          // redaction still run for this user (overrideAccess stays false). A
          // caller admitted on publish or unpublish alone is judged here.
          overrideAccess: false,
          routeAuthorized: !!user && routeAdmittedUpdate(),
          // The route authorized only `update` against an API key's scope; the
          // service-side publish/unpublish gate judges the key's own grants.
          authenticatedScope: readAuthenticatedScope(),
        }
      );
      const doc = unwrapServiceResult(result, { slug });
      return respondMutation(
        result.message ?? `Single "${slug}" updated.`,
        doc
      );
    },
  },

  publishAllSingleLocales: {
    // Publish every language of a Single in one transaction. The Single
    // equivalent of the collection entry's publish-all.
    execute: async (svc, p, body, request) => {
      const slug = requireParam(p, "slug", "Single slug");
      const user = readAuthenticatedUser();
      const result = await svc.entry.publishAllLocales(slug, {
        user,
        // The request the publish's update hooks are told about.
        request,
        // Who performed the publish, recorded on the outbox events: an API-key
        // caller attributes to the key rather than the user that owns it.
        actor: readAuthenticatedActor(),
        overrideAccess: false,
        // The route admitted this POST on the `publish-{slug}` grant alone,
        // so it attests no gate: a Single with nothing to publish is still
        // asked update by the service.
        routeAuthorized: false,
        // The service judges an API key's own `publish-{slug}` grant and the
        // rule, in each language the publish puts live.
        authenticatedScope: readAuthenticatedScope(),
        // The version the publish was made from, judged on every language.
        data: versionInputOf(body),
      });
      const published = unwrapServiceResult<{
        id: string;
        status?: "published";
        languages?: unknown[];
      }>(result, { slug });
      return respondAction(result.message ?? "All languages published.", {
        slug,
        ...published,
      });
    },
  },

  publishSingleParts: singlePartsLifecycle("publish", "Published."),
  unpublishSingleParts: singlePartsLifecycle("unpublish", "Unpublished."),

  getSingleSourceChange: {
    execute: async (_svc, p, _body, request) =>
      respondSourceChange(singleOf(p), p, request),
  },
  keepSingleTranslation: {
    execute: async (_svc, p, body, request) =>
      respondKeepCurrent(singleOf(p), body, request),
  },
  getSingleTranslationUnits: {
    execute: async (_svc, p, _body, request) =>
      respondTranslationUnits(singleOf(p), p, request),
  },
  acceptSingleSuggestion: {
    execute: async (_svc, p, body, request) =>
      respondAcceptSuggestion(singleOf(p), p, body, request),
  },
  dismissSingleSuggestion: {
    execute: async (_svc, p, body, request) =>
      respondDismissSuggestion(singleOf(p), p, body, request),
  },

  previewPublishAllSingleLocales: {
    // What publishing every language would do, language by language, without
    // doing it. Asked as the publish is: the service judges the publish
    // permission and rule in each language it would put live, and names only
    // the fields the caller may read.
    execute: async (svc, p) => {
      const slug = requireParam(p, "slug", "Single slug");
      const result = await svc.entry.previewPublishAllLocales(slug, {
        user: readAuthenticatedUser(),
        overrideAccess: false,
        // The route admitted this read on the `publish-{slug}` grant alone,
        // so it attests no gate, as the publish's route attests none.
        routeAuthorized: false,
        authenticatedScope: readAuthenticatedScope(),
      });
      const preview = unwrapServiceResult<{
        id: string;
        languages: unknown[];
        blockers: unknown[];
      }>(result, { slug });
      // One caller's answer: who may publish, and which fields they may read,
      // decide it, so no shared cache may hand it to anyone else.
      return withSessionCacheHeaders(respondData({ slug, ...preview }));
    },
  },

  deleteSingle: {
    execute: async (svc, p) => {
      const slug = requireParam(p, "slug", "Single slug");
      consoleLogger.info(
        `[deleteSingle] === START === slug: "${slug}" at ${new Date().toISOString()}`
      );

      // Code-first Singles are locked and cannot be deleted via API.
      // As stored, past the registry row cache: the write below decides from it.
      const single = await svc.registry.getSingleForWrite(slug);
      consoleLogger.info(`[deleteSingle] getSingleBySlug returned`, {
        detail: single ? `found (tableName: ${single.tableName})` : "null",
      });

      if (!single) {
        throw new Error(`Single "${slug}" not found`);
      }
      if (single.locked) {
        throw NextlyError.definedInCode({
          thing: "Single",
          change: "delete",
          logContext: { reason: "single-locked-delete", slug },
        });
      }

      // The storage drop and the registry delete are one operation, so they are issued as one. Held
      // apart, a failure between them loses the row that makes the tables findable.
      // No fallback and no catch. `dispatchSingles` refuses to run any method without a metadata
      // service, so there is no path here where one is absent, and the service already treats a
      // registry row another request took as the outcome asked for. Everything else it raises —
      // storage that would not go away — is a failed delete and has to reach the caller, whatever
      // words the driver chose for it.
      // The metadata service's delete writes it as the Single's migration where a writer is set
      // up, inside the same exclusion as its drops.
      await svc.metadata.deleteSingle(slug, single.tableName);

      // Spec divergence: spec §5.1 / §7.4 strictly maps delete to
      // respondMutation, but registry.deleteSingle returns void (no
      // deleted record to surface). We use respondAction here so the
      // wire shape is `{ message, slug }` rather than the awkward
      // `{ message, item: undefined }` that respondMutation would emit.
      // If registry.deleteSingle is later refactored to return the
      // deleted record, switch this back to respondMutation.
      return respondAction(`Single "${slug}" deleted successfully`, { slug });
    },
  },

  getSingleSchema: {
    execute: async (svc, p) => {
      const slug = requireParam(p, "slug", "Single slug");
      const single = await svc.registry.getSingleBySlug(slug);
      if (!single) {
        throw new Error(`Single "${slug}" not found`);
      }

      // Enrich component fields with inline schemas so the Admin UI
      // can render forms without extra per-component API calls.
      let enrichedData = single;
      if (single.fields) {
        try {
          const componentRegistry = getComponentRegistryFromDI();
          if (componentRegistry) {
            const enrichedFields =
              await componentRegistry.enrichFieldsWithComponentSchemas(
                single.fields as unknown as Record<string, unknown>[]
              );
            enrichedData = {
              ...single,
              fields: enrichedFields as unknown as typeof single.fields,
            };
          }
        } catch (enrichError) {
          // Non-fatal: return unenriched fields if the component registry is down.
          consoleLogger.debug(
            "[Dispatcher] Failed to enrich Single component fields",
            { error: enrichError }
          );
        }
      }

      // Whether a status-less save on this Single holds the edit rather than
      // writing the live row. Derived from the SAME predicate the write gates
      // on, which its own module requires of every call site: an editor told
      // drafts are off sends an explicit published save, and a write that names
      // a status is never held — so the pending-change support stays dark and
      // the live document is overwritten. Derived from the ORIGINAL fields, not
      // the enriched ones, because enrichment drops the markers component
      // eligibility reads.
      const draftSplit = await schemaDraftSplit({
        status: (single as { status?: boolean }).status,
        versions: single.versions,
        fields: single.fields,
        slug: (single as { slug?: string }).slug,
        localized: (single as { localized?: boolean }).localized,
        entityKind: "single",
      });

      // The schema record IS the doc here, so the admin Schema Builder
      // reads slug/fields/admin off the response body directly without
      // an envelope wrapper.
      // Marked as the listing marks it, so the Single's own screen shows the
      // notice the navigation's mark promises.
      const { withRemovedFromCodeMarks } = await import(
        "../helpers/removed-from-code-marks"
      );
      const [marked] = await withRemovedFromCodeMarks("single", [
        {
          ...injectSingleDefaultFields(
            enrichedData as unknown as SingleWithFields
          ),
          ...draftSplitResponseFields(draftSplit),
          // Which of `title` and `slug` are the author's own fields, so the
          // editor saves them as stored or typed; the others it pins to the
          // Single's label and slug.
          ownIdentityFields: svc.registry.getOwnIdentityFields(slug),
          // The workflow that holds this Single's publishing, so the editor
          // knows whether a review state is coming before it reads one (one
          // with none publishes without waiting), and the one its definition
          // file names that this start could not use, so the Schema Builder
          // warns of it: as every schema read says them (`schemaReadWorkflow`).
          // Read by signed-in callers only, as the route is.
          ...(await schemaReadWorkflow(
            "single",
            String((single as { slug?: string }).slug ?? "")
          )),
          // Whether a preview link names a language, as the mint decides it,
          // so the editor never mints one the route refuses.
          previewLinkLanguage: await singlePreviewLinkLanguage(slug),
        } as Record<string, unknown>,
      ]);
      // As the Builder's editor reads it: a relationship the earlier Builder stored gets the
      // target and the Unique mark the editor reads (`withEditorRelationshipShape`).
      const { withEditorRelationshipShape } = await import(
        "../../domains/schema/services/editor-relationship-fields"
      );
      return respondDoc(withEditorRelationshipShape(marked));
    },
  },

  updateSingleSchema: {
    execute: async (svc, p, body) => {
      const slug = requireParam(p, "slug", "Single slug");
      const b = body as
        | {
            label?: string;
            fields?: FieldConfig[];
            description?: string;
            admin?: Record<string, unknown>;
            // Draft/Published toggle; honoured when defined, undefined leaves
            // the existing value untouched.
            status?: boolean;
            // i18n: Internationalization toggle; honoured when defined, undefined leaves the
            // existing value untouched. Persists to dynamic_singles.localized.
            localized?: boolean;
            // Version history toggle; honoured when defined, undefined leaves
            // the existing value untouched. Persists to dynamic_singles.versions.
            versions?: boolean;
            // Retention: durable versions kept per document (`false` = unlimited,
            // a number = keep that many, null = the default 50, undefined leaves
            // the existing value untouched).
            versionsMaxPerDoc?: number | false | null;
            // Cache-revalidation toggle; honoured when defined, undefined leaves
            // the existing value untouched. Persists to dynamic_singles.revalidate.
            revalidate?: boolean;
            // Webhook recording toggle; honoured when defined, undefined leaves
            // the existing value untouched. Persists to dynamic_singles.webhooks.
            webhooks?: boolean;
            // The review workflow it names, by slug, or null to remove it; undefined leaves it
            // untouched. Persists to dynamic_singles.workflow.
            workflow?: string | null;
          }
        | undefined;

      if (!b) throw new Error("Update data is required");
      // The request's answers for a field leaving and another arriving, read before anything
      // else: the change runs with them, so a pair it doesn't answer is refused, not guessed.
      const renames = parseFieldRenameAnswers(
        (body as { renames?: unknown }).renames
      );

      // As stored, past the registry row cache: the write below decides from it.
      const existing = await svc.registry.getSingleForWrite(slug);
      if (!existing) {
        throw new Error(`Single "${slug}" not found`);
      }
      refuseChangeDefinedInCode(existing, "Single", slug);

      const updateData: Record<string, unknown> = {};
      if (b.label !== undefined) updateData.label = b.label;
      if (b.description !== undefined) updateData.description = b.description;
      if (b.status !== undefined) updateData.status = b.status;
      // i18n: persist the Internationalization toggle. `wasLocalized`/`isLocalized` drive the
      // companion provisioning below. `alterOmitLocalized` keeps translatable columns out of the
      // main-table ALTER whenever the single is localized in either state, so they are only ever
      // managed on the companion (moving existing rows between the two is the `nextly migrate`
      // path — the dev toggle provisions the companion without touching main-table data).
      if (b.localized !== undefined) updateData.localized = b.localized;
      Object.assign(updateData, requestedSettings(b));
      const wasLocalized = existing.localized === true;
      const isLocalized =
        b.localized !== undefined ? b.localized === true : wasLocalized;
      // i18n: gate the Internationalization enable on the app-level
      // `localization` config (false→true only — an already-localized
      // single keeps saving, and disabling is always allowed).
      if (!wasLocalized && isLocalized) {
        assertLocalizationConfigured("single", slug);
      }

      // What the single is being saved AS, and what it currently IS. Both halves are needed: the
      // ALTER adds or drops the `status` column between them, and the companion's disable restore
      // needs to know whether main carried it before this save.
      const wasStatus = (existing as { status?: boolean }).status === true;
      const hasStatus = b.status !== undefined ? b.status === true : wasStatus;

      let schemaFields: FieldDefinition[] | undefined;
      if (b.fields !== undefined) {
        // Same rules as ui-schema.json has (see api/fields-payload). A field name the
        // Single already holds keeps working whatever its case.
        // A new field may not take a name the lifecycle declares, judged as the Single will be
        // once this save lands.
        assertValidFieldsPayload(b.fields, {
          kind: "single",
          stored: existing.fields ?? [],
          lifecycleEnabled: hasStatus,
        });
        // An earlier-shaped relationship the editor read is written back in its stored shape.
        const fields = fieldsAsStored(b.fields, existing);
        updateData.fields = fields;
        updateData.schemaHash = calculateSchemaHash(fields);
        schemaFields = fields as unknown as FieldDefinition[];
      }

      // The schema change and the registry row are written by one service call, because a lock has
      // to cover both and cannot do that from here: the DDL would already have run by the time a
      // lock taken inside the registry service was acquired.
      // A field group's fields are changed only in its own editor: the service judges the save's
      // copies under its schema lock.
      const saved = await withFieldGroupCopiesJudged(
        getComponentRegistryFromDI(),
        () =>
          withFieldRenameAnswers(renames, () =>
            svc.metadata.updateSingleSchema({
              slug,
              existing,
              updateData,
              fields: schemaFields,
              // Its history, workflow and admin options, settled from the row re-read under the
              // schema lock.
              settle: current =>
                settleSingleUnderLock(slug, b, schemaFields, current),
              isLocalized,
              wasLocalized,
              // Whether the request SET the toggle, mirroring `statusRequested`. The service re-reads
              // the record inside its exclusion and needs to tell an explicit `localized: false` from
              // this handler having filled in the value it read.
              localizedRequested: b.localized !== undefined,
              hasStatus,
              wasStatus,
              // Whether the request SET the toggle, which is not the same as changing it: saving it at
              // its current value still reaches the companion, and that is what repairs a localized
              // single whose companion `_status` was never provisioned.
              statusRequested: b.status !== undefined,
            })
          )
      );

      return respondMutation(schemaSaveAnswer(slug, saved), saved.record);
    },
  },

  // The type picker's answer for a saved field of a Single, as a collection's (`respondTypeChangeTargets`).
  singleTypeChangeTargets: {
    execute: async (svc, p, body) => {
      const slug = requireParam(p, "slug", "Single slug");
      const single = await svc.registry.getSingleBySlug(slug);
      if (!single) throw NextlyError.notFound({ message: "Single not found" });
      refuseChangeDefinedInCode(single, "Single", slug);
      // A Single's table is made by the same builder as a collection's. Its save is applied by its
      // push, which retypes no translations column.
      return respondTypeChangeTargets({
        fields: (single.fields ?? []) as unknown as FieldDefinition[],
        body,
        builtBy: "collection",
        layout: { perLanguage: storesPerLanguage(single), fileRetypes: false },
        // Named as its save names it, for the refusals of a container's rules the answer repeats.
        entity: { kind: "single", slug },
      });
    },
  },
  previewSingleSchemaChanges: {
    execute: async (svc, p, body) => {
      const slug = requireParam(p, "slug", "Single slug");
      const single = await svc.registry.getSingleBySlug(slug);
      if (!single) throw new Error("Single not found");
      refuseChangeDefinedInCode(single, "Single", slug);

      const { fields: sentFields } = body as { fields: unknown[] };
      if (!sentFields) throw new Error("fields is required in request body");
      // Same rules as ui-schema.json has (see api/fields-payload):
      // an invalid field must fail HERE, not only at the file write, or
      // the DB and the committed manifest diverge silently.
      // A field name the Single already holds keeps working whatever its case.
      assertValidFieldsPayload(sentFields, {
        kind: "single",
        stored: single.fields ?? [],
        // The lifecycle as stored, or as the Builder's pending settings will set it.
        lifecycleEnabled:
          single.status === true || readRequestedLifecycle(body) === true,
      });
      // A field group's fields are changed only in its own editor: the review refuses what the
      // apply would.
      await refuseFieldGroupFieldsChangedInHost(
        sentFields,
        getComponentRegistryFromDI(),
        () => single.fields
      );
      // Only named fields at the top level, as every road that saves a Single takes them.
      assertTopLevelFieldsNamed(sentFields);
      // Planned as the save will write them: an earlier-shaped relationship in its stored shape.
      const fields = fieldsAsStored(sentFields, single);
      // A pair of sibling fields this save would create is refused before anything is planned;
      // one the entity already holds keeps working (judged against the stored fields).
      assertNoNewSiblingClashes(
        { kind: "single", slug },
        fields,
        single.fields ?? []
      );

      const currentFields = (single.fields ??
        []) as unknown as FieldDefinition[];
      const tableName = single.tableName;

      const adapter = getAdapterFromDI();
      if (!adapter) throw new Error("Database adapter not initialized");
      const dialect = adapter.dialect;
      const db = adapter.getDrizzle();

      const desired = await buildFullDesiredSchema();
      desired.singles[slug] = {
        slug,
        tableName,
        // As the apply's first push creates them (`fieldsAsFirstPushed`).
        fields: fieldsAsFirstPushed({
          oldFields: currentFields,
          newFields: fields as FieldDefinition[],
          entity: single,
          requestedLocalized: readRequestLocalized(body),
        }) as DesiredSingle["fields"],
        // Carry the Draft/Published flag so previewDesiredSchema injects
        // the `status` column into the desired snapshot.
        status: single.status === true,
        // i18n: carry localized so the preview omits translatable columns from the
        // single's main table (mirrors the apply path). The REQUEST's flag wins
        // when the Builder sent one, for the same reason the apply prefers it:
        // otherwise the preview collects resolutions for DDL the apply will not
        // run, and the save fails after the user has already confirmed.
        localized:
          readRequestLocalized(body) ??
          (single as { localized?: boolean }).localized === true,
        // Authored in the Schema Builder: this is the Builder's own save path.
        builderOwned: true,
        // What the fields were before this save, as the apply states it.
        recordedFields: recordedFieldsOf(single),
      };

      const preview = await builderSchemaPreviewBody({
        desired,
        db,
        dialect,
        slug: slug,
        tableName,
        builtBy: "collection",
        entity: single,
        currentFields,
        newFields: fields as FieldDefinition[],
        requestedLocalized: readRequestLocalized(body),
        // Legacy rows (schema_version NULL) read as 1, so the editor always has a concrete
        // version to echo back on Apply; JSON omits an undefined one and the guard would reject
        // the first save as version-less.
        schemaVersion: single.schemaVersion ?? 1,
      });
      // What the save writes beyond the person's change, for the review to show before they
      // confirm, as a collection's does: each conversion an adoption makes, each fill and delete.
      const answers = body as SchemaChangeAnswers;
      // The review settles, as the save will, each field the Single's row is filled for with its
      // stated default (`dialogRowAnswers`): the dialog then asks nothing the default answers.
      const wasLocalized =
        (single as { localized?: boolean }).localized === true;
      const layout = translationLayoutChange({
        wasLocalized,
        isLocalized: readRequestLocalized(body) ?? wasLocalized,
        wasStatus: single.status === true,
        hasStatus: single.status === true,
      });
      const { fileAnswers, settledOnPush } = dialogRowAnswers({
        single: { tableName, fields: currentFields },
        fields: fields as FieldDefinition[],
        renameResolutions: answers.renameResolutions,
        resolutions: answers.resolutions,
        eventResolutions: answers.eventResolutions,
        dialect,
        translatedAfter: layout.isStored,
      });
      const settled = await settledInReview({
        tableName,
        oldFields: currentFields,
        newFields: fields as FieldDefinition[],
        layout,
        renameResolutions: answers.renameResolutions,
        db,
        dialect,
        filled: (fileAnswers.rowFills ?? []).map(fill => fill.field),
        settledOnPush,
      });
      const reviewDeps = builderSaveDeps();
      const review = await reviewBuilderSchemaChange(reviewDeps, {
        kind: "single",
        slug,
        table: tableName,
        stored: singleEntity(single),
        fields: fields as FieldDefinition[],
        // Each move checked as the save checks it, and what its column does not carry named.
        moves: readRequestedMoves(body),
        localized:
          readRequestLocalized(body) ??
          (single as { localized?: boolean }).localized === true,
        answers: {
          renameResolutions: answers.renameResolutions ?? [],
          eventResolutions: answers.eventResolutions ?? [],
          ...(answers.resolutions === undefined
            ? {}
            : { resolutions: answers.resolutions }),
          ...(answers.acknowledgedConversions === undefined
            ? {}
            : { acknowledgedConversions: answers.acknowledgedConversions }),
          // The Single's row fills the save writes, so the file's review matches it.
          ...fileAnswers,
        },
        ...(reviewDeps === undefined
          ? {}
          : await entityRelations(
              reviewDeps.adapter,
              getLoggerFromDI() ?? consoleLogger,
              tableName,
              currentFields,
              fields as FieldDefinition[]
            )),
      });
      return respondData({
        ...reviewWithRowFillsSettled(preview, settled),
        ...review,
      });
    },
  },

  applySingleSchemaChanges: {
    execute: async (svc, p, body) => {
      const slug = requireParam(p, "slug", "Single slug");

      const {
        fields: sentFields,
        confirmed,
        schemaVersion,
        resolutions,
        renameResolutions,
        eventResolutions,
        acknowledgedConversions,
      } = body as {
        fields: unknown[];
        confirmed: boolean;
        schemaVersion?: number;
        resolutions?: Record<string, FieldResolution>;
        renameResolutions?: BrowserRenameResolution[];
        eventResolutions?: Resolution[];
        // i18n: the builder sends the current Internationalization toggle so a save that flips
        // i18n AND changes fields in one shot provisions the companion in the same apply, rather
        // than reading a stale registry flag. Undefined = leave the persisted value untouched.
        localized?: boolean;
        acknowledgedConversions?: string[];
      };

      if (!confirmed) throw new Error("Schema changes must be confirmed");
      if (!sentFields) throw new Error("fields is required in request body");
      // The counts of removed fields' values the review showed and the person confirmed, compared
      // by the save just before it deletes them; refused here where malformed.
      const confirmedDeletions = readConfirmedDeletions(body);
      // Same rules as ui-schema.json has (see api/fields-payload):
      // an invalid field must fail HERE, not only at the file write, or
      // the DB and the committed manifest diverge silently.
      // The lifecycle the Builder's pending settings ask for, read (and a malformed value refused)
      // before the lock is taken.
      const requestedLifecycle = readRequestedLifecycle(body);
      // The fields the save moves, each kept by statements its migration file carries.
      const moves = readRequestedMoves(body);
      assertValidFieldsPayload(sentFields, { stored: "under-lock" });
      // Only named fields at the top level, as every road that saves a Single takes them.
      assertTopLevelFieldsNamed(sentFields);

      // Everything above reads the request alone, so it is decided before the lock is taken: a
      // malformed save is answered as one, not with a lock refusal or a lock table created on the
      // way to rejecting it. Everything below, from the registry read to the response, holds the
      // schema lock and is refused at once while a migration holds it. This road does its DDL
      // itself rather than through the metadata service, so the lock is taken here.
      return withSchemaChangeExcluded(
        {
          adapter: getAdapterFromDI(),
          // An app whose DI registered no logger still saves; the refusal's log line then goes to
          // the console.
          logger: getLoggerFromDI() ?? consoleLogger,
          label: `apply schema changes to single "${slug}"`,
          // The apply writes a migration where a writer is registered: its folder is held first.
          migrationsDir: container.has("builderSaveSetup")
            ? container.get<{ migrationsDir: string }>("builderSaveSetup")
                .migrationsDir
            : undefined,
          // This road runs the push pipeline, so it issues DDL and may create the lock table.
          issuesDdl: true,
        },
        async () => {
          // As stored, past the registry row cache, and read once the lock is held: its schema
          // version is checked and advanced below, and every check is asked against the row the DDL
          // and the registry write act on.
          const single = await svc.registry.getSingleForWrite(slug);
          if (!single) throw new Error("Single not found");
          refuseChangeDefinedInCode(single, "Single", slug);
          // A field group's fields are changed only in its own editor: a save that changes them
          // here is refused, compared with each field group as stored under the lock, so an edit
          // in its own editor cannot land between the comparison and this write.
          await refuseFieldGroupFieldsChangedInHost(
            sentFields,
            getComponentRegistryFromDI(),
            () => single.fields
          );
          // An earlier-shaped relationship the editor read is written back in its stored shape,
          // through a rename the save makes, against the row this save is checked and written
          // against.
          const fields = fieldsAsStored(sentFields, single, renameResolutions);
          // A field name the Single already holds keeps working whatever its case; one this save
          // creates is the Builder's own. Judged against the row as stored now.
          // A new field may not take a name the lifecycle declares itself, on now or once the
          // pending settings land.
          assertBuilderFieldNames(fields, single.fields ?? [], {
            surface: "single",
            lifecycleEnabled:
              single.status === true || requestedLifecycle === true,
          });
          // A pair of sibling fields this save would create is refused before any statement or archive
          // write; one the entity already holds keeps working. Asked here because this road reaches its
          // DDL through no shared service that could ask it.
          assertNoNewSiblingClashes(
            { kind: "single", slug },
            fields,
            single.fields ?? []
          );

          // i18n: prefer the request's localized flag over the persisted one (which may be stale on a
          // simultaneous toggle+field-change save); fall back to the registry value.
          const wasLocalized =
            (single as { localized?: boolean }).localized === true;
          // Validated rather than coerced: `localized: "false"` would read as
          // `false` under `=== true` and turn an ordinary save of a localized
          // single into a DISABLE transition, restoring the companion's columns
          // onto the main table and archiving it.
          const isLocalized = readRequestLocalized(body) ?? wasLocalized;
          // i18n: gate the Internationalization enable on the app-level
          // `localization` config (false→true transition only).
          if (!wasLocalized && isLocalized) {
            assertLocalizationConfigured("single", slug);
          }
          // The workflow it names, judged with the fields and localization this apply stores, as
          // every schema save is (`judgeBuilderSave`): under this apply's lock and before its
          // first write, so a field the workflow's drafts cannot hold is refused, not applied.
          await (
            await import(
              "../../domains/dynamic-collections/services/builder-workflow-refresh"
            )
          ).judgeBuilderSave(
            "single",
            slug,
            {
              status: single.status === true,
              versions: single.versions,
              localized: wasLocalized,
              fields: single.fields ?? [],
              workflow: single.workflow,
            },
            { fields, localized: isLocalized }
          );

          const currentVersion = single.schemaVersion ?? 1;
          // Reject a stale UI save before any DDL runs so two admins editing the
          // same single cannot silently overwrite each other (last-write-wins).
          assertSchemaVersionMatch(schemaVersion, currentVersion, slug);
          const tableName = single.tableName;

          const adapter = getAdapterFromDI();
          if (!adapter) throw new Error("Database adapter not initialized");
          // Where the translatable values live and how each language publishes, before and after
          // this save (`translationLayoutChange`). Under `experimental.perLanguageStorage` a toggle
          // moves no value: it gives each language a publish state of its own, or takes it away.
          const layout = translationLayoutChange({
            wasLocalized,
            isLocalized,
            wasStatus: single.status === true,
            hasStatus: single.status === true,
          });
          // The Single's row given each new field's stated default (`dialogRowAnswers`).
          const { fileAnswers, legacyBundle: answered } = dialogRowAnswers({
            single,
            fields: fields as unknown as FieldDefinition[],
            renameResolutions,
            resolutions,
            eventResolutions,
            dialect: adapter.dialect,
            translatedAfter: layout.isStored,
          });
          // A removed field whose count the person confirmed is its drop confirmed, as on a
          // collection's save, unless the field answers itself.
          const legacyBundle = withCountedDrops(
            tableName,
            answered,
            confirmedDeletions
          );
          // A precondition, so before anything changes: turning translation off drops each
          // language's own publish state, which loses nothing only where it is the entry's.
          if (layout.languagesMustAgreeWithEntry) {
            await assertLanguageStatesAgreeWithEntry(adapter, {
              kind: "single",
              slug,
              tableName,
            });
          }
          // A field renamed onto a column that is already there is refused before anything
          // changes. In this dialog such a change is never offered as a rename, only as the old
          // column dropped beside a field kept on the column that is there, so it is found from
          // the field lists.
          await refuseRenamedFieldOntoTakenColumn(
            adapter,
            {
              previousFields: single.fields as unknown as FieldDefinition[],
              fields: fields as unknown as FieldDefinition[],
              mainTable: tableName,
              wasLocalized: layout.wasStored,
              isLocalized: layout.isStored,
              dialect: adapter.dialect,
              builtBy: "collection",
            },
            { single: slug }
          );
          // The dialog's answer on a translated field's rename, refused when it does not say,
          // before anything changes. This and the preflights below ask where the values are stored
          // (`layout.wasStored`/`isStored`), not whether the Single is translated: an untranslated
          // Single kept per language moves a field leaving translation out of its companion too.
          // The history checks a save makes, before anything below changes the table.
          const builderSave = builderSaveDeps();
          await checkBuilderSaveHistory(builderSave);
          const companionRename = await resolveCompanionRename(
            renameResolutions,
            {
              tableName,
              oldFields: single.fields as unknown as FieldDefinition[],
              newFields: fields as unknown as FieldDefinition[],
              wasLocalized: layout.wasStored,
              isLocalized: layout.isStored,
              dialect: adapter.dialect,
              // A Single's table is built by the collection's generator.
              builtBy: "collection",
            }
          );
          // A translated relation renamed and switched at once is refused: the companion's
          // rename carries its values as they are.
          refuseCompanionRenameSwitch({
            rename: companionRename,
            oldFields: single.fields,
            newFields: fields,
            subject: `Single '${slug}'`,
          });
          // Whether the push applies this save rather than its file, asked at most once. A save
          // whose moves would need the push is refused here, before the preflights below write
          // anything; the write reuses the answer.
          let pushAnswer: Promise<boolean> | undefined;
          const pushes = () =>
            (pushAnswer ??= singleSaveTakesPush({
              oldFields: single.fields as unknown as FieldDefinition[],
              newFields: fields as unknown as FieldDefinition[],
              layout,
              companionRename,
              renameResolutions,
              db: adapter.getDrizzle(),
              dialect: adapter.dialect,
              tableName,
              moved: moves,
            }));
          await refuseMovesOffTheFile({
            moves,
            writes: builderSave !== undefined,
            kind: "single",
            translationChanges: wasLocalized !== isLocalized,
            pushReason: () => entityPushReason(builderSave, pushes),
            refusedFirst: travelling =>
              movesRefusedFirst(adapter, travelling, {
                before: single.fields as unknown as FieldDefinition[],
                after: fields as unknown as FieldDefinition[],
                localized: layout.isStored || layout.wasStored,
              }),
          });
          // A move whose group starts or stops keeping other text in the same save is told so, before
          // the translations preflight below refuses the same save for the text it sees left behind.
          refuseTranslatedMovesBeside({
            before: single.fields as unknown as FieldDefinition[],
            after: fields as unknown as FieldDefinition[],
            moves,
            localized: layout.isStored,
          });
          // A field leaving translation has preconditions of its own, asked before the push alters
          // anything.
          await archiveFieldsLeavingTranslation({
            // This builder made the table, which decides the column bounds compared.
            builtBy: "collection",
            // The rename the admin chose, or that none was; when none was offered (a storage change,
            // or no single candidate), the preflight finds it from the fields and refuses what it must.
            renamed: companionRename,
            tableName: single.tableName,
            defaultLocale: appLocalization()?.defaultLocale ?? "en",
            languageOrder: appLanguageOrder(),
            adapter,
            entity: slug,
            kind: "single",
            // Without the fields the save moves, whose text its file carries: read from the
            // definitions, a group a move leaves with no text would be one whose text is lost.
            ...fieldsWithoutMoves(
              single.fields as unknown as FieldDefinition[],
              fields as unknown as FieldDefinition[],
              moves
            ),
            wasLocalized: layout.wasStored,
            isLocalized: layout.isStored,
            // This apply's push refuses a main-table column drop the admin did not confirm.
            mainDropsConfirmed: true,
          });
          const dialect = adapter.dialect;
          const db = adapter.getDrizzle();
          const databaseName =
            dialect === "mysql"
              ? extractDatabaseNameFromUrl(appDatabaseUrl(process.env)?.url)
              : undefined;

          // A Required or Unique field leaving translation is pushed without its setting first, and
          // the setting is pushed once the companion reconcile has copied its values in, before its
          // companion column is dropped.
          const settingsDeferred = fieldsWithLeavingSettingsDeferred({
            oldFields: single.fields as unknown as FieldDefinition[],
            newFields: fields as unknown as FieldDefinition[],
            wasLocalized: layout.wasStored,
            isLocalized: layout.isStored,
            renamed: companionRename,
          });

          const desired = await buildFullDesiredSchema();
          desired.singles[slug] = {
            slug,
            tableName,
            fields: (settingsDeferred ?? fields) as DesiredSingle["fields"],
            // Mirror previewSingleSchemaChanges so apply diffs against the
            // same desired schema.
            status: single.status === true,
            // i18n: carry the localized flag so the push diff omits translatable columns
            // from the single's main table (they live in single_<slug>_locales, reconciled
            // out-of-band below) — mirrors the collection apply path.
            localized: isLocalized,
            // Authored in the Schema Builder: this is the Builder's own save path.
            builderOwned: true,
            // What the fields were before this save: on SQLite a relationship switched between
            // one related entry and many is told by nothing else.
            recordedFields: recordedFieldsOf(single),
          };

          // A failed push changed nothing where it stopped at its first question, asked before
          // any statement; any other failure on MySQL or SQLite may have changed it.
          const firstQuestion = new FirstQuestionWatch();
          const landing = landingPush(
            builderSchemaPush({
              dialect,
              db,
              adapter,
              databaseName,
              slug,
              kind: "single",
              resolutions: [
                renameResolutions ?? [],
                eventResolutions ?? [],
                legacyBundle,
              ],
              firstQuestion,
              // A translated field's values the companion reconcile after the push drops, asked of
              // the push by field name, as the save's file road asks them.
              fields: {
                tableName,
                builtBy: "collection",
                oldFields: (single.fields ??
                  []) as unknown as FieldDefinition[],
                newFields: fields as unknown as FieldDefinition[],
                wasLocalized,
                isLocalized,
              },
            }),
            dialect,
            firstQuestion
          );
          // Notes once the push may have changed the database, so a failure after it keeps the
          // files that record it.
          const push = landing.push;
          // The push excludes companion tables, so single_<slug>_locales is brought in step right
          // after it: created on the first translatable field, then ADD/DROPped as the field set
          // changes (mirrors collections).
          // The change applied by the push and written as the Single's migration, so its table
          // stands on record for every migration after it, as a collection's Builder save leaves it.
          const companion: BuilderCompanionReconcile = {
            slug,
            tableName,
            oldFields: single.fields as unknown as FieldDefinition[],
            newFields: fields as unknown as FieldDefinition[],
            localized: layout.isStored,
            wasLocalized: layout.wasStored,
            // Read from the same persisted record as `wasLocalized`: the companion's per-language
            // `_status` before and after this apply.
            status: layout.isPublishedPerLanguage,
            wasStatus: layout.wasPublishedPerLanguage,
            statusFromEntryInEveryLanguage:
              layout.statusFromEntryInEveryLanguage,
            adapter,
            renamed: companionRename ?? undefined,
            // The settings the first push left off, once the shared columns hold the default
            // language's values. A new desired schema rather than an edit of the first: the pipeline
            // keeps the last one it applied, by reference, to skip a push that changes nothing.
            settleLeaving: settingsDeferred
              ? leavingSettingsStep({
                  adapter,
                  entity: slug,
                  tableName,
                  builtBy: "collection",
                  oldFields: single.fields as unknown as FieldDefinition[],
                  newFields: fields as unknown as FieldDefinition[],
                  renamed: companionRename,
                  push: () =>
                    push({
                      ...desired,
                      singles: {
                        ...desired.singles,
                        [slug]: {
                          ...desired.singles[slug],
                          fields: fields as DesiredSingle["fields"],
                        },
                      },
                    }),
                })
              : undefined,
          };
          const newSchemaVersion = currentVersion + 1;
          // The registry's row of the save: the fields it applied, whether it is translated, and
          // the advanced schema version, written with the stored version in one transaction and the
          // cached rows cleared after it (`writeAppliedFieldsRow`).
          // Handed the fields that applied where the save's file stopped part way and was settled.
          const writeRow = (
            stored: readonly unknown[] = fields
          ): Promise<void> =>
            writeAppliedFieldsRow(adapter, {
              table: "dynamic_singles",
              slug,
              fields: stored as FieldConfig[],
              localized: isLocalized,
              schemaVersion: newSchemaVersion,
            });
          // Post-apply: refresh in-memory runtime schema. Thread `localized` so the main
          // table omits translatable columns, then register the companion runtime table so
          // per-language reads/writes resolve in this process without a restart.
          const refreshRuntime = (stored: readonly unknown[]): void => {
            try {
              const { table: freshTable } = generateRuntimeSchema(
                tableName,
                stored as FieldDefinition[],
                dialect,
                { localized: layout.isStored, status: single.status === true }
              );
              getSchemaRegistryFromDI()?.registerDynamicSchema(
                tableName,
                freshTable
              );
              if (layout.isStored) {
                const companion = buildCompanionRuntimeTable({
                  slug,
                  tableName,
                  fields: fields as FieldDefinition[],
                  dialect,
                  localized: true,
                  // As saved, not as the record read before the save.
                  status: layout.isPublishedPerLanguage,
                });
                if (companion) {
                  getSchemaRegistryFromDI()?.registerDynamicSchema(
                    companion.companionTableName,
                    companion.table
                  );
                }
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              consoleLogger.warn(
                `[applySingleSchemaChanges] In-memory schema refresh failed for '${slug}': ${msg}.`
              );
            }
          };
          // What the companion reconcile would drop of another owner's, refused before either road runs.
          await refuseBuilderCompanionTakingOthersElements("single", companion);
          // Once the translations table is in step, the Single's fields kept per language are
          // settled as the save's file settles them (`settleKeptPerLanguage`): each new field's
          // stated default in the document's default-language row, and the person's answer for a
          // field made required.
          // A delete of too many rows among those answers is refused before the push, so nothing of
          // the save is applied.
          const answers: PushAnswers = {
            tableName,
            localized: isLocalized,
            oldFields: single.fields,
            newFields: fields as unknown as FieldDefinition[],
            eventResolutions,
            legacy: legacyBundle,
            fills: undefined,
            rowFills: fileAnswers.rowFills,
            renameResolutions,
          };
          const pushThenSettle = async () => {
            await refusePerLanguageDeletes(
              { db: adapter.getDrizzle(), dialect },
              answers
            );
            const pushed = await pushAndReconcileCompanion(
              push,
              desired,
              "single",
              companion
            );
            await settleKeptPerLanguage(
              { db: adapter.getDrizzle(), dialect, entity: "single" },
              answers
            );
            return pushed;
          };
          const { registryWritten } = await writeBuilderSchemaChange(
            builderSave,
            pushThenSettle,
            {
              kind: "single",
              slug,
              table: tableName,
              stored: singleEntity(single),
              fields: fields as unknown as FieldDefinition[],
              localized: isLocalized,
              moves,
              answers: {
                renameResolutions: renameResolutions ?? [],
                eventResolutions: eventResolutions ?? [],
                ...(resolutions ? { resolutions } : {}),
                ...fileAnswers,
                // The conversions an adoption makes that the review showed and the person confirmed.
                ...(acknowledgedConversions === undefined
                  ? {}
                  : { acknowledgedConversions }),
                ...confirmedDeletionsAnswer(confirmedDeletions),
              },
              // Its junction tables and relationship keys, which the writer does not derive itself.
              ...(builderSave === undefined
                ? {}
                : await entityRelations(
                    builderSave.adapter,
                    getLoggerFromDI() ?? consoleLogger,
                    tableName,
                    (single.fields ?? []) as unknown as FieldDefinition[],
                    fields as unknown as FieldDefinition[]
                  )),
            },
            landing.landed,
            {
              // The push where the save carries values across its change; its own migration file,
              // run in tries as `nextly migrate` runs it, where it carries none. The answer the
              // move check asked above, so the two never differ.
              pushWhen: pushes,
              afterFile: () => reconcileBuilderCompanion("single", companion),
              // The push's questions, asked of the file before anything is written: a rename the
              // request does not answer, or a drop it does not confirm, refuses the save as the
              // push refuses it.
              questions: entityDialogQuestions({
                desired,
                db,
                dialect,
                tableName,
                // The builder that made the table, which the offered rename is judged by.
                builtBy: "collection",
                oldFields: (single.fields ??
                  []) as unknown as FieldDefinition[],
                newFields: fields as unknown as FieldDefinition[],
                wasLocalized,
                isLocalized,
                renameResolutions,
                eventResolutions,
                legacy: legacyBundle,
              }),
              // On the file road the row is written in the file's own transaction, so a failed
              // write leaves the save as it was and is answered as the failure it is. Not where the
              // translations table is reconciled after the file: the row would then record the
              // change before that step holds it, so it is written after it, as before.
              ...(registryInFileTransaction(layout)
                ? { registry: writeRow, settled: refreshRuntime }
                : {}),
            }
          ).catch(async (error: unknown) => {
            // The change landed, its file recorded and its fields with it: only the renamed
            // field's provenance move failed, and logged the statements that finish it. The row's
            // version moves on as its fields did, so a client holding the old one is refused; the
            // answer says the change landed (`provenanceNotMoved`). Where the row cannot be
            // written either, that is logged too, and the answer stays the move's: it is what says
            // what landed and where the statements are. The running shape follows the table
            // first, whatever the row write does, as the table has the change either way.
            if (isProvenanceNotMoved(error)) {
              refreshRuntime(fields);
              try {
                await writeRow();
              } catch (rowError) {
                (getLoggerFromDI() ?? consoleLogger).error(
                  `[applySingleSchemaChanges] The registry row of '${slug}' was not written after its rename, so its version did not move on: ${rowError instanceof Error ? rowError.message : String(rowError)}`
                );
              }
            }
            throw error;
          });

          // Post-apply: update dynamic_singles fields JSON + schema_hash, advance
          // schema_version so the optimistic-lock check above sees a new value on the
          // next save (without the bump a second stale save would pass the guard), and
          // persist `localized` so a simultaneous toggle+field-change save keeps the
          // flag alongside the field set. The write is non-fatal (the DDL already
          // succeeded), but track whether it landed so the response never reports a
          // version the database did not persist.
          let versionPersisted = true;
          try {
            // Written already, in the file's transaction, where the save ran its file.
            if (!registryWritten) await writeRow();
          } catch (err) {
            versionPersisted = false;
            const msg = err instanceof Error ? err.message : String(err);
            consoleLogger.warn(
              `[applySingleSchemaChanges] Post-apply metadata write failed for '${slug}': ${msg}. ` +
                `schema_version was not advanced; the save is reported at the current version so a retry re-attempts the bump.`
            );
          }

          refreshRuntime(fields);
          // The workflow the Single names is judged again with the fields this apply stored, and
          // the judgement published, as after every schema save (`refreshAfterBuilderSave`): a
          // field change can make a workflow that fell back attachable again, or the reverse.
          // Under this apply's lock, so no later save's judgement is published under this one's.
          await (
            await import(
              "../../domains/dynamic-collections/services/builder-workflow-refresh"
            )
          ).refreshAfterBuilderSave(
            {},
            { kind: "single", slug, workflow: single.workflow }
          );

          return respondAction(`Schema applied for single '${slug}'`, {
            newSchemaVersion: versionPersisted
              ? newSchemaVersion
              : currentVersion,
          });
        }
      );
    },
  },
};

/**
 * Dispatch a Singles method call. Resolves `SingleRegistryService` and
 * `SingleEntryService` from the DI container and throws a descriptive
 * error if either is missing so the caller (e.g. a route handler) can
 * report the misconfiguration clearly.
 */
export function dispatchSingles(
  method: string,
  params: Params,
  body: unknown,
  request?: Request
): Promise<unknown> {
  const singleRegistry = getSingleRegistryFromDI();
  const singleEntryService = getSingleEntryServiceFromDI();
  const singleMetadataService = getSingleMetadataServiceFromDI();

  if (!singleRegistry || !singleEntryService || !singleMetadataService) {
    const missing: string[] = [];
    if (!singleRegistry) missing.push("singleRegistryService");
    if (!singleEntryService) missing.push("singleEntryService");
    if (!singleMetadataService) missing.push("singleMetadataService");

    let containerStatus = "unknown";
    try {
      const hasAdapter = container.has("adapter");
      const hasLogger = container.has("logger");
      containerStatus = `adapter=${hasAdapter}, logger=${hasLogger}`;
    } catch {
      containerStatus = "container not accessible";
    }

    throw new Error(
      `Singles services not initialized. Missing: ${missing.join(", ")}. ` +
        `Container status: ${containerStatus}. ` +
        `Ensure registerServices() or getNextly() has been called before API requests.`
    );
  }

  const handler = SINGLES_METHODS[method];
  if (!handler) throw new Error(`Unknown method: ${method}`);
  return handler.execute(
    {
      registry: singleRegistry,
      entry: singleEntryService,
      metadata: singleMetadataService,
    },
    params,
    body,
    request
  );
}

/**
 * A Single update's version history, workflow judgement and admin options, settled from `current`,
 * the row the Single service re-read under the schema lock (`settleBuilderSave`, as every schema
 * update settles the first two; `adminAfterUpdate`): answers the history and the options to write,
 * where the update changes them.
 */
async function settleSingleUnderLock(
  slug: string,
  b: {
    versions?: boolean;
    versionsMaxPerDoc?: number | false | null;
    workflow?: string | null;
    status?: boolean;
    localized?: boolean;
    admin?: Record<string, unknown>;
  },
  fields: readonly unknown[] | undefined,
  current: DynamicSingleRecord
): Promise<Record<string, unknown>> {
  const { settleBuilderSave } = await import(
    "../../domains/dynamic-collections/services/builder-workflow-refresh"
  );
  const versions = await settleBuilderSave(
    "single",
    slug,
    {
      versions: b.versions,
      versionsMaxPerDoc: b.versionsMaxPerDoc,
      workflow: b.workflow,
      status: b.status,
      localized: b.localized,
      fields,
    },
    {
      status: current.status === true,
      versions: current.versions,
      localized: current.localized === true,
      fields: current.fields ?? [],
      workflow: current.workflow,
    }
  );
  return {
    ...(versions === undefined ? {} : { versions }),
    ...(b.admin == null
      ? {}
      : { admin: adminAfterUpdate(current.admin, b.admin) }),
  };
}

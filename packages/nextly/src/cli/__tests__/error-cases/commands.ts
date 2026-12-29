/**
 * Cases for the project, admin and maintenance commands. Each command raises its own refusal
 * through a helper in `cli/errors/areas/commands.ts`, so the cases call those helpers with the
 * values the command passes; the block manifest's read failure is built as
 * `cli/commands/generate-manifest.ts` throws it.
 *
 * @module cli/__tests__/error-cases/commands
 */
import { NextlyError } from "../../../errors/nextly-error";
import { CliError } from "../../errors";
import {
  adminEmailInUse,
  adminEmailInvalid,
  adminLiveDatabase,
  adminPasswordsDiffer,
  adminPasswordTooWeak,
  blockManifestStale,
  buildGenerationFailed,
  buildMigrationsNotApplied,
  buildStrictWarnings,
  codeDiffersFromDatabase,
  coreTablesNotCreated,
  coreTablesNotReconciled,
  databaseCatalogUnreadable,
  mediaApplyOutsideProject,
  mediaConfigOutsideProject,
  mediaReindexOutsideProject,
  mediaReindexUndeclaredContent,
  mediaUploadsMoveRefused,
  mediaUploadsMoveUnfinished,
  mediaStorageUnlistable,
  mediaThumbnailsNotRemoved,
  packageInstallFailed,
  passwordClearUnconfirmed,
  projectAlreadyInitialized,
  schemaSyncInProduction,
  setupAlreadyComplete,
  setupInProgress,
  setupTokenSetByEnv,
  userRoleUnsupported,
  componentMapOutOfDate,
  initAnswersRequired,
  widgetGenerateCancelled,
} from "../../errors/areas/commands";

import { PROJECT, type ErrorCases } from "./types";

export const COMMAND_CASES = {
  PROJECT_ALREADY_INITIALIZED: () =>
    projectAlreadyInitialized(`${PROJECT}/nextly.config.ts`),
  INIT_ANSWERS_REQUIRED: () => initAnswersRequired(),
  PACKAGE_INSTALL_FAILED: () =>
    packageInstallFailed("pnpm", "@nextlyhq/plugin-seo", 1),
  BUILD_STRICT_WARNINGS: () =>
    buildStrictWarnings([
      'Collection "posts" field "author": relationship target "people" is not defined in this config.',
    ]),
  BUILD_GENERATION_FAILED: () => {
    // What the file system throws for a folder it may not write to.
    const cause = Object.assign(
      new Error(
        `EACCES: permission denied, mkdir '${PROJECT}/src/db/schemas/zod'`
      ),
      { code: "EACCES" }
    );
    return buildGenerationFailed(cause);
  },
  BUILD_MIGRATIONS_NOT_APPLIED: () =>
    buildMigrationsNotApplied({
      pendingMigrations: ["20261029_100000_add_posts"],
      failedMigrations: [],
    }),
  CORE_TABLES_NOT_RECONCILED: () =>
    coreTablesNotReconciled(
      ["nextly_recent_items", "api_keys.for_agent"],
      new Error("must be owner of table api_keys")
    ),
  DATABASE_CATALOG_UNREADABLE: () => databaseCatalogUnreadable(),
  CORE_TABLES_NOT_CREATED: () =>
    coreTablesNotCreated(new Error('permission denied for schema "public"')),
  SCHEMA_SYNC_IN_PRODUCTION: () => schemaSyncInProduction(),
  BLOCK_MANIFEST_STALE: () =>
    blockManifestStale(
      `${PROJECT}/src/types/generated/blocks.manifest.json does not match this config.`
    ),
  BLOCK_MANIFEST_UNREADABLE: () => {
    const path = `${PROJECT}/src/types/generated/blocks.manifest.json`;
    const detail = `EACCES: permission denied, open '${path}'`;
    return NextlyError.invalidInput({
      message: `The block manifest at ${path} could not be read: ${detail}`,
      logContext: { reason: "block-manifest-unreadable", path, detail },
    });
  },
  MEDIA_STORAGE_UNLISTABLE: () => mediaStorageUnlistable("custom"),
  MEDIA_THUMBNAILS_NOT_REMOVED: () =>
    mediaThumbnailsNotRemoved(1, [
      "Could not remove media/2026/10/0b7f0b0e-thumb_x.png: AccessDenied: Access Denied",
    ]),
  MEDIA_CONFIG_OUTSIDE_PROJECT: () =>
    mediaConfigOutsideProject("../other-project/nextly.config.ts", PROJECT),
  MEDIA_APPLY_OUTSIDE_PROJECT: () => mediaApplyOutsideProject(PROJECT),
  MEDIA_REINDEX_OUTSIDE_PROJECT: () => mediaReindexOutsideProject(PROJECT),
  CODE_DIFFERS_FROM_DATABASE: () =>
    codeDiffersFromDatabase("The record could miss media that is in use:", [
      "collection `posts`: only in the code: `subtitle`; only in the database: `hero`",
    ]),
  MEDIA_REINDEX_UNDECLARED_CONTENT: () =>
    mediaReindexUndeclaredContent(["collection `pages`: `layout`"], ["fr"]),
  MEDIA_REINDEX_OVERTAKEN: () =>
    // As `domains/media/usage/reindex-usage.ts` throws it.
    NextlyError.conflict({
      logContext: { reason: "media-usage-rebuild-overtaken" },
    }),
  MEDIA_UPLOADS_MOVE_REFUSED: () =>
    mediaUploadsMoveRefused([
      "public/uploads is a mounted disk of its own. Files moved off it are no longer on that disk. Mount it at .nextly/uploads instead (or copy its files there), or keep this folder by setting the local storage's basePath to it.",
    ]),
  MEDIA_UPLOADS_MOVE_UNFINISHED: () =>
    mediaUploadsMoveUnfinished(["2025/02/two-versions.pdf"], ".nextly/uploads"),
  SETUP_IN_PROGRESS: () => setupInProgress("setup-token"),
  SETUP_ALREADY_COMPLETE: () => setupAlreadyComplete("users:create-admin"),
  SETUP_TOKEN_SET_BY_ENV: () => setupTokenSetByEnv("NEXTLY_SETUP_TOKEN"),
  ADMIN_EMAIL_INVALID: () => adminEmailInvalid("ada@"),
  // Retired: the name now defaults to the email's part before the `@`. As the last release
  // that raised it printed it.
  ADMIN_NAME_MISSING: () =>
    new CliError("ADMIN_NAME_MISSING", {
      what: "No name was given for the administrator.",
      why: "No name was given with `--name` or at the prompt.",
      next: "Give the administrator's name with `--name`.",
    }),
  ADMIN_PASSWORDS_DIFFER: () => adminPasswordsDiffer(),
  // Retired: with no password the command now prints a one-time sign-in link. As the last
  // release that raised it printed it.
  ADMIN_PASSWORD_MISSING: () =>
    new CliError("ADMIN_PASSWORD_MISSING", {
      what: "No password was given for the administrator.",
      why: "NEXTLY_ADMIN_PASSWORD is not set, and no password was typed at a prompt. The password is never taken from an argument.",
      next: "Set NEXTLY_ADMIN_PASSWORD, or run this in a terminal to be asked.",
    }),
  ADMIN_PASSWORD_TOO_WEAK: () =>
    adminPasswordTooWeak(["Password must be at least 12 characters"]),
  ADMIN_EMAIL_IN_USE: () => adminEmailInUse(),
  ADMIN_LIVE_DATABASE: () =>
    adminLiveDatabase("db.example.com:5432/shop · PostgreSQL"),
  USER_ROLE_UNSUPPORTED: () => userRoleUnsupported("editor"),
  PASSWORD_CLEAR_UNCONFIRMED: () =>
    passwordClearUnconfirmed(
      "--confirm-default-hasher",
      "users:clear-plaintext-passwords"
    ),
  COMPONENT_MAP_OUT_OF_DATE: () =>
    componentMapOutOfDate({
      files:
        "src/types/generated/plugin-admin-imports.generated.ts and src/types/generated/plugin-admin-components.generated.ts",
      disagreements: [
        '- missing: plugin "@acme/shop", widget "acme/revenue": @acme/shop/admin#Revenue',
        "- no longer declared: @gone/old/admin#Chart",
      ],
    }),
  WIDGET_GENERATE_CANCELLED: () => widgetGenerateCancelled(),
} satisfies ErrorCases;

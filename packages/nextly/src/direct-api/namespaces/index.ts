/**
 * Direct API Namespaces — Barrel Export
 *
 * Aggregates every namespace factory and their related types so the core
 * `Nextly` class has a single import point.
 *
 * @packageDocumentation
 */

export type { NextlyContext } from "./context";

export * as collections from "./collections";
export * as singles from "./singles";
export * as auth from "./auth";

export { createUsersNamespace, type UsersNamespace } from "./users";
export {
  createMediaNamespace,
  type MediaFoldersNamespace,
  type MediaNamespace,
} from "./media";
export { createFormsNamespace, type FormsNamespace } from "./forms";
export {
  createFieldGroupsNamespace,
  type FieldGroupsNamespace,
} from "./field-groups";
export {
  createEmailDeliveriesNamespace,
  createEmailNamespace,
  createEmailProvidersNamespace,
  createEmailTemplatesNamespace,
  createUserFieldsNamespace,
  type EmailDeliveriesNamespace,
  type EmailNamespace,
  type EmailProvidersNamespace,
  type EmailTemplatesNamespace,
  type UserFieldsNamespace,
} from "./email";
export {
  createAccessNamespace,
  createApiKeysNamespace,
  createPermissionsNamespace,
  createRolesNamespace,
  type AccessNamespace,
  type ApiKeysNamespace,
  type PermissionsNamespace,
  type RolesNamespace,
} from "./rbac";
export { createJobsNamespace, type JobsNamespace } from "./jobs";
export { createNoticesNamespace, type NoticesNamespace } from "./notices";
export { createFilesNamespace, type FilesNamespace } from "./files";
export {
  createTranslationsNamespace,
  type TranslationsNamespace,
} from "./translations";
export { createVersionsNamespace, type VersionsNamespace } from "./versions";
export {
  createContentEventsNamespace,
  type ContentEventsNamespace,
} from "./content-events";
export {
  createTrashNamespace,
  type TrashNamespace,
  type TrashRestoreArgs,
} from "./trash";
export {
  createWorkflowsNamespace,
  type WorkflowAssignmentInput,
  type WorkflowCallArgs,
  type WorkflowDocumentRef,
  type WorkflowSeenPart,
  type WorkflowsNamespace,
} from "./workflows";
export {
  createReleasesNamespace,
  type ReleaseCallerArgs,
  type ReleasesNamespace,
} from "./releases";
export { createAINamespace, type AINamespace } from "./ai";
export { createWebhooksNamespace, type WebhooksNamespace } from "./webhooks";
export { createSettingsNamespace, type SettingsNamespace } from "./settings";
export { createActivityNamespace, type ActivityNamespace } from "./activity";

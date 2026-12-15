/**
 * The admin's smaller schemas as they were written with zod's chained API,
 * before the move to `zod/mini`, kept unchanged so the equivalence tests can
 * run each beside its `zod/mini` replacement on the same inputs
 * (`test-utils/same-outcome`). Test-only: no admin route imports this.
 *
 * - `chainedOverviewRow` — `content-overview/overview-rows`
 * - `chainedAxeAnswer` — `widgets/preview/accessibility`
 * - `chainedBlockListing` — `hooks/useBlockCatalogs`
 * - `chainedStoredHookEntry` — `lib/builder/stored-hook-summary`
 * - the three hook settings schemas — `HooksEditor/utils/prebuiltHooks`
 * - `chainedPermissionForm` — `types/permissionform`
 * - the three builder name forms — the Builder's edit pages
 * - `chainedPermissiveDocument` — the entry and Single forms' fallback
 *
 * @module test-utils/classic-zod/boundary-schemas
 */
import { z } from "zod";

const optionalText = z.string().min(1).optional().catch(undefined);

export const chainedOverviewRow = z.object({
  kind: z.enum(["collection", "single"]),
  slug: z.string().min(1),
  count: z.number().int().nonnegative().optional().catch(undefined),
  draft: z.number().int().nonnegative().nullable().optional().catch(undefined),
  updatedAt: optionalText,
  userId: optionalText,
  userName: optionalText,
  actorType: optionalText,
  identityErasedAt: optionalText,
});

export const chainedAxeAnswer = z.object({
  violations: z.array(
    z.object({
      id: z.string(),
      impact: z
        .enum(["minor", "moderate", "serious", "critical"])
        .nullable()
        .optional(),
      help: z.string(),
      nodes: z.array(z.unknown()),
    })
  ),
});

export const chainedBlockListing = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      label: z.string(),
      description: z.string(),
      source: z.string().nullable(),
      matchedBy: z.array(z.string()),
      props: z.array(
        z.object({ name: z.string(), label: z.string(), type: z.string() })
      ),
    })
  ),
});

export const chainedStoredHookEntry = z.object({
  hookId: z.string(),
  hookType: z.string(),
  enabled: z.boolean(),
  config: z.record(z.string(), z.unknown()).optional(),
  order: z.number(),
});

export const chainedAutoSlugSettings = z.object({
  sourceField: z.string().describe("Field to generate slug from"),
  targetField: z.string().default("slug").describe("Field to store slug in"),
  overwriteExisting: z
    .boolean()
    .default(false)
    .describe("Overwrite existing slug values"),
});

export const chainedAuditFieldsSettings = z.object({
  createdByField: z
    .string()
    .default("createdBy")
    .describe("Field for creator user ID"),
  updatedByField: z
    .string()
    .default("updatedBy")
    .describe("Field for updater user ID"),
});

export const chainedUniqueValidationSettings = z.object({
  field: z.string().describe("Field to validate"),
  errorMessage: z
    .string()
    .default("This value is already in use")
    .describe("Error message for duplicate values"),
  caseInsensitive: z
    .boolean()
    .default(false)
    .describe("Case-insensitive comparison"),
});

export const chainedPermissionForm = z.object({
  name: z.string().trim().min(1, "Name is required"),
  slug: z.string().trim().min(1, "Slug is required"),
});

export const chainedCollectionNameForm = z.object({
  singularName: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(255, "Name is too long"),
  pluralName: z.string().trim().max(255, "Plural name is too long").optional(),
});

export const chainedSingleNameForm = z.object({
  singularName: z
    .string()
    .min(1, "Name is required")
    .max(255, "Name is too long"),
});

export const chainedFieldGroupNameForm = z.object({
  singularName: z
    .string()
    .min(1, "Name is required")
    .max(255, "Name is too long"),
});

export const chainedPermissiveDocument = z.record(z.string(), z.unknown());

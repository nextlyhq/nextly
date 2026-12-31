/**
 * Pre-built Hook Definitions (Admin-side mirror of nextly hooks)
 *
 * Contains hook types, Zod config schemas, pre-built hooks registry,
 * category/label constants, and utility functions.
 *
 * @module components/features/schema-builder/HooksEditor/utils/prebuiltHooks
 */

import type * as Icons from "@admin/components/icons";
import { z } from "@admin/lib/forms/form-zod";

// ============================================================
// Pre-built Hook Definitions
// ============================================================

/**
 * Categories for organizing pre-built hooks in the UI.
 */
export type PrebuiltHookCategory =
  | "data-transform"
  | "validation"
  | "notification"
  | "audit";

/**
 * Extended hook type that includes virtual types like 'beforeChange'.
 */
export type PrebuiltHookType =
  | "beforeCreate"
  | "afterCreate"
  | "beforeUpdate"
  | "afterUpdate"
  | "beforeDelete"
  | "afterDelete"
  | "beforeRead"
  | "afterRead"
  | "beforeChange"
  | "afterChange";

/**
 * Pre-built hook configuration for the Admin UI.
 * This mirrors the structure from @nextly/hooks/prebuilt.
 */
export interface PrebuiltHookConfig {
  id: string;
  name: string;
  description: string;
  hookType: PrebuiltHookType;
  category: PrebuiltHookCategory;
  configSchema: z.ZodMiniType;
}

/**
 * A setting's schema with the description the hooks editor labels it by.
 * `z.describe()` keeps it in zod's global registry, where the chained API's
 * `.describe()` kept it, and `getDescription` reads it back.
 * Written with `zod/mini`, as every admin schema is, so no route ships zod's
 * chained API.
 */
function described<T extends z.ZodMiniType>(schema: T, description: string): T {
  return schema.check(z.describe(description));
}

/**
 * Configuration schema for auto-slug hook.
 */
const autoSlugConfigSchema = z.object({
  sourceField: described(z.string(), "Field to generate slug from"),
  targetField: described(
    z._default(z.string(), "slug"),
    "Field to store slug in"
  ),
  overwriteExisting: described(
    z._default(z.boolean(), false),
    "Overwrite existing slug values"
  ),
});

/**
 * Configuration schema for audit fields hook.
 */
const auditFieldsConfigSchema = z.object({
  createdByField: described(
    z._default(z.string(), "createdBy"),
    "Field for creator user ID"
  ),
  updatedByField: described(
    z._default(z.string(), "updatedBy"),
    "Field for updater user ID"
  ),
});

/**
 * Configuration schema for unique validation hook.
 */
const uniqueValidationConfigSchema = z.object({
  field: described(z.string(), "Field to validate"),
  errorMessage: described(
    z._default(z.string(), "This value is already in use"),
    "Error message for duplicate values"
  ),
  caseInsensitive: described(
    z._default(z.boolean(), false),
    "Case-insensitive comparison"
  ),
});

/**
 * Pre-built hooks registry for the Admin UI.
 * This mirrors the hooks available in @nextly/hooks/prebuilt.
 */
export const prebuiltHooks: PrebuiltHookConfig[] = [
  {
    id: "auto-slug",
    name: "Auto-generate Slug",
    description: "Automatically generate a URL-safe slug from another field",
    hookType: "beforeChange",
    category: "data-transform",
    configSchema: autoSlugConfigSchema,
  },
  {
    id: "audit-fields",
    name: "Set Audit Fields",
    description: "Automatically set createdBy and updatedBy fields",
    hookType: "beforeChange",
    category: "audit",
    configSchema: auditFieldsConfigSchema,
  },
  {
    id: "unique-validation",
    name: "Validate Uniqueness",
    description: "Ensure a field value is unique across the collection",
    hookType: "beforeChange",
    category: "validation",
    configSchema: uniqueValidationConfigSchema,
  },
];

/**
 * Get a pre-built hook by its ID.
 */
export function getPrebuiltHook(id: string): PrebuiltHookConfig | undefined {
  return prebuiltHooks.find(h => h.id === id);
}

// ============================================================
// Constants
// ============================================================

/**
 * Category labels and icons for the hook selector
 */
export const HOOK_CATEGORIES: Record<
  PrebuiltHookCategory,
  { label: string; icon: keyof typeof Icons; description: string }
> = {
  "data-transform": {
    label: "Data Transform",
    icon: "RefreshCw",
    description: "Modify document data before saving",
  },
  validation: {
    label: "Validation",
    icon: "Shield",
    description: "Validate data before operations",
  },
  notification: {
    label: "Notification",
    icon: "Bell",
    description: "Send notifications on changes",
  },
  audit: {
    label: "Audit",
    icon: "Clipboard",
    description: "Track who and when changes occurred",
  },
};

/**
 * Hook type labels
 */
export const HOOK_TYPE_LABELS: Record<string, string> = {
  beforeChange: "Before Create/Update",
  afterChange: "After Create/Update",
  beforeCreate: "Before Create",
  afterCreate: "After Create",
  beforeUpdate: "Before Update",
  afterUpdate: "After Update",
  beforeDelete: "Before Delete",
  afterDelete: "After Delete",
  beforeRead: "Before Read",
  afterRead: "After Read",
};

// ============================================================
// Utility Functions
// ============================================================

/**
 * Generate a unique ID for a hook instance
 */
export function generateHookInstanceId(): string {
  return `hook_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

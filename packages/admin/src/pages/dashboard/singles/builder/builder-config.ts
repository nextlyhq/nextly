// Why: page-local config that drives the new shared schema-builder
// components for the Single builder. Per the per-kind audit:
// - Singles have NO plural (singletons by definition).
// - Singles HAVE slug (used for the public route).
// - Advanced has Status + i18n placeholder. NO useAsTitle (only one row),
//   NO timestamps (Singles have updatedAt only, managed automatically),
//   Advanced tab; code-first admin.order still works, and admin.group is
//   the Content menu group row in Basics.
// - Hooks button visible (Singles support hooks).
// - Schema-change preview disabled per audit — Singles update via the
//   direct mutation path; the new BuilderToolbar's Save schema button
//   triggers saveSettings directly.
// - No excluded picker types.
import type { BuilderConfig } from "@admin/components/features/schema-builder/builder-config";

export const SINGLE_BUILDER_CONFIG: BuilderConfig = {
  kind: "single",
  basicsFields: [
    "singularName",
    "slug",
    "description",
    "icon",
    "group",
    "startingField",
  ],
  // showSystemFields added in PR B so singles can also surface the toggle.
  advancedFields: [
    "status",
    // The review workflow it names, right after the Status switch it needs.
    "workflow",
    "i18n",
    "versions",
    "revalidate",
    // Webhook recording (mirrors the collection builder). On by default; an
    // explicit opt-out keeps this single's writes out of the outbox and every
    // delivery.
    "webhooks",
    "showSystemFields",
  ],
  toolbar: { previewSchemaChange: false },
  picker: {},
};

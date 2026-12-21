/**
 * UI-schema field-type allowlist for the admin schema builder.
 *
 * Every save goes through the server, which writes the committable
 * `ui-schema.json` with the migration. This module owns the canonical field-type
 * set the picker shares with the package zod schema.
 *
 * @module lib/builder/ui-schema-mode
 * @since v0.0.3-alpha
 */

/**
 * Field types supported by `ui-schema.json`. Mirrors the package
 * `UI_FIELD_TYPES` in packages/nextly/src/schemas/_zod/ui-schema.ts — keep the
 * two lists in lockstep (the package zod is the source of truth; a UI field of
 * any of these round-trips through `getColumnDescriptor` with no translation).
 */
export const UI_SCHEMA_FIELD_TYPES = [
  // original v1 subset
  "text",
  "textarea",
  "richText",
  "number",
  "checkbox",
  "date",
  "select",
  "relationship",
  "upload",
  // widened to the full canonical set
  "email",
  "password",
  "code",
  "radio",
  "repeater",
  "group",
  "component",
  "json",
  "chips",
  // One icon, stored as its id.
  "icon",
  // A page built from blocks.
  "blocks",
] as const;

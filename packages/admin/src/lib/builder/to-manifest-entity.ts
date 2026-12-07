/**
 * Map builder output (FieldDefinition[] + settings) → a `ui-schema.json`
 * collection entity (spec §4.12). The field `type` is recorded verbatim,
 * including plugin-contributed field types: the manifest Zod accepts plugin
 * slugs and the CLI column classifier resolves them via the field-type
 * registry, so the real type round-trips to production.
 * The per-field mapping is shared by the collection/single/component mappers via
 * `mapBuilderFieldToManifest`.
 *
 * @module lib/builder/to-manifest-entity
 * @since v0.0.3-alpha (Plan D4)
 */
import { applyCarriedOptions } from "./field-transformers";
import type { UiSchemaFieldType } from "./ui-schema-mode";

/** Validation shape carried by builder fields (superset of FieldDefinition's). */
export interface BuilderFieldValidationInput {
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  minRows?: number;
  maxRows?: number;
  pattern?: string;
  message?: string;
}

/** Per-field admin options carried by builder fields. */
export interface BuilderFieldAdminInput {
  width?: string;
  position?: "sidebar";
  readOnly?: boolean;
  hidden?: boolean;
  description?: string;
  placeholder?: string;
  hideGutter?: boolean;
  allowCreate?: boolean;
  condition?: Record<string, unknown>;
}

/**
 * The full slice of the builder's FieldDefinition the manifest preserves.
 * Structurally a superset of `FieldDefinition` (so the edit pages can pass
 * `FieldDefinition[]` straight through) — every property here round-trips
 * losslessly into `ui-schema.json`.
 */
export interface BuilderFieldInput {
  name: string;
  type: string;
  label?: string;
  required?: boolean;
  unique?: boolean;
  index?: boolean;
  localized?: boolean;
  relationTo?: string | string[];
  hasMany?: boolean;
  options?: Array<{ id?: string; label: string; value: string }>;
  defaultValue?: unknown;
  validation?: BuilderFieldValidationInput;
  admin?: BuilderFieldAdminInput;
  maxDepth?: number;
  allowCreate?: boolean;
  allowEdit?: boolean;
  isSortable?: boolean;
  relationshipFilter?: { field: string; equals: string };
  mimeTypes?: string;
  maxFileSize?: number;
  labels?: { singular?: string; plural?: string };
  /** A blocks field's accepted block names and document kinds. */
  blocks?: { allow?: string[]; kinds?: string[] };
  initCollapsed?: boolean;
  rowLabelField?: string;
  component?: string;
  components?: string[];
  repeatable?: boolean;
  /** Nested fields for container types (repeater/group/component). */
  fields?: BuilderFieldInput[];
  /**
   * Options declared by the field's own type. Open-ended because a
   * plugin-contributed type names them, so they are carried rather than
   * modelled.
   */
  pluginOptions?: Record<string, unknown>;
}

export interface BuilderSettingsInput {
  singularName?: string;
  pluralName?: string;
  /** The entity's own help text, distinct from a field's description. */
  description?: string;
  status?: boolean;
  /** i18n: collection has translatable fields (companion `_locales` table). */
  localized?: boolean;
  /** Whether every save is recorded as a restorable version. */
  versions?: boolean;
  /** Durable versions kept per document. `false` = unlimited, a number = keep
   *  that many, undefined = the default (50). Ignored when `versions` is off. */
  versionsMaxPerDoc?: number | false;
  /** Whether writes bust cache tags. Defaults on; false opts out. */
  revalidate?: boolean;
  /** Whether writes are recorded to the webhook outbox. Defaults on; false opts out. */
  webhooks?: boolean;
  /** The review workflow it names, by slug; absent for none. */
  workflow?: string;
  /** Whether its history keeps drafts: said only where it does. */
  drafts?: boolean;
  useAsTitle?: string;
  defaultColumns?: string[];
  group?: string;
}

export interface EntityToManifestArgs {
  slug: string;
  settings: BuilderSettingsInput;
  fields: BuilderFieldInput[];
}

/** Back-compat alias for the collection mapper's args. */
export type CollectionToManifestArgs = EntityToManifestArgs;

/** A ui-schema field (mirrors the package's UiSchemaField / FieldNode shape). */
export interface ManifestField {
  name: string;
  // A canonical ui-schema type OR a plugin-contributed field type slug. `string
  // & {}` widens the union while preserving autocomplete for canonical types.
  type: UiSchemaFieldType | (string & {});
  label?: string;
  required?: boolean;
  unique?: boolean;
  index?: boolean;
  localized?: boolean;
  relationTo?: string | string[];
  hasMany?: boolean;
  options?: Array<{ id?: string; label: string; value: string }>;
  defaultValue?: unknown;
  validation?: BuilderFieldValidationInput;
  admin?: BuilderFieldAdminInput;
  maxDepth?: number;
  allowCreate?: boolean;
  allowEdit?: boolean;
  isSortable?: boolean;
  relationshipFilter?: { field: string; equals: string };
  mimeTypes?: string;
  maxFileSize?: number;
  labels?: { singular?: string; plural?: string };
  /** A blocks field's accepted block names and document kinds. */
  blocks?: { allow?: string[]; kinds?: string[] };
  initCollapsed?: boolean;
  rowLabelField?: string;
  component?: string;
  components?: string[];
  repeatable?: boolean;
  fields?: ManifestField[];
}

/** A ui-schema entity (matches the package's UiSchemaEntity shape). */
export interface ManifestEntity {
  slug: string;
  labels?: { singular: string; plural: string };
  /**
   * The entity's own help text.
   *
   * Carried so the description reaches a database the manifest is replayed
   * against, where the Builder's local row does not exist. The upsert omits
   * the column when a manifest carries none, so this SUPPLIES the value rather
   * than protecting it — the standing limitation being that a cleared
   * description cannot propagate through a migration.
   */
  description?: string;
  admin?: { useAsTitle?: string; defaultColumns?: string[]; group?: string };
  status?: boolean;
  /** i18n: collection has translatable fields. */
  localized?: boolean;
  /** Whether every save is recorded as a restorable version. */
  versions?: boolean;
  /** Durable versions kept per document. `false` = unlimited, a number = keep
   *  that many, undefined = the default (50). Ignored when `versions` is off. */
  versionsMaxPerDoc?: number | false;
  /** Whether writes bust cache tags. Defaults on; false opts out. */
  revalidate?: boolean;
  /** Whether writes are recorded to the webhook outbox. Defaults on; false opts out. */
  webhooks?: boolean;
  /**
   * The review workflow a collection or Single names, by slug; absent for none. Its stages stay
   * in code; start-up judges the name.
   */
  workflow?: string;
  /**
   * Whether drafts are kept within the history `versions` turns on: a workflow turns them on,
   * and they stay on once it is removed, until `versions` is turned off. Absent for none.
   */
  drafts?: boolean;
  fields: ManifestField[];
}

/** Scalar/object props copied verbatim from a builder field to the manifest. */
const PASSTHROUGH_KEYS = [
  "label",
  "required",
  "unique",
  "index",
  "localized",
  "relationTo",
  "hasMany",
  "options",
  "defaultValue",
  "validation",
  "admin",
  "maxDepth",
  "allowCreate",
  "allowEdit",
  "isSortable",
  "relationshipFilter",
  "mimeTypes",
  "maxFileSize",
  "labels",
  // A blocks field's policy: which registered blocks and document kinds it
  // accepts. Dropped here, an unrelated schema save would widen the field.
  "blocks",
  "initCollapsed",
  "rowLabelField",
  "component",
  "components",
  "repeatable",
] as const;

/**
 * Map one builder field → a ui-schema manifest field. Forwards every property
 * losslessly (a `relationTo` array stays an array — no truncation). Recursive
 * for container types (repeater/group/component) that carry nested `fields`.
 * Shared by every entity mapper so the field translation stays in one place.
 */
export function mapBuilderFieldToManifest(f: BuilderFieldInput): ManifestField {
  // Record the field type verbatim — including plugin-contributed field types.
  // The manifest Zod accepts plugin slugs and the CLI column classifier resolves
  // them via the field-type registry, so the real type round-trips to
  // production. The field picker prevents typos.
  const out: ManifestField = {
    name: f.name,
    type: f.type,
  };
  const sink = out as unknown as Record<string, unknown>;
  for (const key of PASSTHROUGH_KEYS) {
    if (f[key] !== undefined) {
      sink[key] = f[key];
    }
  }
  if (f.fields !== undefined) {
    out.fields = f.fields.map(mapBuilderFieldToManifest);
  }
  // A plugin field type names its own options, so no fixed allowlist can carry
  // them. Applied last, leaving every modelled key above authoritative.
  applyCarriedOptions(out, f.pluginOptions);
  return out;
}

/** Apply the shared admin/status settings onto an entity in place. */
export function applyCommonSettings(
  entity: ManifestEntity,
  settings: BuilderSettingsInput
): void {
  const {
    description,
    useAsTitle,
    defaultColumns,
    group,
    status,
    localized,
    versions,
    versionsMaxPerDoc,
    revalidate,
    webhooks,
    workflow,
    drafts,
  } = settings;
  const admin: NonNullable<ManifestEntity["admin"]> = {};
  if (useAsTitle) admin.useAsTitle = useAsTitle;
  if (defaultColumns && defaultColumns.length > 0) {
    admin.defaultColumns = defaultColumns;
  }
  if (group) admin.group = group;
  if (Object.keys(admin).length > 0) entity.admin = admin;
  // 🔴 Carried so the description reaches a database the manifest is replayed
  // against. The upsert omits the column when a manifest carries none, so a
  // partial projection leaves the stored value alone rather than erasing it;
  // this supplies the value, it does not protect it.
  if (description !== undefined) entity.description = description;
  if (status !== undefined) entity.status = status;
  if (localized !== undefined) entity.localized = localized;
  if (versions !== undefined) entity.versions = versions;
  if (versionsMaxPerDoc !== undefined) {
    entity.versionsMaxPerDoc = versionsMaxPerDoc;
  }
  if (revalidate !== undefined) entity.revalidate = revalidate;
  if (webhooks !== undefined) entity.webhooks = webhooks;
  if (workflow !== undefined) entity.workflow = workflow;
  if (drafts !== undefined) entity.drafts = drafts;
}

export function collectionToManifestEntity(
  args: CollectionToManifestArgs
): ManifestEntity {
  const entity: ManifestEntity = {
    slug: args.slug,
    fields: args.fields.map(mapBuilderFieldToManifest),
  };
  const { singularName, pluralName } = args.settings;
  if (singularName && pluralName) {
    entity.labels = { singular: singularName, plural: pluralName };
  }
  applyCommonSettings(entity, args.settings);
  return entity;
}

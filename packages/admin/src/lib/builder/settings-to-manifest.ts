/**
 * Map the builder's settings snapshot (`BuilderSettingsValues`) → a complete
 * `ui-schema.json` `ManifestEntity`. The single chokepoint every builder page
 * uses from BOTH its save paths (field-change + settings-only), so no setting
 * can be dropped on the way to ui-schema.json.
 *
 * ## Why "complete" is the whole job
 *
 * 🔴 The dev-schema endpoint FULL-REPLACES the entity it is given, by slug, and
 * says so: a shallow merge would make unsetting impossible, since an omitted key
 * would silently retain the old value. That contract names this module as the
 * caller it trusts to "send a COMPLETE entity". A projection that forgets a key
 * therefore does not merely fail to write it — it ERASES whatever a previous
 * write put there.
 *
 * It had already happened. `versionsMaxPerDoc` was projected by both create
 * paths and by neither edit path, so choosing "keep 10 versions" on a new
 * collection wrote the retention into ui-schema.json, and the next edit of that
 * collection — a renamed label, one added field — replaced the entity without it
 * and the retention was gone from the file.
 *
 * That is why the projection below is not a hand-written list per call site. It
 * is derived from `BuilderSettingsValues` through a TOTAL map, so adding a
 * setting does not compile until somebody has said whether the manifest carries
 * it. The old shape needed six places to each remember every key; four of them
 * were written inline at the call site, and each forgot a different one.
 *
 * @module lib/builder/settings-to-manifest
 */
import type { BuilderSettingsValues } from "../../components/features/schema-builder";

import type { SettingChange } from "./settings-changes";
import {
  collectionToManifestEntity,
  type BuilderFieldInput,
  type BuilderSettingsInput,
  type ManifestEntity,
} from "./to-manifest-entity";
import { fieldGroupToManifestEntity } from "./to-manifest-entity-field-group";
import { singleToManifestEntity } from "./to-manifest-entity-single";

/**
 * Every builder setting, and whether the manifest carries it.
 *
 * 🔴 A TOTAL map over `BuilderSettingsValues`, and that is the mechanism rather
 * than documentation of one: adding a setting makes this object literal miss a
 * property, which does not compile. The alternative — a function that reads the
 * keys it happens to remember — is what produced a create path and an edit path
 * that disagreed about `versionsMaxPerDoc` in opposite directions.
 *
 * The technique is not invented here. `settings-changes.ts`, one file away,
 * enforces exactly this over the same type: a new setting that no comparison
 * reads would be saved without being counted as a pending change or shown in
 * the review, "a failure that looks like nothing happening at all". That guard
 * is why a new setting reaches the pending count; this one is why it also
 * reaches the file the save writes.
 *
 * `false` means the manifest does not carry it, with the reason beside it. It
 * never means "not got round to yet"; a setting that ought to travel and cannot
 * belongs in a finding, not in a silent `false`.
 */
export type ManifestEntityKind = "collection" | "single" | "component";

const EVERY_KIND: readonly ManifestEntityKind[] = [
  "collection",
  "single",
  "component",
];

/** The two kinds that own entries, and so have a lifecycle of their own. */
const ENTRY_KINDS: readonly ManifestEntityKind[] = ["collection", "single"];

const CARRIED_BY_THE_MANIFEST: {
  readonly [K in keyof Required<BuilderSettingsValues>]: readonly ManifestEntityKind[];
} = {
  // Create-only and never persisted: it decides what the create call seeds and
  // has no meaning afterwards.
  startingFieldType: [],
  // The entity's identity, not one of its settings. Passed as its own argument
  // because the manifest is keyed on it.
  slug: [],
  // `ManifestEntity.admin` carries useAsTitle, defaultColumns and group, and
  // neither of these. They reach the database through the create/update request
  // instead, so projecting them here would invent a key the schema rejects.
  icon: [],
  category: [],
  // The Content menu group, as `admin.group`, in the whole admin block the
  // entity projections build (`wholeAdminBlock`).
  group: ENTRY_KINDS,

  singularName: EVERY_KIND,
  // A single and a component are one thing each; only a collection has a plural.
  pluralName: ["collection"],
  description: EVERY_KIND,
  status: EVERY_KIND,
  // Spelled `localized` on the manifest; see the projection below.
  i18n: EVERY_KIND,

  // 🔴 The four the manifest schema REFUSES on a component, each by name and
  // with its own reason: a component has no entries of its own, so version
  // history, its retention, cache revalidation and outbox recording all belong
  // to the collection or single that embeds it.
  //
  // `_zod/ui-schema.ts` rejects the KEY, not a truthy value — the test is
  // `versions !== undefined` — so an explicit `false` is refused exactly like
  // `true`. That is why this is a per-kind list and not a boolean: one shared
  // projection emitting them would leave every field-group manifest write
  // rejected while its database write succeeded, and `ui-schema.json` silently
  // stale behind a warning toast.
  versions: ENTRY_KINDS,
  versionsMaxPerDoc: ENTRY_KINDS,
  revalidate: ENTRY_KINDS,
  webhooks: ENTRY_KINDS,
  // The review workflow is the server's to write: its Builder save names it in the file (and the
  // drafts it keeps), and a write without the key keeps what it stored. Rebuilt here from the
  // page's settings it could be stale, and this full replace would write the stale value.
  workflow: [],
};

/** The settings keys the manifest carries for one kind, derived not restated. */
export function manifestSettingKeys(kind: ManifestEntityKind): string[] {
  return Object.entries(CARRIED_BY_THE_MANIFEST)
    .filter(([, kinds]) => kinds.includes(kind))
    .map(([key]) => key)
    .sort();
}

/**
 * The builder's settings as the manifest spells them.
 *
 * Two renames happen here and nowhere else. `i18n` is the toggle's name in the
 * form and `localized` is the manifest's, and `revalidate`/`webhooks` default ON
 * — so only an explicit `false` opts an entity out, and `undefined` must not be
 * allowed to read as "off".
 *
 * 🔴 The description is normalised HERE rather than at a call site, because the
 * create request and the manifest describe the same entity and one of them was
 * normalising while the others passed the raw value. A whitespace-only
 * description was then stored as text in ui-schema.json while the row it mirrors
 * held NULL — two records of one field group disagreeing about whether it has a
 * description. Empty maps to `undefined`, which the entity mapper writes as an
 * absent key; that keeps the documented limitation that a CLEARED description
 * cannot propagate through a migration, rather than quietly inventing a
 * different one.
 */
export function manifestSettingsFrom(
  settings: BuilderSettingsValues,
  kind: ManifestEntityKind
): BuilderSettingsInput {
  // 🔴 `undefined`, never `false`, for a key this kind does not carry.
  // `applyCommonSettings` writes a key only when the settings object defines
  // one, and the manifest schema refuses the KEY rather than a value — so an
  // explicit `false` is rejected exactly like a `true`.
  const when = <T>(key: keyof BuilderSettingsValues, value: T) =>
    CARRIED_BY_THE_MANIFEST[key].includes(kind) ? value : undefined;

  return {
    singularName: settings.singularName,
    pluralName: when("pluralName", settings.pluralName),
    // 🔴 Empty becomes ABSENT, and only here. `applyCommonSettings` writes the
    // key only when it is defined, and `ManifestEntity.description` records the
    // standing limitation this expresses: the upsert omits the column when a
    // manifest carries none, so a CLEARED description cannot travel through a
    // migration. Writing `""` instead would not fix that — it would publish a
    // description that is the empty string, which is a different claim.
    //
    // The trim is deliberately NOT repeated here: it happens once, at the
    // settings form, so this projection and the create/update request cannot
    // disagree about a value with spaces around it.
    description: settings.description || undefined,
    group: when("group", settings.group || undefined),
    status: settings.status === true,
    localized: settings.i18n === true,
    versions: when("versions", settings.versions === true),
    versionsMaxPerDoc: when("versionsMaxPerDoc", settings.versionsMaxPerDoc),
    revalidate: when("revalidate", settings.revalidate !== false),
    webhooks: when("webhooks", settings.webhooks !== false),
  };
}

/** The presentation settings an admin block keeps from what is stored, besides its icon and group. */
const KEPT_ADMIN_KEYS = [
  "useAsTitle",
  "defaultColumns",
  "hidden",
  "order",
] as const;

/** A saved entity as a save's mirror needs it: its stored admin block and what the save changed. */
export interface SavedEntityState {
  admin: object | null | undefined;
  /** The setting changes the save made, as its review listed them. */
  changes: readonly SettingChange[];
}

/**
 * The definition's whole admin block for a collection or Single: the stored
 * presentation settings and the icon the settings hold, with the Content menu
 * group the settings hold where there is one (replacing the older
 * `sidebarGroup`), none where the save cleared it, and the stored `group` and
 * `sidebarGroup` as they were where the save left the group alone. Wherever
 * the definition is replayed the block replaces the stored one, so a partial
 * block would erase the rest (a hidden collection shown again), and a block
 * left out could not clear a group.
 */
function wholeAdminBlock(
  settings: BuilderSettingsValues,
  saved: SavedEntityState | undefined
): NonNullable<ManifestEntity["admin"]> {
  const stored = (saved?.admin ?? {}) as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const key of KEPT_ADMIN_KEYS) {
    if (stored[key] !== undefined) kept[key] = stored[key];
  }
  const groupChanged =
    saved?.changes.some(change => change.key === "group") ?? false;
  if (settings.group) {
    kept.group = settings.group;
  } else if (!groupChanged) {
    for (const key of ["group", "sidebarGroup"] as const) {
      if (stored[key] !== undefined) kept[key] = stored[key];
    }
  }
  return {
    ...(kept as NonNullable<ManifestEntity["admin"]>),
    icon: settings.icon,
  };
}

export function collectionEntityFromSettings(
  slug: string,
  settings: BuilderSettingsValues,
  fields: BuilderFieldInput[],
  /** The saved collection and what the save changed, where it is saved already. */
  saved?: SavedEntityState
): ManifestEntity {
  const entity = collectionToManifestEntity({
    slug,
    settings: manifestSettingsFrom(settings, "collection"),
    fields,
  });
  entity.admin = wholeAdminBlock(settings, saved);
  return entity;
}

export function singleEntityFromSettings(
  slug: string,
  settings: BuilderSettingsValues,
  fields: BuilderFieldInput[],
  /** The saved Single and what the save changed, where it is saved already. */
  saved?: SavedEntityState
): ManifestEntity {
  const entity = singleToManifestEntity({
    slug,
    settings: manifestSettingsFrom(settings, "single"),
    fields,
  });
  entity.admin = wholeAdminBlock(settings, saved);
  return entity;
}

/**
 * A field group's manifest entity.
 *
 * A field group has no lifecycle, no versions and no cache or webhook posture of
 * its own — it is a reusable set of fields — so the projection it shares with
 * the other two carries values those keys do not apply to. It is still the SAME
 * projection: `applyCommonSettings` writes a key only when the settings object
 * defines it, and a field group's form leaves them undefined, so nothing is
 * invented here. Sharing it is what stops a field group being the one entity
 * that forgets `description` again.
 */
export function fieldGroupEntityFromSettings(
  slug: string,
  settings: BuilderSettingsValues,
  fields: BuilderFieldInput[]
): ManifestEntity {
  return fieldGroupToManifestEntity({
    slug,
    settings: manifestSettingsFrom(settings, "component"),
    fields,
  });
}

"use client";

/**
 * Collection Builder — Edit Page
 *
 * Loads a collection, maps it onto the shared builder state, and owns the save
 * pipeline: preview the schema change, branch on its classification, apply, and
 * mirror the result into the committable ui-schema.json.
 *
 * Everything the three builder kinds draw identically — the toolbar, the field
 * list and its drag context, the overlays, the schema-change confirmation —
 * comes from BuilderPageLayout. What is here is what a collection does
 * differently: its settings shape, its API, and its copy.
 *
 * Code-first preservation: locked collections render the page in readOnly
 * mode (formerly redirected to the listing). Devs can now visually
 * inspect the schema; every editing affordance is disabled.
 */

import { zodResolver } from "@hookform/resolvers/zod";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { z } from "zod";

import {
  BuilderErrorScreen,
  BuilderLoadingScreen,
  BuilderNotFoundScreen,
  BuilderPageLayout,
  BuilderSchemaChangeDialogs,
  SchemaBuilderSlots,
  type ActiveOverlay,
  type BuilderSettingsValues,
} from "@admin/components/features/schema-builder";
import {
  needsMenuForGroup,
  savedContentMenuGroup,
} from "@admin/components/features/schema-builder/builder-settings-modal/ContentMenuGroupField";
import {
  keepsDrafts,
  namedWorkflowOf,
} from "@admin/components/features/schema-builder/builder-settings-modal/workflow-choice";
import { WorkflowFallbackNotice } from "@admin/components/features/schema-builder/builder-settings-modal/WorkflowFallbackNotice";
import { checkAddressAgain } from "@admin/components/features/schema-builder/new-entity/useAddressCheck";
import { toast } from "@admin/components/ui";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import {
  useCollection,
  useCreateCollection,
  useUpdateCollection,
} from "@admin/hooks/queries";
import { useContentMenuCollections } from "@admin/hooks/queries/useContentMenu";
import { useBuilderEntityState } from "@admin/hooks/useBuilderEntityState";
import { useBuilderFieldActions } from "@admin/hooks/useBuilderFieldActions";
import { useBuilderSettingsChange } from "@admin/hooks/useBuilderSettingsChange";
import { useDocumentTitle } from "@admin/hooks/useDocumentTitle";
import { useFieldBuilder } from "@admin/hooks/useFieldBuilder";
import {
  useDiscardLetsGoOwned,
  useFieldGroupsFirst,
} from "@admin/hooks/useFieldGroupsFirst";
import { useSchemaChangeConfirmation } from "@admin/hooks/useSchemaChangeConfirmation";
import {
  displayLabel,
  mirrorSchemaFile,
  useSchemaSave,
} from "@admin/hooks/useSchemaSave";
import {
  type SettingsWriteHandlers,
  useSettingsBeforeApply,
} from "@admin/hooks/useSettingsBeforeApply";
import { useUnsavedDiscard } from "@admin/hooks/useUnsavedDiscard";
import { createPreview } from "@admin/lib/builder/create-preview";
import { collectionCreatePayload } from "@admin/lib/builder/create-request";
import { draftMovesOf } from "@admin/lib/builder/draft-moves";
import { draftRenamesOf } from "@admin/lib/builder/rename-answers";
import { collectionEntityFromSettings } from "@admin/lib/builder/settings-to-manifest";
import { hasPageBuilderField } from "@admin/lib/builder/starting-field";
import {
  removeUnsavedEntity,
  type UnsavedEntity,
  useUnsavedEntity,
} from "@admin/lib/builder/unsaved-entities";
import { collectionSettingsUpdate } from "@admin/lib/builder/update-request";
import { COLLECTION_BUILDER_CONFIG } from "@admin/pages/dashboard/collections/builder/builder-config";
import { schemaApi } from "@admin/services/schemaApi";
import { schemaFileApi } from "@admin/services/schemaFileApi";
// Two import statements are intentional. With isolatedModules + esbuild,
// merging these into a single `import { type FieldDefinition,
// getCollectionFields }` block has historically been collapsed by
// prettier into both being type-only, which strips getCollectionFields
// at runtime (it's a function, not a type). See main's ce29d67.
import type { Collection, FieldDefinition } from "@admin/types/collection";
import { getCollectionFields } from "@admin/types/collection";

const collectionFormSchema = z.object({
  singularName: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(255, "Name is too long"),
  pluralName: z.string().trim().max(255, "Plural name is too long").optional(),
});

type FormData = z.infer<typeof collectionFormSchema>;

/**
 * The names a collection displays under. Both fall back through `label`, which
 * is what rows written before the labels block carry, and the singular falls
 * back once more to the machine name so a row can never render nameless.
 */
function collectionLabels(collection: Collection): {
  singular: string;
  plural: string;
} {
  return {
    singular:
      collection.labels?.singular || collection.label || collection.name || "",
    plural: collection.labels?.plural || collection.label || "",
  };
}

/**
 * The settings a loaded collection opens the builder with.
 *
 * Several switches read "on unless explicitly turned off": the registry stores
 * a resolved config, so an absent opt-out and a null config both mean the
 * default is in force, and only an explicit `false` turns the switch off.
 */
function collectionSettings(
  collection: Collection,
  slug: string | undefined,
  menu: readonly { slug?: unknown; admin?: unknown }[] | undefined
): BuilderSettingsValues {
  const { singular, plural } = collectionLabels(collection);
  return {
    singularName: singular,
    pluralName: plural,
    slug: slug ?? "",
    description: collection.description || "",
    icon: collection.admin?.icon || "Database",
    // The Content menu group as the menu shows it, an older `sidebarGroup`
    // included, so a save writes back the group it showed.
    group: savedContentMenuGroup(collection.admin, slug ?? "", menu),
    // The Draft/Published flag; false for collections written before the
    // column existed. `admin.order` is deliberately absent: the server still
    // honours it from code-first config, and round-tripping it through this
    // modal would let a settings save wipe it.
    status: collection.status === true,
    i18n: (collection as { localized?: boolean }).localized === true,
    versions:
      (collection as { versions?: { enabled?: boolean } | null }).versions
        ?.enabled === true,
    // Retention always carries the effective count (`false` = unlimited), so
    // a config left at the framework default reads back as its concrete number.
    versionsMaxPerDoc: (
      collection as {
        versions?: { maxPerDoc?: number | false } | null;
      }
    ).versions?.maxPerDoc,
    revalidate: collection.revalidate?.disable !== true,
    webhooks: collection.webhooks?.record !== false,
    // The review workflow its definition names, kept while it falls back.
    workflow: namedWorkflowOf(collection),
  };
}

/**
 * A collection created in the dialog and not saved yet, in the shape the page
 * loads a saved one in. Its id marks it as unsaved, so once its save brings
 * the server's collection back under a real id the editor loads that afresh.
 */
function unsavedCollection(entity: UnsavedEntity): Collection {
  const { settings } = entity;
  return {
    // The token, not the address: it is kept when the address moves, so
    // the editor knows the entity as the same one under its new address.
    id: `unsaved:collection:${entity.token}`,
    name: entity.address,
    slug: entity.address,
    label: settings.pluralName || settings.singularName,
    labels: {
      singular: settings.singularName,
      plural: settings.pluralName || settings.singularName,
    },
    tableName: "",
    source: "ui",
    fields: entity.fields,
  };
}

interface CollectionBuilderEditPageProps {
  params?: { slug?: string };
}

// Over the thresholds, and further over before the shared units were
// extracted: cyclomatic 38 / cognitive 50 / CRAP 350 across 831 lines, against
// 14 / 19 / 56 now. A rewrite re-attributes the finding it inherited.
// fallow-ignore-next-line complexity
export default function CollectionBuilderEditPage({
  params,
}: CollectionBuilderEditPageProps): React.ReactElement {
  const slug = params?.slug;
  // A collection created in the dialog waits in this tab until its first
  // save; the server has nothing under its address to read.
  const unsaved = useUnsavedEntity("collection", slug ?? "");
  const {
    data: savedCollection,
    isLoading,
    error,
  } = useCollection(unsaved ? undefined : slug);
  const collection = useMemo(
    () => (unsaved ? unsavedCollection(unsaved) : savedCollection),
    [unsaved, savedCollection]
  );
  // The tab names the collection being edited, by the name it is listed under.
  const listedAs = collection ? collectionLabels(collection) : undefined;
  // A collection grouped by the older `sidebarGroup` opens its settings with the
  // group the server resolves for its row in the Content menu's answer, so it
  // waits for that answer (usually read already, by the sidebar). Where the
  // answer fails, it opens with no group and a save leaves the older setting
  // as it is.
  const contentMenu = useContentMenuCollections();
  const groupReadable =
    !collection ||
    !needsMenuForGroup(collection.admin) ||
    contentMenu.data !== undefined ||
    contentMenu.isError;
  useDocumentTitle(listedAs?.plural || listedAs?.singular);

  const builder = useFieldBuilder<FormData>({
    resolver: zodResolver(collectionFormSchema),
    defaultValues: { singularName: "", pluralName: "" },
  });
  const { handleDuplicateField, getValidatedFields } = useBuilderFieldActions(
    builder,
    "collection"
  );

  const [active, setActive] = useState<ActiveOverlay>({ kind: "none" });
  const confirmation = useSchemaChangeConfirmation();

  const { mutate: updateCollection, isPending: isUpdating } =
    useUpdateCollection();
  const { mutateAsync: createCollection, isPending: isCreating } =
    useCreateCollection();
  const isSaving = isUpdating || isCreating;

  const {
    settings,
    setSettings,
    isInitialized,
    unsavedCount,
    pending,
    savedFieldIds,
    pinFields,
    pinSettings,
    moveAddress,
  } = useBuilderEntityState({
    kind: "collection",
    entity: groupReadable ? collection : undefined,
    builder,
    toFields: getCollectionFields,
    // An unsaved collection opens with what the dialog set.
    toSettings: loaded =>
      unsaved?.settings ?? collectionSettings(loaded, slug, contentMenu.data),
    onLoad: loaded => {
      const { singular, plural } = collectionLabels(loaded);
      builder.form.reset({ singularName: singular, pluralName: plural });
    },
    // `id` rather than `slug`, which is optional on a collection; the two are
    // equally stable and only one is guaranteed present.
    identity: loaded => loaded.id,
    unsaved: unsaved !== undefined,
  });

  // A change of the settings is a step; an unsaved collection's address
  // moves it at once, outside the history.
  const { onSettingsChange, unsavedAddress, saveHeld } =
    useBuilderSettingsChange({
      kind: "collection",
      unsaved,
      settings,
      setSettings,
      moveAddress,
      busy: confirmation.isBusy,
      editRoute: address =>
        buildRoute(ROUTES.BUILDER_COLLECTIONS_EDIT, { slug: address }),
    });

  const isLocked = collection?.locked === true;
  // Resolved once: the save hook refuses outright without a slug, so the
  // fallback below is only ever satisfying the type.
  const entitySlug = slug ?? "";
  // The field groups not saved yet that this save creates first, and the ones this editor's
  // picker made, which its save, Discard all and leave let go or release.
  const groupsFirst = useFieldGroupsFirst("collection", slug, builder.fields);
  const localized = settings?.i18n === true;
  // The pending Draft/Published toggle rides with the fields, as `localized` does, so the save
  // refuses a field taking one of the lifecycle's names in the save that turns it on.
  const drafts = settings?.status === true;

  // The settings write of a save that applies fields, without them: made after the apply, or
  // before it (`useSettingsBeforeApply`). The baseline moves only once the write lands; clearing
  // it first would show a clean form over a registry that still holds the old settings, with no
  // way to retry.
  // Wired as each kind's Builder page wires its settings write, to its own service: the calls
  // read alike by design, as the pages do.
  // fallow-ignore-next-line code-duplication
  const writeSettings = useCallback(
    (handlers: SettingsWriteHandlers) => {
      if (!slug || !settings) return handlers.onSuccess();
      updateCollection(
        {
          collectionName: slug,
          updates: collectionSettingsUpdate(settings, pending.settingChanges),
        },
        {
          onSuccess: () => {
            pinSettings(settings);
            handlers.onSuccess();
          },
          onError: handlers.onError,
        }
      );
    },
    [slug, settings, updateCollection, pinSettings, pending.settingChanges]
  );
  // Where the stored workflow fell back, a save changing what the apply is judged with as stored
  // (the workflow, or the switches its drafts need) writes the settings first
  // (`useSettingsBeforeApply`).
  const { beforeApply, afterApply } = useSettingsBeforeApply({
    fellBack: Boolean(collection?.workflowFallback),
    settingChanges: pending.settingChanges,
    workflowAfter: settings?.workflow,
    write: writeSettings,
  });

  // The schema landed. The apply carries fields only, so a save that also
  // changed the settings would otherwise clear the dirty badge while the
  // registry still held the old values — they are persisted here, WITHOUT
  // `fields`, so no second migration is generated for a schema already applied.
  const onSchemaApplied = useCallback(
    async (fieldDefinitions: FieldDefinition[]) => {
      if (!slug) return;
      pinFields();
      if (!settings) return;

      // The settings the apply does not carry, unless they were written before it; the mirror
      // waits for them, as it keeps the workflow the file holds.
      await afterApply();

      await mirrorSchemaFile(
        () =>
          schemaFileApi.writeCollection(
            collectionEntityFromSettings(slug, settings, fieldDefinitions, {
              admin: collection?.admin,
              changes: pending.settingChanges,
            })
          ),
        "Schema applied to the database"
      );
    },
    [slug, settings, pinFields, afterApply, collection, pending.settingChanges]
  );

  // Save settings and labels (no schema changes path). Stored hooks are not
  // sent: the Builder shows them read-only, and an update without `hooks`
  // leaves the stored list exactly as it is, where re-sending what was loaded
  // could drop a hook this admin does not know or renumber their run order.
  const saveSettingsOnly = useCallback(
    (fieldDefinitions: FieldDefinition[]) => {
      if (!slug || !settings) return;
      updateCollection(
        {
          collectionName: slug,
          // The settings as both saves send them, with the fields. Stored hooks are not sent
          // (see above), and group and order never are.
          updates: {
            ...collectionSettingsUpdate(settings, pending.settingChanges),
            fields: fieldDefinitions,
          },
        },
        {
          onSuccess: () => {
            toast.success("Collection updated");
            // Reset the settings dirty baseline so the Save button
            // disables again immediately after a successful save.
            pinSettings(settings);
            // Landed: the groups this editor's picker made that no field uses go.
            groupsFirst.letGoUnused();
            pinFields();
            // Mirror the settings change (notably Draft/Published) into the
            // committable ui-schema.json. Not awaited: the mutation callback
            // stays synchronous, and the mirror is best-effort anyway.
            void mirrorSchemaFile(
              () =>
                schemaFileApi.writeCollection(
                  collectionEntityFromSettings(
                    slug,
                    settings,
                    fieldDefinitions,
                    {
                      admin: collection?.admin,
                      changes: pending.settingChanges,
                    }
                  )
                ),
              "Collection updated"
            );
          },
          onError: err => {
            const errorObj = err as { message?: string };
            toast.error(
              errorObj?.message ||
                "An unexpected error occurred while updating the collection."
            );
          },
        }
      );
    },
    [
      slug,
      settings,
      updateCollection,
      pinFields,
      pinSettings,
      groupsFirst,
      pending.settingChanges,
      collection,
    ]
  );

  // The first save of an unsaved collection is its create: reviewed from the
  // fields it will be created with, its address checked once more (another
  // tab may have saved one under it), then created with every field and
  // setting. A refusal at either step creates nothing and keeps it unsaved.
  const createUnsaved = useCallback(
    async (fields: FieldDefinition[]) => {
      if (!settings) return { success: false };
      const refused = await checkAddressAgain("collection", entitySlug);
      if (refused !== null) return { success: false, message: refused };
      await createCollection(
        collectionCreatePayload(entitySlug, settings, fields)
      );
      return { success: true };
    },
    [settings, entitySlug, createCollection]
  );

  // Created: the file mirror follows the create, as a saved collection's
  // follows its apply, and this tab lets the unsaved collection go, so the
  // editor reads the server's from now on.
  const onCreated = useCallback(
    async (fieldDefinitions: FieldDefinition[]) => {
      if (!settings) return;
      await mirrorSchemaFile(
        () =>
          schemaFileApi.writeCollection(
            collectionEntityFromSettings(entitySlug, settings, fieldDefinitions)
          ),
        "Collection created"
      );
      removeUnsavedEntity("collection", entitySlug);
    },
    [settings, entitySlug]
  );

  // i18n: preview and apply carry the same toggle, so the resolutions the user
  // is asked for match the DDL that actually runs.
  const schemaSave = useSchemaSave({
    slug,
    missingSlugMessage: "Collection slug is missing",
    // Wired as each kind's Builder page wires the one save hook, to its own service: the options
    // read alike by design, as the pages do.
    // fallow-ignore-next-line code-duplication
    label: displayLabel(settings, entitySlug),
    confirmation,
    // Judged against the fields as last saved, so a draft that changes a
    // saved field's storage level is refused before it can lose values.
    getValidatedFields: () => getValidatedFields(pending.saved),
    // Its renames of saved fields are the save's to answer, as renames.
    pendingChanges: pending.changes,
    preview: (fields, hints) =>
      unsaved
        ? Promise.resolve(createPreview(fields))
        : schemaApi.preview(entitySlug, fields, localized, drafts, hints),
    apply: async (
      fields,
      version,
      resolutions,
      renames,
      acknowledged,
      hints,
      confirmed
    ) => {
      if (unsaved) return createUnsaved(fields);
      await beforeApply();
      return schemaApi.apply(
        entitySlug,
        fields,
        version,
        resolutions,
        renames,
        localized,
        drafts,
        acknowledged,
        confirmed,
        hints
      );
    },
    onNoChanges: saveSettingsOnly,
    onApplied: unsaved ? onCreated : onSchemaApplied,
    previewedWith: { localized },
    // Each changed setting is reviewed with the save, and a save of the
    // settings alone is reviewed too.
    settingChanges: pending.settingChanges,
    fieldGroupsFirst: groupsFirst.fieldGroupsFirst,
  });

  // Discard all on an unsaved collection discards the collection itself: it
  // leaves this tab, and the editor returns to the list.
  const pendingChanges = useDiscardLetsGoOwned(
    useUnsavedDiscard(
      pending,
      unsaved !== undefined,
      "collection",
      entitySlug,
      ROUTES.BUILDER_COLLECTIONS
    ),
    groupsFirst.letGoOwned
  );

  // ----------------------------------------------------------------
  // Loading / error guards
  // ----------------------------------------------------------------

  if (!slug) {
    return (
      <BuilderNotFoundScreen
        title="Collection not found"
        description="No collection slug was provided."
      />
    );
  }

  if (isLoading || !isInitialized) {
    return <BuilderLoadingScreen />;
  }

  if (error || !collection || !settings) {
    return <BuilderErrorScreen />;
  }

  // ----------------------------------------------------------------
  // Render
  // ----------------------------------------------------------------

  return (
    <BuilderPageLayout
      config={COLLECTION_BUILDER_CONFIG}
      builder={builder}
      entitySlug={entitySlug}
      name={settings.singularName || slug}
      locked={isLocked}
      configPath={collection?.configPath}
      unsavedCount={unsavedCount}
      pending={pendingChanges}
      pageBuilderHref={
        // Once saved, an entity laid out from blocks opens in the Page Builder
        // from a new entry (a Single, from its document).
        !unsaved && hasPageBuilderField(pending.saved)
          ? buildRoute(ROUTES.COLLECTION_ENTRY_CREATE, { slug: entitySlug })
          : undefined
      }
      onDiscard={() => {
        // Left with its changes discarded: an unsaved entity goes, and the field groups its picker
        // made stay as unsaved field groups of their own, which their own editor may open.
        if (unsaved) removeUnsavedEntity("collection", entitySlug);
        groupsFirst.release();
      }}
      savedFieldIds={savedFieldIds}
      onSave={schemaSave.handleSave}
      settings={settings}
      // As the save judges names: Draft/Published on as stored, or as the pending settings turn it
      // on, since its columns stand until the save that turns it off lands.
      lifecycleEnabled={collection.status === true || drafts}
      onSettingsChange={onSettingsChange}
      unsavedAddress={unsavedAddress}
      storedHooks={collection.hooks}
      active={active}
      onActiveChange={setActive}
      onDuplicateField={handleDuplicateField}
      beforeFieldList={
        <>
          {/* Its workflow can't be used at this start: said on it, with a way to choose another. */}
          {!unsaved && collection.workflowFallback && (
            <WorkflowFallbackNotice
              where="builder"
              draftsOff={!keepsDrafts(settings)}
              fallback={collection.workflowFallback}
              name={listedAs?.plural || slug}
              onChoose={() => setActive({ kind: "settings", tab: "advanced" })}
            />
          )}
          <SchemaBuilderSlots
            fields={builder.fields}
            setFields={builder.setFields}
            disabled={isLocked}
            context="collection"
          />
        </>
      }
      isSaving={isSaving || confirmation.isBusy}
      // Save waits while an unsaved entity's new address is checked.
      saveHeld={saveHeld}
      savingLabel="Saving collection changes…"
      // A move the server refused is marked at its field.
      refusedMoves={schemaSave.refusedMoves}
    >
      <BuilderSchemaChangeDialogs
        draftRenames={draftRenamesOf(pending.changes)}
        draftMoves={draftMovesOf(pending.changes).moves}
        confirmation={confirmation}
        kind={COLLECTION_BUILDER_CONFIG.kind}
        entityName={slug}
        onConfirm={schemaSave.confirmApply}
        creating={unsaved !== undefined}
        settingChanges={schemaSave.reviewedSettingChanges}
        fieldGroupCreates={groupsFirst.creates}
      />
    </BuilderPageLayout>
  );
}

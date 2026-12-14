"use client";

/**
 * Single Builder — Edit Page
 *
 * Draws the shared builder frame (BuilderPageLayout) and owns what a Single
 * does differently: its settings shape, singleApi as the schema client, and its
 * copy. Singles run the same preview → confirm → apply pipeline as Collections.
 *
 * Locked code-first Singles render in readOnly mode (cross-cutting code-first
 * preservation requirement).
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
  useCreateSingle,
  useSingleSchema,
  useUpdateSingle,
} from "@admin/hooks/queries";
import { useContentMenuSingles } from "@admin/hooks/queries/useContentMenu";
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
import { singleCreatePayload } from "@admin/lib/builder/create-request";
import { draftMovesOf } from "@admin/lib/builder/draft-moves";
import { draftRenamesOf } from "@admin/lib/builder/rename-answers";
import { singleEntityFromSettings } from "@admin/lib/builder/settings-to-manifest";
import { hasPageBuilderField } from "@admin/lib/builder/starting-field";
import {
  removeUnsavedEntity,
  type UnsavedEntity,
  useUnsavedEntity,
} from "@admin/lib/builder/unsaved-entities";
import { singleSettingsUpdate } from "@admin/lib/builder/update-request";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import { schemaFileApi } from "@admin/services/schemaFileApi";
import { singleApi } from "@admin/services/singleApi";
import type { FieldDefinition } from "@admin/types/collection";
import type { ApiSingle } from "@admin/types/entities";

import { SINGLE_BUILDER_CONFIG } from "./builder-config";

const singleFormSchema = z.object({
  singularName: z
    .string()
    .min(1, "Name is required")
    .max(255, "Name is too long"),
});

type FormData = z.infer<typeof singleFormSchema>;

/** The name a Single displays under, falling back to its slug. */
function singleName(single: ApiSingle): string {
  return single.label || single.slug || "";
}

/**
 * The settings a loaded Single opens the builder with.
 *
 * Several switches read "on unless explicitly turned off": the registry stores
 * a resolved config, so an absent opt-out and a null config both mean the
 * default is in force, and only an explicit `false` turns the switch off.
 */
function singleSettings(
  single: ApiSingle,
  menu: readonly { slug?: unknown; admin?: unknown }[] | undefined
): BuilderSettingsValues {
  const adminBlock = (single.admin ?? {}) as Record<string, unknown>;
  return {
    singularName: singleName(single),
    slug: single.slug,
    description: single.description || "",
    icon: (adminBlock.icon as string | undefined) || "FileText",
    // The Content menu group as the menu shows it, an older `sidebarGroup`
    // included, so a save writes back the group it showed.
    group: savedContentMenuGroup(adminBlock, single.slug, menu),
    // The Draft/Published flag; false for Singles written before the column
    // existed. `admin.order` is deliberately absent: the server still honours
    // it from code-first config, and round-tripping it through this modal
    // would let a settings save wipe it.
    status: single.status === true,
    i18n: (single as { localized?: boolean }).localized === true,
    versions:
      (single as { versions?: { enabled?: boolean } | null }).versions
        ?.enabled === true,
    // Retention always carries the effective count (`false` = unlimited), so
    // a config left at the framework default reads back as its concrete number.
    versionsMaxPerDoc: (
      single as { versions?: { maxPerDoc?: number | false } | null }
    ).versions?.maxPerDoc,
    revalidate: single.revalidate?.disable !== true,
    webhooks: single.webhooks?.record !== false,
    // The review workflow its definition names, kept while it falls back.
    workflow: namedWorkflowOf(single),
  };
}

/**
 * A Single created in the dialog and not saved yet, in the shape the page loads
 * a saved one in. Nothing of it is stored, so it has no table or timestamps.
 */
function unsavedSingle(entity: UnsavedEntity): ApiSingle {
  return {
    // The token, not the address: it is kept when the address moves, so
    // the editor knows the entity as the same one under its new address.
    id: `unsaved:single:${entity.token}`,
    slug: entity.address,
    label: entity.settings.singularName,
    tableName: "",
    fields: entity.fields,
    createdAt: "",
    updatedAt: "",
  };
}

interface SingleBuilderEditPageProps {
  params?: { slug?: string };
}

// Over the thresholds, and further over before the shared units were
// extracted: cyclomatic 38 / cognitive 49 / CRAP 350 across 725 lines, against
// 14 / 18 / 56 now. A rewrite re-attributes the finding it inherited.
// fallow-ignore-next-line complexity
export default function SingleBuilderEditPage({
  params,
}: SingleBuilderEditPageProps): React.ReactElement {
  const slug = params?.slug;
  // A Single created in the dialog waits in this tab until its first save;
  // the server has nothing under its address to read.
  const unsaved = useUnsavedEntity("single", slug ?? "");
  const {
    data: savedSingle,
    isLoading,
    error,
  } = useSingleSchema(unsaved ? undefined : slug);
  const single = useMemo(
    () => (unsaved ? unsavedSingle(unsaved) : savedSingle),
    [unsaved, savedSingle]
  );
  // The tab names the Single being edited once it has arrived.
  useDocumentTitle(single ? singleName(single) : undefined);
  // A Single grouped by the older `sidebarGroup` opens its settings with the
  // group the server resolves for its row in the Content menu's answer, so it
  // waits for that answer (usually read already, by the sidebar). Where the
  // answer fails, it opens with no group and a save leaves the older setting
  // as it is.
  const contentMenu = useContentMenuSingles();
  const groupReadable =
    !single ||
    !needsMenuForGroup(single.admin) ||
    contentMenu.data !== undefined ||
    contentMenu.isError;
  const addressOf = useDocumentAddress();

  const builder = useFieldBuilder<FormData>({
    resolver: zodResolver(singleFormSchema),
    defaultValues: { singularName: "" },
  });
  const { handleDuplicateField, getValidatedFields } = useBuilderFieldActions(
    builder,
    "single"
  );

  const [active, setActive] = useState<ActiveOverlay>({ kind: "none" });
  const confirmation = useSchemaChangeConfirmation();

  const { mutate: updateSingle, isPending: isUpdating } = useUpdateSingle();
  const { mutateAsync: createSingle, isPending: isCreating } =
    useCreateSingle();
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
    kind: "single",
    entity: groupReadable ? single : undefined,
    builder,
    toFields: loaded => loaded.fields ?? [],
    // An unsaved Single opens with what the dialog set.
    toSettings: loaded =>
      unsaved?.settings ?? singleSettings(loaded, contentMenu.data),
    onLoad: loaded => builder.form.reset({ singularName: singleName(loaded) }),
    // A saved Single is known by its slug, which an unsaved one shares; its
    // id tells them apart, so once saved the editor loads the server's afresh.
    identity: loaded => (unsaved ? loaded.id : loaded.slug),
    unsaved: unsaved !== undefined,
  });

  // A change of the settings is a step; an unsaved single's address
  // moves it at once, outside the history.
  const { onSettingsChange, unsavedAddress, saveHeld } =
    useBuilderSettingsChange({
      kind: "single",
      unsaved,
      settings,
      setSettings,
      moveAddress,
      busy: confirmation.isBusy,
      editRoute: address =>
        buildRoute(ROUTES.BUILDER_SINGLES_EDIT, { slug: address }),
    });

  const isLocked = single?.locked === true;
  // Resolved once: the save hook refuses outright without a slug, so the
  // fallback below is only ever satisfying the type.
  const entitySlug = slug ?? "";
  // The field groups not saved yet that this save creates first, and the ones this editor's
  // picker made, which its save, Discard all and leave let go or release.
  const groupsFirst = useFieldGroupsFirst("single", slug, builder.fields);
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
      updateSingle(
        {
          slug,
          updates: singleSettingsUpdate(settings, pending.settingChanges),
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
    [slug, settings, updateSingle, pinSettings, pending.settingChanges]
  );
  // Where the stored workflow fell back, a save changing what the apply is judged with as stored
  // (the workflow, or the switches its drafts need) writes the settings first
  // (`useSettingsBeforeApply`).
  const { beforeApply, afterApply } = useSettingsBeforeApply({
    fellBack: Boolean(single?.workflowFallback),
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
          schemaFileApi.writeSingle(
            singleEntityFromSettings(slug, settings, fieldDefinitions, {
              admin: single?.admin,
              changes: pending.settingChanges,
            })
          ),
        "Single applied to the database"
      );
    },
    [slug, settings, pinFields, afterApply, single, pending.settingChanges]
  );

  // No-schema-change path: persist labels/settings only.
  const saveSettingsOnly = useCallback(
    (fieldDefinitions: FieldDefinition[]) => {
      if (!slug || !settings) return;
      updateSingle(
        {
          slug,
          // The settings as both saves send them, with the fields. Group and order never are.
          updates: {
            ...singleSettingsUpdate(settings, pending.settingChanges),
            fields: fieldDefinitions,
          },
        },
        {
          onSuccess: () => {
            toast.success("Single updated");
            pinFields();
            // Re-pin settings baseline so the Save button disables again.
            pinSettings(settings);
            // Landed: the groups this editor's picker made that no field uses go.
            groupsFirst.letGoUnused();
            // Mirror the settings change (notably Draft/Published) into the
            // committable ui-schema.json. Not awaited: the mutation callback
            // stays synchronous, and the mirror is best-effort anyway.
            void mirrorSchemaFile(
              () =>
                schemaFileApi.writeSingle(
                  singleEntityFromSettings(slug, settings, fieldDefinitions, {
                    admin: single?.admin,
                    changes: pending.settingChanges,
                  })
                ),
              "Single updated"
            );
          },
          onError: err => {
            const errorObj = err as { message?: string };
            toast.error(
              errorObj?.message ||
                "An unexpected error occurred while updating the Single."
            );
          },
        }
      );
    },
    [
      slug,
      settings,
      updateSingle,
      pinFields,
      pinSettings,
      groupsFirst,
      pending.settingChanges,
      single,
    ]
  );

  // i18n: preview and apply carry the same toggle, so the resolutions the user
  // is asked for match the DDL that actually runs.
  // The first save of an unsaved Single is its create: reviewed from the
  // fields it will be created with, its address checked once more (another
  // tab may have saved one under it), then created with every field and
  // setting. A refusal at either step creates nothing and keeps it unsaved.
  const createUnsaved = useCallback(
    async (fields: FieldDefinition[]) => {
      if (!settings) return { success: false };
      const refused = await checkAddressAgain("single", entitySlug);
      if (refused !== null) return { success: false, message: refused };
      await createSingle(singleCreatePayload(entitySlug, settings, fields));
      return { success: true };
    },
    [settings, entitySlug, createSingle]
  );

  // Created: the file mirror follows the create, and this tab lets the
  // unsaved Single go, so the editor reads the server's from now on.
  const onCreated = useCallback(
    async (fieldDefinitions: FieldDefinition[]) => {
      if (!settings) return;
      await mirrorSchemaFile(
        () =>
          schemaFileApi.writeSingle(
            singleEntityFromSettings(entitySlug, settings, fieldDefinitions)
          ),
        "Single created"
      );
      removeUnsavedEntity("single", entitySlug);
    },
    [settings, entitySlug]
  );

  const schemaSave = useSchemaSave({
    slug,
    missingSlugMessage: "Single slug is missing",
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
        : singleApi.previewSchemaChanges(
            entitySlug,
            fields,
            localized,
            drafts,
            hints
          ),
    apply: async (
      fields,
      version,
      resolutions,
      renames,
      acknowledged,
      hints
    ) => {
      if (unsaved) return createUnsaved(fields);
      await beforeApply();
      return singleApi.applySchemaChanges(
        entitySlug,
        fields,
        version,
        resolutions,
        renames,
        localized,
        drafts,
        acknowledged,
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

  // Discard all on an unsaved Single discards the Single itself: it leaves
  // this tab, and the editor returns to the list.
  const pendingChanges = useDiscardLetsGoOwned(
    useUnsavedDiscard(
      pending,
      unsaved !== undefined,
      "single",
      entitySlug,
      ROUTES.BUILDER_SINGLES
    ),
    groupsFirst.letGoOwned
  );

  // ---------------------------- Loading / error guards ----------------------

  if (!slug) {
    return (
      <BuilderNotFoundScreen
        title="Single not found"
        description="No Single slug was provided."
      />
    );
  }

  if (isLoading || !isInitialized) {
    return <BuilderLoadingScreen />;
  }

  if (error || !single || !settings) {
    return <BuilderErrorScreen />;
  }

  // ---------------------------- Render --------------------------------------

  return (
    <BuilderPageLayout
      config={SINGLE_BUILDER_CONFIG}
      builder={builder}
      entitySlug={entitySlug}
      name={settings.singularName || slug}
      locked={isLocked}
      configPath={single?.configPath}
      unsavedCount={unsavedCount}
      pending={pendingChanges}
      pageBuilderHref={
        // Once saved, an entity laid out from blocks opens in the Page Builder
        // from a new entry (a Single, from its document, where the admin's one
        // rule opens it: the builder when that is its main field, as the
        // sidebar opens it, else its form, whose card leads on).
        !unsaved && hasPageBuilderField(pending.saved)
          ? addressOf(
              { kind: "single", slug: entitySlug },
              savedSingle === undefined ? {} : { collection: savedSingle }
            )
          : undefined
      }
      onDiscard={() => {
        // Left with its changes discarded: an unsaved entity goes, and the field groups its picker
        // made stay as unsaved field groups of their own, which their own editor may open.
        if (unsaved) removeUnsavedEntity("single", entitySlug);
        groupsFirst.release();
      }}
      savedFieldIds={savedFieldIds}
      onSave={schemaSave.handleSave}
      settings={settings}
      // As the save judges names: Draft/Published on as stored, or as the pending settings turn it
      // on, since its columns stand until the save that turns it off lands.
      lifecycleEnabled={single.status === true || drafts}
      onSettingsChange={onSettingsChange}
      unsavedAddress={unsavedAddress}
      active={active}
      onActiveChange={setActive}
      onDuplicateField={handleDuplicateField}
      beforeFieldList={
        <>
          {/* Its workflow can't be used at this start: said on it, with a way to choose another. */}
          {!unsaved && single.workflowFallback && (
            <WorkflowFallbackNotice
              where="builder"
              draftsOff={!keepsDrafts(settings)}
              fallback={single.workflowFallback}
              name={singleName(single)}
              onChoose={() => setActive({ kind: "settings", tab: "advanced" })}
            />
          )}
          <SchemaBuilderSlots
            fields={builder.fields}
            setFields={builder.setFields}
            disabled={isLocked}
            context="single"
          />
        </>
      }
      isSaving={isSaving || confirmation.isBusy}
      // Save waits while an unsaved entity's new address is checked.
      saveHeld={saveHeld}
      savingLabel="Saving Single changes…"
      // A move the server refused is marked at its field.
      refusedMoves={schemaSave.refusedMoves}
    >
      <BuilderSchemaChangeDialogs
        draftRenames={draftRenamesOf(pending.changes)}
        draftMoves={draftMovesOf(pending.changes).moves}
        confirmation={confirmation}
        kind={SINGLE_BUILDER_CONFIG.kind}
        entityName={slug}
        onConfirm={schemaSave.confirmApply}
        creating={unsaved !== undefined}
        settingChanges={schemaSave.reviewedSettingChanges}
        fieldGroupCreates={groupsFirst.creates}
      />
    </BuilderPageLayout>
  );
}

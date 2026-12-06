"use client";

/**
 * The frame every schema-builder page draws: the sticky toolbar, the read-only
 * notice a code-first entity gets, the drag context around the field list, the
 * settings panel docked beside it while a field is edited, and the overlays
 * one of which may be open.
 *
 * What the three kinds actually differ in is their config object, their copy,
 * and one region above the field list — collections and singles put plugin
 * slots there, field groups put a repair notice. That region is the
 * `beforeFieldList` slot, which is why this is a layout with a hole in it
 * rather than a component that branches on `config.kind`: a branch here would
 * have to know about plugin slots and about field-group repair, and neither is
 * the layout's business.
 */
import { DndContext } from "@dnd-kit/core";
import type { JSX, ReactNode } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { UnsavedChangesGuard } from "@admin/components/features/entries/EntryForm/UnsavedChangesGuard";
import { SavedFieldsProvider } from "@admin/components/field-ui/settings-panel/saved-fields-context";
import { PageContainer } from "@admin/components/layout/page-container";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import type { BuilderPendingChanges } from "@admin/hooks/useBuilderEntityState";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { findFieldById } from "@admin/lib/builder";
import { builderAnnouncements } from "@admin/lib/builder/builder-announcements";
import { changeTypeOffered } from "@admin/lib/builder/change-type";
import type { DuplicateNaming } from "@admin/lib/builder/duplicate-field";
import { findFieldPlacement } from "@admin/lib/builder/field-placement";
import { builderFieldErrors } from "@admin/lib/builder/field-validators";
import {
  judgeMove,
  moveDestinations,
  type MoveContext,
} from "@admin/lib/builder/move-rule";
import {
  flattenOutline,
  nodePlacement,
  placementReadOnlyReason,
  type FieldGroupsLoad,
  type LoadedFieldGroup,
  type OutlineNode,
} from "@admin/lib/builder/outline/outline-model";
import {
  fieldsWithDeleted,
  markPending,
} from "@admin/lib/builder/outline/pending-rows";
import {
  fieldsNamedByHooks,
  renameOffered,
} from "@admin/lib/builder/rename-field";
import { navigateTo } from "@admin/lib/navigation";
import type { PendingAddress } from "@admin/services/addressCheckApi";
import type { StoredHookConfig } from "@admin/types/collection";

import type { BuilderConfig } from "./builder-config";
import {
  BuilderFieldSettings,
  DRAWER_WIDTH_PX,
  type DrawerPlacement,
} from "./BuilderFieldSettings";
import { BuilderOverlays, type ActiveOverlay } from "./BuilderOverlays";
import { BuilderReadOnlyNotice } from "./BuilderReadOnlyNotice";
import type { BuilderSettingsValues } from "./BuilderSettingsModal";
import { BuilderToolbar } from "./BuilderToolbar";
import { ChangeTypeProvider } from "./change-type-context";
import {
  NO_REFUSED_MOVES,
  RefusedMovesProvider,
  useBuilderFieldErrors,
} from "./field-errors-context";
import { crumbsByPointer } from "./outline/FocusCrumbs";
import { LazyFormPreview } from "./outline/LazyFormPreview";
import {
  Outline,
  PREVIEW_COLUMN_PX,
  PreviewBesideContext,
  type OutlineCallbacks,
} from "./outline/Outline";
import { useBuilderOutline } from "./outline/useBuilderOutline";
import type { BuilderField, BuilderFieldsApi } from "./types";
import { useMoveContext } from "./useMoveContext";

type Props = {
  config: BuilderConfig;
  builder: BuilderFieldsApi;
  /** The entity's slug: what its outline's fold state is remembered under. */
  entitySlug: string;
  /** Entity name shown in the toolbar. */
  name: string;
  /** True for a code-first entity: every editing affordance renders disabled. */
  locked: boolean;
  /** Source file of a locked entity, shown in the read-only notice. */
  configPath?: string | null;
  /** How many changes are unsaved: shown in the toolbar, and what enables Save. */
  unsavedCount: number;
  /** The pending changes the toolbar's Undo, Redo and Discard all act on. */
  pending: BuilderPendingChanges;
  /** Fields saved before, whose names no longer follow their labels. */
  savedFieldIds: ReadonlySet<string>;
  onSave: () => void;
  settings: BuilderSettingsValues;
  /**
   * The settings the modal hands back. `leaveWithoutWarning` is the leave
   * guard's: a change that moves the editor to a new route (an unsaved
   * entity's new address) states that move deliberate with it.
   */
  onSettingsChange: (
    next: BuilderSettingsValues,
    leaveWithoutWarning?: () => void
  ) => void;
  /**
   * Whether the save judges names with Draft/Published on: on as stored, or as the pending settings
   * turn it on. Its columns stand until the save that turns it off lands, after the fields, so a
   * name it owns is refused either way. Absent, as for a field group, it is off.
   */
  lifecycleEnabled?: boolean;
  /** A collection's stored hooks, shown read-only in its settings modal. */
  storedHooks?: readonly StoredHookConfig[];
  /** An unsaved entity's address stays editable, checked against these. */
  unsavedAddress?: { otherAddresses: readonly PendingAddress[] };
  /** How many places use a field group, said beside its fixed address. */
  usedByCount?: number;
  active: ActiveOverlay;
  onActiveChange: (next: ActiveOverlay) => void;
  /** Copy a field to right after itself, named clear of what is beside it. */
  onDuplicateField: (fieldId: string, naming?: DuplicateNaming) => void;
  /** Rendered between the read-only notice and the field list. */
  beforeFieldList?: ReactNode;
  /** True while a save or a schema apply is in flight. */
  isSaving: boolean;
  /** What the live region announces during that save. */
  savingLabel: string;
  /** Why Save waits, while it does: shown beside it, and Save is held. */
  saveHeld?: string;
  /**
   * Runs when the editor is left through the leave guard's Discard Changes,
   * before the navigation: an unsaved entity is let go with its changes.
   */
  onDiscard?: () => void;
  /** Where the Page Builder opens for this entity, when it offers to. */
  pageBuilderHref?: string;
  /**
   * The server's refusals of the draft's moves, by field id (`useSchemaSave`): each field is
   * marked with its refusal as with any error, on its row, in its settings and in the count.
   */
  refusedMoves?: ReadonlyMap<string, string>;
  /** Page-owned dialogs — the schema-change confirmations, and any of the
   *  page's own. Mounted inside the frame so they share its stacking context. */
  children?: ReactNode;
};

export function BuilderPageLayout(props: Props): JSX.Element {
  // Only what the frame itself draws is named here; the outline and the panel
  // take the rest through the workspace.
  const {
    config,
    builder,
    name,
    locked,
    unsavedCount,
    pending,
    onSave,
    settings,
    onSettingsChange,
    storedHooks,
    unsavedAddress,
    usedByCount,
    active,
    onActiveChange,
    isSaving,
    savingLabel,
    saveHeld,
    onDiscard,
    pageBuilderHref,
    refusedMoves = NO_REFUSED_MOVES,
    children,
  } = props;
  // The fields the save would refuse, from the map the outline marks its rows from, in its order.
  const errorIds = useMemo(
    () => [
      ...builderFieldErrors(
        builder.fields.filter(field => !field.isSystem),
        builder.fields,
        refusedMoves,
        pending.saved
      ).keys(),
    ],
    [builder.fields, refusedMoves, pending.saved]
  );
  // While changes are pending, every way out asks first: an in-app link, the
  // field group's editor, the browser's back, a reload and closing the tab.
  // The guard is the admin's one, which entries use too. A read-only entity
  // holds no changes to lose. While a save is on its way the guard asks even
  // with nothing pending (an undo since may have brought the count to none)
  // and offers no Discard Changes, so leaving cannot let the save land unseen.
  return (
    <UnsavedChangesGuard
      isDirty={unsavedCount > 0 || isSaving}
      disabled={locked}
      // Nor while an unsaved entity's new address is checked: discarding then
      // would let the entity go before the move renames it.
      busy={isSaving || saveHeld !== undefined}
      onDiscard={onDiscard}
    >
      <div className="flex flex-col min-h-screen bg-background">
        <BuilderToolbar
          config={config}
          name={name}
          locked={locked}
          saving={isSaving}
          unsavedCount={unsavedCount}
          pending={pending}
          onAddField={() => onActiveChange({ kind: "picker", position: {} })}
          onOpenSettings={() => onActiveChange({ kind: "settings" })}
          onSave={onSave}
          saveHeld={saveHeld}
          pageBuilderHref={pageBuilderHref}
          errorIds={errorIds}
          onShowError={fieldId => onActiveChange({ kind: "edit", fieldId })}
        />
        {/* The field's row and its settings read the refused moves from here. */}
        {/* Change type…, as the field's settings open it on a field. */}
        <ChangeTypeProvider
          value={fieldId => onActiveChange({ kind: "change-type", fieldId })}
        >
          <RefusedMovesProvider value={refusedMoves}>
            {/* The panel's conditions are judged against the saved definition too. */}
            <SavedFieldsProvider value={pending.saved}>
              <BuilderWorkspace {...props} />
            </SavedFieldsProvider>
          </RefusedMovesProvider>
        </ChangeTypeProvider>

        <BuilderOverlays
          active={active}
          onActiveChange={onActiveChange}
          config={config}
          builder={builder}
          settings={settings}
          onSettingsChange={onSettingsChange}
          readOnly={locked}
          storedHooks={storedHooks}
          unsavedAddress={unsavedAddress}
          usedByCount={usedByCount}
          savedFields={pending.saved}
          lifecycleEnabled={props.lifecycleEnabled}
        />

        {children}

        {/* Mounted whether or not a save is running, and only its text changes.
          A live region inserted at the same moment as its message is not
          reliably announced: several screen readers only watch regions that
          were already present when the text appeared, so a region that arrives
          with its own content can be skipped entirely. */}
        <div aria-live="polite" className="sr-only">
          {isSaving ? savingLabel : ""}
        </div>
      </div>
    </UnsavedChangesGuard>
  );
}

/**
 * The outline and, while a field is edited, its settings, side by side. The
 * outline is built once here, so the two read the same rows.
 */
function BuilderWorkspace(
  props: Pick<
    Props,
    | "config"
    | "builder"
    | "entitySlug"
    | "locked"
    | "configPath"
    | "beforeFieldList"
    | "active"
    | "onActiveChange"
    | "onDuplicateField"
    | "savedFieldIds"
    | "settings"
    | "pending"
    | "lifecycleEnabled"
    | "storedHooks"
  >
): JSX.Element {
  const { builder, pending } = props;
  // The field names the stored hooks name, which neither the panel nor a row offers to rename.
  const namedByHooks = useMemo(
    () => fieldsNamedByHooks(props.storedHooks),
    [props.storedHooks]
  );
  // Drawn with every pending delete shown where it was saved, marked, so a
  // delete stays in sight until it is saved or undone. Only drawn: the save
  // sends the builder's fields as they are.
  const shown = useMemo(
    () => fieldsWithDeleted(builder.fields, pending.saved),
    [builder.fields, pending.saved]
  );
  const {
    outline: built,
    fieldGroups,
    fieldGroupsLoad,
  } = useBuilderOutline(shown, props.locked, props.settings.i18n === true);
  const outline = useMemo(
    () => markPending(built, pending.marks, pending.changes),
    [built, pending.marks, pending.changes]
  );
  // How wide the outline and the drawer have to share, whatever the admin's
  // own columns beside them take: the room the docking rule judges.
  const workspace = useRef<HTMLDivElement>(null);
  const workspaceWidth = useElementWidth(workspace);
  // Whether the preview, while on, sits beside the list or in its place.
  const previewBeside = previewFitsBeside(
    useMediaQuery(WIDE_QUERY),
    workspaceWidth
  );
  // What the move rule needs beyond the fields, for every way of moving one.
  const moveContext = useMoveContext({
    config: props.config,
    locked: props.locked,
    fields: builder.fields,
    saved: pending.saved,
    // As the save judges names: with Draft/Published as stored or as the pending settings set it.
    lifecycleEnabled: props.lifecycleEnabled === true,
    outline,
  });
  // Leaves for a field group's own editor, where its fields are changed. The
  // page's guard asks first while changes are pending, as it does for every
  // other way out.
  const openFieldGroup = (slug: string) => {
    navigateTo(buildRoute(ROUTES.BUILDER_FIELD_GROUPS_EDIT, { slug }));
  };
  return (
    <div ref={workspace} className="flex flex-1 items-start">
      {/* Whether the form preview, while on, sits beside the list. */}
      <PreviewBesideContext.Provider value={previewBeside}>
        <FieldListRegion
          {...props}
          renameCallbacks={renameCallbacksOf(
            builder.fields,
            {
              savedFieldIds: props.savedFieldIds,
              locked: props.locked,
              namedByHooks,
            },
            props.onActiveChange
          )}
          moveContext={moveContext}
          outline={outline}
          fieldGroups={fieldGroups}
          fieldGroupsLoad={fieldGroupsLoad}
          openFieldGroup={openFieldGroup}
        />
      </PreviewBesideContext.Provider>
      <EditedFieldSettings
        {...props}
        namedByHooks={namedByHooks}
        outline={outline}
        openFieldGroup={openFieldGroup}
        workspaceWidth={workspaceWidth}
      />
    </div>
  );
}

/**
 * An element's width, measured before paint and again whenever it changes,
 * or `null` where it has none to measure (no layout: a server render, a test).
 */
function useElementWidth(element: {
  current: HTMLElement | null;
}): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const current = element.current;
    if (!current) return;
    const measure = () =>
      setWidth(current.getBoundingClientRect().width || null);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(current);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

/** From this window width the drawer docks at the right edge, room allowing. */
const WIDE_QUERY = "(min-width: 1280px)";
/** From this window width the drawer opens over the list; below it, a full-screen sheet. */
const OVER_LIST_QUERY = "(min-width: 640px)";
/** The narrowest the outline may be left beside a docked drawer, and still read its labels. */
const MIN_LIST_WIDTH_PX = 480;

/**
 * Whether the form preview fits as a column beside the list: on a window wide
 * enough to dock the drawer, with room left for the list beside both the
 * preview column and a docked drawer, so opening a field does not push the
 * preview away. Read from the docking rule's own measures; a workspace that
 * cannot be measured counts as roomy, as it does there.
 */
export function previewFitsBeside(
  wide: boolean,
  workspaceWidth: number | null
): boolean {
  if (!wide) return false;
  return (
    workspaceWidth === null ||
    workspaceWidth - DRAWER_WIDTH_PX - PREVIEW_COLUMN_PX >= MIN_LIST_WIDTH_PX
  );
}

/**
 * Where the drawer opens: docked at the right edge on a wide window, while the
 * outline keeps at least `MIN_LIST_WIDTH_PX` beside it; over the list on a
 * window too narrow for both (or a wide one whose own columns, an open
 * Builders panel say, leave too little); and as a full-screen sheet on a
 * phone. A workspace that cannot be measured (`null`) counts as roomy, so a
 * wide window without layout docks.
 */
function drawerPlacement(
  wide: boolean,
  overList: boolean,
  workspaceWidth: number | null
): DrawerPlacement {
  if (!overList) return "sheet";
  const roomy =
    workspaceWidth === null ||
    workspaceWidth - DRAWER_WIDTH_PX >= MIN_LIST_WIDTH_PX;
  return wide && roomy ? "docked" : "over";
}

/**
 * The settings panel for the field being edited, if one is: docked beside the
 * list, writing each change straight to the builder, and closing when its
 * field is deleted.
 */
function EditedFieldSettings({
  active,
  onActiveChange,
  config,
  builder,
  outline,
  savedFieldIds,
  locked,
  openFieldGroup,
  pending,
  lifecycleEnabled,
  namedByHooks,
  workspaceWidth,
}: Pick<
  Props,
  | "active"
  | "onActiveChange"
  | "config"
  | "builder"
  | "savedFieldIds"
  | "locked"
  | "pending"
  | "lifecycleEnabled"
> & {
  /** The field names the stored hooks name (`fieldsNamedByHooks`). */
  namedByHooks: ReadonlyMap<string, string>;
  outline: readonly OutlineNode[];
  openFieldGroup: (slug: string) => void;
  /** The width the outline and a docked drawer share (`useElementWidth`). */
  workspaceWidth: number | null;
}): JSX.Element | null {
  // Asked here, where the page keeps them from its first render, so the
  // drawer a field opens in is placed right from its first frame.
  const wide = useMediaQuery(WIDE_QUERY);
  const overList = useMediaQuery(OVER_LIST_QUERY);
  const placement = drawerPlacement(wide, overList, workspaceWidth);
  const byId = useMemo(
    () => new Map(flattenOutline(outline).map(node => [node.id, node])),
    [outline]
  );
  if (active.kind !== "edit") return null;
  const close = () => onActiveChange({ kind: "none" });
  const node = byId.get(active.fieldId);
  return (
    <BuilderFieldSettings
      // Keyed by the field, so its tab and any half-typed list entry start
      // fresh when another field is selected.
      // Each row's Rename… starts it afresh too, with its rename asked for, even on the field
      // already open.
      key={`${active.fieldId}:${active.renaming ?? 0}`}
      kind={config.kind}
      fields={builder.fields}
      fieldId={active.fieldId}
      rename={{ asked: active.renaming !== undefined, namedByHooks }}
      // Its Label takes focus as it opens on a field just added.
      focusOnOpen={active.focus}
      savedFieldIds={savedFieldIds}
      readOnly={locked}
      opensAs={placement}
      // The outline's answer, so the panel and the row never disagree about
      // whether a field can change; and for a field group's field, which the
      // Builder does not hold, where the outline places it.
      readOnlyReason={node?.readOnly}
      fallbackPlacement={
        node && !node.own ? nodePlacement(node, byId, outline) : undefined
      }
      onOpenFieldGroup={openFieldGroup}
      // A name is judged as the save judges it: beside the names pending deletes still hold, with
      // Draft/Published as the save judges it.
      savedFields={pending.saved}
      lifecycleEnabled={lifecycleEnabled}
      onFieldChange={builder.handleFieldUpdate}
      onFieldDelete={fieldId => {
        builder.handleFieldDelete(fieldId);
        close();
      }}
      onClose={close}
    />
  );
}

/** Each row's Rename… request, numbered, so asking again on the same field asks again. */
let renameRequests = 0;

/**
 * The outline's Rename… for a row: whether its field offers it (as the settings panel asks, so the
 * two never disagree), and opening the field's settings with the rename asked for.
 */
function renameCallbacksOf(
  fields: readonly BuilderField[],
  {
    savedFieldIds,
    locked,
    namedByHooks,
  }: {
    savedFieldIds: ReadonlySet<string>;
    locked: boolean;
    namedByHooks: ReadonlyMap<string, string>;
  },
  onActiveChange: (next: ActiveOverlay) => void
): Pick<
  OutlineCallbacks,
  "rename" | "canRename" | "changeType" | "canChangeType"
> {
  return {
    rename: fieldId => {
      renameRequests += 1;
      onActiveChange({ kind: "edit", fieldId, renaming: renameRequests });
    },
    // Change type…, offered on a row as the settings panel offers it, so the two never disagree.
    changeType: fieldId => onActiveChange({ kind: "change-type", fieldId }),
    canChangeType: fieldId => {
      const placement = findFieldPlacement(fields, fieldId);
      return (
        placement !== null &&
        changeTypeOffered(
          placement.field,
          placementReadOnlyReason(
            placement.field,
            placement.ancestors,
            locked
          ) !== null
        )
      );
    },
    canRename: fieldId => {
      const placement = findFieldPlacement(fields, fieldId);
      return (
        placement !== null &&
        renameOffered(
          placement.field,
          placement.ancestors,
          savedFieldIds.has(fieldId),
          locked,
          namedByHooks
        )
      );
    },
  };
}

/**
 * The field list and what sits above it: the read-only notice a code-first
 * entity gets, the page's own region, and the drag context around the list.
 */
function FieldListRegion({
  config,
  builder,
  entitySlug,
  outline,
  fieldGroups,
  fieldGroupsLoad,
  locked,
  configPath,
  beforeFieldList,
  active,
  onActiveChange,
  onDuplicateField,
  moveContext,
  openFieldGroup,
  renameCallbacks,
}: Pick<
  Props,
  | "config"
  | "builder"
  | "entitySlug"
  | "locked"
  | "configPath"
  | "beforeFieldList"
  | "active"
  | "onActiveChange"
  | "onDuplicateField"
> & {
  /** What the move rule needs beyond the fields, for every way of moving one. */
  moveContext: MoveContext;
  /** Each row's Rename… and Change type…: whether its field offers each, and asking for it. */
  renameCallbacks: Pick<
    OutlineCallbacks,
    "rename" | "canRename" | "changeType" | "canChangeType"
  >;
  outline: readonly OutlineNode[];
  fieldGroups: ReadonlyMap<string, LoadedFieldGroup>;
  fieldGroupsLoad: FieldGroupsLoad;
  openFieldGroup: (slug: string) => void;
}): JSX.Element {
  const selectedId = active.kind === "edit" ? active.fieldId : null;
  // The same map the save's refusal is read from, so a row marked with an
  // error is a row the save refuses: with each move the server refused.
  const errors = useBuilderFieldErrors(builder.fields);
  const systemFields = useMemo(
    () => builder.fields.filter(field => field.isSystem),
    [builder.fields]
  );

  const callbacks: OutlineCallbacks = {
    select: fieldId => onActiveChange({ kind: "edit", fieldId }),
    ...renameCallbacks,
    addAt: position => onActiveChange({ kind: "picker", position }),
    fields: builder.fields,
    judgeMove: (fieldId, target) =>
      judgeMove(builder.fields, fieldId, target, moveContext),
    moveDestinations: fieldId =>
      moveDestinations(builder.fields, fieldId, moveContext),
    // One change for undo, as every other edit is.
    commitMove: fields => builder.setFields(fields),
    duplicate: fieldId =>
      onDuplicateField(fieldId, {
        heldNames: moveContext.heldNames,
        surface: moveContext.surface,
        lifecycleEnabled: moveContext.lifecycleEnabled,
      }),
    remove: fieldId => {
      builder.handleFieldDelete(fieldId);
      // A field deleted while its settings are open closes them too.
      if (selectedId === fieldId) onActiveChange({ kind: "none" });
    },
    setHidden: (fieldId, hidden) => {
      const field = findFieldById(builder.fields, fieldId);
      if (!field) return;
      builder.handleFieldUpdate({
        ...field,
        admin: { ...field.admin, hidden },
      });
    },
    openFieldGroup,
  };

  const foldKey = `nextly:admin:builder-fold:${config.kind}:${entitySlug}`;

  return (
    <PageContainer className="flex-1 min-w-0 pb-0">
      {locked && (
        <BuilderReadOnlyNotice kind={config.kind} configPath={configPath} />
      )}
      {beforeFieldList}
      <DndContext
        sensors={builder.sensors}
        collisionDetection={crumbsByPointer}
        onDragStart={builder.handleDragStart}
        accessibility={{
          announcements: builderAnnouncements(builder.fields),
        }}
      >
        {/* Keyed by the entity, so what is folded is read afresh for each
            one rather than carried over from the last. */}
        <Outline
          key={foldKey}
          kind={config.kind}
          nodes={outline}
          systemFields={systemFields}
          errors={errors}
          foldKey={foldKey}
          selectedId={selectedId}
          readOnly={locked}
          callbacks={callbacks}
          renderPreview={() => (
            <LazyFormPreview
              kind={config.kind}
              fields={builder.fields}
              fieldGroups={fieldGroups}
              fieldGroupsLoad={fieldGroupsLoad}
            />
          )}
        />
      </DndContext>
    </PageContainer>
  );
}

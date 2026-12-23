"use client";

/**
 * The Schema Builder's host for the shared settings panel.
 *
 * It finds the field being edited and where it sits, says whether it has been
 * saved, and hands every change straight to the Builder's draft: the panel has
 * no Apply, so an edit is kept the moment it is made and survives switching to
 * another field. The Builder's own settings (Unique and Localized, which are
 * about its database columns) join the Advanced tab through the surface
 * configuration. Deleting a field asks first, naming it.
 *
 * Where the drawer goes is the page's to decide (`DrawerPlacement`): docked at
 * the window's right edge, full height, on a wide window; over the list, which
 * keeps its full width underneath, on a narrower one; and as a full-screen
 * sheet with a back control on a phone. Only one is rendered, so its inputs
 * are never announced twice.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetTitle,
} from "@nextlyhq/ui";
import { fieldProducesColumn } from "nextly/config";
import type { JSX, MutableRefObject } from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import {
  FieldSettingsPanel,
  type FieldSettingsSurface,
  type FieldSettingsSurfaceControlProps,
} from "@admin/components/field-ui/settings-panel";
import { ArrowLeft, Trash2 } from "@admin/components/icons";
import { useInTopBar } from "@admin/components/layout/header/TopBarPlaces";
import { toSnakeName } from "@admin/lib/builder";
import { changeTypeOffered } from "@admin/lib/builder/change-type";
import { choosesBuiltInUnique } from "@admin/lib/builder/constants";
import {
  builderNameProblem,
  nameSurfaceOf,
} from "@admin/lib/builder/field-name-check";
import {
  findFieldPlacement,
  type FieldPlacement,
} from "@admin/lib/builder/field-placement";
import { isRepeatingContainer } from "@admin/lib/builder/is-inside-repeating-ancestor";
import { namingLevelFor } from "@admin/lib/builder/move-rule";
import {
  describeReadOnly,
  placementReadOnlyReason,
  type ReadOnlyReason,
} from "@admin/lib/builder/outline/outline-model";
import { fieldsWithDeleted } from "@admin/lib/builder/outline/pending-rows";
import {
  RENAME_HOW,
  renameOffered,
  renameUnavailableReason,
} from "@admin/lib/builder/rename-field";

import {
  BUILDER_FIELD_WORDS,
  BUILDER_KIND_NOUN,
  type BuilderKind,
} from "./builder-config";
import { AdvancedTab } from "./builder-field-settings/AdvancedTab";
import { RenameFieldAction } from "./builder-field-settings/RenameFieldAction";
import { useOpenChangeType } from "./change-type-context";
import { FieldErrorNotice } from "./FieldErrorNotice";
import { focusFieldRow, focusTreeTabStop } from "./outline/focus-field-row";
import type { BuilderField } from "./types";

/**
 * Whether the edited field's Unique stays changeable while the field is otherwise read-only: a
 * collection's built-in title (`builtInUniqueChangeable`). The shared panel hands a surface's own
 * settings only `readOnly`, and the surfaces below are made once per kind so they keep their
 * identity, so the panel's host, which knows why the field is read-only, says it here around the
 * panel rather than widening the shared panel's props for one Builder setting.
 */
const UniqueChangeableContext = createContext(false);

/** The Builder's Advanced settings for one kind, which its help text names. */
function builderAdvancedSettings(kind: BuilderKind) {
  return function BuilderAdvancedSettings({
    field,
    readOnly,
    onChange,
    ancestors,
  }: FieldSettingsSurfaceControlProps): JSX.Element {
    const uniqueChangeable = useContext(UniqueChangeableContext);
    return (
      <AdvancedTab
        field={field}
        kind={kind}
        readOnly={readOnly}
        uniqueChangeable={uniqueChangeable}
        isInsideRepeatingAncestor={ancestors.some(isRepeatingContainer)}
        onChange={onChange}
      />
    );
  };
}

function builderSurface(kind: BuilderKind): FieldSettingsSurface {
  return {
    surface: "entries",
    deriveName: toSnakeName,
    conditions: "sibling",
    extraSettings: { advanced: builderAdvancedSettings(kind) },
    words: BUILDER_FIELD_WORDS,
  };
}

/**
 * One configuration per kind, made once, so the panel's Advanced settings keep
 * their identity across renders rather than remounting on every keystroke.
 */
const BUILDER_SURFACES: Readonly<Record<BuilderKind, FieldSettingsSurface>> = {
  collection: builderSurface("collection"),
  single: builderSurface("single"),
  "field-group": builderSurface("field-group"),
};

/** The drawer's width wherever it is not full-screen: docked, or over the list. */
export const DRAWER_WIDTH_PX = 480;

/**
 * Where the drawer opens: `docked` at the window's right edge beside the list,
 * `over` the list (which keeps its full width underneath), or a full-screen
 * `sheet` on a phone.
 */
export type DrawerPlacement = "docked" | "over" | "sheet";

type Props = {
  kind: BuilderKind;
  fields: readonly BuilderField[];
  fieldId: string;
  /** Fields saved before; see `useBuilderEntityState`. */
  savedFieldIds: ReadonlySet<string>;
  /** A code-first entity: every setting shown, none changeable. */
  readOnly: boolean;
  /**
   * Where the drawer opens. Decided by the page, which stays mounted: asked
   * here, the answer would start out wrong for every field opened, and the
   * drawer would jump on its first frame.
   */
  opensAs: DrawerPlacement;
  onFieldChange: (next: BuilderField) => void;
  onFieldDelete: (fieldId: string) => void;
  onClose: () => void;
  /** Where focus goes as the drawer opens: its Label, for a field just added. */
  focusOnOpen?: "label";
  /**
   * Where a field that is not the entity's own sits: a field group's field,
   * shown beneath the field that uses it. Used when `fields` holds no field of
   * that id.
   */
  fallbackPlacement?: FieldPlacement;
  /**
   * Why the field cannot be changed here, as the outline decided it. Absent,
   * the panel asks the same rule over the field's placement.
   */
  readOnlyReason?: ReadOnlyReason | null;
  /** Open a field group in its own editor. */
  onOpenFieldGroup?: (slug: string) => void;
  /**
   * The fields as last saved: the name a saved field already has, which keeps working, and the
   * names pending deletes still hold until the save.
   */
  savedFields?: readonly BuilderField[];
  /** Whether Draft/Published is on, as stored or as the pending settings set it. */
  lifecycleEnabled?: boolean;
  /** How Rename… stands for the field (`FieldRename`). */
  rename?: FieldRename;
};

/** The names of the named containers above a field, outermost first: the path the save finds it by. */
function namedPath(ancestors: readonly BuilderField[]): string {
  return ancestors
    .filter(ancestor => Boolean(ancestor.name))
    .map(ancestor => ancestor.name)
    .join("/");
}

/**
 * Why a name the field is given cannot be saved where it sits, judged by the save's own rules, or
 * `null`. A name the field already has where it was saved is the save's to keep, not to judge. The
 * save finds a kept field by name, its named containers' included, so once one of those containers
 * is renamed or the field moves under another, its name is new there and judged as one.
 */
function nameCheckFor(
  kind: BuilderKind,
  placement: FieldPlacement,
  fields: readonly BuilderField[],
  savedFields: readonly BuilderField[] | undefined,
  lifecycleEnabled: boolean
): (name: string) => string | null {
  const { field, ancestors } = placement;
  const saved = savedFields ? findFieldPlacement(savedFields, field.id) : null;
  // A pending delete still holds its name, so the level is read with them put back.
  const shown = savedFields ? fieldsWithDeleted(fields, savedFields) : fields;
  // The naming level the field sits on: a container without a name is part of the level holding
  // it, so the field is named beside the fields around that container.
  const { level, siblings } = namingLevelFor(
    shown,
    ancestors[ancestors.length - 1]?.id
  );
  const place = {
    surface: nameSurfaceOf(kind),
    // Inside a named container the field is a key in its value.
    nested: level !== null,
    lifecycleEnabled,
    // A field that makes no column (a field-group field) is not held to a column's length.
    producesColumn: fieldProducesColumn(field),
    siblingNames: siblings
      .filter(other => other.id !== field.id)
      .map(other => other.name),
  };
  const keptHere =
    saved !== null && namedPath(saved.ancestors) === namedPath(ancestors);
  return name =>
    keptHere && saved?.field.name === name
      ? null
      : builderNameProblem(name, place);
}

/**
 * The outline's own read-only rule, as the panel asks it: the answer the
 * outline gave, when it gave one, else the same rule over the field's place.
 * A field owned by code or a plugin, one inside an owned container, one of a
 * field group's fields, or any field of a code-first entity is shown with
 * every setting and none changeable.
 *
 * The entity's built-in fields (its top-level system rows, opened from their
 * chips above the outline, which does not draw them) are read-only as built
 * in where nothing else makes them so: their name, type and settings are the
 * entity's own.
 */
function readOnlyReasonOf(
  placement: FieldPlacement,
  given: ReadOnlyReason | null | undefined,
  entityReadOnly: boolean
): ReadOnlyReason | null {
  if (given !== undefined) return given;
  const reason = placementReadOnlyReason(
    placement.field,
    placement.ancestors,
    entityReadOnly
  );
  if (
    reason === null &&
    placement.field.isSystem === true &&
    placement.ancestors.length === 0
  ) {
    return { kind: "built-in" };
  }
  return reason;
}

/**
 * Whether a field read-only for `reason` still offers its Unique: a built-in field whose Unique the
 * person chooses (`choosesBuiltInUnique`, the save's own test: a collection's title), and only
 * where nothing but being built in holds it, so a code-first entity's title stays read-only.
 */
function builtInUniqueChangeable(
  kind: BuilderKind,
  field: BuilderField,
  reason: ReadOnlyReason | null
): boolean {
  return (
    reason?.kind === "built-in" &&
    choosesBuiltInUnique(kind === "field-group" ? "fieldGroup" : kind, field)
  );
}

/**
 * What the panel shows of a field's state: why it is read-only, if it is, whether it may be
 * deleted (a system field never may), and the title it is called by.
 */
function panelStateOf(
  placement: FieldPlacement,
  given: ReadOnlyReason | null | undefined,
  entityReadOnly: boolean,
  saved: boolean,
  /** Absent for an entity with no stored hooks: none names a field. */
  namedByHooks: ReadonlyMap<string, string> | undefined
): {
  reason: ReadOnlyReason | null;
  fieldReadOnly: boolean;
  canDelete: boolean;
  fieldTitle: string;
  /** Whether Rename… is offered: a saved, changeable field with a column of its own. */
  renamable: boolean;
  /** Whether Change type… is offered (`changeTypeOffered`), as a row's menu asks it. */
  typeChangeable: boolean;
  /** What the panel says beside a saved field's fixed name. */
  nameFixedReason: string;
} {
  const reason = readOnlyReasonOf(placement, given, entityReadOnly);
  const fieldReadOnly = reason !== null;
  const { field, ancestors } = placement;
  const unavailable = renameUnavailableReason(field, ancestors, namedByHooks);
  return {
    reason,
    fieldReadOnly,
    canDelete: !fieldReadOnly && field.isSystem !== true,
    fieldTitle: field.label || "Untitled field",
    renamable: renameOffered(
      field,
      ancestors,
      saved,
      fieldReadOnly,
      namedByHooks
    ),
    typeChangeable: changeTypeOffered(field, fieldReadOnly),
    nameFixedReason: unavailable ?? RENAME_HOW,
  };
}

/**
 * The panel's header actions: Change type… for a field whose type can change here, and Delete.
 * Rename… sits beside the name it changes, in General.
 */
function FieldActions({
  field,
  typeChangeable,
  canDelete,
  onDelete,
}: {
  field: BuilderField;
  typeChangeable: boolean;
  canDelete: boolean;
  onDelete: () => void;
}): JSX.Element {
  // The page's Change type…, where it offers one (`ChangeTypeProvider`).
  const openChangeType = useOpenChangeType();
  return (
    <>
      {typeChangeable && openChangeType && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-muted-foreground"
          onClick={() => openChangeType(field.id)}
        >
          Change type…
        </Button>
      )}
      {canDelete && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Delete field"
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          onClick={onDelete}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      )}
    </>
  );
}

/**
 * Where a read-only field is defined, and for a field group's field, the way
 * to the editor where it can be changed.
 */
function DefinedAt({
  reason,
  onOpenFieldGroup,
}: {
  reason: ReadOnlyReason | null;
  onOpenFieldGroup: ((slug: string) => void) | undefined;
}): JSX.Element | null {
  if (!reason) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm text-muted-foreground">
      <span>{describeReadOnly(reason)}.</span>
      {reason.kind === "field-group" && onOpenFieldGroup && (
        <Button
          type="button"
          variant="link"
          className="h-auto p-0"
          onClick={() => onOpenFieldGroup(reason.slug)}
        >
          Open the field group {reason.label}
        </Button>
      )}
    </div>
  );
}

/**
 * Rename…, opened at once when a row's Rename… asked for it: the first time it
 * mounts it takes the ask and clears it, so it opens once per request however
 * often General is shown again.
 */
function RenameAskedOnce({
  ask,
  ...props
}: Omit<Parameters<typeof RenameFieldAction>[0], "initiallyOpen"> & {
  ask: MutableRefObject<boolean>;
}): JSX.Element {
  const [asked] = useState(ask.current);
  useEffect(() => {
    ask.current = false;
  }, [ask]);
  return <RenameFieldAction {...props} initiallyOpen={asked} />;
}

/** How Rename… stands for the field the panel edits. */
interface FieldRename {
  /** Opened from a row's Rename…: the rename is asked for at once, where it is offered. */
  asked?: boolean;
  /**
   * The field names the entity's stored hooks name, each with the hook (`fieldsNamedByHooks`): a
   * field one names is not offered Rename….
   */
  namedByHooks?: ReadonlyMap<string, string>;
}

export function BuilderFieldSettings({
  kind,
  fields,
  fieldId,
  savedFieldIds,
  readOnly,
  opensAs,
  onFieldChange,
  onFieldDelete,
  onClose,
  focusOnOpen,
  fallbackPlacement,
  readOnlyReason,
  onOpenFieldGroup,
  savedFields,
  lifecycleEnabled = false,
  rename,
}: Props): JSX.Element | null {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  // A row's Rename… opens the dialog once, as the panel opens for it. Rename…
  // sits in General, which unmounts while another tab is open, so coming back
  // to General must not ask again; a new request remounts the whole panel.
  // The ask is taken by Rename… itself as it first mounts (`RenameAskedOnce`),
  // not by the panel: in a sheet the panel is drawn through a portal a render
  // later, and an ask the panel took first would be gone by then.
  const renameAsk = useRef(rename?.asked === true);
  // Whether the Builder's toolbar is drawn in the shell's bar, as the toolbar
  // itself asks: then the scroll area starts under that bar and the drawer
  // fills it; otherwise the toolbar is a 4rem row of its own above the list.
  const toolbarInShellBar = useInTopBar();
  // The drawer as drawn, docked or as a sheet, for placing focus within it.
  const drawer = useRef<HTMLElement | null>(null);
  // A field just added opens with focus in its Label, so a keyboard user
  // names it and goes on. Once: a later change of placement (the window
  // resized across the docking width) must not pull focus back to Label.
  // Docked, there is no dialog to place it, so here; a sheet places it as it
  // opens (`onOpenAutoFocus` below).
  const labelFocusPending = useRef(focusOnOpen === "label");
  const focusLabelOnce = (): boolean => {
    if (!labelFocusPending.current) return false;
    const label = drawer.current?.querySelector<HTMLElement>("#field-label");
    if (!label) return false;
    labelFocusPending.current = false;
    label.focus();
    return true;
  };
  useEffect(() => {
    if (opensAs === "docked") focusLabelOnce();
  });
  const placement = findFieldPlacement(fields, fieldId) ?? fallbackPlacement;
  if (!placement) return null;

  const { field, ancestors, siblings } = placement;
  // Closing the docked drawer returns focus to the field's row, so a keyboard
  // user goes on from where they were; a sheet does the same as it closes
  // (`onCloseAutoFocus` below).
  // Where the row is not drawn (filtered out, folded away), the outline's
  // current row instead, never the page.
  const closeToRow = () => {
    onClose();
    if (!focusFieldRow(field.id)) focusTreeTabStop();
  };
  const saved = savedFieldIds.has(field.id);
  const state = panelStateOf(
    placement,
    readOnlyReason,
    readOnly,
    saved,
    rename?.namedByHooks
  );
  const { reason, fieldReadOnly, canDelete, fieldTitle } = state;
  const uniqueChangeable = builtInUniqueChangeable(kind, field, reason);
  const checkName = nameCheckFor(
    kind,
    placement,
    fields,
    savedFields,
    lifecycleEnabled
  );

  // Above the panel: where a read-only field is defined, and what the field lacks that the save
  // would refuse it for, or why the server refused its move.
  const definedAt = (
    <>
      <DefinedAt reason={reason} onOpenFieldGroup={onOpenFieldGroup} />
      <FieldErrorNotice fields={fields} fieldId={field.id} />
    </>
  );

  // The Advanced tab's Unique reads whether it stays changeable from here (`UniqueChangeableContext`).
  const panel = (
    <UniqueChangeableContext.Provider value={uniqueChangeable}>
      <FieldSettingsPanel
        surface={{
          ...BUILDER_SURFACES[kind],
          checkName,
          // A saved field's name changes only through Rename…, where it can change at all.
          fixed: [
            { setting: "name", when: "saved", reason: state.nameFixedReason },
          ],
        }}
        field={field}
        ancestors={ancestors}
        siblings={siblings}
        saved={saved}
        readOnly={fieldReadOnly}
        onChange={onFieldChange}
        // A phone's sheet closes by its back control instead of a second ✕.
        onClose={
          opensAs === "sheet"
            ? undefined
            : opensAs === "docked"
              ? closeToRow
              : onClose
        }
        actions={
          <FieldActions
            field={field}
            typeChangeable={state.typeChangeable}
            canDelete={canDelete}
            onDelete={() => setConfirmDeleteOpen(true)}
          />
        }
        nameAction={
          state.renamable ? (
            <RenameAskedOnce
              ask={renameAsk}
              field={field}
              checkName={checkName}
              onRename={name => onFieldChange({ ...field, name })}
            />
          ) : undefined
        }
      />
    </UniqueChangeableContext.Provider>
  );

  return (
    <>
      {opensAs === "docked" ? (
        // From under the toolbar to the window's bottom edge, whatever the
        // open tab holds; the panel scrolls its own body.
        <aside
          aria-label="Field settings"
          className={
            toolbarInShellBar
              ? "sticky top-0 flex h-[var(--editor-scrollport,calc(100vh-var(--admin-bar-height)))] shrink-0 flex-col border-l border-border bg-background"
              : "sticky top-16 flex h-[calc(100vh-4rem)] shrink-0 flex-col border-l border-border bg-background"
          }
          ref={drawer}
          style={{ width: DRAWER_WIDTH_PX }}
          // Escape closes the docked drawer too, as it closes the sheets. Only
          // a key pressed within the drawer itself: a menu or dialog it opens
          // is drawn elsewhere and closes on its own Escape first.
          onKeyDown={event => {
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              event.target instanceof Node &&
              event.currentTarget.contains(event.target)
            ) {
              closeToRow();
            }
          }}
        >
          {definedAt}
          {panel}
        </aside>
      ) : (
        <Sheet open onOpenChange={open => !open && onClose()}>
          <SheetContent
            ref={element => {
              drawer.current = element;
            }}
            // A field just added opens with focus in its Label.
            onOpenAutoFocus={event => {
              if (focusLabelOnce()) event.preventDefault();
            }}
            // Closed by ✕, Escape, Back or Close, focus returns to the
            // field's row, where it is still drawn.
            onCloseAutoFocus={event => {
              if (focusFieldRow(field.id) || focusTreeTabStop()) {
                event.preventDefault();
              }
            }}
            side="right"
            // Over the list: 480px, or the window less 48px, so a strip of the
            // list stays in sight. On a phone: the whole screen. The sheet's
            // own cap is lifted in its sm variant group, where it is set.
            className="flex w-full flex-col p-0 sm:max-w-none [&>button]:hidden"
            style={
              opensAs === "over"
                ? { width: `min(${DRAWER_WIDTH_PX}px, calc(100vw - 3rem))` }
                : undefined
            }
          >
            <SheetTitle className="sr-only">Field settings</SheetTitle>
            <SheetDescription className="sr-only">
              {`Settings of the ${fieldTitle} field.`}
            </SheetDescription>
            {opensAs === "sheet" && (
              <div className="border-b border-border px-2 py-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Back to fields
                </Button>
              </div>
            )}
            {definedAt}
            <div className="flex min-h-0 flex-1 flex-col">{panel}</div>
            {/* Within thumb reach on a phone, and saying why there is no
                Apply: every change is already in the draft. */}
            <SheetFooter className="items-center gap-2 border-t border-border p-4 sm:justify-between">
              <p className="text-xs text-muted-foreground">
                Each change is kept as you make it.
              </p>
              {/* A phone's sheet closes by its back control, above. */}
              {opensAs === "over" && (
                <Button type="button" variant="outline" onClick={onClose}>
                  Close
                </Button>
              )}
            </SheetFooter>
          </SheetContent>
        </Sheet>
      )}

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this field?</AlertDialogTitle>
            <AlertDialogDescription>
              {/* Names the kind the field is removed from, as every Builder
                  message that refers to one does. */}
              This removes <span className="font-medium">{fieldTitle}</span>{" "}
              from the {BUILDER_KIND_NOUN[kind]}. The change applies only after
              you save; you can still cancel by leaving without saving.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {/* Red because deleting a field deletes its stored values. */}
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmDeleteOpen(false);
                onFieldDelete(field.id);
              }}
            >
              Delete field
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

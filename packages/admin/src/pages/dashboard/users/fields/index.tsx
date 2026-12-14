"use client";

/**
 * The user fields page, under Builders: the fields every user account has,
 * drawn as the shared field rows. Built-in fields and fields defined in code
 * show read-only, saying where they are defined. A field is added through the
 * shared picker and edited in the shared drawer; fields are reordered,
 * turned off and deleted from their row's menu. Every change waits in the
 * page's draft until one Save sends them all, each through its own route,
 * and says how each went.
 */
import { Alert, AlertDescription, AlertTitle, PageHeader } from "@nextlyhq/ui";
import { USER_FIELD_TYPE_CATALOG } from "nextly/field-catalog";
import { useMemo, useRef, useState, type JSX, type ReactNode } from "react";

import { UnsavedChangesGuard } from "@admin/components/features/entries/EntryForm/UnsavedChangesGuard";
import {
  DEFAULT_VALUES,
  userFieldName,
  withType,
} from "@admin/components/features/settings/UserFieldForm";
import { UserBreadcrumbs } from "@admin/components/features/user-management/breadcrumbs";
import {
  describeFieldTypes,
  FieldPicker,
  type FieldPickerChoice,
  type FieldPickerConfig,
} from "@admin/components/field-ui";
import {
  FIELD_DRAWER_OVER_LIST_QUERY,
  FIELD_DRAWER_WIDE_QUERY,
  fieldDrawerPlacement,
  useElementWidth,
} from "@admin/components/field-ui/field-settings-drawer";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { useUserFields } from "@admin/hooks/queries/useUserFields";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { getErrorMessage } from "@admin/lib/errors/error-types";
import { settingsChangesAllowed } from "@admin/lib/permissions/settings-changes";
import type { UserFieldDefinitionRecord } from "@admin/services/userFieldsApi";

import { useUserFieldsDraft } from "./use-user-fields-draft";
import {
  addField,
  editField,
  moveField,
  removeField,
  type DraftUserField,
} from "./user-fields-draft";
import { UserFieldsGuard } from "./user-fields-guard";
import {
  ConfirmDeletes,
  DraftNotices,
  SchemaChangedNotice,
  UserFieldDrawer,
  UserFieldRows,
  UserFieldsToolbar,
} from "./user-fields-parts";

/** What the picker is open for: a new field at a place, or a new type. */
type Picking = { kind: "add"; index: number } | { kind: "retype"; key: string };

const PICKER_CONFIG: FieldPickerConfig = {
  surface: "users",
  types: describeFieldTypes(USER_FIELD_TYPE_CATALOG),
  deriveName: userFieldName,
};

/** Where the drawer opens, for the list and drawer the workspace holds. */
function useDrawerPlacement(workspace: { current: HTMLElement | null }) {
  return fieldDrawerPlacement(
    useMediaQuery(FIELD_DRAWER_WIDE_QUERY),
    useMediaQuery(FIELD_DRAWER_OVER_LIST_QUERY),
    useElementWidth(workspace)
  );
}

function UserFieldsList({
  saved,
  header,
}: {
  saved: readonly UserFieldDefinitionRecord[];
  /** The page's trail and heading, drawn at the top of the list's column. */
  header: ReactNode;
}): JSX.Element {
  const { hasPermission } = useCurrentUserPermissions();
  const may = settingsChangesAllowed(hasPermission);
  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const state = useUserFieldsDraft(saved, { selected, select: setSelected });
  const { draft, change } = state;
  const workspace = useRef<HTMLDivElement>(null);
  const placement = useDrawerPlacement(workspace);

  const pick = (choice: FieldPickerChoice) => {
    if (picking?.kind === "retype") {
      const field = draft.find(item => item.key === picking.key);
      if (field)
        change(editField(draft, field.key, withType(field.values, choice)));
    } else if (picking?.kind === "add") {
      const added = addField(
        draft,
        withType(DEFAULT_VALUES, choice),
        picking.index
      );
      change(added.draft);
      setSelected(added.key);
    }
    setPicking(null);
  };

  const open = useMemo(
    () => draft.find(field => field.key === selected) ?? null,
    [draft, selected]
  );
  // A field not yet saved is the adder's to change; a saved one asks the
  // update grant. Nothing changes while a save is sending the draft.
  const readOnly = (field: DraftUserField) =>
    state.saving ||
    field.source === "code" ||
    (field.id === undefined ? !may.create : !may.update);

  return (
    <UnsavedChangesGuard
      isDirty={state.changes.length > 0 || state.saving}
      busy={state.saving}
      onDiscard={state.discard}
    >
      <>
        {/* The workspace is the page's own row, as the Schema Builder's is:
          the list's column holds the page's container, and the drawer docks
          beside it, at the window's right edge and from under the top bar to
          the bottom, rather than inside the page's gutter below its header. */}
        <div ref={workspace} className="flex min-w-0 items-start">
          <PageContainer className="min-w-0 flex-1">
            <div className="space-y-6">
              {header}
              <div className="space-y-4">
                {state.schemaChanged && (
                  <SchemaChangedNotice onDismiss={state.dismissSchemaChanged} />
                )}
                <UserFieldsToolbar
                  count={state.changes.length}
                  mayAdd={may.create}
                  saving={state.saving}
                  onAdd={() => setPicking({ kind: "add", index: draft.length })}
                  onDiscard={state.discard}
                  onSave={state.save}
                />
                <DraftNotices
                  refused={state.refused}
                  vanished={state.vanished}
                  failures={state.failures}
                  onDismissVanished={state.dismissVanished}
                />

                <div>
                  <UserFieldRows
                    draft={draft}
                    selected={selected}
                    may={may}
                    busy={state.saving}
                    onSelect={setSelected}
                    onMove={(key, to) => change(moveField(draft, key, to))}
                    onToggle={field =>
                      change(
                        editField(draft, field.key, {
                          ...field.values,
                          isActive: !field.values.isActive,
                        })
                      )
                    }
                    onDelete={key => {
                      change(removeField(draft, key));
                      if (selected === key) setSelected(null);
                    }}
                  />
                  {draft.length === 0 && (
                    <p className="mt-4 text-sm text-muted-foreground">
                      No fields of your own yet. Add one to give every user
                      account more to fill in.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </PageContainer>
          {open && (
            <UserFieldDrawer
              field={open}
              placement={placement}
              readOnly={readOnly(open)}
              onChange={values => change(editField(draft, open.key, values))}
              onClose={() => setSelected(null)}
              onChangeType={() => setPicking({ kind: "retype", key: open.key })}
            />
          )}
        </div>

        <ConfirmDeletes
          open={state.confirmingDeletes}
          deletes={state.deletes}
          onCancel={state.cancelDeletes}
          onConfirm={() => void state.send()}
        />
        <FieldPicker
          open={picking !== null}
          config={PICKER_CONFIG}
          title={
            picking?.kind === "retype" ? "Change the field's type" : undefined
          }
          initialLabel={
            picking?.kind === "retype"
              ? draft.find(field => field.key === picking.key)?.values.label
              : undefined
          }
          offerAddAnother={false}
          onCancel={() => setPicking(null)}
          onAdd={pick}
        />
      </>
    </UnsavedChangesGuard>
  );
}

function UserFieldsPageContent(): JSX.Element {
  const { data, isLoading, error } = useUserFields();
  const header = (
    <>
      {/* Drawn into the admin's top bar where there is one, leaving this
          box empty. */}
      <div className="empty:hidden">
        <UserBreadcrumbs currentPage="fields" />
      </div>
      <PageHeader
        title="User fields"
        description="The fields every user account has. Built-in fields and fields defined in code are shown read-only."
      />
    </>
  );
  // The list draws its own container beside the drawer; the page's other
  // states have no drawer, and sit in the page's container as any page does.
  if (!error && !isLoading && data) {
    return <UserFieldsList saved={data.fields} header={header} />;
  }
  return (
    <PageContainer>
      <div className="space-y-6">
        {header}
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>The user fields could not be loaded</AlertTitle>
            <AlertDescription>{getErrorMessage(error)}</AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Loading the user fields…
          </p>
        )}
      </div>
    </PageContainer>
  );
}

export default function GuardedUserFieldsPage(): JSX.Element {
  return (
    <UserFieldsGuard>
      <QueryErrorBoundary fallback={<PageErrorFallback />}>
        <UserFieldsPageContent />
      </QueryErrorBoundary>
    </UserFieldsGuard>
  );
}

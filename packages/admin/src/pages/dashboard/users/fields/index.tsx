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
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PageHeader,
} from "@nextlyhq/ui";
import { useQueryClient } from "@tanstack/react-query";
import { USER_FIELD_TYPE_CATALOG } from "nextly/field-catalog";
import { useMemo, useRef, useState, type JSX } from "react";

import { UnsavedChangesGuard } from "@admin/components/features/entries/EntryForm/UnsavedChangesGuard";
import {
  DEFAULT_VALUES,
  afterPanelEdit,
  panelFieldToValues,
  problemsIn,
  userFieldName,
  usersFieldSurface,
  valuesToPanelField,
  withType,
} from "@admin/components/features/settings/UserFieldForm";
import { UserBreadcrumbs } from "@admin/components/features/user-management/breadcrumbs";
import {
  describeFieldTypes,
  FieldPicker,
  FieldSettingsPanel,
  type FieldPickerChoice,
  type FieldPickerConfig,
} from "@admin/components/field-ui";
import { FieldListRow } from "@admin/components/field-ui/field-list-row";
import {
  FIELD_DRAWER_OVER_LIST_QUERY,
  FIELD_DRAWER_WIDE_QUERY,
  FieldSettingsDrawer,
  fieldDrawerPlacement,
  useElementWidth,
} from "@admin/components/field-ui/field-settings-drawer";
import {
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
} from "@admin/components/icons";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { toast } from "@admin/components/ui";
import {
  userFieldKeys,
  useUserFields,
} from "@admin/hooks/queries/useUserFields";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { getErrorMessage } from "@admin/lib/errors/error-types";
import { settingsChangesAllowed } from "@admin/lib/permissions/settings-changes";
import { cn } from "@admin/lib/utils";
import {
  createField,
  deleteField,
  reorderFields,
  updateField,
  type UserFieldDefinitionRecord,
} from "@admin/services/userFieldsApi";

import { userFieldRowBadges } from "./user-field-rows";
import {
  addField,
  changesOf,
  draftFromSaved,
  editField,
  moveField,
  removeField,
  saveChanges,
  withoutVanished,
  type DraftUserField,
  type UserFieldsDraft,
  type UserFieldsOutcome,
} from "./user-fields-draft";
import { UserFieldsGuard } from "./user-fields-guard";

/** Each type's plain name, from the catalog the picker offers. */
const USER_FIELD_TYPE_NAMES: ReadonlyMap<string, string> = new Map(
  USER_FIELD_TYPE_CATALOG.map(entry => [entry.type, entry.label])
);

const typeNameOf = (type: string) => USER_FIELD_TYPE_NAMES.get(type) ?? type;

/** The fields every user account has, built in: shown, never changed here. */
const BUILT_IN_USER_FIELDS: readonly {
  name: string;
  label: string;
  type: string;
  required: boolean;
}[] = [
  { name: "id", label: "ID", type: "text", required: true },
  { name: "email", label: "Email", type: "email", required: true },
  { name: "name", label: "Name", type: "text", required: false },
  { name: "image", label: "Image", type: "text", required: false },
  { name: "isActive", label: "Is Active", type: "checkbox", required: false },
  {
    name: "emailVerified",
    label: "Email Verified",
    type: "date",
    required: false,
  },
  { name: "createdAt", label: "Created At", type: "date", required: false },
  { name: "updatedAt", label: "Updated At", type: "date", required: false },
];

/** The routes the one save sends its changes through. */
const ROUTES_OF_THE_SAVE = {
  createField,
  updateField,
  deleteField,
  reorderFields,
};

/** What the picker is open for: a new field at a place, or a new type. */
type Picking = { kind: "add"; index: number } | { kind: "retype"; key: string };

/** What blocked a save: a field whose values the server would refuse. */
interface Refused {
  key: string;
  label: string;
  problems: string[];
}

function RowMenu({
  field,
  index,
  count,
  may,
  busy,
  onEdit,
  onMove,
  onToggle,
  onDelete,
}: {
  field: DraftUserField;
  index: number;
  count: number;
  may: { create: boolean; update: boolean; delete: boolean };
  /** While a save runs, nothing is offered: its draft is being sent. */
  busy: boolean;
  onEdit: () => void;
  onMove: (to: number) => void;
  onToggle: () => void;
  onDelete: () => void;
}): JSX.Element {
  const label = field.values.label || field.values.name;
  const own = field.source === "ui";
  // A field not yet saved exists only here, so whoever may add it may take it
  // out again; a saved one is deleted on the server, which asks its grant.
  const mayDelete = own && (field.id === undefined ? may.create : may.delete);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={busy}
          aria-label={`Actions for ${label}`}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={`Actions for ${label}`}>
        <DropdownMenuItem onSelect={onEdit}>
          {own && may.update ? "Edit settings" : "View settings"}
        </DropdownMenuItem>
        {may.update && (
          <>
            <DropdownMenuItem
              disabled={index === 0}
              onSelect={() => onMove(index - 1)}
            >
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={index === count - 1}
              onSelect={() => onMove(index + 1)}
            >
              Move down
            </DropdownMenuItem>
          </>
        )}
        {/* A field defined in code changes only in code. */}
        {own && may.update && (
          <DropdownMenuItem onSelect={onToggle}>
            {field.values.isActive ? "Turn off" : "Turn on"}
          </DropdownMenuItem>
        )}
        {mayDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive" onSelect={onDelete}>
              Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserFieldsList({
  saved,
}: {
  saved: readonly UserFieldDefinitionRecord[];
}): JSX.Element {
  const queryClient = useQueryClient();
  const { hasPermission } = useCurrentUserPermissions();
  const may = settingsChangesAllowed(hasPermission);

  // The draft, and the saved fields it was last compared with. New saved
  // fields are taken up while nothing is pending, or right after a save that
  // did everything, so the draft never drifts from what the server holds.
  const [draft, setDraft] = useState<UserFieldsDraft>(() =>
    draftFromSaved(saved)
  );
  const [baseline, setBaseline] = useState(saved);
  const [retake, setRetake] = useState(false);
  // Fields the draft held that were deleted elsewhere while changes waited.
  const [vanished, setVanished] = useState<string[]>([]);
  if (saved !== baseline) {
    if (retake || changesOf(draft, baseline).length === 0) {
      setDraft(draftFromSaved(saved));
    } else {
      const kept = withoutVanished(draft, saved);
      if (kept.vanished.length > 0) {
        setDraft(kept.draft);
        setVanished(kept.vanished);
      }
    }
    setBaseline(saved);
    setRetake(false);
  }
  const changes = useMemo(() => changesOf(draft, baseline), [draft, baseline]);
  const dirty = changes.length > 0;

  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [failures, setFailures] = useState<UserFieldsOutcome[]>([]);
  const [schemaChanged, setSchemaChanged] = useState(false);
  const [confirmingDeletes, setConfirmingDeletes] = useState(false);

  const workspace = useRef<HTMLDivElement>(null);
  const placement = fieldDrawerPlacement(
    useMediaQuery(FIELD_DRAWER_WIDE_QUERY),
    useMediaQuery(FIELD_DRAWER_OVER_LIST_QUERY),
    useElementWidth(workspace)
  );

  const pickerConfig = useMemo<FieldPickerConfig>(
    () => ({
      surface: "users",
      types: describeFieldTypes(USER_FIELD_TYPE_CATALOG),
      deriveName: userFieldName,
    }),
    []
  );

  const change = (next: UserFieldsDraft) => {
    setDraft(next);
    setRefused(null);
  };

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

  const deletes = changes.filter(item => item.kind === "delete");

  const save = () => {
    // Checked as the server checks them, before anything is sent: a field it
    // would refuse is opened, with what is wrong, and nothing is saved.
    for (const item of changes) {
      if (item.kind !== "create" && item.kind !== "update") continue;
      const field = draft.find(entry =>
        item.kind === "create" ? entry.key === item.key : entry.id === item.id
      );
      if (!field) continue;
      const { problems } = problemsIn(
        item.kind === "create" ? "create" : "edit",
        field.values
      );
      if (problems.length > 0) {
        setRefused({ key: field.key, label: item.label, problems });
        setSelected(field.key);
        return;
      }
    }
    // Deleting a field removes its values on every account: asked first.
    if (deletes.length > 0) {
      setConfirmingDeletes(true);
      return;
    }
    void send();
  };

  const send = async () => {
    setConfirmingDeletes(false);
    setSaving(true);
    // Where the open field stands, so its drawer follows it to the new key a
    // field gets when it is created.
    const openAt = draft.findIndex(field => field.key === selected);
    const result = await saveChanges(draft, changes, ROUTES_OF_THE_SAVE);
    setDraft(result.draft);
    if (openAt !== -1) setSelected(result.draft[openAt].key);
    const failed = result.outcomes.filter(outcome => !outcome.ok);
    setFailures(failed);
    if (
      result.outcomes.some(
        outcome =>
          outcome.ok &&
          (outcome.change.kind === "create" || outcome.change.kind === "delete")
      )
    ) {
      setSchemaChanged(true);
    }
    // Everything done: the saved fields the refresh brings become the draft.
    // Anything failed stays pending against them. Asked of that one refresh
    // only, so a later one never replaces edits made after this save.
    setRetake(failed.length === 0);
    await queryClient.invalidateQueries({ queryKey: userFieldKeys.all() });
    setRetake(false);
    setSaving(false);
    if (failed.length === 0) {
      toast.success(
        result.outcomes.length === 1
          ? "1 change saved"
          : `${result.outcomes.length} changes saved`
      );
    } else {
      toast.error(
        `${failed.length} of ${result.outcomes.length} changes could not be saved`
      );
    }
  };

  const discard = () => {
    change(draftFromSaved(baseline));
    setFailures([]);
    setSelected(null);
  };

  const open = draft.find(field => field.key === selected) ?? null;
  const panelField = open ? valuesToPanelField(open.values) : null;
  const openReadOnly =
    open !== null &&
    (saving ||
      open.source === "code" ||
      (open.id === undefined ? !may.create : !may.update));

  return (
    <UnsavedChangesGuard
      isDirty={dirty || saving}
      busy={saving}
      onDiscard={discard}
    >
      <div className="space-y-4">
        {schemaChanged && (
          <Alert>
            <RefreshCw className="h-4 w-4" />
            <AlertTitle>Schema change detected</AlertTitle>
            <AlertDescription className="flex items-center justify-between">
              <span>
                Restart the server (
                <code className="rounded-sm bg-muted px-1 py-0.5 text-xs">
                  next dev
                </code>
                ) for new fields to take effect in the database.
              </span>
              <Button
                variant="ghost"
                size="md"
                onClick={() => setSchemaChanged(false)}
              >
                Dismiss
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            {dirty
              ? `${changes.length} unsaved ${changes.length === 1 ? "change" : "changes"}`
              : "No unsaved changes"}
          </p>
          <div className="ml-auto flex items-center gap-2">
            {may.create && (
              <Button
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => setPicking({ kind: "add", index: draft.length })}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add field
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={!dirty || saving}
              onClick={discard}
            >
              Discard all
            </Button>
            <Button size="sm" disabled={!dirty || saving} onClick={save}>
              {saving ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                  Saving…
                </>
              ) : (
                "Save"
              )}
            </Button>
          </div>
        </div>

        {refused && (
          <Alert variant="destructive">
            <AlertTitle>{`${refused.label} cannot be saved yet`}</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4">
                {refused.problems.map(problem => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        {vanished.length > 0 && (
          <Alert>
            <AlertTitle>Deleted elsewhere</AlertTitle>
            <AlertDescription className="flex items-center justify-between gap-2">
              <span>
                {`${vanished.join(", ")} ${vanished.length === 1 ? "was" : "were"} deleted while your changes waited, so ${vanished.length === 1 ? "it is" : "they are"} no longer listed, and changes to ${vanished.length === 1 ? "it" : "them"} were dropped.`}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setVanished([])}>
                Dismiss
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {failures.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>Some changes were not saved</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4">
                {failures.map((outcome, index) => (
                  // Labels need not be unique; the list's order is its own.
                  <li key={index}>
                    {`${outcome.change.label}: ${getErrorMessage(outcome.error)}`}
                  </li>
                ))}
              </ul>
              They are still waiting to be saved.
            </AlertDescription>
          </Alert>
        )}

        <div ref={workspace} className="flex min-w-0 items-start">
          <div className="min-w-0 flex-1">
            <div role="list" aria-label="User fields" className="-mx-2">
              {BUILT_IN_USER_FIELDS.map(field => (
                <div role="listitem" key={field.name}>
                  <FieldListRow
                    data-testid={`user-field-row-${field.name}`}
                    type={field.type}
                    label={field.label}
                    typeName={typeNameOf(field.type)}
                    name={field.name}
                    badges={userFieldRowBadges({
                      origin: "built-in",
                      required: field.required,
                      isActive: true,
                    })}
                  />
                </div>
              ))}
              {draft.map((field, index) => (
                <div role="listitem" key={field.key}>
                  <FieldListRow
                    data-testid={`user-field-row-${field.values.name}`}
                    type={field.values.type}
                    label={field.values.label || field.values.name}
                    typeName={typeNameOf(field.values.type)}
                    name={field.values.name}
                    selected={field.key === selected}
                    badges={userFieldRowBadges({
                      origin: field.source,
                      required: field.values.required,
                      isActive: field.values.isActive,
                    })}
                    // The row's text opens its settings in the drawer.
                    renderItem={(content, itemClassName) => (
                      <button
                        type="button"
                        aria-pressed={field.key === selected}
                        onClick={() => setSelected(field.key)}
                        className={cn(
                          itemClassName,
                          "text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                        )}
                      >
                        {content}
                      </button>
                    )}
                    trailing={
                      <RowMenu
                        field={field}
                        index={index}
                        count={draft.length}
                        may={may}
                        busy={saving}
                        onEdit={() => setSelected(field.key)}
                        onMove={to => change(moveField(draft, field.key, to))}
                        onToggle={() =>
                          change(
                            editField(draft, field.key, {
                              ...field.values,
                              isActive: !field.values.isActive,
                            })
                          )
                        }
                        onDelete={() => {
                          change(removeField(draft, field.key));
                          if (selected === field.key) setSelected(null);
                        }}
                      />
                    }
                  />
                </div>
              ))}
            </div>
            {draft.length === 0 && (
              <p className="mt-4 text-sm text-muted-foreground">
                No fields of your own yet. Add one to give every user account
                more to fill in.
              </p>
            )}
          </div>

          {open && panelField && (
            <FieldSettingsDrawer
              placement={placement}
              fieldTitle={open.values.label || open.values.name}
              onClose={() => setSelected(null)}
              footerNote="Changes wait here until you save the page."
              notice={
                open.source === "code" ? (
                  <p className="border-b border-border px-4 py-3 text-xs text-muted-foreground">
                    Defined in code. Change it in your project&apos;s
                    configuration.
                  </p>
                ) : undefined
              }
            >
              <FieldSettingsPanel
                // Each field starts its own tab and lists afresh.
                key={open.key}
                surface={usersFieldSurface(open.id !== undefined)}
                field={panelField}
                ancestors={[]}
                siblings={[]}
                saved={open.id !== undefined}
                readOnly={openReadOnly}
                onChange={next =>
                  change(
                    editField(
                      draft,
                      open.key,
                      panelFieldToValues(
                        afterPanelEdit(panelField, next),
                        open.values
                      )
                    )
                  )
                }
                // A phone's sheet closes by its back control instead.
                onClose={
                  placement === "sheet" ? undefined : () => setSelected(null)
                }
                // Before the field is saved its type is still a choice to remake.
                actions={
                  open.id === undefined &&
                  !openReadOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setPicking({ kind: "retype", key: open.key })
                      }
                    >
                      Change type…
                    </Button>
                  )
                }
              />
            </FieldSettingsDrawer>
          )}
        </div>

        <AlertDialog
          open={confirmingDeletes}
          onOpenChange={next => !next && setConfirmingDeletes(false)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {deletes.length === 1
                  ? "Delete this field?"
                  : `Delete ${deletes.length} fields?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {`${deletes.map(item => item.label).join(", ")} ${deletes.length === 1 ? "is" : "are"} removed from every user account, with the values stored in ${deletes.length === 1 ? "it" : "them"}. The rest of your changes are saved with ${deletes.length === 1 ? "it" : "them"}.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep them</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => void send()}
              >
                Delete and save
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <FieldPicker
          open={picking !== null}
          config={pickerConfig}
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
          onAdd={choice => pick(choice)}
        />
      </div>
    </UnsavedChangesGuard>
  );
}

function UserFieldsPageContent(): JSX.Element {
  const { data, isLoading, error } = useUserFields();
  return (
    <div className="space-y-6">
      {/* Drawn into the admin's top bar where there is one, leaving this
          box empty. */}
      <div className="empty:hidden">
        <UserBreadcrumbs currentPage="fields" />
      </div>
      <PageHeader
        title="User fields"
        description="The fields every user account has. Built-in fields and fields defined in code are shown read-only."
      />
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>The user fields could not be loaded</AlertTitle>
          <AlertDescription>{getErrorMessage(error)}</AlertDescription>
        </Alert>
      ) : isLoading || !data ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading the user fields…
        </p>
      ) : (
        <UserFieldsList saved={data.fields} />
      )}
    </div>
  );
}

export default function GuardedUserFieldsPage(): JSX.Element {
  return (
    <UserFieldsGuard>
      <QueryErrorBoundary fallback={<PageErrorFallback />}>
        <PageContainer>
          <UserFieldsPageContent />
        </PageContainer>
      </QueryErrorBoundary>
    </UserFieldsGuard>
  );
}

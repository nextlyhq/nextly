"use client";

/**
 * The user fields page's parts: the notices above the list, its toolbar, the
 * rows with their menus, the drawer a field is edited in, and the question
 * asked before deletes are saved.
 *
 * @module pages/dashboard/users/fields/user-fields-parts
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
} from "@nextlyhq/ui";
import { USER_FIELD_TYPE_CATALOG } from "nextly/field-catalog";
import { useMemo, type JSX } from "react";

import {
  afterPanelEdit,
  panelFieldToValues,
  usersFieldSurface,
  valuesToPanelField,
} from "@admin/components/features/settings/UserFieldForm";
import { FieldSettingsPanel } from "@admin/components/field-ui";
import { FieldListRow } from "@admin/components/field-ui/field-list-row";
import {
  FieldSettingsDrawer,
  type FieldDrawerPlacement,
} from "@admin/components/field-ui/field-settings-drawer";
import {
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
} from "@admin/components/icons";
import { getErrorMessage } from "@admin/lib/errors/error-types";
import type { SettingsChanges } from "@admin/lib/permissions/settings-changes";
import { cn } from "@admin/lib/utils";

import type { Refused } from "./use-user-fields-draft";
import { userFieldRowBadges } from "./user-field-rows";
import type {
  DraftUserField,
  UserFieldsChange,
  UserFieldsOutcome,
} from "./user-fields-draft";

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

const one = (count: number, single: string, several: string) =>
  count === 1 ? single : several;

export function SchemaChangedNotice({
  onDismiss,
}: {
  onDismiss: () => void;
}): JSX.Element {
  return (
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
        <Button variant="ghost" size="md" onClick={onDismiss}>
          Dismiss
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** What stopped a save, what vanished under it, and what it could not do. */
export function DraftNotices({
  refused,
  vanished,
  failures,
  onDismissVanished,
}: {
  refused: Refused | null;
  vanished: readonly string[];
  failures: readonly UserFieldsOutcome[];
  onDismissVanished: () => void;
}): JSX.Element {
  return (
    <>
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
              {`${vanished.join(", ")} ${one(vanished.length, "was", "were")} deleted while your changes waited, so ${one(vanished.length, "it is", "they are")} no longer listed, and changes to ${one(vanished.length, "it", "them")} were dropped.`}
            </span>
            <Button variant="ghost" size="sm" onClick={onDismissVanished}>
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
    </>
  );
}

export function UserFieldsToolbar({
  count,
  mayAdd,
  saving,
  onAdd,
  onDiscard,
  onSave,
}: {
  count: number;
  mayAdd: boolean;
  saving: boolean;
  onAdd: () => void;
  onDiscard: () => void;
  onSave: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-sm text-muted-foreground">
        {count > 0
          ? `${count} unsaved ${one(count, "change", "changes")}`
          : "No unsaved changes"}
      </p>
      <div className="ml-auto flex items-center gap-2">
        {mayAdd && (
          <Button variant="outline" size="sm" disabled={saving} onClick={onAdd}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add field
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={count === 0 || saving}
          onClick={onDiscard}
        >
          Discard all
        </Button>
        <Button size="sm" disabled={count === 0 || saving} onClick={onSave}>
          {saving ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Saving…
            </>
          ) : (
            "Save"
          )}
        </Button>
      </div>
    </div>
  );
}

/** What a row's menu offers for a field, by who may do what. */
interface RowOffers {
  edits: boolean;
  moves: boolean;
  toggles: boolean;
  deletes: boolean;
}

/**
 * A field defined in code changes only in code. A field not yet saved exists
 * only here, so whoever may add it may change and take it out again; a saved
 * one asks the grant its change asks on the server.
 */
function offersFor(field: DraftUserField, may: SettingsChanges): RowOffers {
  const own = field.source === "ui";
  const fresh = field.id === undefined;
  return {
    edits: own && (fresh ? may.create : may.update),
    moves: may.update,
    toggles: own && (fresh ? may.create : may.update),
    deletes: own && (fresh ? may.create : may.delete),
  };
}

function RowMenu({
  field,
  index,
  count,
  offers,
  busy,
  onEdit,
  onMove,
  onToggle,
  onDelete,
}: {
  field: DraftUserField;
  index: number;
  count: number;
  offers: RowOffers;
  /** While a save runs, nothing is offered: its draft is being sent. */
  busy: boolean;
  onEdit: () => void;
  onMove: (to: number) => void;
  onToggle: () => void;
  onDelete: () => void;
}): JSX.Element {
  const label = field.values.label || field.values.name;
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
          {offers.edits ? "Edit settings" : "View settings"}
        </DropdownMenuItem>
        {offers.moves && (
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
        {offers.toggles && (
          <DropdownMenuItem onSelect={onToggle}>
            {field.values.isActive ? "Turn off" : "Turn on"}
          </DropdownMenuItem>
        )}
        {offers.deletes && (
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

/** The built-in fields, then the draft's, each as the shared row. */
export function UserFieldRows({
  draft,
  selected,
  may,
  busy,
  onSelect,
  onMove,
  onToggle,
  onDelete,
}: {
  draft: readonly DraftUserField[];
  selected: string | null;
  may: SettingsChanges;
  busy: boolean;
  onSelect: (key: string) => void;
  onMove: (key: string, to: number) => void;
  onToggle: (field: DraftUserField) => void;
  onDelete: (key: string) => void;
}): JSX.Element {
  return (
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
                onClick={() => onSelect(field.key)}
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
                offers={offersFor(field, may)}
                busy={busy}
                onEdit={() => onSelect(field.key)}
                onMove={to => onMove(field.key, to)}
                onToggle={() => onToggle(field)}
                onDelete={() => onDelete(field.key)}
              />
            }
          />
        </div>
      ))}
    </div>
  );
}

/** The open field's settings in the shared drawer. */
export function UserFieldDrawer({
  field,
  placement,
  readOnly,
  onChange,
  onClose,
  onChangeType,
}: {
  field: DraftUserField;
  placement: FieldDrawerPlacement;
  readOnly: boolean;
  onChange: (values: DraftUserField["values"]) => void;
  onClose: () => void;
  onChangeType: () => void;
}): JSX.Element {
  const saved = field.id !== undefined;
  // One surface while the field stays saved or not: its choices editor is a
  // component the surface makes, and a new one each draw would remount it,
  // losing the focus of whoever is typing in it.
  const surface = useMemo(() => usersFieldSurface(saved), [saved]);
  const panelField = valuesToPanelField(field.values);
  return (
    <FieldSettingsDrawer
      placement={placement}
      fieldTitle={field.values.label || field.values.name}
      onClose={onClose}
      footerNote="Changes wait here until you save the page."
      notice={
        field.source === "code" ? (
          <p className="border-b border-border px-4 py-3 text-xs text-muted-foreground">
            Defined in code. Change it in your project&apos;s configuration.
          </p>
        ) : undefined
      }
    >
      <FieldSettingsPanel
        // Each field starts its own tab and lists afresh.
        key={field.key}
        surface={surface}
        field={panelField}
        ancestors={[]}
        siblings={[]}
        saved={saved}
        readOnly={readOnly}
        onChange={next =>
          onChange(
            panelFieldToValues(afterPanelEdit(panelField, next), field.values)
          )
        }
        // A phone's sheet closes by its back control instead.
        onClose={placement === "sheet" ? undefined : onClose}
        // Before the field is saved its type is still a choice to remake.
        actions={
          !saved &&
          !readOnly && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onChangeType}
            >
              Change type…
            </Button>
          )
        }
      />
    </FieldSettingsDrawer>
  );
}

/** Asked before a save sends deletes: each removes values on every account. */
export function ConfirmDeletes({
  open,
  deletes,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  deletes: readonly UserFieldsChange[];
  onCancel: () => void;
  onConfirm: () => void;
}): JSX.Element {
  const count = deletes.length;
  return (
    <AlertDialog open={open} onOpenChange={next => !next && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {count === 1 ? "Delete this field?" : `Delete ${count} fields?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {`${deletes.map(item => item.label).join(", ")} ${one(count, "is", "are")} removed from every user account, with the values stored in ${one(count, "it", "them")}. The rest of your changes are saved with ${one(count, "it", "them")}.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep them</AlertDialogCancel>
          {/* The dialog's own destructive action: its solid fill and hover
              keep the label readable in both modes. */}
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Delete and save
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

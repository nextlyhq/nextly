"use client";

import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
} from "@nextlyhq/ui";
import { USER_FIELD_TYPE_CATALOG } from "nextly/field-catalog";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  positionInList,
  sortableAnnouncements,
  useSortableSensors,
} from "@admin/components/features/entries/fields/structured/field-array-helpers";
import { UserBreadcrumbs } from "@admin/components/features/user-management/breadcrumbs";
import {
  AlertTriangle,
  AlignLeft,
  Link2,
  Phone,
  Calendar,
  CheckSquare,
  Circle,
  Edit,
  Eye,
  GripVertical,
  Hash,
  List,
  Loader2,
  Lock,
  Mail,
  MoreHorizontal,
  Plus,
  Puzzle,
  RefreshCw,
  Trash2,
  Type,
  Users,
  Columns,
  type LucideIcon,
} from "@admin/components/icons";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { Pagination } from "@admin/components/shared/pagination";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { SearchBar } from "@admin/components/shared/search-bar";
import { toast } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { PAGINATION } from "@admin/constants/pagination";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import {
  useDeleteUserField,
  useReorderUserFields,
  useUserFields,
} from "@admin/hooks/queries/useUserFields";
import { formatDateWithAdminTimezone } from "@admin/hooks/useAdminDateFormatter";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { usePagination } from "@admin/hooks/usePagination";
import { navigateTo } from "@admin/lib/navigation";
import {
  settingsChangesAllowed,
  type SettingsChanges,
} from "@admin/lib/permissions/settings-changes";
import { cn } from "@admin/lib/utils";
import type {
  UserFieldDefinitionRecord,
  UserFieldType,
} from "@admin/services/userFieldsApi";

import { UserFieldsGuard } from "./user-fields-guard";

// ============================================================
// Field Type Badge Config
// ============================================================

/**
 * Each built-in user field type's badge colour and icon. Its name is not kept
 * here: it is the catalog's (`USER_FIELD_TYPE_CATALOG`), the one the user-field
 * picker shows, so a type has one name on both screens.
 */
const FIELD_TYPE_CONFIG: Record<
  UserFieldType,
  {
    variant: "default" | "primary" | "success";
    icon: LucideIcon;
  }
> = {
  text: { variant: "default", icon: Type },
  textarea: { variant: "default", icon: AlignLeft },
  number: { variant: "primary", icon: Hash },
  email: { variant: "primary", icon: Mail },
  url: { variant: "primary", icon: Link2 },
  phone: { variant: "primary", icon: Phone },
  select: { variant: "success", icon: List },
  radio: { variant: "success", icon: Circle },
  checkbox: { variant: "default", icon: CheckSquare },
  date: { variant: "default", icon: Calendar },
};

/** Each built-in user field type's name, as the user-field picker shows it. */
const USER_FIELD_TYPE_NAMES: ReadonlyMap<string, string> = new Map(
  USER_FIELD_TYPE_CATALOG.map(entry => [entry.type, entry.label])
);

/** Presentation for a plugin-contributed type the built-in map does not cover. */
const PLUGIN_FIELD_TYPE_CONFIG = {
  label: "Custom",
  variant: "default" as const,
  icon: Puzzle,
};

/**
 * The badge name, colour and icon for a field type, falling back to a generic
 * "Custom" presentation for plugin-contributed types outside the built-in
 * scalar set.
 */
export function fieldTypeConfig(type: string): {
  label: string;
  variant: "default" | "primary" | "success";
  icon: LucideIcon;
} {
  const builtIn = (
    FIELD_TYPE_CONFIG as Record<
      string,
      (typeof FIELD_TYPE_CONFIG)[UserFieldType] | undefined
    >
  )[type];
  if (builtIn === undefined) return PLUGIN_FIELD_TYPE_CONFIG;
  return { ...builtIn, label: USER_FIELD_TYPE_NAMES.get(type) ?? type };
}

// ============================================================
// Static User Fields (built-in, read-only)
// ============================================================

interface StaticField {
  name: string;
  label: string;
  type: UserFieldType;
  required: boolean;
}

const STATIC_USER_FIELDS: StaticField[] = [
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

// ============================================================
// Helper: Format Date
// ============================================================

function formatDate(dateValue?: string): string {
  return formatDateWithAdminTimezone(
    dateValue,
    {
      year: "numeric",
      month: "short",
      day: "numeric",
    },
    "N/A"
  );
}

// ============================================================
// Delete Dialog Component
// ============================================================

function FieldDeleteDialog({
  open,
  onOpenChange,
  field,
  onConfirm,
  isLoading,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  field: { id: string; name: string; label: string } | null;
  onConfirm: () => void;
  isLoading: boolean;
}) {
  if (!field) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        aria-describedby="delete-field-description"
        role="alertdialog"
      >
        <DialogHeader>
          <DialogTitle>Delete User Field?</DialogTitle>
          <DialogDescription id="delete-field-description">
            Are you sure you want to delete the field{" "}
            <strong>{field.label}</strong> (<code>{field.name}</code>)? This
            action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={onConfirm}
            disabled={isLoading}
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Deleting...
              </>
            ) : (
              "Delete"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Static Field Row Component (read-only, non-draggable)
// ============================================================

function StaticFieldRow({ field }: { field: StaticField }) {
  const typeConfig = fieldTypeConfig(field.type);
  const TypeIcon = typeConfig.icon;

  return (
    <TableRow>
      {/* Lock icon + Name */}
      <TableCell className="whitespace-nowrap text-base">
        <div className="flex items-center gap-2">
          <span
            className="text-muted-foreground shrink-0"
            title="Built-in field (read-only)"
          >
            <Lock className="h-4 w-4" />
          </span>
          <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-sm">
            {field.name}
          </code>
        </div>
      </TableCell>

      {/* Label */}
      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
        {field.label}
      </TableCell>

      {/* Type */}
      <TableCell className="whitespace-nowrap text-base">
        <Badge variant={typeConfig.variant} className="gap-1 shadow-none">
          <TypeIcon className="h-3 w-3" />
          {typeConfig.label}
        </Badge>
      </TableCell>

      {/* Required */}
      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
        {field.required ? "Yes" : "No"}
      </TableCell>

      {/* Source */}
      <TableCell className="whitespace-nowrap text-base">
        <Badge variant="default" className="shadow-none">
          Built-in
        </Badge>
      </TableCell>

      {/* Status */}
      <TableCell className="whitespace-nowrap text-base">
        <Badge variant="success" className="shadow-none">
          Active
        </Badge>
      </TableCell>

      {/* Created */}
      <TableCell className="whitespace-nowrap text-sm text-muted-foreground hidden lg:table-cell">
        —
      </TableCell>

      {/* Actions */}
      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
        —
      </TableCell>
    </TableRow>
  );
}

// ============================================================
// Sortable Row Component
// ============================================================

function SortableFieldRow({
  field,
  onEdit,
  onView,
  onDelete,
  changes,
}: {
  field: UserFieldDefinitionRecord;
  onEdit: (field: UserFieldDefinitionRecord) => void;
  onView: (field: UserFieldDefinitionRecord) => void;
  onDelete: (field: UserFieldDefinitionRecord) => void;
  /** The settings changes the reader may make; without one, its control is not offered. */
  changes: SettingsChanges;
}) {
  // Reordering and editing a field are offered only to a reader holding
  // update, and deleting one only to a reader holding delete. Every reader may
  // open a field to see it: one that may not change it, like anyone opening a
  // code-defined field, gets View, and the form shows it read-only.
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: field.id, disabled: !changes.update });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const typeConfig = fieldTypeConfig(field.type);
  const TypeIcon = typeConfig.icon;
  const isCode = field.source === "code";
  const viewOnly = isCode || !changes.update;
  const open = () => (viewOnly ? onView(field) : onEdit(field));

  return (
    <TableRow
      ref={setNodeRef}
      style={style}
      className={cn(
        "hover-unified-table-row cursor-pointer",
        isDragging && "bg-muted opacity-80"
      )}
      onClick={open}
    >
      {/* Drag handle + Name */}
      <TableCell className="whitespace-nowrap text-base">
        <div className="flex items-center gap-2">
          {changes.update && (
            <span
              className="shrink-0 cursor-grab touch-none text-muted-foreground hover:text-foreground"
              {...attributes}
              {...listeners}
              tabIndex={0}
              aria-label={`Drag to reorder ${field.label}`}
              onClick={e => e.stopPropagation()}
            >
              <GripVertical className="h-4 w-4" />
            </span>
          )}
          <code
            className="text-sm bg-muted px-1.5 py-0.5 rounded-sm font-mono cursor-pointer hover-unified transition-colors"
            onClick={e => {
              e.stopPropagation();
              open();
            }}
            role="button"
            tabIndex={0}
            onKeyDown={e => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                open();
              }
            }}
          >
            {field.name}
          </code>
        </div>
      </TableCell>

      {/* Label */}
      <TableCell className="whitespace-nowrap text-sm">{field.label}</TableCell>

      {/* Type */}
      <TableCell className="whitespace-nowrap text-sm">
        <Badge variant={typeConfig.variant} className="gap-1 shadow-none">
          <TypeIcon className="h-3 w-3" />
          {typeConfig.label}
        </Badge>
      </TableCell>

      {/* Required */}
      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
        {field.required ? "Yes" : "No"}
      </TableCell>

      {/* Source */}
      <TableCell className="whitespace-nowrap text-sm">
        {isCode ? (
          <Badge variant="default" className="shadow-none">
            Code
          </Badge>
        ) : (
          <Badge variant="primary" className="shadow-none">
            Custom
          </Badge>
        )}
      </TableCell>

      {/* Status */}
      <TableCell className="whitespace-nowrap text-sm">
        {field.isActive ? (
          <Badge variant="success" className="shadow-none">
            Active
          </Badge>
        ) : (
          <Badge variant="warning" className="shadow-none">
            Inactive
          </Badge>
        )}
      </TableCell>

      {/* Created */}
      <TableCell className="whitespace-nowrap text-sm text-muted-foreground hidden lg:table-cell">
        {formatDate(field.createdAt)}
      </TableCell>

      {/* Actions */}
      <TableCell
        className="whitespace-nowrap text-sm"
        onClick={e => e.stopPropagation()}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm">
              <MoreHorizontal className="h-4 w-4" />
              <span className="sr-only">Open menu</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {viewOnly ? (
              <DropdownMenuItem onClick={() => onView(field)}>
                <Eye className="h-4 w-4" />
                View
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => onEdit(field)}>
                <Edit className="h-4 w-4" />
                Edit
              </DropdownMenuItem>
            )}
            {!isCode && changes.delete && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => onDelete(field)}
                  className="text-destructive focus:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}

// ============================================================
// User Fields Table Component
// ============================================================

function UserFieldsTable() {
  // The settings changes this reader may make, each offered only to a reader
  // holding the permission it asks.
  const { hasPermission } = useCurrentUserPermissions();
  const changes = settingsChangesAllowed(hasPermission);

  // Pagination state
  const { page, pageSize, setPage, setPageSize, resetPage } = usePagination();

  // Search state
  const [search, setSearch] = useState("");

  // Delete dialog state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [fieldToDelete, setFieldToDelete] = useState<{
    id: string;
    name: string;
    label: string;
  } | null>(null);

  // Restart banner state
  const [showRestartBanner, setShowRestartBanner] = useState(false);

  // Local reorder state (optimistic updates)
  const [localFields, setLocalFields] = useState<
    UserFieldDefinitionRecord[] | null
  >(null);

  // Pointer AND keyboard, from the hook every sortable surface shares. The
  // pointer-only pair this replaced left the table unreachable from the
  // keyboard.
  const sensors = useSortableSensors();

  // Fetch fields
  const { data, isLoading, isError, error } = useUserFields();

  // Sync local fields with server data
  useEffect(() => {
    if (data?.fields) {
      setLocalFields(data.fields);
    }
  }, [data]);

  // Delete mutation
  const { mutate: doDelete, isPending: isDeleting } = useDeleteUserField();

  // Reorder mutation
  const { mutate: doReorder } = useReorderUserFields();

  // Client-side search filtering (static fields)
  const filteredStaticFields = useMemo(() => {
    if (!search.trim()) return STATIC_USER_FIELDS;
    const q = search.toLowerCase();
    return STATIC_USER_FIELDS.filter(
      f =>
        f.name.toLowerCase().includes(q) ||
        f.label.toLowerCase().includes(q) ||
        f.type.toLowerCase().includes(q)
    );
  }, [search]);

  // Client-side search filtering (custom fields)
  const filteredFields = useMemo(() => {
    const fields = localFields || [];
    if (!search.trim()) return fields;
    const q = search.toLowerCase();
    return fields.filter(
      f =>
        f.name.toLowerCase().includes(q) ||
        f.label.toLowerCase().includes(q) ||
        f.type.toLowerCase().includes(q)
    );
  }, [localFields, search]);

  // Client-side pagination
  const totalItems = filteredFields.length;
  const totalPages = Math.ceil(totalItems / pageSize);
  const paginatedFields = useMemo(() => {
    const start = page * pageSize;
    return filteredFields.slice(start, start + pageSize);
  }, [filteredFields, page, pageSize]);

  // Said about the FIELD, and placed within the PAGE the reader is looking
  // at -- the same list the sortable context holds -- rather than within every
  // field the install has, most of which are not on screen.
  const pageIds = paginatedFields.map(f => f.id);
  const announcements = sortableAnnouncements({
    describe: ({ id }) => paginatedFields.find(f => f.id === id)?.label,
    place: ({ id }) => positionInList(pageIds, id),
  });

  // Reset page when search changes
  useEffect(() => {
    resetPage();
  }, [search, resetPage]);

  // Action handlers
  const handleEdit = useCallback((field: UserFieldDefinitionRecord) => {
    navigateTo(buildRoute(ROUTES.USERS_FIELDS_EDIT, { id: field.id }));
  }, []);

  const handleView = useCallback((field: UserFieldDefinitionRecord) => {
    // The edit page, which shows the field read-only to a reader who may not
    // change it (anyone, for a code-defined field)
    navigateTo(buildRoute(ROUTES.USERS_FIELDS_EDIT, { id: field.id }));
  }, []);

  const handleDelete = useCallback((field: UserFieldDefinitionRecord) => {
    setFieldToDelete({ id: field.id, name: field.name, label: field.label });
    setDeleteDialogOpen(true);
  }, []);

  const handleConfirmDelete = useCallback(() => {
    if (!fieldToDelete) return;
    doDelete(fieldToDelete.id, {
      onSuccess: () => {
        toast.success("Field deleted", {
          description: `${fieldToDelete.label} has been deleted.`,
        });
        setDeleteDialogOpen(false);
        setFieldToDelete(null);
        setShowRestartBanner(true);
      },
      onError: (err: Error) => {
        toast.error("Delete failed", {
          description: err.message || "Failed to delete the field.",
        });
      },
    });
  }, [fieldToDelete, doDelete]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const fields = localFields || [];
      const oldIndex = fields.findIndex(f => f.id === active.id);
      const newIndex = fields.findIndex(f => f.id === over.id);
      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

      // Optimistic reorder
      const reordered = arrayMove(fields, oldIndex, newIndex);
      setLocalFields(reordered);

      // Send reorder to API
      doReorder(
        reordered.map(f => f.id),
        {
          onError: () => {
            // Revert optimistic update on failure
            if (data?.fields) {
              setLocalFields(data.fields);
            }
            toast.error("Reorder failed", {
              description: "Failed to update field order. Please try again.",
            });
          },
        }
      );
    },
    [localFields, doReorder, data]
  );

  // Error state
  if (isError) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex-1 max-w-md w-full">
            <SearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search fields by name or label..."
              isLoading={false}
            />
          </div>
        </div>
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>
            {error instanceof Error
              ? error.message
              : "Failed to load user fields. Please try again."}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  // Loading state (initial load only)
  if (isLoading && !data) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex-1 max-w-md w-full">
            <SearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search fields by name or label..."
              isLoading={true}
            />
          </div>
        </div>
        <TableSkeleton columns={8} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Restart banner */}
      {showRestartBanner && (
        <Alert>
          <RefreshCw className="h-4 w-4" />
          <AlertTitle>Schema change detected</AlertTitle>
          <AlertDescription className="flex items-center justify-between">
            <span>
              Restart the server (
              <code className="text-xs bg-muted px-1 py-0.5 rounded-sm">
                next dev
              </code>
              ) for new fields to take effect in the database.
            </span>
            <Button
              variant="ghost"
              size="md"
              onClick={() => setShowRestartBanner(false)}
            >
              Dismiss
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Toolbar: Search + Action button */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto">
          <div className="flex-1 max-w-md w-full">
            <SearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search fields by name or label..."
              isLoading={isLoading}
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="md" className="bg-background">
            <Columns className="h-4 w-4" />
            Columns
          </Button>
        </div>
      </div>

      {/* Table with DnD */}
      {filteredStaticFields.length === 0 && paginatedFields.length === 0 ? (
        <div className="border rounded-md p-12 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-md bg-muted mx-auto mb-4">
            <Users className="h-7 w-7 text-muted-foreground" />
          </div>
          <h3 className="text-base font-medium mb-1">
            No fields match your search
          </h3>
          <p className="text-sm text-muted-foreground mb-5 max-w-sm mx-auto">
            Try a different search term or clear the filter.
          </p>
        </div>
      ) : (
        <div className="table-wrapper rounded-md  border border-border bg-card overflow-hidden">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
            accessibility={{ announcements }}
          >
            <Table aria-label="User fields table" className="min-w-max">
              <TableHeader className="bg-[var(--nx-table-header-bg)]">
                <TableRow>
                  <TableHead className="w-50">Name</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Required</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden lg:table-cell">
                    Created
                  </TableHead>
                  <TableHead className="w-25">Actions</TableHead>
                </TableRow>
              </TableHeader>
              {/* Static fields (read-only, non-draggable) */}
              {filteredStaticFields.length > 0 && (
                <TableBody>
                  {filteredStaticFields.map(field => (
                    <StaticFieldRow key={field.name} field={field} />
                  ))}
                </TableBody>
              )}
              {/* Custom fields (draggable) */}
              <TableBody>
                <SortableContext
                  items={pageIds}
                  strategy={verticalListSortingStrategy}
                >
                  {paginatedFields.map(field => (
                    <SortableFieldRow
                      key={field.id}
                      field={field}
                      onEdit={handleEdit}
                      onView={handleView}
                      onDelete={handleDelete}
                      changes={changes}
                    />
                  ))}
                </SortableContext>
              </TableBody>
            </Table>
          </DndContext>

          {/* Rendered directly rather than handed to a table, because this list
              is not a DataTableView: the rows are drag-reorderable and drawn by
              a DndContext over a plain Table, so there is no two-view
              responsive decision for a table to place a pager for. */}
          <Pagination
            currentPage={page}
            totalPages={Math.max(1, totalPages)}
            pageSize={pageSize}
            pageSizeOptions={PAGINATION.TABLE_PAGE_SIZE_OPTIONS}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            totalItems={totalItems + filteredStaticFields.length}
            // Named rather than left as the default "Pagination". A screen
            // reader announces this control by that name, and the admin renders
            // several pagers across its pages, so a generic one says nothing
            // about which list it moves.
            ariaLabel="User fields pagination"
          />
          {/* </div> */}
        </div>
      )}

      {/* Delete confirmation dialog */}
      <FieldDeleteDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        field={fieldToDelete}
        onConfirm={handleConfirmDelete}
        isLoading={isDeleting}
      />
    </div>
  );
}

// ============================================================
// Page Component
// ============================================================

const UserFieldsPage: React.FC = () => {
  const { hasPermission } = useCurrentUserPermissions();
  const mayCreate = settingsChangesAllowed(hasPermission).create;
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer>
        <div>
          <div className="mb-6 empty:hidden">
            <UserBreadcrumbs currentPage="fields" />
          </div>

          {/* Page Header */}
          <PageHeader
            title="User Fields"
            description="Manage custom attributes for user accounts"
            actions={
              <>
                {mayCreate && (
                  <div className="flex items-center gap-2">
                    <Link href={ROUTES.USERS_FIELDS_CREATE}>
                      <Button
                        size="md"
                        className="flex items-center gap-1 shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                        <span>Add Field</span>
                      </Button>
                    </Link>
                  </div>
                )}
              </>
            }
          />

          <UserFieldsTable />
        </div>
      </PageContainer>
    </QueryErrorBoundary>
  );
};

/** The page, opened only to a reader who may also see users (`UserFieldsGuard`). */
function GuardedUserFieldsPage(): React.JSX.Element {
  return (
    <UserFieldsGuard>
      <UserFieldsPage />
    </UserFieldsGuard>
  );
}

export default GuardedUserFieldsPage;

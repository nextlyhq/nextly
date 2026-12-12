"use client";

import type { TableParams } from "@nextlyhq/ui";
import { Avatar, AvatarFallback, AvatarImage, Badge } from "@nextlyhq/ui";
import { Edit, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type JSX } from "react";

import { BulkActionBar } from "@admin/components/features/entries/EntryList/BulkActionBar";
import { UserDeleteDialog } from "@admin/components/features/user-dialog";
import {
  USERS_CUSTOM_COLUMN_WIDTH,
  USERS_LIST,
  USERS_LIST_COLUMNS,
} from "@admin/components/features/users/users-list-layout";
import { BulkDeleteDialog } from "@admin/components/shared/bulk-action-dialogs";
import { outlineRowsFor } from "@admin/components/shared/loading-frame/list-rows";
import {
  ScreenOutline,
  TableOutline,
} from "@admin/components/shared/loading-frame/outlines";
import { toast } from "@admin/components/ui";
import {
  type DataTableSelection,
  type NextlyColumn,
  resolvePluginColumns,
  type RowAction,
  rowActionsName,
} from "@admin/components/ui/table/data-table";
import {
  HeldPluginRegistrations,
  useDataTablePluginRegistrations,
} from "@admin/components/ui/table/data-table/DataTableView";
import { ShortIdCell } from "@admin/components/ui/table/data-table/short-id-cell";
import {
  ListView,
  useTableColumns,
} from "@admin/components/ui/table/list-view";
import { PAGINATION } from "@admin/constants/pagination";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useUserFields } from "@admin/hooks/queries/useUserFields";
import {
  useUsers,
  useDeleteUser,
  useBulkDeleteUsers,
} from "@admin/hooks/queries/useUsers";
import { formatDateWithAdminTimezone } from "@admin/hooks/useAdminDateFormatter";
import { useDebouncedValue } from "@admin/hooks/useDebouncedValue";
import { usePagination } from "@admin/hooks/usePagination";
import { useRowSelection } from "@admin/hooks/useRowSelection";
import { adminMediaSrc } from "@admin/lib/media-utils";
import { navigateTo } from "@admin/lib/navigation";
import type { UserFieldDefinitionRecord } from "@admin/services/userFieldsApi";
import type { UserApiResponse } from "@admin/types/user";

// ============================================================================
// Custom field cell renderer
// ============================================================================

/**
 * Renders a user custom-field value with type-appropriate formatting:
 * checkbox -> Yes/No badge, select/radio -> option-label badge, number ->
 * formatted number, date -> formatted date, everything else -> truncated text.
 */
function renderCustomFieldCell(
  value: unknown,
  fieldDef: UserFieldDefinitionRecord
): React.ReactNode {
  if (value === null || value === undefined || value === "") {
    return <span className="text-sm text-muted-foreground">—</span>;
  }

  switch (fieldDef.type) {
    case "checkbox": {
      const isChecked =
        value === true || value === "true" || value === 1 || value === "1";
      return (
        <Badge variant={isChecked ? "success" : "default"}>
          {isChecked ? "Yes" : "No"}
        </Badge>
      );
    }

    case "select":
    case "radio": {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      const strValue = String(value);
      const option = fieldDef.options?.find(o => o.value === strValue);
      return <Badge variant="default">{option?.label ?? strValue}</Badge>;
    }

    case "number": {
      const num = Number(value);
      return (
        <span className="text-sm tabular-nums">
          {/* eslint-disable-next-line @typescript-eslint/no-base-to-string */}
          {Number.isNaN(num) ? String(value) : num.toLocaleString()}
        </span>
      );
    }

    case "date": {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      const dateStr = String(value);
      const formatted = formatDateWithAdminTimezone(
        dateStr,
        { year: "numeric", month: "short", day: "numeric" },
        ""
      );
      return <span className="text-sm">{formatted || dateStr}</span>;
    }

    case "text":
    case "email":
    case "textarea":
    default: {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      const text = String(value);
      const truncated = text.length > 50 ? `${text.slice(0, 50)}...` : text;
      return <span className="text-sm">{truncated}</span>;
    }
  }
}

/** Columns pinned as always-visible in the column toggle. */
const ALWAYS_VISIBLE = new Set(["name"]);

/**
 * UserTable
 *
 * Lists users with search, server-side pagination, dynamic custom-field columns,
 * column visibility, whole-row navigation to the edit page, per-row actions, and
 * bulk delete. Data + mutations run through TanStack Query so the list stays in
 * sync after edits and deletes; the toolbar, selection bar and table come from
 * the shared ListView.
 */
export default function UserTable(): JSX.Element {
  const { page, pageSize, setPage, setPageSize, resetPage } = usePagination();
  const [search, setSearch] = useState("");
  const [roleFilter] = useState<string>("all");

  // Single + bulk delete dialog state.
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [userToDelete, setUserToDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);

  const {
    selectedIds,
    selectedCount,
    toggleSelection,
    selectAllOnPage,
    deselectAllOnPage,
    clearSelection,
  } = useRowSelection();

  const { data: fieldsData } = useUserFields();
  const debouncedSearch = useDebouncedValue(search, 500);

  // Reset to the first page when the search term changes so a later page does not
  // request out-of-range results and show a false empty state.
  useEffect(() => {
    resetPage();
  }, [debouncedSearch, resetPage]);

  // Selection is page-scoped: clear it whenever the page or search changes so a
  // bulk action never targets rows that are no longer shown/confirmed.
  useEffect(() => {
    clearSelection();
  }, [page, debouncedSearch, clearSelection]);

  const params: TableParams = {
    pagination: { page, pageSize },
    sorting: [],
    filters: { search: debouncedSearch },
  };

  const { data, isLoading, isError, error, isFetching } = useUsers(params);

  // Client-side role filter until the API supports it.
  const filteredData = useMemo(() => {
    if (!data?.items) return [];
    return data.items.filter(user => {
      if (roleFilter !== "all") {
        return user.roles.some(role => role.id === roleFilter);
      }
      return true;
    });
  }, [data?.items, roleFilter]);

  const { mutate: deleteUser, isPending: isDeleting } = useDeleteUser();
  const { mutate: bulkDeleteUsers } = useBulkDeleteUsers();

  const handleEdit = useCallback((user: UserApiResponse) => {
    navigateTo(buildRoute(ROUTES.USERS_EDIT, { id: user.id }));
  }, []);

  const handleDelete = useCallback((user: UserApiResponse) => {
    setUserToDelete({ id: user.id, name: user.name });
    setDeleteDialogOpen(true);
  }, []);

  const handleConfirmDelete = () => {
    if (!userToDelete) return;
    deleteUser(userToDelete.id, {
      onSuccess: () => {
        toast.success("User deleted", {
          description: `${userToDelete.name} has been deleted successfully.`,
        });
        setDeleteDialogOpen(false);
        setUserToDelete(null);
      },
      onError: err => {
        toast.error("Delete failed", {
          description:
            err instanceof Error ? err.message : "Failed to delete the user.",
        });
      },
    });
  };

  const formatDate = useCallback((dateValue?: string) => {
    return formatDateWithAdminTimezone(
      dateValue,
      {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      },
      "N/A"
    );
  }, []);

  const handleBulkDelete = () => setBulkDeleteDialogOpen(true);

  const handleConfirmBulkDelete = () => {
    void bulkDeleteUsers(selectedIds, undefined, {
      onSuccess: result => {
        if (result.failed === 0) {
          toast.success("Users deleted", {
            description: `${result.succeeded} users deleted successfully.`,
          });
        } else {
          toast.warning("Partially completed", {
            description: `${result.succeeded} users deleted, ${result.failed} failed. Check console for details.`,
          });
          console.error("Failed to delete users:", result.failedIds);
        }
        setBulkDeleteDialogOpen(false);
        clearSelection();
      },
      onError: result => {
        toast.error("Deletion failed", {
          description:
            result.failed === 1
              ? "Failed to delete 1 user."
              : `Failed to delete ${result.failed} users. Check console for details.`,
        });
        console.error("Failed to delete users:", result.failedIds);
      },
    });
  };

  // Dynamic custom-field columns from the admin list config.
  const customColumns = useMemo((): NextlyColumn<UserApiResponse>[] => {
    if (!fieldsData?.fields || !fieldsData.adminConfig?.listFields) return [];
    const activeFieldMap = new Map<string, UserFieldDefinitionRecord>(
      fieldsData.fields.filter(f => f.isActive).map(f => [f.name, f])
    );
    const cols: NextlyColumn<UserApiResponse>[] = [];
    for (const fieldName of fieldsData.adminConfig.listFields) {
      const fieldDef = activeFieldMap.get(fieldName);
      if (!fieldDef) continue;
      cols.push({
        name: fieldName,
        header: fieldDef.label,
        width: USERS_CUSTOM_COLUMN_WIDTH,
        hideOnMobile: true,
        cell: ({ row }) => renderCustomFieldCell(row[fieldName], fieldDef),
      });
    }
    return cols;
  }, [fieldsData]);

  const allColumns = useMemo((): NextlyColumn<UserApiResponse>[] => {
    return [
      {
        ...USERS_LIST_COLUMNS.name,
        cell: ({ row }) => {
          const initial = row.name.split(" ")[0].charAt(0).toUpperCase();
          return (
            <div className="flex items-center gap-3">
              {/* Width and height are set together so the circular avatar
                  cannot flatten into an ellipse. */}
              <Avatar className="size-9">
                <AvatarImage src={adminMediaSrc(row.image)} alt={row.name} />
                <AvatarFallback className="bg-muted text-foreground">
                  {initial}
                </AvatarFallback>
              </Avatar>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium text-foreground">
                  {row.name}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {row.email}
                </span>
              </div>
            </div>
          );
        },
      },
      {
        ...USERS_LIST_COLUMNS.id,
        hideOnMobile: true,
        cell: ({ value }) => <ShortIdCell value={value} />,
      },
      {
        ...USERS_LIST_COLUMNS.roles,
        cell: ({ row }) => <RoleBadges roles={row.roles} />,
      },
      ...customColumns,
      {
        ...USERS_LIST_COLUMNS.createdAt,
        hideOnMobile: true,
        cell: ({ value }) => (
          <span className="text-sm">
            {formatDate(value as string | undefined)}
          </span>
        ),
      },
    ];
  }, [customColumns, formatDate]);

  // Resolves persisted column visibility while ensuring pinned user names remain visible.
  const { columns, columnsControl } = useTableColumns({
    storageKey: "users",
    columns: allColumns,
    alwaysVisible: ALWAYS_VISIBLE,
  });

  // Controlled selection wired to the page-level selection hook.
  const selection = useMemo<DataTableSelection<UserApiResponse>>(
    () => ({
      selectedIds,
      onToggle: user => toggleSelection(user.id),
      onToggleAll: (rows, allSelected) => {
        const ids = rows.map(r => r.id);
        if (allSelected) deselectAllOnPage(ids);
        else selectAllOnPage(ids);
      },
    }),
    [selectedIds, toggleSelection, deselectAllOnPage, selectAllOnPage]
  );

  const rowActions = useCallback(
    (user: UserApiResponse): RowAction<UserApiResponse>[] => [
      {
        id: "edit",
        label: "Edit",
        icon: <Edit className="h-4 w-4" />,
        onSelect: () => handleEdit(user),
      },
      {
        id: "delete",
        label: "Delete",
        icon: <Trash2 className="h-4 w-4" />,
        destructive: true,
        onSelect: () => handleDelete(user),
      },
    ],
    [handleEdit, handleDelete]
  );

  const showLoadingSkeleton = isLoading || (isFetching && !data);

  // The columns the table will draw, plugins' contributions included, read
  // from one snapshot of the registrations that the table below is handed
  // too: the outline is drawn from these, so a column a plugin adds to the
  // users list stands in the outline where the table will draw it.
  const registered = useDataTablePluginRegistrations();
  const tableColumns = useMemo(
    () =>
      resolvePluginColumns(USERS_LIST, columns, registered).filter(
        column => !column.hidden
      ),
    [columns, registered]
  );

  return (
    <>
      {/* The failure is a table state rather than a separate Alert, so the
          list reports one the way every other list does. With no rows to
          show, `DataTableView` returns the message alone and draws no card
          around it, which is why nothing here needs to suppress the empty
          state or lay the error out. */}
      <HeldPluginRegistrations.Provider value={registered}>
        <ListView<UserApiResponse>
          search={{
            value: search,
            onChange: setSearch,
            placeholder: "Search users by name or email",
            isLoading: isFetching,
          }}
          bulkBar={
            selectedCount > 0 ? (
              <BulkActionBar
                selectedCount={selectedCount}
                collection={undefined}
                onDelete={handleBulkDelete}
                onClear={clearSelection}
                itemLabel="user"
              />
            ) : undefined
          }
          // Offered while the rows load too: the columns are known before the
          // rows are, and the control drawn at once is the one that stays, so
          // the toolbar does not change size when the rows land.
          columnsControl={columnsControl}
          columns={columns}
          // The list's own outline while its rows load, at the table's own
          // columns and as many rows as it last drew.
          skeleton={
            <ScreenOutline>
              <TableOutline
                selection
                headers={tableColumns.map(column => column.header)}
                columnWidths={tableColumns.map(column => column.width)}
                rows={outlineRowsFor(USERS_LIST)}
                list={USERS_LIST}
              />
            </ScreenOutline>
          }
          rows={filteredData}
          loading={showLoadingSkeleton}
          rowHref={user => buildRoute(ROUTES.USERS_EDIT, { id: user.id })}
          primaryColumn="name"
          selection={selection}
          rowActions={rowActions}
          rowActionsLabel={user => rowActionsName(user.name || user.email)}
          registryKey={USERS_LIST}
          ariaLabel="Users table"
          pagination={
            data && data.meta.totalPages > 0
              ? {
                  currentPage: page,
                  totalPages: data.meta.totalPages,
                  totalItems: data.meta.total,
                  pageSize,
                  pageSizeOptions: PAGINATION.TABLE_PAGE_SIZE_OPTIONS,
                  onPageChange: setPage,
                  onPageSizeChange: setPageSize,
                  isLoading,
                }
              : undefined
          }
          error={
            isError
              ? error instanceof Error
                ? error.message
                : "Failed to load users. Please try again."
              : null
          }
          emptyMessage={
            search || roleFilter !== "all"
              ? "No users found. Try adjusting your search or filters."
              : "No users available."
          }
        />
      </HeldPluginRegistrations.Provider>

      <UserDeleteDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        user={userToDelete}
        onConfirm={handleConfirmDelete}
        isLoading={isDeleting}
      />

      <BulkDeleteDialog
        open={bulkDeleteDialogOpen}
        onOpenChange={setBulkDeleteDialogOpen}
        users={filteredData
          .filter(user => selectedIds.includes(user.id))
          .map(user => ({ id: user.id, name: user.name, email: user.email }))}
        onConfirm={handleConfirmBulkDelete}
      />
    </>
  );
}

/**
 * A user's roles on one line, whatever their names or number: the first
 * role's badge, cut short with its full name on hover, and "+N" for the rest,
 * naming them. A badge is a fixed height, so a name wrapped inside it spills
 * over the next one, and badges wrapped onto a second line make that row
 * taller than its neighbours and than the outline drawn before the list.
 */
function RoleBadges({
  roles,
}: {
  roles: ReadonlyArray<{ id: string; name: string }>;
}): JSX.Element {
  const [first, ...rest] = roles;
  if (first === undefined) {
    return (
      <Badge variant="default" className="font-normal text-muted-foreground">
        No role
      </Badge>
    );
  }
  const others = rest.map(role => role.name).join(", ");
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-left">
      <Badge
        variant="default"
        className="min-w-0 capitalize shadow-none"
        title={first.name}
      >
        <span className="truncate">{first.name}</span>
      </Badge>
      {rest.length === 0 ? null : (
        <Badge
          variant="default"
          className="shrink-0 shadow-none"
          title={others}
        >
          {/* A label on a plain element is not read out, so the names are
              spoken as text and the count is for the eye alone. */}
          <span aria-hidden="true">+{rest.length}</span>
          <span className="sr-only">{`and ${others}`}</span>
        </Badge>
      )}
    </div>
  );
}

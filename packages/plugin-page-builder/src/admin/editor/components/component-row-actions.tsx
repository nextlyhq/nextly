"use client";

/**
 * What the builder's Components panel's ⋯ menu calls, for each component:
 * how many pages use it, Rename, Duplicate, Where it's used and Delete.
 *
 * - The page count is the Components list's own read (`GET
 *   /components/used-on`), so the panel and the list say one number. It is a
 *   hint for the menu: Delete is the delete dialog's, which checks where the
 *   component is used again and refuses a used one whatever the count said.
 * - Rename and Duplicate call their routes, then read the library again, so
 *   the new name or the copy shows in the panel.
 * - Where it's used and Delete open the admin's Delete component dialog, the
 *   first only to list where it is used.
 *
 * @module admin/editor/components/component-row-actions
 */
import {
  ComponentsPanel,
  type ComponentsPanelProps,
} from "@nextlyhq/builder/shell";
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { toast } from "@nextlyhq/ui";
import {
  useCallback,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from "react";

// The CONTRACTS, not the routes: the routes reach the store through
// server-only modules.
import { duplicatePath } from "../../../component-actions-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import { DeleteComponentDialog } from "../../DeleteComponentDialog";
import { useComponentsUsedOn } from "../../library-lists/used-on-client";
import { RenameComponentDialog } from "../../RenameComponentDialog";
import { refusalMessage } from "../../save-pattern-client";

/** The menu's actions, as the panel takes them. */
type RowActions = NonNullable<ComponentsPanelProps["componentActions"]>;

/** What the actions are built from. */
export interface ComponentRowActionsArgs {
  /** The components the panel lists, whose pages are counted. */
  readonly componentIds: readonly string[];
  /** A component's title, as the panel shows it. */
  readonly titleOf: (componentId: string) => string;
  /** Reads the library again, after a rename, a copy or a delete. */
  readonly retry: () => void;
  /** Whether the author may rename components (update them). */
  readonly mayRename: boolean;
  /** Whether the author may duplicate components (create them). */
  readonly mayDuplicate: boolean;
}

/** Which dialog is open, for which component. */
type Open =
  | { readonly kind: "rename"; readonly id: string }
  | { readonly kind: "delete" | "where-used"; readonly id: string }
  | null;

/** The menu's actions, and the dialogs they open, to draw beside the panel. */
export function useComponentRowActions(args: ComponentRowActionsArgs): {
  readonly actions: RowActions;
  readonly dialogs: ReactNode;
} {
  const { componentIds, titleOf, retry, mayRename, mayDuplicate } = args;
  const [open, setOpen] = useState<Open>(null);
  const counted = useComponentsUsedOn(componentIds);
  const close = useCallback(() => setOpen(null), []);

  const duplicate = useCallback(
    async (id: string) => {
      try {
        await writePluginRoute({
          plugin: PAGE_BUILDER_PLUGIN_NAME,
          path: duplicatePath(id),
          body: {},
        });
        retry();
      } catch (error) {
        toast.error(
          error instanceof Error
            ? refusalMessage(error, DUPLICATE_FAILED)
            : DUPLICATE_FAILED
        );
      }
    },
    [retry]
  );

  const actions = useMemo<RowActions>(
    () => ({
      ...(mayRename ? { onRename: id => setOpen({ kind: "rename", id }) } : {}),
      ...(mayDuplicate ? { onDuplicate: id => void duplicate(id) } : {}),
      onWhereUsed: id => setOpen({ kind: "where-used", id }),
      onDelete: id => setOpen({ kind: "delete", id }),
      pagesUsing: id => {
        const count = counted.get(id);
        return count === undefined
          ? undefined
          : { count: count.pages, complete: !count.floor };
      },
    }),
    [mayRename, mayDuplicate, duplicate, counted]
  );

  const dialogs =
    open === null ? null : open.kind === "rename" ? (
      <RenameComponentDialog
        componentId={open.id}
        title={titleOf(open.id)}
        onClose={close}
        onRenamed={() => {
          close();
          retry();
        }}
      />
    ) : (
      <DeleteComponentDialog
        componentId={open.id}
        name={titleOf(open.id)}
        open
        intent={open.kind}
        onClose={close}
        onDeleted={() => {
          close();
          retry();
        }}
        leaveLabel="Done"
      />
    );
  return { actions, dialogs };
}

/** Said when a copy could not be made, and the route gave no words. */
const DUPLICATE_FAILED = "The component could not be duplicated. Try again.";

/** Nothing to read again where the host offers no re-read. */
const NO_RETRY = (): void => {};

/**
 * The Components panel with its rows' ⋯ menu wired to this plugin's routes,
 * and the dialogs the menu opens.
 */
export function ComponentsPanelWithActions({
  mayRename,
  mayDuplicate,
  ...panel
}: ComponentsPanelProps & {
  readonly mayRename: boolean;
  readonly mayDuplicate: boolean;
}): JSX.Element {
  const { components } = panel;
  const ids = useMemo(() => components.map(row => row.id), [components]);
  const titles = useMemo(
    () => new Map(components.map(row => [row.id, row.title])),
    [components]
  );
  const { actions, dialogs } = useComponentRowActions({
    componentIds: ids,
    titleOf: id => titles.get(id) ?? "",
    retry: panel.library?.retry ?? NO_RETRY,
    mayRename,
    mayDuplicate,
  });
  return (
    <>
      <ComponentsPanel {...panel} componentActions={actions} />
      {dialogs}
    </>
  );
}

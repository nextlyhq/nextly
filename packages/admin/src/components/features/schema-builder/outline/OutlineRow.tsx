"use client";

/**
 * One row of the Builder's outline: a tree item naming the field (its label,
 * its type's plain name, its name), its badges, and, for a read-only row,
 * where it is defined. Drawn as every list of fields draws a field
 * (`FieldListRow`): a box with the type's mark, the label over the type and
 * the name, and the badges as pills, the field's width among them.
 *
 * The tree item holds text only. Its handle and its "⋯" sit beside it, for a
 * pointer, outside the tree's semantics and its tab order: a control inside a
 * tree item is a control inside a control, and the keyboard reaches every
 * action through the tree's own keys and the settings panel instead.
 */
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { JSX } from "react";
import { memo } from "react";

import {
  FIELD_LIST_INDENT,
  FieldListBadge,
  FieldListRow,
  widthBadge,
  type FieldListRowBadge,
} from "@admin/components/field-ui/field-list-row";
import { ChevronDown, ChevronRight } from "@admin/components/icons";
import { fieldSubject } from "@admin/lib/builder/builder-announcements";
import {
  describeReadOnly,
  type OutlineNode,
  type VisibleRow,
} from "@admin/lib/builder/outline/outline-model";
import { isPendingDelete } from "@admin/lib/builder/outline/pending-rows";
import type { RowMark } from "@admin/lib/builder/pending-changes";
import { cn } from "@admin/lib/utils";

import type { OutlineActions } from "./outline-types";
import { OutlineRowMenu } from "./OutlineRowMenu";
import { ROW_ID_PREFIX } from "./useTreeKeyDown";

/**
 * The width of one level of indent, in pixels, as every list of fields draws
 * it; a drag sideways by it changes level.
 */
export const INDENT = FIELD_LIST_INDENT;

type Props = {
  row: VisibleRow;
  /** The plain name of the row's type. */
  typeName: string;
  /** What is wrong with the field, if anything. */
  error: string | undefined;
  selected: boolean;
  /** The row the tree's tab stop is on. */
  tabStop: boolean;
  /** May be dragged, and moved by key: the rule judges where to. */
  draggable: boolean;
  /** The element naming the keys that move a field, for a row that may move. */
  movesDescribedBy?: string;
  /** The element naming "/", for a row it adds below (`offersAddBeside`). */
  addDescribedBy?: string;
  /** The element naming the keys that open a row's actions, for every row. */
  menuDescribedBy?: string;
  onSelect: (id: string) => void;
  onToggle: (path: string) => void;
  registerRow: (id: string, element: HTMLElement | null) => void;
  /** Whether the row's menu is open; it opens from its "⋯" or by key. */
  menuOpen: boolean;
  /**
   * While the menu is open, why the row stays where it is when the move rule refuses moving it at
   * all (a field group's own field). Given as a prop, judged afresh by the tree, so an open menu
   * says what the rule says now, the users of a field group read since it opened among it.
   */
  menuMoveRefusal?: string;
  /** What the row's menu can do; the same object for every row. */
  actions: OutlineActions;
};

/** That a field has an error, with the error itself on hover. */
function errorBadge(error: string): FieldListRowBadge {
  return { key: "error", text: "Has an error", title: error, tone: "danger" };
}

/**
 * That a field has an error, drawn as its row draws it: on the breadcrumb's
 * crumb while the field is the focused container and its row is not drawn.
 */
export function ErrorBadge({ error }: { error: string }): JSX.Element {
  return <FieldListBadge badge={errorBadge(error)} />;
}

/**
 * What a blocks field accepts, in words, as its policy says it: any block when
 * it names none, no block for an empty list, else the blocks and patterns it
 * names, the first few of them.
 */
function blocksPolicy(allow: readonly string[] | undefined): string {
  if (allow === undefined) return "Blocks: any block";
  if (allow.length === 0) return "Blocks: none accepted";
  const shown = allow.slice(0, 3).join(", ");
  const more = allow.length - 3;
  return more > 0 ? `Blocks: ${shown} and ${more} more` : `Blocks: ${shown}`;
}

/**
 * Why a field-group field shows fewer fields than it uses: still loading, not
 * readable, gone, or using itself. Said in the row, so an incomplete outline
 * is never taken for the whole schema.
 */
function fieldGroupNote(
  fieldGroup: NonNullable<OutlineNode["fieldGroup"]>
): string | null {
  const names = fieldGroup.missing.join(", ");
  switch (fieldGroup.unavailable) {
    case "loading":
      return "Loading its fields…";
    case "failed":
      return `Its fields could not be loaded (${names})`;
    case "not-found":
      return `No field group named ${names}`;
    default:
      return fieldGroup.cycle ? "Uses itself; shown once" : null;
  }
}

/** Why the blocks a field accepts are not shown yet, when they are not. */
const BLOCKS_UNAVAILABLE: Record<
  NonNullable<NonNullable<OutlineNode["blocks"]>["unavailable"]>,
  string
> = {
  loading: "loading its blocks…",
  failed: "its blocks could not be loaded",
  unavailable: "block details need the Page Builder plugin",
};

/**
 * A blocks field's note: its policy, then why its blocks are not shown, or
 * the entries that admit no registered block. Said in the row, so a field
 * showing no blocks is never taken for one accepting none.
 */
function blocksNote(blocks: NonNullable<OutlineNode["blocks"]>): string {
  const policy = blocksPolicy(blocks.allow);
  if (blocks.unavailable) {
    return `${policy} (${BLOCKS_UNAVAILABLE[blocks.unavailable]})`;
  }
  return blocks.unmatched
    ? `${policy} (no registered block matches ${blocks.unmatched.join(", ")})`
    : policy;
}

/** What a row says beside its name, if anything. */
function rowNote(node: OutlineNode): string | null {
  if (node.blocks) return blocksNote(node.blocks);
  return node.fieldGroup ? fieldGroupNote(node.fieldGroup) : null;
}

/**
 * A field-group field's badge: shared, and in how many places, when that is
 * known. The count is of fields, as the field-group list counts them.
 */
function sharedText(node: OutlineNode): string {
  const usedIn = node.usedIn;
  if (usedIn === undefined || usedIn === null) return "Shared";
  return `Shared · used in ${usedIn} ${usedIn === 1 ? "place" : "places"}`;
}

/**
 * The badges a row carries, in a fixed order; told in words, not colour. The
 * width is the field as the builder holds it, so a width set in the drawer
 * shows at once, before the save.
 */
function rowBadges(
  node: OutlineNode,
  error: string | undefined
): FieldListRowBadge[] {
  const { field } = node;
  const width = widthBadge(field.admin?.width);
  const marks: { show: unknown; text: string; spoken?: string }[] = [
    { show: field.validation?.required, text: "Required" },
    { show: width, text: width?.text ?? "", spoken: width?.spoken },
    { show: node.translatable, text: "Translatable" },
    { show: field.admin?.hidden, text: "Hidden" },
    { show: field.admin?.condition, text: "Has a condition" },
    {
      show: node.readOnly,
      text: node.readOnly ? `Locked · ${describeReadOnly(node.readOnly)}` : "",
    },
    // What is pending on the row until the save: one mark per kind.
    ...(node.pending?.marks ?? []).map(pending => ({
      show: true,
      text: pendingMarkText(pending, node.pending?.inside),
    })),
    {
      // A field using field groups, and each field group a field accepting
      // several offers: both are shared, each with its own count when known.
      show:
        node.container === "field-group" ||
        node.container === "field-group-entry",
      text: sharedText(node),
    },
  ];
  const badges: FieldListRowBadge[] = marks
    .filter(mark => Boolean(mark.show))
    .map(mark => ({ key: mark.text, text: mark.text, spoken: mark.spoken }));
  if (error) badges.push(errorBadge(error));
  return badges;
}

/** A pending mark's words: a deleted container says how many go with it. */
function pendingMarkText(mark: RowMark, inside: number | undefined): string {
  switch (mark) {
    case "new":
      return "New";
    case "changed":
      return "Changed";
    case "moved":
      return "Moved";
    case "deleted":
      return inside
        ? `Deleted · ${inside} ${inside === 1 ? "field" : "fields"} inside`
        : "Deleted";
  }
}

/** The chevron that folds a container; nothing for a row that holds none. */
function FoldChevron({
  expanded,
  onToggle,
}: {
  expanded: boolean | undefined;
  onToggle: () => void;
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      onClick={event => {
        // Folding is the chevron's only job: it neither selects the row nor
        // opens the panel.
        event.stopPropagation();
        onToggle();
      }}
      className="flex h-6 w-6 shrink-0 items-center justify-center text-muted-foreground"
    >
      {expanded === true && <ChevronDown className="h-4 w-4" />}
      {expanded === false && <ChevronRight className="h-4 w-4" />}
    </span>
  );
}

/** The handle a pointer drags a field by; nothing to the keyboard. */
function DragHandle({
  draggable,
  sortable,
}: {
  draggable: boolean;
  sortable: ReturnType<typeof useSortable>;
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      ref={sortable.setActivatorNodeRef}
      {...(draggable ? sortable.listeners : {})}
      className={cn(
        "flex h-6 w-6 shrink-0 items-center justify-center text-muted-foreground",
        draggable ? "cursor-grab" : "invisible"
      )}
    >
      ⋮⋮
    </span>
  );
}

/**
 * The "Focus" button of a container row, shown without hover as the board
 * draws it: for a pointer, beside the tree item and out of the tree's tab
 * order, as the row's "⋯" is. The keyboard focuses a container through the
 * row's menu.
 */
function FocusButton({
  node,
  actions,
}: {
  node: OutlineNode;
  actions: OutlineActions;
}): JSX.Element | null {
  const focus = actions.focusContainer;
  if (!focus || !actions.canFocusContainer?.(node.id)) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      data-testid={`focus-${node.field.name}`}
      onClick={event => {
        // Focusing is the button's only job: it neither selects the row nor
        // opens the panel.
        event.stopPropagation();
        focus(node.id);
      }}
      className="h-7 shrink-0 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent"
    >
      Focus
    </button>
  );
}

function OutlineRowView(props: Props): JSX.Element {
  const {
    row,
    typeName,
    error,
    selected,
    tabStop,
    onSelect,
    onToggle,
    registerRow,
    draggable,
    movesDescribedBy,
    addDescribedBy,
    menuDescribedBy,
    menuOpen,
    menuMoveRefusal,
    actions,
  } = props;
  const { node, level, expanded, match } = row;
  const { field } = node;
  // What a drag of the row says it is called: a field group's own field is no field of the
  // entity's, which is where the drag's sentences look a field up, so it carries its own words.
  const sortable = useSortable({
    id: node.id,
    disabled: !draggable,
    data: { spoken: fieldSubject(field) },
  });
  return (
    <FieldListRow
      type={field.type}
      label={field.label || field.name || "Untitled field"}
      typeName={typeName}
      name={field.name || undefined}
      note={rowNote(node)}
      badges={rowBadges(node, error)}
      match={match}
      level={level}
      selected={selected}
      frameRef={sortable.setNodeRef}
      frameStyle={{
        transform: CSS.Translate.toString(sortable.transform),
        transition: sortable.transition,
      }}
      frameClassName={cn(sortable.isDragging && "opacity-60")}
      leading={<DragHandle draggable={draggable} sortable={sortable} />}
      // The tree item holds the fold chevron and the row's text, as the tree
      // has always drawn it: the drag handle stays the item's sibling.
      renderItem={(content, itemClassName) => (
        <div
          role="treeitem"
          ref={element => registerRow(node.id, element)}
          id={`${ROW_ID_PREFIX}${node.id}`}
          data-testid={`field-row-${field.name}`}
          data-path={node.path}
          // What a control outside the outline focuses the row by (`focusFieldRow`).
          data-field-id={node.id}
          aria-level={level}
          aria-posinset={row.posinset}
          aria-setsize={row.setsize}
          aria-expanded={expanded}
          aria-selected={selected}
          // The keys that move a field are named only where they move it: a field group's own
          // field may be dragged, to be told why it stays, but no key moves it. Then the key that
          // adds below it, where it does, and the keys that open its actions, on every row.
          aria-describedby={
            [
              draggable && node.own ? movesDescribedBy : undefined,
              addDescribedBy,
              menuDescribedBy,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          tabIndex={tabStop ? 0 : -1}
          onClick={() => onSelect(node.id)}
          className={cn(
            itemClassName,
            "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring",
            !selected && "hover:bg-accent/50"
          )}
        >
          <FoldChevron
            expanded={expanded}
            onToggle={() => onToggle(node.path)}
          />
          {content}
        </div>
      )}
      trailing={
        <>
          <FocusButton node={node} actions={actions} />
          {/* A deleted row offers nothing to do to it until it is back. */}
          {!isPendingDelete(node) && (
            <OutlineRowMenu
              node={node}
              open={menuOpen}
              moveRefusal={menuMoveRefusal}
              actions={actions}
            />
          )}
        </>
      }
    />
  );
}

/**
 * Memoized by its props, so selecting one row, or typing in the find box,
 * redraws only the rows whose own props changed.
 */
export const OutlineRow = memo(OutlineRowView);

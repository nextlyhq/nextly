"use client";

/**
 * The menu over Layers rows, opened by a right-click on a row or by its ⋯.
 *
 * The row's own verbs first (Rename, hiding on the device being edited, the
 * lock), then the block verbs every other surface offers, from the SAME
 * shared set the inspector's card menu reads, so a verb is offered here
 * exactly when the toolbar and the canvas menu offer it, with the same
 * reason when it may not run.
 *
 * A right-click on a row the selection does not hold selects that row first,
 * as the canvas menu does, so the verbs act on the block the author pointed
 * at rather than on whatever was selected before.
 *
 * Each item names its keystroke where it has one, the shared block verbs'
 * included, so the menu teaches the keyboard path to every verb it offers,
 * the eye and the lock among them, whose icons are pointer-only.
 *
 * @module layer-row-menu
 */

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@nextlyhq/ui";
import * as React from "react";

import { isElement } from "../../canvas/dom-kind";
import { useAskedSharedVerbs } from "../../canvas/selection-offer";
import type { ToolbarActionId } from "../../canvas/toolbar-actions";
import { keyHint } from "../../shell/key-hint";
import type { SharedBlockVerbs } from "../../shell/keyboard-actions";

/** One of the row's own verbs, as the menu offers it. */
export interface RowMenuItem {
  readonly id: string;
  readonly label: string;
  /** Why it may not run, or `undefined` while it may. */
  readonly reason?: string | undefined;
  /** Its keystroke, in the binding grammar ("mod+shift+h"). */
  readonly keys?: string;
  readonly run: () => void;
}

export interface LayerRowMenuProps {
  /** The block a press on `target` points at, or `null` off the rows. */
  readonly rowOf: (target: EventTarget | null) => string | null;
  /** The selected ids, so a press on a selected row keeps the selection. */
  readonly selectedIds: readonly string[];
  /** Select one block, replacing the selection. */
  readonly select: (id: string) => void;
  /**
   * The row's own verbs, for the row the menu was opened on: with several
   * blocks selected, Rename acts on the row pointed at, not on the primary
   * selection. Asked only while the menu is open: each item's reason is a
   * lock question, and asking on every render of the panel would pay for a
   * menu nobody opened.
   */
  readonly items: (id: string | null) => readonly RowMenuItem[];
  /**
   * Told when the menu opens, so a gesture that started on the same press
   * gives way: a touch's long press first arms the row drag.
   */
  readonly onOpen?: () => void;
  /** The shared block verbs, when the host shares them. */
  readonly verbs: SharedBlockVerbs | undefined;
  /**
   * A shared verb's keystroke, in the binding grammar, where the host binds
   * one; `undefined` names none.
   */
  readonly keysOf?: (id: ToolbarActionId) => string | undefined;
  /** Whether the reader's keyboard is Apple's, `null` until known. */
  readonly apple: boolean | null;
  readonly children: React.ReactNode;
}

/** The wrapper generates no box, so the panel lays out as it did. */
const TRANSPARENT_WRAPPER: React.CSSProperties = { display: "contents" };

/** One item, held with its reason as visible text when it may not run. */
function Item({
  label,
  reason,
  shortcut,
  onSelect,
}: {
  label: string;
  reason: string | undefined;
  shortcut: string | null;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <ContextMenuItem
      disabled={reason !== undefined}
      className={reason === undefined ? undefined : "flex-wrap"}
      onSelect={onSelect}
    >
      <span>{label}</span>
      {shortcut === null ? null : (
        <ContextMenuShortcut>{shortcut}</ContextMenuShortcut>
      )}
      {reason === undefined || reason === "" ? null : (
        // Part of the item's content: a disabled item takes neither focus nor
        // pointer, so an explanation outside it would reach nobody.
        <span className="nx-layer-menu__reason">{reason}</span>
      )}
    </ContextMenuItem>
  );
}

/**
 * A group of the shared block verbs, after a separator, each held with the
 * reason the toolbar gives. Nothing at all for an empty group.
 */
function SharedItems({
  actions,
  verbs,
  hint,
}: {
  actions: SharedBlockVerbs["actions"];
  verbs: SharedBlockVerbs | undefined;
  /** The keystroke a verb's item names, as the reader's keyboard spells it. */
  hint: (id: ToolbarActionId) => string | null;
}): React.JSX.Element | null {
  if (actions.length === 0) return null;
  return (
    <>
      <ContextMenuSeparator />
      {actions.map(action => (
        <Item
          key={action.id}
          label={action.label}
          reason={action.enabled ? undefined : (action.reason ?? "")}
          shortcut={hint(action.id)}
          onSelect={() => verbs?.run(action.id)}
        />
      ))}
    </>
  );
}

/**
 * The shared block verbs, Delete last on its own, as the locks answer them:
 * drawn only while the menu is open, so the locks are asked when it opens.
 */
function SharedGroups({
  verbs,
  hint,
}: {
  verbs: SharedBlockVerbs | undefined;
  hint: (id: ToolbarActionId) => string | null;
}): React.JSX.Element {
  const shared = useAskedSharedVerbs(verbs);
  const deletion = shared.filter(action => action.id === "delete");
  const others = shared.filter(action => action.id !== "delete");
  return (
    <>
      <SharedItems actions={others} verbs={verbs} hint={hint} />
      <SharedItems actions={deletion} verbs={verbs} hint={hint} />
    </>
  );
}

/** The row's own verbs, read when the menu's content is drawn. */
function OwnItems({
  items,
  target,
  hint,
}: {
  items: (id: string | null) => readonly RowMenuItem[];
  target: string | null;
  hint: (keys: string | undefined) => string | null;
}): React.JSX.Element {
  return (
    <>
      {items(target).map(item => (
        <Item
          key={item.id}
          label={item.label}
          reason={item.reason}
          shortcut={hint(item.keys)}
          onSelect={item.run}
        />
      ))}
    </>
  );
}

export function LayerRowMenu({
  rowOf,
  selectedIds,
  select,
  items,
  verbs,
  keysOf,
  apple,
  onOpen,
  children,
}: LayerRowMenuProps): React.JSX.Element {
  // The row the last press aimed at, kept until the menu opens: a touch's
  // long press opens the menu without a context event of its own.
  const pressed = React.useRef<string | null>(null);
  // The row the open menu was opened on, which its own verbs act on.
  const [target, setTarget] = React.useState<string | null>(null);
  const note = React.useCallback(
    (event: React.SyntheticEvent) => {
      pressed.current = isElement(event.target) ? rowOf(event.target) : null;
    },
    [rowOf]
  );
  // Whether the menu is open, so a menu asked for again while open can be
  // moved to the row it was asked on: the menu does not report an open that
  // changes nothing.
  const isOpen = React.useRef(false);
  // The menu opened, or moved, on a row: its verbs act on that row, which is
  // selected unless the selection already holds it.
  const openedOn = React.useCallback(
    (id: string | null) => {
      setTarget(id);
      onOpen?.();
      if (id === null || selectedIds.includes(id)) return;
      select(id);
    },
    [select, selectedIds, onOpen]
  );
  const onOpenChange = React.useCallback(
    (next: boolean) => {
      const id = pressed.current;
      pressed.current = null;
      isOpen.current = next;
      if (next) openedOn(id);
    },
    [openedOn]
  );
  const hint = (keys: string | undefined): string | null =>
    keys === undefined || apple === null ? null : keyHint(keys, apple);
  return (
    // Not modal, as the canvas menu is not: a modal menu marks the editor
    // around it aria-hidden while its controls stay focusable.
    <ContextMenu modal={false} onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild>
        <div
          style={TRANSPARENT_WRAPPER}
          onPointerDown={note}
          onContextMenu={event => {
            note(event);
            // Off the rows (the gaps between them) there is nothing to act
            // on, so no menu opens: the trigger's own handler stands down for
            // an event already handled.
            if (pressed.current === null) {
              event.preventDefault();
              return;
            }
            // Asked again while open, from a row's ⋯, whose press does not
            // dismiss the open menu first: the menu moves to its point (the
            // trigger's own handler places it) and to this row, whose verbs
            // it now offers.
            if (!isOpen.current) return;
            const id = pressed.current;
            pressed.current = null;
            if (id !== target) openedOn(id);
          }}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label="Layer actions">
        <OwnItems items={items} target={target} hint={hint} />
        <SharedGroups verbs={verbs} hint={id => hint(keysOf?.(id))} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

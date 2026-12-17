"use client";

/**
 * The block toolbar's ⋯ and the icons its verbs are drawn with.
 *
 * The ⋯ stays in one place whichever buttons the bar holds: beside the
 * block's own buttons it opens the verbs kept behind "More actions"; while
 * the bar holds the text buttons of the words being edited, it opens every
 * one of the block's actions, named "Block actions". Kept apart from
 * `block-toolbar.tsx`, which places the bar and runs its keys, so each file
 * holds one area of the toolbar; that module imports what it draws from here.
 *
 * @module block-toolbar-menu
 */

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import {
  ArrowDown,
  ArrowUp,
  ClipboardCopy,
  ClipboardPaste,
  Component,
  Copy,
  CopyPlus,
  CornerLeftUp,
  Ellipsis,
  FileText,
  Group,
  Heading,
  LayoutTemplate,
  Paintbrush,
  PaintRoller,
  Palette,
  RefreshCw,
  Scissors,
  SquarePen,
  Trash2,
  Type,
  Ungroup,
  Unlink,
  type LucideIcon,
} from "lucide-react";
import * as React from "react";

import { ReuseMark } from "../shared/block-icon";
import type { EditorState } from "../store/editor-state";

import { CHROME_ATTRIBUTE } from "./canvas";
import type { TextActions } from "./format-bar";
import { formatBar } from "./format-bar-state";
import { useSelectionActions } from "./selection-actions";
import type { ToolbarAction, ToolbarActionId } from "./toolbar-actions";
import { isTurnIntoAction } from "./turn-into-verb";

/** The glyph drawn for each of the toolbar's verbs. */
export const ICONS: Record<ToolbarActionId, LucideIcon> = {
  "select-parent": CornerLeftUp,
  "move-up": ArrowUp,
  "move-down": ArrowDown,
  duplicate: Copy,
  // The clipboard's own glyphs, as every editor's Edit menu draws them.
  copy: ClipboardCopy,
  cut: Scissors,
  paste: ClipboardPaste,
  // A brush picks a look up and puts it down, as a format painter does.
  "copy-style": Paintbrush,
  "paste-style": PaintRoller,
  // The marks the Add panel draws for the three blocks, so a verb shows what
  // the block becomes.
  "turn-into-text": Type,
  "turn-into-rich-text": FileText,
  "turn-into-heading": Heading,
  // A page outline rather than a bookmark or a star: what is stored is a piece
  // of layout, and the same glyph names the Patterns tier in the insert panel.
  "save-as-pattern": LayoutTemplate,
  // A palette: what is saved is a look, which other blocks can wear.
  "save-as-shared-style": Palette,
  // A pen on a square, the editing glyph: the component opens to be edited.
  "edit-component": SquarePen,
  // The component mark: the selection becomes one.
  "turn-into-component": Component,
  "detach-component": Unlink,
  "duplicate-component": CopyPlus,
  "update-pattern": RefreshCw,
  // The grouping marks: blocks gathered into one, and one let go.
  "wrap-in-box": Group,
  unwrap: Ungroup,
  delete: Trash2,
};

/** The bar's name while it holds the block's actions. */
export const BLOCK_BAR_NAME = "Block actions";

/** The ⋯'s name beside the block's own buttons. */
const MORE_ACTIONS = "More actions";

/** The ⋯ menu's class, which the bar's focus counts as its own. */
export const MORE_MENU_CLASS = "nx-block-toolbar__menu";

/** The bar's text marker: present while it holds the text buttons. */
export function textMark(text: boolean): { "data-text"?: "" } {
  return text ? { "data-text": "" } : {};
}

/**
 * The bar's ⋯, in the same place whichever buttons the bar holds, so a menu
 * open as the edit ends stays open: the verbs kept behind "More" beside the
 * block's own buttons; and while the bar holds the text buttons, every one of
 * the block's actions, named for them. A press on it while text is edited
 * keeps the words open (`formatBar.holdsFocus`), as the menu is still the
 * bar. None while the address field or the choices take the bar.
 */
export function BarMenu({
  editor,
  text,
  textField,
  actions,
  menu,
  index,
  activeIndex,
  onFocus,
  run,
}: {
  editor: EditorState;
  text: TextActions | null;
  textField: boolean;
  actions: readonly ToolbarAction[];
  menu: readonly ToolbarAction[];
  index: number;
  activeIndex: number;
  onFocus: (index: number) => void;
  run: (action: ToolbarAction) => void;
}): React.JSX.Element | null {
  const shown = text === null ? menu : actions;
  if (textField || shown.length === 0) return null;
  return (
    <MoreMenu
      editor={editor}
      actions={shown}
      label={text === null ? MORE_ACTIONS : BLOCK_BAR_NAME}
      {...(text === null
        ? {}
        : { onPress: () => formatBar.setHoldsFocus(true) })}
      index={index}
      activeIndex={activeIndex}
      onFocus={onFocus}
      run={run}
    />
  );
}

/**
 * The bar's last stop: the verbs kept behind "More", each with its reason
 * when it may not run. The reason is visible text, as in the context menu,
 * since a disabled menu item takes no focus and a tooltip would reach nobody.
 *
 * `actions` are the bar's, which ask the locks nothing; the items are drawn
 * from the same verbs with the locks asked, once the menu opens.
 */
function MoreMenu({
  editor,
  actions,
  label,
  onPress,
  index,
  activeIndex,
  onFocus,
  run,
}: {
  editor: EditorState;
  actions: readonly ToolbarAction[];
  /** The ⋯'s name: "More actions", or the block's actions while text is edited. */
  label: string;
  /** Told of a pointer press on the ⋯ before it opens the menu. */
  onPress?: () => void;
  index: number;
  activeIndex: number;
  onFocus: (index: number) => void;
  run: (action: ToolbarAction) => void;
}): React.JSX.Element {
  return (
    // Not modal, as the block's other menus: a modal menu marks the editor
    // around it aria-hidden while its controls stay focusable.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="nx-block-toolbar__button"
          aria-label={label}
          title={label}
          tabIndex={index === activeIndex ? 0 : -1}
          onFocus={() => onFocus(index)}
          onPointerDown={onPress}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className={MORE_MENU_CLASS}
        // Chrome, so a press inside is not read as a click on the page.
        {...{ [CHROME_ATTRIBUTE]: "" }}
      >
        <MoreMenuItems editor={editor} shown={actions} run={run} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The "More" menu's items, drawn only while it is open: each of the bar's
 * menu verbs as the locks answer it, so a lock is asked when the author can
 * act on its answer and not on every selection.
 */
function MoreMenuItems({
  editor,
  shown,
  run,
}: {
  editor: EditorState;
  shown: readonly ToolbarAction[];
  run: (action: ToolbarAction) => void;
}): React.JSX.Element {
  const asked = useSelectionActions(editor, true);
  const items = React.useMemo(
    () => asked.filter(action => shown.some(each => each.id === action.id)),
    [asked, shown]
  );
  const familyId = React.useId();
  return (
    <>
      {items.map((action, index) => {
        const Icon = ICONS[action.id];
        // "Turn into" Text, Rich text or Heading, drawn as a group of their
        // own so they read apart from "Turn into component…".
        const after = items[index - 1];
        const parted =
          after !== undefined &&
          isTurnIntoAction(after.id) !== isTurnIntoAction(action.id);
        const said = action.reason ?? action.note;
        return (
          <React.Fragment key={action.id}>
            {parted ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              disabled={!action.enabled}
              className="nx-block-toolbar__menu-item"
              onSelect={() => run(action)}
              // What the verb makes, said after its name.
              aria-describedby={
                action.family === undefined
                  ? undefined
                  : `${familyId}-${action.id}`
              }
            >
              <Icon size={16} aria-hidden="true" />
              <span className="nx-block-toolbar__menu-text">
                <span>{action.label}</span>
                {said === undefined ? null : (
                  <span className="nx-block-toolbar__menu-reason">{said}</span>
                )}
              </span>
              {action.family === undefined ? null : (
                <span
                  aria-hidden="true"
                  className="nx-block-toolbar__menu-mark"
                >
                  <ReuseMark
                    family={action.family}
                    id={`${familyId}-${action.id}`}
                  />
                </span>
              )}
            </DropdownMenuItem>
          </React.Fragment>
        );
      })}
    </>
  );
}

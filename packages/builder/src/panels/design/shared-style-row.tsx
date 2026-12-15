/**
 * One row of the Shared styles tab: its tile and the paint it is drawn from,
 * its accessible name, the row with its popover editor, the dark-mode tip,
 * its content and its reach chip.
 *
 * @module shared-style-row
 */

import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Popover,
  PopoverTrigger,
  TooltipProvider,
} from "@nextlyhq/ui";
import {
  Copy,
  Lock,
  LockOpen,
  Moon,
  Pencil,
  SquarePen,
  Trash2,
  Users,
} from "lucide-react";
import * as React from "react";

import { usePrefersDark } from "../../canvas/prefers-dark";
import { SHARED_STYLE_MENU_WORDS } from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import {
  sharedStyleTile,
  SHARED_STYLE_DARK_UNREADABLE,
  sharedStylePreview,
  sharedStyleReachChip,
  sharedStyleReachSentence,
  type SharedStyleReach,
  type SharedStyleRow,
  type SharedStyleTile,
} from "../../styles/shared-style-library";
import { activeTokenMode } from "../../styles/style-colour";

import { RowMenuFrame } from "./block-style-row-menu";
import { DesignMenuItem } from "./design-menu-item";
import type { TokenMode } from "./font-library";
import { SharedStyleDetails } from "./shared-style-details";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";

/** What each row's tile is drawn from: the site's variables, in the canvas's mode. */
export interface TilePaint {
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
}

/** The site's variables and the mode the canvas shows, for every row's tile. */
export function usePaint(tokens: SiteTokenSet | undefined): TilePaint {
  return { tokens, mode: activeTokenMode(usePrefersDark()) };
}

/** A row's accessible name: its name, class name, marks and reach in words. */
function rowLabel(
  row: SharedStyleRow,
  name: string,
  sentence: string,
  tile: SharedStyleTile
): string {
  return [
    name,
    row.className,
    ...(row.locked ? ["locked"] : []),
    ...(row.inCode ? ["set in your site’s code"] : []),
    ...(tile.darkUnreadable ? [SHARED_STYLE_DARK_UNREADABLE] : []),
    ...(sentence === "" ? [] : [sentence]),
  ].join(", ");
}

/** What a row's details are handed beside the row and its name. */
type RowDetails = Omit<
  React.ComponentProps<typeof SharedStyleDetails>,
  "row" | "name" | "sentence"
>;

/** One shared style: a row that opens its details beside the panel. */
export function StyleRow({
  row,
  name,
  details,
  paint,
  open,
  onOpenChange,
  editing,
}: {
  row: SharedStyleRow;
  name: string;
  details: RowDetails;
  /** What the row's preview tile is drawn from. */
  paint: TilePaint;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The style editor, where a click on the row opens the style, as a block
   * style's card does, and the row's ⋯ menu offers the rest. Absent, the row
   * opens its details, as before the editor took shared styles.
   */
  editing?: RowEditing | undefined;
}): React.JSX.Element {
  const sentence = sharedStyleReachSentence(details.blocks, details.reach);
  const tile = sharedStyleTile(
    paint.tokens,
    paint.mode,
    sharedStylePreview(row.styles, details.styleContext)
  );
  // A name that can't be changed is not focused, and so not selected, on
  // open: selected text reads as editable. The details take focus instead.
  const fixed = details.readOnly || row.locked || row.inCode;
  const content = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const rowButton = (
    <button
      ref={button}
      type="button"
      className="nx-vars__row nx-shared-styles__row"
      title={sentence === "" ? undefined : sentence}
      data-shared-style={row.id}
      {...(editing === undefined
        ? {}
        : { onClick: editing.onEdit, "aria-pressed": editing.editing })}
    >
      <RowContent row={row} name={name} reach={details.reach} tile={tile} />
      {/* The row's whole name, in one element: the name and class it shows
          first, then its marks and reach. Text rather than an aria-label,
          which must hold every drawn word, the tile's "Aa" included; one
          element, so no browser puts a space before its commas. */}
      <span className="nx-sr-only">{rowLabel(row, name, sentence, tile)}</span>
    </button>
  );
  return (
    // With its ⋯ menu beside it, the row and the menu share one line, as a
    // block style's card and its menu do.
    <li className={editing === undefined ? undefined : "nx-vars__line"}>
      <Popover open={open} onOpenChange={onOpenChange} modal>
        {/* Its details open beside the row, just outside the panel, as
            every Design editor does. */}
        <BesidePanelAnchor row={button} />
        <DarkModeTip shown={tile.darkUnreadable}>
          {editing === undefined ? (
            <PopoverTrigger asChild>{rowButton}</PopoverTrigger>
          ) : (
            rowButton
          )}
        </DarkModeTip>
        {editing === undefined ? null : (
          <SharedStyleMenu
            name={name}
            useLine={sentence}
            locked={row.locked}
            editing={editing}
            onDetails={() => onOpenChange(true)}
          />
        )}
        <BesidePanelContent
          className="nx-vars-editor nx-shared-styles__editor"
          aria-label={name}
          ref={content}
          onOpenAutoFocus={
            fixed
              ? event => {
                  event.preventDefault();
                  content.current?.focus();
                }
              : undefined
          }
        >
          <SharedStyleDetails
            {...details}
            row={row}
            name={name}
            sentence={sentence}
          />
        </BesidePanelContent>
      </Popover>
    </li>
  );
}

/**
 * The row's "Hard to read in dark mode" tooltip, shown when the row is
 * hovered or focused, so keyboard and touch users meet it too; the row's
 * accessible name says it as well. Nothing is added inside the row button,
 * which is already the one control.
 */
function DarkModeTip({
  shown,
  children,
}: {
  shown: boolean;
  children: React.ReactElement;
}): React.JSX.Element {
  if (!shown) return children;
  return (
    <TooltipProvider delayDuration={300}>
      {/* The editor's own tooltip, which closes as the pointer moves onto the
          canvas; to the right of the row, as before. */}
      <ChromeTooltip side="right" content={SHARED_STYLE_DARK_UNREADABLE}>
        {children}
      </ChromeTooltip>
    </TooltipProvider>
  );
}

/** A row's preview, name and class name, lock, and count. */
function RowContent({
  row,
  name,
  reach,
  tile,
}: {
  row: SharedStyleRow;
  name: string;
  reach: SharedStyleReach | undefined;
  tile: SharedStyleTile;
}): React.JSX.Element {
  return (
    <>
      {/* The page under the preview, so its colours read as on the site; the
          light page, marked, where the style is hard to read on the dark. */}
      <span
        className="nx-shared-styles__tile"
        aria-hidden="true"
        style={tile.page}
        data-dark-unreadable={tile.darkUnreadable ? "" : undefined}
      >
        {/* Outlined: its outline is inline, chosen against its own
            background; the class marks it. */}
        <span
          className={
            tile.outlined
              ? "nx-vars__specimen nx-shared-styles__lead nx-shared-styles__lead--outlined"
              : "nx-vars__specimen nx-shared-styles__lead"
          }
          style={tile.specimen}
        >
          Aa
        </span>
        {tile.darkUnreadable ? (
          <Moon className="nx-shared-styles__dark-flag" size={8} />
        ) : null}
      </span>
      {/* Drawn only: the row's screen-reader name starts with them. */}
      <span className="nx-shared-styles__names" aria-hidden="true">
        <span className="nx-vars__name" title={name}>
          {name}
        </span>
        <span className="nx-shared-styles__class">{row.className}</span>
      </span>
      {row.locked ? (
        <Lock className="nx-shared-styles__lock" aria-hidden="true" size={12} />
      ) : null}
      {row.inCode ? (
        <span className="nx-vars__chip" aria-hidden="true">
          In code
        </span>
      ) : null}
      {reach === undefined ? null : <ReachChip reach={reach} />}
    </>
  );
}

/** A row's count, muted while it is a zero that is not whole. */
export function ReachChip({
  reach,
}: {
  reach: SharedStyleReach;
}): React.JSX.Element {
  const chip = sharedStyleReachChip(reach);
  return (
    <span
      className={
        chip.uncounted
          ? "nx-vars__chip nx-shared-styles__count--uncounted"
          : "nx-vars__chip"
      }
      aria-hidden="true"
      // Each kind in words on hover, which "5 places" totals; the row's
      // name says the same to a screen reader.
      title={sharedStyleReachSentence(undefined, reach) || undefined}
    >
      {chip.words}
    </span>
  );
}

/** How a row opens its style in the style editor, and its ⋯ menu's writes. */
export interface RowEditing {
  /** Open the style in the style editor. */
  readonly onEdit: () => void;
  /** Whether the style editor has this style open. */
  readonly editing: boolean;
  /** Make a copy of the style, or why it can't be made. */
  readonly onDuplicate?: (() => void) | undefined;
  /** Why the style can't be changed here (a read-only role), when it can't. */
  readonly held?: string | undefined;
}

/**
 * A shared style row's ⋯ menu, as a block style card's is: how widely the
 * style is used, then Edit and Duplicate, which act at once, and Rename,
 * Lock or Unlock, Where it's used and Remove, which open the style's
 * details beside the row, where each is done (Remove still confirming).
 */
function SharedStyleMenu({
  name,
  useLine,
  locked,
  editing,
  onDetails,
}: {
  readonly name: string;
  readonly useLine: string;
  readonly locked: boolean;
  readonly editing: RowEditing;
  readonly onDetails: () => void;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const words = SHARED_STYLE_MENU_WORDS;
  return (
    // Closing gives focus back to the ⋯, the menu's own trigger: the row's
    // element is the details' anchor and is never handed over as a return.
    <RowMenuFrame name={name} open={open} onOpenChange={setOpen}>
      {handOff => (
        <>
          {useLine === "" ? null : (
            <>
              <DropdownMenuLabel className="nx-block-styles__menu-use">
                {useLine}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
            </>
          )}
          <DesignMenuItem icon={SquarePen} onSelect={handOff(editing.onEdit)}>
            {words.edit}
          </DesignMenuItem>
          <DesignMenuItem icon={Pencil} onSelect={handOff(onDetails)}>
            {words.rename}
          </DesignMenuItem>
          <DesignMenuItem
            icon={locked ? LockOpen : Lock}
            onSelect={handOff(onDetails)}
          >
            {locked ? words.unlock : words.lock}
          </DesignMenuItem>
          <DesignMenuItem
            icon={Copy}
            reason={
              editing.onDuplicate === undefined ? editing.held : undefined
            }
            {...(editing.onDuplicate === undefined
              ? {}
              : { onSelect: editing.onDuplicate })}
          >
            {words.duplicate}
          </DesignMenuItem>
          <DesignMenuItem icon={Users} onSelect={handOff(onDetails)}>
            {words.whereUsed}
          </DesignMenuItem>
          <DropdownMenuSeparator />
          <DesignMenuItem icon={Trash2} danger onSelect={handOff(onDetails)}>
            {words.remove}
          </DesignMenuItem>
        </>
      )}
    </RowMenuFrame>
  );
}

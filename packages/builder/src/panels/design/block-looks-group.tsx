/**
 * The Styles tab's Block styles section: every block type's block styles,
 * the block's own style first, each a card drawn as a small block of its
 * type with its name in full and "★ Default for Button" on the type's
 * default. A type's cards fold under its name, showing "★ <default>" while folded, and
 * end with "+ New <block> style", which asks for a name and what to start
 * from (`block-style-start-from`). Hovering or focusing a card says how
 * widely the style is used; choosing it edits the style in the style
 * editor, with no block selected; its ⋯ menu holds the style's other
 * actions under the same use line.
 *
 * Keyboard: Enter or Space on a card edits it, F2 renames a style the site
 * made, and the menu key or Shift+F10 opens its ⋯ menu. Escape in a name
 * field puts it down and hands focus back to the card it came from.
 *
 * @module block-looks-group
 * @experimental Settles with the Styles tab's Block styles.
 */

import type {
  NamedClass,
  SiteTokenSet,
  TokenMode,
} from "@nextlyhq/blocks-engine";
import { TooltipProvider } from "@nextlyhq/ui";
import * as React from "react";

import { PANEL_HELP_WORDS } from "../../glossary/panel-help-words";
import { LookSpecimen } from "../../inspector/style-inspector/look-tiles-view";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import {
  BLOCK_STYLE_WORDS,
  defaultForWords,
  type BlockStyleActions,
  type BlockStyleMade,
} from "../../styles/block-style-actions";
import type {
  BlocksOnThisPage,
  SharedStyleReach,
} from "../../styles/shared-style-library";
import { blockLabel } from "../add/inserter";
import { PanelInfo } from "../panel-help";

import {
  blockLookGroups,
  blockStyleUseLine,
  lookKeyOf,
  sameLook,
  siteBaseOf,
  type BlockLookGroup,
  type BlockLookRow,
  type LookKey,
} from "./block-look-rows";
import {
  blockStyleOffers,
  BlockStyleMenu,
  BlockStyleNameField,
  offersAny,
  type BlockStyleMenuActions,
  type BlockStyleOffers,
} from "./block-style-row-menu";
import { NewBlockStyle, type StartChoice } from "./block-style-start-from";
import { GroupToggle } from "./design-group-toggle";
import type { GroupFolds } from "./tokens-panel";

export interface BlockLooksGroupProps {
  readonly groups: readonly BlockLookGroup[];
  readonly library: readonly NamedClass[];
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
  /** The style being edited in the style editor, whose row shows as chosen. */
  readonly editing: LookKey | null | undefined;
  /** Edit a style in the style editor. Absent: the rows are shown, not chosen. */
  readonly onEdit?: (look: LookKey) => void;
  /** The host's writes. Absent, or read-only: the rows offer no action. */
  readonly actions?: BlockStyleActions;
  readonly readOnly?: boolean;
  /** Which types the author folded, kept by the host. Absent: none fold. */
  readonly folds?: GroupFolds;
  /** Whether a search is narrowing the rows: every type is open then. */
  readonly searching?: boolean;
  /** A worn style's reach, as the tab's usage read has it, or `undefined`. */
  readonly reachOf: (row: BlockLookRow) => SharedStyleReach | undefined;
  /**
   * The open page's blocks wearing a worn style, as the shared styles count
   * theirs: the page's unsaved blocks are not in the site's index yet.
   */
  readonly blocksOf: (row: BlockLookRow) => BlocksOnThisPage | undefined;
  /** A reach drawn as the shared styles' counts are. */
  readonly chip: (reach: SharedStyleReach) => React.ReactNode;
}

/**
 * A block type's group in the author's folds, and the name a reveal finds it
 * by (`data-group`), so a host sending the author to one type's styles opens
 * the group this section draws.
 *
 * @experimental Settles with the Design panel's Block styles.
 */
export function blockStyleFoldId(blockType: string): string {
  return `block-styles:${blockType}`;
}

/** Whether the section may write: a host's actions, and a role that may change Design. */
function writableOf(props: BlockLooksGroupProps): boolean {
  return props.readOnly !== true && props.actions !== undefined;
}

export function BlockLooksGroup(
  props: BlockLooksGroupProps
): React.JSX.Element | null {
  const headingId = React.useId();
  const lineId = React.useId();
  if (props.groups.length === 0) return null;
  return (
    <section
      className="nx-vars__group nx-block-styles"
      aria-labelledby={headingId}
      aria-describedby={lineId}
    >
      <div className="nx-block-styles__head">
        {/* The heading and its ⓘ, which says what ★ means. */}
        <div className="nx-panel-head">
          <h3 id={headingId} className="nx-vars__group-name">
            {BLOCK_STYLE_WORDS.heading}
          </h3>
          <PanelInfo help={PANEL_HELP_WORDS.blockStyles} />
        </div>
        <p id={lineId} className="nx-block-styles__line">
          {PANEL_HELP_WORDS.blockStyles.line}
        </p>
      </div>
      {props.groups.map(group => (
        <TypeGroup key={group.blockType} group={group} panel={props} />
      ))}
    </section>
  );
}

/** Whether a type's group is folded: never while a search narrows the rows. */
function foldedOf(panel: BlockLooksGroupProps, id: string): boolean {
  return panel.searching !== true && panel.folds?.folded.has(id) === true;
}

/**
 * Every style a type has, for "Start from:", whatever a search narrows the
 * cards to. While a search is on, the type's styles are read again from the
 * library; a style the search left out then says no kind, since only the
 * cards listed say which are built in.
 */
function startRowsOf(
  group: BlockLookGroup,
  panel: BlockLooksGroupProps
): readonly { readonly row: BlockLookRow; readonly known: boolean }[] {
  if (panel.searching !== true) {
    return group.rows.map(row => ({ row, known: true }));
  }
  const listed = new Map(
    panel.groups.flatMap(each => each.rows).map(row => [lookKeyOf(row), row])
  );
  const supplied = new Set(
    [...listed.values()].filter(row => row.inCode).map(row => row.id)
  );
  const whole = blockLookGroups(panel.library, supplied).find(
    each => each.blockType === group.blockType
  );
  return (whole?.rows ?? group.rows).map(row => ({
    row,
    known: listed.has(lookKeyOf(row)),
  }));
}

/** A type's styles as "Start from:" offers them, its default chosen first. */
function startChoicesOf(
  group: BlockLookGroup,
  panel: BlockLooksGroupProps
): StartChoice[] {
  return startRowsOf(group, panel).map(({ row, known }) => ({
    key: lookKeyOf(row),
    name: row.name,
    start: row.own ? { from: "own" } : { from: "style", id: row.id },
    starred: row.starred,
    kind: known
      ? row.inCode
        ? BLOCK_STYLE_WORDS.builtIn
        : BLOCK_STYLE_WORDS.yourOwn
      : undefined,
    // The own style is the base itself; every other is drawn over it.
    styles: row.own ? undefined : row.styles,
  }));
}

/** One block type's cards under its folding heading, then its add card. */
function TypeGroup({
  group,
  panel,
}: {
  readonly group: BlockLookGroup;
  readonly panel: BlockLooksGroupProps;
}): React.JSX.Element {
  const title = blockLabel(group.blockType);
  const base = siteBaseOf(panel.library, group.blockType);
  const id = blockStyleFoldId(group.blockType);
  const folded = foldedOf(panel, id);
  const folds = panel.searching === true ? undefined : panel.folds;
  const starred = group.rows.find(row => row.starred);
  return (
    <div
      className="nx-block-styles__type"
      data-group={id}
      data-block-type={group.blockType}
    >
      <div className="nx-vars__group-head nx-block-styles__type-head">
        <h4 className="nx-block-styles__type-name">
          <GroupToggle
            heading={title}
            count={group.rows.length}
            open={!folded}
            onToggle={
              folds === undefined ? undefined : () => folds.onFold(id, !folded)
            }
          />
        </h4>
        {/* Folded, the type shows its default style, for sight: opening it
            lists every card. */}
        {folded && starred !== undefined ? (
          <span className="nx-vars__group-summary" aria-hidden="true">
            {`★ ${starred.name}`}
          </span>
        ) : null}
      </div>
      {folded ? null : (
        <ul className="nx-block-styles__cards" aria-label={`${title} styles`}>
          {group.rows.map(row => (
            <li key={row.id} className="nx-block-styles__cell">
              <StyleCard
                row={row}
                title={title}
                panel={panel}
                specimen={
                  <LookSpecimen
                    blockType={group.blockType}
                    // The own style's specimen is the site's base itself;
                    // every other style is drawn over it.
                    base={base}
                    styles={row.own ? undefined : row.styles}
                    tokens={panel.tokens}
                    mode={panel.mode}
                  />
                }
              />
            </li>
          ))}
          {writableOf(panel) ? (
            <li className="nx-block-styles__cell">
              <NewBlockStyle
                blockType={group.blockType}
                title={title}
                choices={startChoicesOf(group, panel)}
                base={base}
                library={panel.library}
                tokens={panel.tokens}
                mode={panel.mode}
                onCreate={async (name, start) => {
                  const made = await panel.actions?.create(
                    group.blockType,
                    name,
                    start
                  );
                  if (made === undefined) return undefined;
                  if (!made.ok) return made.reason;
                  // Opened in the style editor, as the new style's first edit.
                  panel.onEdit?.({ id: made.id, blockType: group.blockType });
                  return undefined;
                }}
              />
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

/** A card's badges, "★ Default for Button" and Hidden, under its name. */
function Badges({
  row,
  title,
}: {
  readonly row: BlockLookRow;
  /** The block type's title: "Button". */
  readonly title: string;
}): React.JSX.Element {
  // Hidden from assistive technology: the card's name says each in words.
  return (
    <span className="nx-block-styles__badges" aria-hidden="true">
      {row.starred ? (
        <span className="nx-block-styles__badge">
          {`★ ${defaultForWords(title)}`}
        </span>
      ) : null}
      {row.hidden ? (
        <span className="nx-block-styles__badge" data-quiet="">
          {BLOCK_STYLE_WORDS.hidden}
        </span>
      ) : null}
    </span>
  );
}

/** What a card is called: its name, what it is, and how widely it is used. */
function rowName(row: BlockLookRow, title: string, sentence: string): string {
  return [
    row.name,
    row.starred ? defaultForWords(title) : "",
    row.hidden ? "hidden" : "",
    row.inCode && !row.own ? "built-in" : "",
    sentence,
  ]
    .filter(part => part !== "")
    .join(", ");
}

/** A write's refusal in words, or nothing once stored. */
type Write = () => Promise<string | undefined>;

/** A write that makes a style, opening the style it made in the style editor. */
function opening(
  make: () => Promise<BlockStyleMade>,
  open: (id: string) => void
): Write {
  return async () => {
    const made = await make();
    if (!made.ok) return made.reason;
    open(made.id);
    return undefined;
  };
}

/**
 * Why a style can't be removed for what the open page holds, or `undefined`:
 * a block on it wears the style, unsaved and so in no document the removal
 * reads, or the page has more blocks than could be read to tell.
 */
function pageUseRefusal(
  row: BlockLookRow,
  blocks: BlocksOnThisPage | undefined
): string | undefined {
  if (blocks === undefined || !blocks.complete) {
    return `${row.name} can't be removed: this page has more blocks than could be read to check it isn't used.`;
  }
  if (blocks.count === 0) return undefined;
  const them = blocks.count === 1 ? "1 block" : `${blocks.count} blocks`;
  return `${row.name} is used on ${them} on this page. Take it off them first.`;
}

/** The menu's actions for one row, through the host's writes. */
function menuActionsOf(
  row: BlockLookRow,
  panel: BlockLooksGroupProps,
  run: (write: Write | undefined) => void,
  onRename: () => void
): BlockStyleMenuActions {
  const actions = panel.actions;
  const edit = (id: string) => panel.onEdit?.({ id, blockType: row.blockType });
  return {
    onEdit: () => edit(row.id),
    onSetDefault: () =>
      run(
        actions &&
          (() => actions.setDefault(row.blockType, row.own ? null : row.id))
      ),
    onRename,
    onDuplicate: () =>
      run(actions && opening(() => actions.duplicate(row.id), edit)),
    onHidden: hidden =>
      run(actions && (() => actions.setHidden(row.id, hidden))),
    onRemove: () =>
      run(
        actions &&
          (async () =>
            pageUseRefusal(row, panel.blocksOf(row)) ?? actions.remove(row.id))
      ),
  };
}

/** Whether a key on a row opens its ⋯ menu: the menu key, or Shift+F10. */
function opensMenu(event: React.KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}

/** The row's keys: F2 renames where a rename is offered; the menu key opens ⋯. */
function rowKeys(
  offers: BlockStyleOffers,
  onRename: () => void,
  onMenu: () => void
): (event: React.KeyboardEvent) => void {
  return event => {
    if (event.key === "F2" && offers.rename) {
      event.preventDefault();
      onRename();
    } else if (opensMenu(event) && offersAny(offers)) {
      event.preventDefault();
      onMenu();
    }
  };
}

/**
 * A card's tooltip: the style's whole name, then how widely it is used.
 * Closed while the card's menu is open, so the focus the menu hands back as
 * it closes opens no tooltip over the list.
 */
function CardTip({
  name,
  useLine,
  quiet,
  children,
}: {
  readonly name: string;
  readonly useLine: string;
  readonly quiet: boolean;
  readonly children: React.ReactElement;
}): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip
        side="top"
        align="start"
        className="nx-vars__tip"
        content={
          <>
            <span className="nx-vars__tip-name">{name}</span>
            <span className="nx-vars__tip-usage">{useLine}</span>
          </>
        }
        popupOpen={quiet}
      >
        {children}
      </ChromeTooltip>
    </TooltipProvider>
  );
}

function StyleCard({
  row,
  title,
  panel,
  specimen,
}: {
  readonly row: BlockLookRow;
  readonly title: string;
  readonly panel: BlockLooksGroupProps;
  readonly specimen: React.ReactNode;
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = React.useState(false);
  // Set while the menu was opened from the card by its keys, so closing it
  // returns there; a ref, since the close reads it after the last render.
  const returnTo = React.useRef<HTMLElement | null>(null);
  const [renaming, setRenaming] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const cardRef = React.useRef<HTMLButtonElement>(null);
  // Set as a rename ends, so the card takes focus once it is drawn again in
  // the field's place. An effect rather than a frame: a frame can come
  // before React draws the card, and then finds nothing to focus.
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    cardRef.current?.focus();
  }, [renaming]);
  const endRename = () => {
    refocus.current = true;
    setRenaming(false);
  };
  const useLine = blockStyleUseLine(
    row,
    row.own ? undefined : panel.blocksOf(row),
    row.own ? undefined : panel.reachOf(row),
    title
  );
  const offers = blockStyleOffers(
    {
      own: row.own,
      builtIn: row.inCode,
      starred: row.starred,
      hidden: row.hidden,
    },
    !writableOf(panel),
    title
  );
  const run = (write: Write | undefined): void => {
    if (write === undefined) return;
    void write().then(refused => setRefusal(refused ?? null));
  };
  const startRename = () => {
    setRefusal(null);
    setRenaming(true);
  };
  // Drawn only while the section may still write: a role that loses the
  // right with the field open is shown the card again.
  if (renaming && writableOf(panel)) {
    return (
      <BlockStyleNameField
        label={`Rename ${row.name}`}
        initial={row.name}
        onCommit={async name => {
          if (!writableOf(panel)) return undefined;
          const refused = await panel.actions?.rename(row.id, name);
          if (refused === undefined) endRename();
          return refused;
        }}
        onCancel={endRename}
      />
    );
  }
  return (
    <div
      className="nx-vars__line nx-block-styles__card nx-block-styles__item"
      data-hidden={row.hidden ? "" : undefined}
    >
      <CardTip name={row.name} useLine={useLine} quiet={menuOpen}>
        <button
          ref={cardRef}
          type="button"
          className="nx-block-styles__pick"
          aria-pressed={
            panel.onEdit === undefined
              ? undefined
              : sameLook(row, panel.editing)
          }
          data-block-look={row.id}
          onClick={() =>
            panel.onEdit?.({ id: row.id, blockType: row.blockType })
          }
          onKeyDown={rowKeys(offers, startRename, () => {
            returnTo.current = cardRef.current;
            setMenuOpen(true);
          })}
        >
          <span className="nx-block-styles__preview">{specimen}</span>
          <span className="nx-block-styles__meta" aria-hidden="true">
            <span className="nx-block-styles__name">{row.name}</span>
            <Badges row={row} title={title} />
          </span>
          {/* The card's name, in one element: its name, what it is and how
              widely it is used. Text rather than an aria-label, which would
              have to hold every drawn word, the specimen's included. */}
          <span className="nx-sr-only">{rowName(row, title, useLine)}</span>
        </button>
      </CardTip>
      {offersAny(offers) ? (
        <BlockStyleMenu
          name={row.name}
          useLine={useLine}
          offers={offers}
          actions={menuActionsOf(row, panel, run, startRename)}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          returnTo={returnTo}
        />
      ) : null}
      {refusal === null ? null : (
        <p
          className="nx-vars-editor__issue nx-block-styles__issue"
          role="alert"
        >
          {refusal}
        </p>
      )}
    </div>
  );
}

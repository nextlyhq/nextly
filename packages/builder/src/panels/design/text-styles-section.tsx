"use client";

/**
 * Design → Text → "Text styles": the site's text styles, each row its name
 * and its Desktop size over a sample line in its look, and "+ Add text
 * style". A row opens its parts in a popup beside the panel
 * (`text-style-editor`); its ⋯ menu renames, duplicates, locks and removes.
 *
 * Making, copying and renaming write the site's whole class list through the
 * host's one class writer, and a part's change writes one address of the
 * style's styles, so each saves and undoes as a block style does. Lock and
 * Remove go through the shared styles' routes, which refuse to remove a text
 * style a block or a Site text row uses, saying where.
 *
 * Keyboard: Enter or Space on a row opens its parts, F2 renames it, the
 * menu key or Shift+F10 opens its ⋯ menu, and Alt+Up and Alt+Down move it.
 * Escape in a name field puts it down and hands focus back to the row it
 * came from.
 *
 * The order is kept by id in the site's one stored order, beside the
 * variables', and read by `textStyleOptions`, which every text style picker
 * lists from. A move writes only that order, never the class list or a
 * class's `orderIndex`, so the site's CSS doesn't change.
 *
 * @module text-styles-section
 */
import {
  newId,
  orderWithMove,
  type BlockDocument,
  textStylesOf,
  type OrderMove,
  type BreakpointSet,
  type NamedClass,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  PopoverTrigger,
} from "@nextlyhq/ui";
import { Lock } from "lucide-react";
import * as React from "react";

import { useCanvasInputs } from "../../canvas/canvas-inputs";
import { DESIGN_ADD_WORDS, EDITOR_WORDS } from "../../glossary/editor-words";
import {
  PANEL_EMPTY_WORDS,
  PANEL_HELP_WORDS,
} from "../../glossary/panel-help-words";
import {
  styleWearers,
  useQueuedStyles,
  type SharedStylesHost,
} from "../../inspector/style-inspector/style-target";
import { useStyleGuideRow } from "../../style-guide/style-guide-state";
import type { EditClasses } from "../../styles/block-style-actions";
import {
  heldByThisPage,
  sharedStyleRows,
  USED_ON_THIS_PAGE_REMOVAL,
  type SharedStyleRow,
} from "../../styles/shared-style-library";
import { blockNameOf } from "../layers/layers";
import { PanelEmpty, PanelInfo } from "../panel-help";

import { AddPopover } from "./add-popover";
import { BlockStyleNameField, RowMenuFrame } from "./block-style-row-menu";
import { dragHandle, dropPlace, UpAndDown } from "./colour-move-items";
import {
  SectionHeading,
  sectionFold,
  type GroupFolds,
} from "./design-group-toggle";
import { usePanelFontStyle } from "./panel-fonts";
import { removeSharedStylesThrough } from "./shared-style-details";
import type {
  PageClassBlocks,
  SharedStylesAccess,
} from "./shared-styles-types";
import { PopupRow } from "./site-text-panel";
import { TextStyleAddForm } from "./text-style-add-form";
import {
  textStyleOptions,
  textStyleOrderKey,
  type TextStyleOption,
} from "./text-style-choice";
import { TextStyleEditor, type TextStyleWearer } from "./text-style-editor";
import { textStyleDevices, textStyleTiers } from "./text-style-parts";
import {
  duplicateTextStylePlan,
  fluidTextStyleSizePlan,
  newTextStylePlan,
  renameTextStylePlan,
  type TextStylePlanResult,
} from "./text-style-plans";
import { fluidRangeOf } from "./tokens-studio";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import { CloseVariableEditor } from "./variable-value-controls";

/** What the section is handed. */
export interface TextStylesSectionProps {
  /** The site's class library, or `undefined` while it is being read. */
  readonly library: readonly NamedClass[] | undefined;
  readonly tokens: SiteTokenSet | undefined;
  /** The mode the previews are drawn in. */
  readonly mode: TokenMode;
  /** The site's devices, which a size is set for. */
  readonly breakpoints?: BreakpointSet | undefined;
  /** Shown, never changed: a role that may not change the site's design. */
  readonly readOnly: boolean;
  /** The host's whole-list class write: make, copy, rename. */
  readonly onEditClasses?: EditClasses | undefined;
  /** The host's write of one style's styles, for a part's change. */
  readonly host?: SharedStylesHost | undefined;
  /** The shared styles' routes: lock and remove. */
  readonly access?: SharedStylesAccess | undefined;
  /**
   * The blocks on the open page wearing each style. A removal is refused while
   * one does, since the route reads only saved documents. Absent: read as worn.
   */
  readonly pageBlocks?: PageClassBlocks | undefined;
  /**
   * Change the site's variables: the fluid range a fluid size sets, and the
   * order text styles are listed in.
   */
  readonly onTokens?: ((tokens: SiteTokenSet) => void) | undefined;
  /**
   * The author's change to the variables is done: stored now as a step of
   * its own rather than joined to what comes before the author's pause. Told
   * after each move, as each move of a block or a value is its own step.
   */
  readonly onSettle?: (() => void) | undefined;
  /** The panel's folds, under which the section folds. Absent: it doesn't. */
  readonly folds?: GroupFolds | undefined;
  /** Whether the panel's search is on, which opens the section. */
  readonly searching?: boolean | undefined;
  /**
   * The open page, whose blocks wearing a text style its editor lists
   * ("Show blocks that use it"), and the selection of one of them. Both
   * absent where no page is open: no list is offered.
   */
  readonly pageDocument?: BlockDocument | undefined;
  readonly onSelectBlock?: ((nodeId: string) => void) | undefined;
}

/**
 * What a text style's editor lists as the blocks using it, where the panel
 * has an open page and a way to select one of its blocks.
 */
function wearersFor(
  panel: TextStylesSectionProps,
  id: string
): React.ComponentProps<typeof TextStyleEditor>["wearers"] {
  const { pageDocument, onSelectBlock } = panel;
  if (pageDocument === undefined || onSelectBlock === undefined)
    return undefined;
  return {
    blocks: wearersOn(pageDocument, panel.library ?? [], id),
    onSelect: onSelectBlock,
  };
}

/** The blocks on a page wearing a text style, by their Layers names. */
function wearersOn(
  document: BlockDocument,
  library: readonly NamedClass[],
  id: string
): TextStyleWearer[] {
  return [...styleWearers(document, library, id).ids].map(nodeId => ({
    id: nodeId,
    name: blockNameOf(document, nodeId) ?? nodeId,
  }));
}

/** What the section's fold is kept under in the author's folds. */
export const TEXT_STYLES_FOLD = "text-styles";

/** What the folded section shows of itself: "3 styles". */
function stylesSummary(count: number): string {
  return `${String(count)} ${count === 1 ? "style" : "styles"}`;
}

/** The sample every row previews its look with, as Site text's rows do. */
const SAMPLE = "The quick survey";

/** What a write the host can't make is told. */
const NO_WRITE = "Text styles can't be changed here.";

/** The section, for the Type tab. */
export function TextStylesSection(
  props: TextStylesSectionProps
): React.JSX.Element | null {
  const headingId = React.useId();
  // The text style being dragged, by id.
  const [dragging, setDragging] = React.useState<string | null>(null);
  const { library } = props;
  if (library === undefined) return null;
  const options = textStyleOptions(library, props.tokens, props.mode);
  const listed = options.map(option => option.id);
  // The rows' locks and styles, read as the Shared styles tab reads them.
  const rows = new Map(
    sharedStyleRows(textStylesOf(library), new Set()).map(row => [row.id, row])
  );
  const writable = !props.readOnly && props.onEditClasses !== undefined;
  const fold = sectionFold(
    props.folds,
    TEXT_STYLES_FOLD,
    props.searching === true
  );
  return (
    <section
      className="nx-vars__group nx-text-styles"
      aria-labelledby={headingId}
      // Which group this is, for the panel finding the tab's first group.
      data-group={TEXT_STYLES_FOLD}
      data-folded={fold?.folded === true ? "" : undefined}
    >
      <div
        className="nx-vars__group-head"
        // A text style dropped on the heading goes to the list's end.
        {...(writable
          ? dropPlace(dragging, setDragging, id => {
              moveTextStyleIn(props, listed, id, { before: undefined });
            })
          : {})}
      >
        <SectionHeading
          id={headingId}
          heading={EDITOR_WORDS.textStyles}
          count={options.length}
          fold={fold}
          summary={stylesSummary(options.length)}
        />
        {/* What a text style is, one click away. */}
        <PanelInfo help={PANEL_HELP_WORDS.textStyles} />
      </div>
      {fold?.folded === true ? null : (
        <TextStylesBody
          options={options}
          rows={rows}
          panel={props}
          writable={writable}
          drag={{ dragging, setDragging }}
          listed={listed}
        />
      )}
    </section>
  );
}

/** The open section: its rows, its empty line, and "+ Add text style". */
function TextStylesBody({
  options,
  rows,
  panel: props,
  writable,
  drag,
  listed,
}: {
  options: readonly TextStyleOption[];
  rows: ReadonlyMap<string, SharedStyleRow>;
  panel: TextStylesSectionProps;
  writable: boolean;
  drag: TextStyleDrag;
  listed: readonly string[];
}): React.JSX.Element {
  return (
    <>
      <ul className="nx-vars__list">
        {options.map(option => {
          const row = rows.get(option.id);
          return row === undefined ? null : (
            <TextStyleRow
              key={option.id}
              option={option}
              row={row}
              panel={props}
              writable={writable}
              drag={drag}
              listed={listed}
            />
          );
        })}
      </ul>
      {/* None yet: its "+ Add text style", right under it, makes the first. */}
      {options.length === 0 ? (
        <PanelEmpty
          kind="text-styles"
          title={PANEL_EMPTY_WORDS.textStyles.title}
        />
      ) : null}
      {writable ? <AddRow panel={props} /> : null}
    </>
  );
}

/** Run a whole-list plan through the host's writer: the refusal, or the id made. */
async function runPlan(
  edit: EditClasses | undefined,
  plan: (existing: readonly NamedClass[]) => TextStylePlanResult
): Promise<{ refused: string } | { id: string }> {
  if (edit === undefined) return { refused: NO_WRITE };
  let made: string | undefined;
  const refused = await edit(existing => {
    const planned = plan(existing);
    if (!planned.ok) return { reason: planned.reason };
    made = planned.id;
    return { classes: planned.classes };
  });
  if (refused !== undefined) return { refused };
  return made === undefined ? { refused: NO_WRITE } : { id: made };
}

/**
 * Moves a text style through the host's variable write, one Undo step:
 * the refusal in words, or nothing once written or where nothing moves.
 */
function moveTextStyleIn(
  panel: TextStylesSectionProps,
  listed: readonly string[],
  id: string,
  to: OrderMove
): string | undefined {
  const next = movedTextStyle(panel.tokens, listed, id, to);
  if (next === undefined) return undefined;
  if (panel.onTokens === undefined) return NO_WRITE;
  panel.onTokens(next);
  panel.onSettle?.();
  return undefined;
}

/** Where a text style is listed under a set of variables. */
function textStyleAt(
  panel: TextStylesSectionProps,
  tokens: SiteTokenSet,
  id: string
): number {
  return textStyleOptions(panel.library, tokens, panel.mode).findIndex(
    option => option.id === id
  );
}

/**
 * The site's variables with one text style moved in their stored order, or
 * `undefined` where nothing moves. `listed` is the section's list, by id.
 */
function movedTextStyle(
  tokens: SiteTokenSet | undefined,
  listed: readonly string[],
  id: string,
  move: OrderMove
): SiteTokenSet | undefined {
  if (tokens === undefined) return undefined;
  // Each text style under its own key in the order, never its bare id.
  const order = orderWithMove(
    tokens.order,
    listed.map(textStyleOrderKey),
    textStyleOrderKey(id),
    "by" in move
      ? move
      : {
          before:
            move.before === undefined
              ? undefined
              : textStyleOrderKey(move.before),
        }
  );
  return order === undefined ? undefined : { ...tokens, order };
}

/** Which way Alt+Up or Alt+Down moves a row, or nothing for any other key. */
function moveBy(event: React.KeyboardEvent): -1 | 1 | undefined {
  if (!event.altKey) return undefined;
  if (event.key === "ArrowUp") return -1;
  return event.key === "ArrowDown" ? 1 : undefined;
}

/** The text style being dragged, shared by the section's rows. */
interface TextStyleDrag {
  readonly dragging: string | null;
  readonly setDragging: (id: string | null) => void;
}

/** Focus a button once the field that took its place is gone. */
function focusLater(target: React.RefObject<HTMLElement | null>): void {
  requestAnimationFrame(() => target.current?.focus());
}

/** The one thing "+ Add text style" makes. */
const TEXT_STYLE = [["text style", "Text style"]] as const;

/** "+ Add text style", and the form that makes one. */
function AddRow({
  panel,
}: {
  panel: TextStylesSectionProps;
}): React.JSX.Element {
  const words = DESIGN_ADD_WORDS.forms["text style"];
  return (
    <AddPopover
      words={words.add}
      kinds={TEXT_STYLE}
      formName={() => words.title}
    >
      {(_kind, host) => (
        <TextStyleAddForm
          tokens={panel.tokens}
          mode={panel.mode}
          devices={textStyleDevices(panel.breakpoints)}
          tiers={textStyleTiers(panel.breakpoints)}
          host={host}
          onMake={(name, draft) =>
            runPlan(panel.onEditClasses, existing =>
              newTextStylePlan(existing, name, newId, draft)
            )
          }
        />
      )}
    </AddPopover>
  );
}

/** Whether a key on a row opens its ⋯ menu: the menu key, or Shift+F10. */
function opensMenu(event: React.KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}

/** One row: its button, its ⋯ menu, its popup, and what was refused. */
function TextStyleRow({
  option,
  row,
  panel,
  writable,
  drag,
  listed,
}: {
  option: TextStyleOption;
  row: SharedStyleRow;
  panel: TextStylesSectionProps;
  writable: boolean;
  drag: TextStyleDrag;
  /** The section's text styles, by id, in the order they are listed. */
  listed: readonly string[];
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  // The style guide's click on this style opens its editor, as the row's does.
  useStyleGuideRow("text-style", row.id, setOpen);
  const [menu, setMenu] = React.useState(false);
  const [renaming, setRenaming] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const returnTo = React.useRef<HTMLElement | null>(null);
  const line = React.useRef<HTMLDivElement>(null);
  const issueId = React.useId();
  const renamable = writable && !row.locked;
  // The sample in the style's real font, the site's face loaded for previews.
  const preview = usePanelFontStyle(option.preview);
  // After a move, focus goes back to this row once it is drawn in its new
  // place: moved down, the browser takes focus off a row it moves, so it is
  // put back after each draw until the row has reached its place.
  const at = listed.indexOf(row.id);
  const refocusUntil = React.useRef<number | null>(null);
  const [, setRefocusTick] = React.useState(0);
  React.useEffect(() => {
    const target = refocusUntil.current;
    const own = button.current;
    if (target === null || own === null) return;
    // Only taken back from nowhere: focus the author put elsewhere stays.
    const active = own.ownerDocument.activeElement;
    if (active === null || active === own.ownerDocument.body) own.focus();
    if (at === target) refocusUntil.current = null;
  });
  if (renaming) {
    return (
      <li className="nx-vars__item">
        <BlockStyleNameField
          label={`Rename ${option.name}`}
          initial={option.name}
          onCommit={async name => {
            const answer = await runPlan(panel.onEditClasses, existing =>
              renameTextStylePlan(existing, row.id, name)
            );
            if ("refused" in answer) return answer.refused;
            setRenaming(false);
            focusLater(button);
            return undefined;
          }}
          onCancel={() => {
            setRenaming(false);
            focusLater(button);
          }}
        />
      </li>
    );
  }
  const actions = rowActions({ row, panel, setRefusal });
  // A move writes the site's variables, one step Undo takes back, and keeps
  // the focus on this row, which stays mounted under its id.
  const moveOne = (id: string, to: OrderMove): void => {
    const refused = moveTextStyleIn(panel, listed, id, to);
    setRefusal(refused ?? null);
    if (refused !== undefined) return;
    const next = movedTextStyle(panel.tokens, listed, id, to);
    refocusUntil.current =
      next === undefined ? null : textStyleAt(panel, next, row.id);
    // A host that never draws the new order lets go soon after.
    window.setTimeout(() => {
      refocusUntil.current = null;
    }, 1000);
    button.current?.focus();
    setRefocusTick(tick => tick + 1);
  };
  const move = (to: OrderMove): void => moveOne(row.id, to);
  const dragged = writable ? lineDrag(row.id, drag, moveOne) : {};
  // Its name, its Desktop size and, under them, a sample line in the style.
  const named = `${EDITOR_WORDS.textStyles}: ${option.name}${option.size === "" ? "" : `, ${option.size}`}${row.locked ? ", locked" : ""}`;
  return (
    <PopupRow
      open={open}
      onOpen={setOpen}
      after={
        refusal === null ? null : (
          <p className="nx-vars-editor__issue" id={issueId} role="alert">
            {refusal}
          </p>
        )
      }
    >
      {/* Its editor opens beside the whole row, the ⋯ with it, just outside
          the panel. */}
      <BesidePanelAnchor row={line} />
      <div className="nx-vars__line" ref={line} {...dragged}>
        <PopoverTrigger asChild>
          <button
            ref={button}
            type="button"
            className="nx-vars__row nx-site-text__row"
            data-text-style={row.id}
            aria-describedby={refusal === null ? undefined : issueId}
            onKeyDown={event => {
              const by = writable ? moveBy(event) : undefined;
              if (by !== undefined) {
                event.preventDefault();
                move({ by });
              } else if (event.key === "F2" && renamable) {
                event.preventDefault();
                setRenaming(true);
              } else if (opensMenu(event) && writable) {
                event.preventDefault();
                returnTo.current = button.current;
                setMenu(true);
              }
            }}
          >
            <span
              className="nx-vars__name"
              title={option.name}
              aria-hidden="true"
            >
              {option.name}
            </span>
            <span
              className="nx-site-text__preview"
              aria-hidden="true"
              style={preview}
            >
              {SAMPLE}
            </span>
            <span
              className="nx-vars__chip"
              title={option.size}
              aria-hidden="true"
            >
              {row.locked ? <Lock aria-hidden="true" size={11} /> : null}
              {option.size}
            </span>
            {/* The row's name, in one element, as a Default text row's is: text
                rather than an aria-label, which would have to hold every
                drawn word, the sample included, wherever the row is seen. */}
            <span className="nx-sr-only">{named}</span>
          </button>
        </PopoverTrigger>
        {writable ? (
          <RowMenu
            name={option.name}
            locked={row.locked}
            open={menu}
            onOpenChange={setMenu}
            returnTo={returnTo}
            onRename={() => setRenaming(true)}
            place={{
              first: listed[0] === row.id,
              last: listed.at(-1) === row.id,
            }}
            onMove={by => move({ by })}
            {...actions}
          />
        ) : null}
      </div>
      <BesidePanelContent
        className="nx-vars-editor nx-site-text__editor"
        aria-label={`${panel.readOnly ? "" : "Edit "}${option.name}`}
      >
        <CloseVariableEditor.Provider value={() => setOpen(false)}>
          <RowEditor row={row} name={option.name} panel={panel} />
        </CloseVariableEditor.Provider>
      </BesidePanelContent>
    </PopupRow>
  );
}

/**
 * A row's drag: it can be picked up, and a text style dropped on it lands
 * before it.
 */
function lineDrag(
  id: string,
  drag: TextStyleDrag,
  move: (id: string, to: OrderMove) => void
): React.HTMLAttributes<HTMLDivElement> {
  return {
    ...dragHandle(id, drag.setDragging),
    ...dropPlace(drag.dragging, drag.setDragging, dragged => {
      // The dragged style moves, before this one.
      if (dragged !== id) move(dragged, { before: id });
    }),
  };
}

/** A row's popup: its parts, edited through the host's queued writes. */
function RowEditor({
  row,
  name,
  panel,
}: {
  row: SharedStyleRow;
  name: string;
  panel: TextStylesSectionProps;
}): React.JSX.Element {
  const queued = useQueuedStyles(row, panel.host);
  // The sample is drawn with what the canvas draws the page with, while a
  // canvas is drawn; the inputs kept as one value per change of either.
  const canvas = useCanvasInputs();
  const siteStyles = canvas?.siteStyles;
  const render = canvas?.render;
  const canvasRoot = canvas?.canvasRoot;
  const sample = React.useMemo(
    () =>
      siteStyles === undefined
        ? undefined
        : { inputs: { siteStyles, render }, canvasRoot },
    [siteStyles, render, canvasRoot]
  );
  const heldBy =
    panel.readOnly || panel.host === undefined || !panel.host.mayChange
      ? "You can't change this site's design."
      : row.locked
        ? `${name} is locked. Unlock it to change it.`
        : undefined;
  return (
    <TextStyleEditor
      id={row.id}
      name={name}
      styles={queued?.style.styles ?? row.styles}
      tokens={panel.tokens}
      mode={panel.mode}
      devices={textStyleDevices(panel.breakpoints)}
      tiers={textStyleTiers(panel.breakpoints)}
      heldBy={heldBy}
      onRename={next =>
        runPlan(panel.onEditClasses, existing =>
          renameTextStylePlan(existing, row.id, next)
        ).then(answer => ("refused" in answer ? answer.refused : undefined))
      }
      write={change =>
        queued === undefined ? Promise.resolve(NO_WRITE) : queued.write(change)
      }
      sample={sample}
      onTokens={panel.onTokens}
      fluidSizes={panel.library?.find(entry => entry.id === row.id)?.fluidSizes}
      onFluid={(device, sizes, value) =>
        runPlan(panel.onEditClasses, existing =>
          fluidTextStyleSizePlan(existing, row.id, device, sizes, value)
        ).then(answer => ("refused" in answer ? answer.refused : undefined))
      }
      wearers={wearersFor(panel, row.id)}
    />
  );
}

/** A row's menu actions, each saying a refusal under the row. */
function rowActions({
  row,
  panel,
  setRefusal,
}: {
  row: SharedStyleRow;
  panel: TextStylesSectionProps;
  setRefusal: (words: string | null) => void;
}): {
  onDuplicate: () => void;
  onLock: () => void;
  onRemove: () => void;
} {
  const said = (words: string | undefined): void => setRefusal(words ?? null);
  return {
    onDuplicate: () =>
      void runPlan(panel.onEditClasses, existing =>
        duplicateTextStylePlan(
          existing,
          row.id,
          newId,
          panel.tokens === undefined ? undefined : fluidRangeOf(panel.tokens)
        )
      ).then(answer => said("refused" in answer ? answer.refused : undefined)),
    onLock: () => {
      const lock = panel.access?.lock;
      if (lock === undefined) {
        said(NO_WRITE);
        return;
      }
      void lock(row.id, !row.locked).then(said);
    },
    onRemove: () => {
      const access = panel.access;
      if (access === undefined) {
        said(NO_WRITE);
        return;
      }
      // The open page first: a block wearing it there may not be saved yet,
      // which no saved count holds.
      const here = panel.pageBlocks;
      if (
        heldByThisPage(
          here === undefined
            ? undefined
            : {
                count: here.counts.get(row.id) ?? 0,
                complete: here.complete,
              }
        )
      ) {
        said(USED_ON_THIS_PAGE_REMOVAL);
        return;
      }
      // The route refuses a text style a block or a Site text row uses, and
      // its words say where.
      void removeSharedStylesThrough(access, [row.id]).then(refused =>
        said(refused?.reason)
      );
    },
  };
}

/** The row's ⋯ button and its menu. */
function RowMenu({
  name,
  locked,
  open,
  onOpenChange,
  returnTo,
  onRename,
  onDuplicate,
  onLock,
  onRemove,
  place,
  onMove,
}: {
  name: string;
  locked: boolean;
  /** Whether the style is first or last, for its moves. */
  place: { first: boolean; last: boolean };
  onMove: (by: -1 | 1) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The row, while the menu key opened the menu, to hand focus back to. */
  returnTo: React.RefObject<HTMLElement | null>;
  onRename: () => void;
  onDuplicate: () => void;
  onLock: () => void;
  onRemove: () => void;
}): React.JSX.Element {
  return (
    <RowMenuFrame
      name={name}
      open={open}
      onOpenChange={onOpenChange}
      returnTo={returnTo}
    >
      {handOff => (
        <>
          {locked ? null : (
            // The name field takes focus.
            <DropdownMenuItem onSelect={handOff(onRename)}>
              Rename
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onDuplicate}>Duplicate</DropdownMenuItem>
          <DropdownMenuItem onSelect={onLock}>
            {locked ? "Unlock" : "Lock"}
          </DropdownMenuItem>
          <UpAndDown first={place.first} last={place.last} onMove={onMove} />
          {locked ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onRemove}>Remove</DropdownMenuItem>
            </>
          )}
        </>
      )}
    </RowMenuFrame>
  );
}

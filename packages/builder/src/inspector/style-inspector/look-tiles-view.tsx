/**
 * The Style tab's block style cards, opened from the "Applied style: <name> ·
 * Change" row under the editing bar (`applied-style-row`): one tile per block
 * style the selected block's type has, each drawn as the block would be, its
 * own style first and marked the default. Choosing a tile swaps the block
 * style the block wears; its shared style, if any, stays. Under the tiles,
 * one line says what a block style is and, where the host can open Design,
 * offers "Edit block styles" at the block's type.
 *
 * @module look-tiles-view
 */

import {
  findNode,
  getBlock,
  oneParagraphWords,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { ArrowUpRight, Check, Image as ImageIcon } from "lucide-react";
import * as React from "react";

import { PANEL_TOP_WORDS } from "../../glossary/editor-words";
import { CHOICE_WORDS, styleChangedTo } from "../../glossary/words";
import { siteBaseOf } from "../../panels/design/block-look-rows";
import { BlockPopupSteps } from "../../popups/block-popover";
import { radioGroupStep } from "../../shared/roving-radios";
import { useNoticeSink } from "../../shell/builder-notices";
import type { EditorState } from "../../store/editor-state";
import type { StepsMark } from "../../store/joined-steps";
import {
  ComponentFieldsContext,
  StyleExposeControl,
} from "../component-fields-panel";
import { SettingSlot, useSettingShown } from "../settings-filter";
import { sectionEntries, type SettingEntry } from "../settings-index";

import { AppliedStyleRow } from "./applied-style-row";
import {
  boundLooksOf,
  lookChoice,
  lookTiles,
  lookStageStyle,
  lookTileStyle,
  looksOfType,
  ownLookName,
  wornLook,
  type LookTile,
} from "./look-tiles";

export interface LookTilesProps {
  readonly editor: EditorState;
  readonly library: readonly NamedClass[] | undefined;
  /** Why the block's design is held, when it is: the tiles are held too. */
  readonly held: string | undefined;
  readonly tokens: SiteTokenSet | undefined;
  /** The mode the selected block is drawn in, which each tile draws in. */
  readonly mode: TokenMode;
  /** Says why a chosen look was not applied, through the shell's notices. */
  readonly onRefused: (reason: string) => void;
  /**
   * Opens the Design panel's Block styles at a block type. Absent, the line
   * under the tiles says what a block style is and offers no way there.
   */
  readonly onEditBlockStyles?: ((blockType: string) => void) | undefined;
}

/** The cards' name, which their radio group and the filter's section read. */
const BLOCK_STYLE_SECTION = "Block style";

/**
 * What a specimen is drawn as, by the kind of block it stands for: a mark
 * (a Button's label, "Aa" for any other block), or a sample of the block
 * itself (an Image's picture, a Quote's words, a Section's band).
 */
type SpecimenKind = "button" | "text" | SampleKind;
type SampleKind = "image" | "quote" | "band";

function specimenKind(blockType: string): SpecimenKind {
  if (blockType === "core/button") return "button";
  if (blockType === "core/image") return "image";
  if (blockType === "core/quote") return "quote";
  if (blockType === "core/section") return "band";
  return "text";
}

/** Whether a kind is drawn as a sample of the block rather than a mark. */
function isSample(kind: SpecimenKind): kind is SampleKind {
  return kind === "image" || kind === "quote" || kind === "band";
}

/** The words a mark carries. */
const MARK_WORDS = { button: "Button", text: "Aa" };

/**
 * What a sample draws of the block it stands for, where one is selected: the
 * picture the canvas shows for it, and its words. Absent (a Design row, or a
 * block with neither), the sample draws its type's own example.
 */
export interface BlockSample {
  readonly picture?: string | undefined;
  readonly words?: string | undefined;
}

/**
 * What the canvas draws of the selected block, as the Style tab hands it to
 * the tiles: the picture it shows and the quotation it shows, each read from
 * the canvas, so a library file, a typed address and a bound value are all
 * the one on the page. Empty where no canvas is read.
 */
export const RenderedSample: React.Context<BlockSample> =
  React.createContext<BlockSample>({});

/**
 * One look drawn as a small block of its type: the look's styles laid over the
 * type's base as the site draws it, so a tile and a Design row show what the
 * canvas shows.
 */
export function LookSpecimen({
  blockType,
  base,
  styles,
  tokens,
  mode,
  sample,
}: {
  readonly blockType: string;
  readonly base: NodeStyles | undefined;
  readonly styles: NodeStyles | undefined;
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
  readonly sample?: BlockSample | undefined;
}): React.JSX.Element {
  const kind = specimenKind(blockType);
  return (
    <span
      className="nx-look-tile__stage"
      aria-hidden="true"
      style={lookStageStyle(tokens, mode)}
    >
      {isSample(kind) ? (
        <Sample
          kind={kind}
          blockType={blockType}
          style={lookTileStyle(base, styles, tokens, mode, "sample")}
          sample={sample}
        />
      ) : (
        <span
          className="nx-look-tile__specimen"
          data-kind={kind}
          style={lookTileStyle(base, styles, tokens, mode)}
        >
          {MARK_WORDS[kind]}
        </span>
      )}
    </span>
  );
}

/**
 * A sample of the block: drawn at the page's own sizes, in a frame standing
 * for the page's screen that scales it down whole (`styles/inspector.css`),
 * with the style laid on the block's box.
 */
function Sample({
  kind,
  blockType,
  style,
  sample,
}: {
  readonly kind: SampleKind;
  readonly blockType: string;
  readonly style: Record<string, string>;
  readonly sample: BlockSample | undefined;
}): React.JSX.Element {
  return (
    <span className="nx-look-tile__frame" data-kind={kind}>
      <span className="nx-look-tile__specimen" data-kind={kind} style={style}>
        {kind === "image" ? (
          // The fit is the picture's own property, as the page routes it to
          // the picture: it is not inherited from the box that holds it.
          <SamplePicture picture={sample?.picture} fit={style.objectFit} />
        ) : kind === "quote" ? (
          (sample?.words ?? exampleWords(blockType))
        ) : (
          <BandLines />
        )}
      </span>
    </span>
  );
}

/**
 * An Image's picture in its box, fitted as the style fits it and cropped to
 * the box where the style says nothing; with no picture, a picture's outline.
 */
function SamplePicture({
  picture,
  fit,
}: {
  readonly picture: string | undefined;
  readonly fit: string | undefined;
}): React.JSX.Element {
  if (picture === undefined) {
    return (
      <span className="nx-look-tile__placeholder">
        <ImageIcon size={28} strokeWidth={1.5} />
      </span>
    );
  }
  return (
    <img
      className="nx-look-tile__picture"
      src={picture}
      alt=""
      draggable={false}
      style={{
        objectFit: (fit ?? "cover") as React.CSSProperties["objectFit"],
      }}
    />
  );
}

/**
 * What a Section's band holds: a heading and two lines of text as bars, which
 * stand in for its content and follow its alignment as words would.
 */
function BandLines(): React.JSX.Element {
  return (
    <>
      <span className="nx-look-tile__row">
        <span className="nx-look-tile__line" data-line="heading" />
      </span>
      <span className="nx-look-tile__row">
        <span className="nx-look-tile__line" data-line="text" />
      </span>
      <span className="nx-look-tile__row">
        <span className="nx-look-tile__line" data-line="short" />
      </span>
    </>
  );
}

/** The words a block type's own example carries, for a sample of none. */
function exampleWords(blockType: string): string {
  const props = getBlock(blockType)?.example?.props;
  const text = props !== undefined && "text" in props ? props.text : undefined;
  return typeof text === "string" ? text : "";
}

/**
 * What the tiles draw of the selected block: the picture and the words the
 * canvas shows for it, and where the canvas shows no words (none read, as in
 * a panel with no canvas), its own stored words.
 */
function sampleOfNode(
  props: Readonly<Record<string, unknown>>,
  rendered: BlockSample
): BlockSample {
  // Read as words whether stored as plain text or with formatting (a Text's
  // words, or a heading's with bold, italic and links).
  const stored = oneParagraphWords(props.text);
  const words = (rendered.words ?? stored).trim();
  return {
    picture: rendered.picture,
    ...(words === "" ? {} : { words }),
  };
}

/** The node's classes after choosing a tile, as the op that stores them. */
function lookOp(nodeId: string, next: readonly string[]) {
  return next.length > 0
    ? { kind: "update" as const, id: nodeId, patch: { classes: [...next] } }
    : {
        kind: "update" as const,
        id: nodeId,
        patch: {},
        unset: ["classes" as const],
      };
}

/**
 * The selected block, the block style it wears and the tiles its type offers,
 * or nothing where no "Applied style" row is drawn: no block, no library yet,
 * or a type without block styles. One reading for the row and its cards.
 */
function blockStyleTilesOf(
  editor: EditorState,
  library: readonly NamedClass[] | undefined
):
  | {
      readonly node: NonNullable<ReturnType<typeof findNode>>;
      readonly worn: string | null;
      readonly tiles: readonly LookTile[];
    }
  | undefined {
  const nodeId = editor.selectedId;
  const node =
    nodeId === null ? undefined : findNode(editor.document.nodes, nodeId);
  if (node === undefined || library === undefined) return undefined;
  const worn = wornLook(node.classes, looksOfType(library, node.type));
  const tiles = lookTiles(library, node.type, ownLookName(node.type), worn);
  return tiles.length === 0 ? undefined : { node, worn, tiles };
}

/**
 * A run of keyboard changes to one block's style, what it wore before, and
 * the signal that withdraws the run's notice when the run ends.
 */
interface KeyRun {
  readonly nodeId: string;
  readonly before: string | null;
  readonly ends: AbortController;
}

/** End the run going, if any, withdrawing its notice. */
function endRun(keyRun: React.MutableRefObject<KeyRun | null>): void {
  keyRun.current?.ends.abort();
  keyRun.current = null;
}

/**
 * Where the history stood before the cards' first write of a group and after
 * their last, while nothing else has written since.
 */
interface OwnSteps {
  readonly start: StepsMark;
  readonly after: StepsMark;
}

/** Whether two marks are one place in the history. */
function sameSpot(a: StepsMark, b: StepsMark): boolean {
  return (
    a.newest === b.newest &&
    a.depth === b.depth &&
    a.forgotten === b.forgotten &&
    a.epoch === b.epoch
  );
}

/**
 * The cards' own choices as one undo, joined as each is made. Only their
 * own: a step anything else records meanwhile (a duplicate from its key, a
 * command, an undo) ends the group, and `onForeign` hears of it, so no Undo
 * ever takes back the cards' choice with another action. The popup itself
 * joins nothing (`applied-style-row`), since it would join every step since
 * it opened, whatever wrote it.
 */
function useOwnSteps(onForeign: () => void): {
  /** The history as a write begins, to hand to `wrote` once it is made. */
  readonly before: () => StepsMark | undefined;
  /** The cards wrote: joined with their writes since the group began. */
  readonly wrote: (before: StepsMark | undefined) => void;
  /** A new group, as the cards open. */
  readonly reset: () => void;
} {
  const steps = React.useContext(BlockPopupSteps);
  const own = React.useRef<OwnSteps | null>(null);
  // After each drawing: a history moved on since the cards' last write was
  // moved by something else.
  React.useEffect(() => {
    const last = own.current;
    if (last === null || steps === undefined) return;
    if (sameSpot(last.after, steps.mark())) return;
    own.current = null;
    onForeign();
  });
  return {
    before: () => steps?.mark(),
    wrote: before => {
      if (steps === undefined || before === undefined) return;
      const last = own.current;
      if (last !== null && sameSpot(last.after, before)) {
        steps.joinSince(last.start);
        own.current = { start: last.start, after: steps.mark() };
        return;
      }
      own.current = { start: before, after: steps.mark() };
    },
    reset: () => {
      own.current = null;
    },
  };
}

/**
 * Put back the style a block wore before a run of keyboard changes, while it
 * still wears the one the notice named; once anything else has changed its
 * style, that is the author's newer choice and is kept. Only the block style
 * is swapped: its shared style and other classes stay.
 */
function undoStyleChange(
  now: {
    readonly editor: EditorState;
    readonly library: readonly NamedClass[] | undefined;
  },
  run: KeyRun,
  named: string | null
): void {
  const { editor, library } = now;
  const node = findNode(editor.document.nodes, run.nodeId);
  if (node === undefined || library === undefined) return;
  if (wornLook(node.classes, looksOfType(library, node.type)) !== named) return;
  const choice = lookChoice(
    node.classes,
    boundLooksOf(library, node.type),
    run.before
  );
  if (choice.kind !== "apply") return;
  editor.applyAll([lookOp(node.id, choice.classes)]);
}

/** How a tile was chosen: a click is deliberate, a key may not be. */
type ChosenFrom = "pointer" | "keyboard";

/** The key of the notice a keyboard change of style raises, one at a time. */
const BLOCK_STYLE_NOTICE = "block-style-changed";

/** The section's key in the Style tab, which the panel's filter keeps it by. */
const BLOCK_STYLE_KEY = "block-style";

/** The setting's id, which the panel's filter finds the row by. */
const BLOCK_STYLE_ID = "blockStyle";

/**
 * The "Applied style" row as "Find a setting" and "Set here" read it:
 * one setting, found by its name and by each style's, and changed while the
 * block wears a style other than its own. None where the section isn't drawn.
 */
export function blockStyleEntries(
  editor: EditorState,
  library: readonly NamedClass[] | undefined
): SettingEntry[] {
  const offered = blockStyleTilesOf(editor, library);
  if (offered === undefined) return [];
  return sectionEntries(
    "style",
    { key: BLOCK_STYLE_KEY, label: BLOCK_STYLE_SECTION },
    [
      {
        id: BLOCK_STYLE_ID,
        label: PANEL_TOP_WORDS.appliedStyle,
        options: offered.tiles.map(tile => tile.name),
        set: offered.worn !== null,
      },
    ]
  );
}

/** The block, its style and the tiles its type offers, while a row is drawn. */
type OfferedTiles = NonNullable<ReturnType<typeof blockStyleTilesOf>>;

/** What a choice of tile reaches: the block, the cards and their runs. */
interface ChoiceReach {
  readonly editor: EditorState;
  readonly offered: OfferedTiles;
  /** Every look of the type, which choosing another takes off. */
  readonly removable: readonly NamedClass[];
  readonly onRefused: (reason: string) => void;
  readonly keyRun: React.MutableRefObject<KeyRun | null>;
  readonly own: ReturnType<typeof useOwnSteps>;
  readonly closeCards: () => void;
  readonly notify: ReturnType<typeof useNoticeSink>;
  /** The newest editor and library, which a notice's Undo reads. */
  readonly latest: React.MutableRefObject<{
    editor: EditorState;
    library: readonly NamedClass[] | undefined;
  }>;
}

/**
 * A deliberate choice: the run ends, so its notice goes and its Undo can
 * never overwrite the newer choice, and the cards close, since the row now
 * names what was chosen.
 */
function chosenOnPurpose(reach: ChoiceReach): void {
  endRun(reach.keyRun);
  reach.closeCards();
}

/**
 * A tile chosen, by a click or a key. A click on the tile already worn is a
 * deliberate choice too: it ends the run, so the next key starts one from
 * this style, and it closes the cards as a click on any tile does. A key
 * leaves them open. A refused choice leaves the radio where it was, said, so
 * it does not read as ignored, in the panel's words for what a block wears.
 */
function chooseLook(
  reach: ChoiceReach,
  tile: LookTile,
  from: ChosenFrom
): void {
  const { node } = reach.offered;
  const choice = lookChoice(node.classes, reach.removable, tile.id);
  if (choice.kind === "unchanged") {
    if (from === "pointer") chosenOnPurpose(reach);
    return;
  }
  if (choice.kind === "full") {
    reach.onRefused(
      `${tile.name} could not be applied to this block: it already wears as many styles as a block can.`
    );
    return;
  }
  const before = reach.own.before();
  if (reach.editor.applyAll([lookOp(node.id, choice.classes)]) === null) {
    reach.onRefused(
      `${tile.name} could not be applied to this block: the page could not take the change.`
    );
    return;
  }
  reach.own.wrote(before);
  // A click on a tile is meant. A key may not be: Space or an arrow on a
  // tile that had focus while the author typed elsewhere changes the
  // block's style, so the change is said, with the way back.
  if (from === "pointer") chosenOnPurpose(reach);
  else sayKeyChange(reach, tile);
}

/**
 * Say a style changed from the keyboard, with an Undo back to the style the
 * block wore before the run of keys began.
 */
function sayKeyChange(reach: ChoiceReach, tile: LookTile): void {
  const { keyRun } = reach;
  const { node, worn } = reach.offered;
  if (keyRun.current?.nodeId !== node.id) {
    endRun(keyRun);
    keyRun.current = {
      nodeId: node.id,
      before: worn,
      ends: new AbortController(),
    };
  }
  const run = keyRun.current;
  reach.notify(styleChangedTo(tile.name), {
    key: BLOCK_STYLE_NOTICE,
    signal: run.ends.signal,
    action: {
      label: "Undo",
      run: () => {
        // Only the run still going: one ended is no longer the author's
        // last word on the style.
        if (keyRun.current !== run) return;
        endRun(keyRun);
        undoStyleChange(reach.latest.current, run, tile.id);
      },
    },
  });
}

/**
 * The run of keyboard changes, which ends when the tiles go (another tab),
 * another block is selected, or the site's library can no longer be read:
 * the notice's Undo reads the block through them, so it goes with them
 * rather than acting on what they last saw, and a later run starts afresh.
 */
function useKeyRun(
  selectedId: string | undefined,
  libraryKnown: boolean
): React.MutableRefObject<KeyRun | null> {
  const keyRun = React.useRef<KeyRun | null>(null);
  React.useEffect(() => () => endRun(keyRun), [selectedId, libraryKnown]);
  return keyRun;
}

/**
 * Whether "Change" has the cards open, kept by the block they were opened
 * for, so they close as another block is selected and never act on it, nor
 * open again by themselves on coming back: a click on the canvas, in its
 * own frame, is never heard as a press outside them. They close as well
 * when the filter hides their row ("Set here" on and the default chosen
 * from the keyboard), so they are never left open with their "Change" gone.
 * `onOpen` hears each opening, which starts a run of its own.
 */
function useCardsOpen(
  selectedId: string | undefined,
  onOpen: () => void
): {
  readonly open: boolean;
  readonly setOpen: (next: boolean) => void;
  readonly openCards: (next: boolean) => void;
} {
  const [openFor, setOpenFor] = React.useState<string | undefined>(undefined);
  if (openFor !== undefined && openFor !== selectedId) setOpenFor(undefined);
  const open = openFor !== undefined && openFor === selectedId;
  const setOpen = (next: boolean): void =>
    setOpenFor(next ? selectedId : undefined);
  const shown = useSettingShown([BLOCK_STYLE_ID], "style");
  if (open && !shown) setOpen(false);
  const openCards = (next: boolean): void => {
    if (next) onOpen();
    setOpen(next);
  };
  return { open, setOpen, openCards };
}

/**
 * The style the block wears, by its name (its own style where it wears none
 * of the library's), and its ground as its tile draws it, over the type's
 * base for the site, or the page's where the style sets none.
 */
function wornFace(
  offered: OfferedTiles,
  library: readonly NamedClass[],
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): { readonly name: string; readonly swatch: string | undefined } {
  const { node, worn, tiles } = offered;
  const tile = tiles.find(each => each.id === worn) ?? tiles[0];
  const ground = lookTileStyle(
    siteBaseOf(library, node.type),
    tile?.styles,
    tokens,
    mode
  ).backgroundColor;
  return {
    name: tile?.name ?? "",
    swatch: ground ?? lookStageStyle(tokens, mode).backgroundColor,
  };
}

/**
 * What the cards hold around the tiles: why they are held, where they are;
 * in a component's own view, "Let each page change Style"; then the line
 * that says what a block style is.
 */
function CardsBody({
  held,
  node,
  onEditBlockStyles,
  children,
}: {
  readonly held: string | undefined;
  readonly node: OfferedTiles["node"];
  readonly onEditBlockStyles: LookTilesProps["onEditBlockStyles"];
  readonly children: React.ReactNode;
}): React.JSX.Element {
  // The component's own view, where each page may be let choose the style.
  const fields = React.useContext(ComponentFieldsContext);
  return (
    <div
      className="nx-look-tiles"
      data-held={held === undefined ? undefined : ""}
    >
      {children}
      {held === undefined ? null : (
        <p className="nx-look-tiles__held">{held}</p>
      )}
      {/* In a component's own view: "Let each page change Style". */}
      {fields === undefined ? null : (
        <StyleExposeControl binding={fields} nodeId={node.id} />
      )}
      <BlockStyleLine
        blockType={node.type}
        onEditBlockStyles={onEditBlockStyles}
      />
    </div>
  );
}

export function LookTiles({
  editor,
  library,
  held,
  tokens,
  mode,
  onRefused,
  onEditBlockStyles,
}: LookTilesProps): React.JSX.Element | null {
  // What the canvas draws of the selected block: an Image's tiles draw its
  // picture in each shape, a Quote's its words in each style.
  const rendered = React.useContext(RenderedSample);
  const notify = useNoticeSink();
  // The newest editor and library, which a notice's Undo reads when it is
  // pressed, after later renders.
  const latest = React.useRef({ editor, library });
  latest.current = { editor, library };
  const selectedId = editor.selectedId ?? undefined;
  // The style a block wore before a run of keyboard changes to it, which
  // Undo goes back to: holding an arrow steps through several styles.
  const keyRun = useKeyRun(selectedId, library !== undefined);
  // The cards' own writes, one undo; another's write ends the run too.
  const own = useOwnSteps(() => endRun(keyRun));
  // Each opening of the cards is a run of its own: what is chosen while they
  // are open is what one Undo takes back, so a run from an earlier opening
  // ends as they open again. Not as they close, so its notice's Undo stays
  // usable until then.
  const { open, setOpen, openCards } = useCardsOpen(selectedId, () => {
    endRun(keyRun);
    own.reset();
  });
  const offered = blockStyleTilesOf(editor, library);
  if (offered === undefined || library === undefined) return null;
  const { node, worn, tiles } = offered;
  const reach: ChoiceReach = {
    editor,
    offered,
    removable: boundLooksOf(library, node.type),
    onRefused,
    keyRun,
    own,
    closeCards: () => setOpen(false),
    notify,
    latest,
  };
  const choose = (tile: LookTile, from: ChosenFrom): void => {
    if (held === undefined) chooseLook(reach, tile, from);
  };
  const look = wornFace(offered, library, tokens, mode);
  return (
    // Found by "Find a setting" and kept by "Set here" as one setting.
    <SettingSlot ids={[BLOCK_STYLE_ID]} tab="style">
      <AppliedStyleRow
        name={look.name}
        swatch={look.swatch}
        open={open}
        onOpenChange={openCards}
      >
        <CardsBody
          held={held}
          node={node}
          onEditBlockStyles={onEditBlockStyles}
        >
          <TileGrid
            tiles={tiles}
            worn={worn}
            held={held}
            blockType={node.type}
            base={siteBaseOf(library, node.type)}
            sample={sampleOfNode(node.props, rendered)}
            tokens={tokens}
            mode={mode}
            onChoose={choose}
          />
        </CardsBody>
      </AppliedStyleRow>
    </SettingSlot>
  );
}

/**
 * The tiles as one radio group, named by the section: one Tab stop, the
 * arrows moving the choice, and focus following it.
 */
function TileGrid({
  tiles,
  worn,
  held,
  blockType,
  base,
  sample,
  tokens,
  mode,
  onChoose,
}: {
  readonly tiles: readonly LookTile[];
  readonly worn: string | null;
  readonly held: string | undefined;
  readonly blockType: string;
  /** The base as the site draws it, its edits to the own look included. */
  readonly base: NodeStyles | undefined;
  /** What every tile draws of the selected block itself. */
  readonly sample: BlockSample;
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
  readonly onChoose: (tile: LookTile, from: ChosenFrom) => void;
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={BLOCK_STYLE_SECTION}
      aria-disabled={held === undefined ? undefined : true}
      className="nx-look-tiles__grid"
      data-count={tiles.length}
      onKeyDown={event => {
        const step = radioGroupStep(event.key);
        if (step === null) return;
        event.preventDefault();
        const at = tiles.findIndex(tile => tile.id === worn);
        const next = tiles[(at + step + tiles.length) % tiles.length];
        if (next === undefined) return;
        onChoose(next, "keyboard");
        // Focus follows the choice, as a radio group's does.
        const group = event.currentTarget;
        requestAnimationFrame(() => {
          group
            .querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
            ?.focus();
        });
      }}
    >
      {tiles.map(tile => {
        const checked = tile.id === worn;
        return (
          <button
            key={tile.id ?? "own"}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="nx-look-tile"
            title={held}
            // Space or Enter on a focused tile clicks it with no pointer
            // press behind it, which the click's count of 0 says.
            onClick={event =>
              onChoose(tile, event.detail === 0 ? "keyboard" : "pointer")
            }
          >
            {/* The choice said without colour as well as with the ring:
                aria-checked for a reader, a mark for the eye. */}
            {checked ? (
              <span className="nx-look-tile__check" aria-hidden="true">
                <Check size={10} strokeWidth={3} />
              </span>
            ) : null}
            <LookSpecimen
              blockType={blockType}
              base={base}
              styles={tile.styles}
              tokens={tokens}
              mode={mode}
              sample={sample}
            />
            <TileName tile={tile} />
          </button>
        );
      })}
    </div>
  );
}

/** A tile's name, with "Default" on the block's own style and "Not offered" on one no longer offered. */
function TileName({ tile }: { readonly tile: LookTile }): React.JSX.Element {
  return (
    <span className="nx-look-tile__name">
      {tile.name}
      {tile.id === null && tile.name !== "Default" ? (
        <span className="nx-look-tile__tag">Default</span>
      ) : null}
      {/* Worn, and no longer offered to other blocks. */}
      {tile.hidden ? (
        <span className="nx-look-tile__tag">{CHOICE_WORDS.notOffered}</span>
      ) : null}
    </span>
  );
}

/**
 * The line under the tiles: what a block style is, by the block's own name
 * ("A block style for every Section."), and the way to the Design panel's
 * Block styles at this type, where its styles are added, renamed and removed.
 */
function BlockStyleLine({
  blockType,
  onEditBlockStyles,
}: {
  readonly blockType: string;
  readonly onEditBlockStyles: ((blockType: string) => void) | undefined;
}): React.JSX.Element {
  const label = getBlock(blockType)?.editor?.label ?? "block";
  return (
    <p className="nx-block-style__line">
      {`A block style for every ${label}.`}
      {onEditBlockStyles === undefined ? null : (
        <>
          {" "}
          <button
            type="button"
            className="nx-block-style__edit"
            onClick={() => onEditBlockStyles(blockType)}
          >
            Edit block styles
            {/* It opens another panel: the arrow says so, and is not read. */}
            <ArrowUpRight aria-hidden="true" size={12} />
          </button>
        </>
      )}
    </p>
  );
}

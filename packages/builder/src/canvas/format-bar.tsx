"use client";

/**
 * The text buttons: bold, italic, a link, a word style, the site's colours
 * and Clear formatting for the words of a passage being edited on the canvas,
 * drawn in the block's own toolbar while the passage is open
 * (`block-toolbar.tsx`), so an author meets one bar while typing rather than
 * a second one fighting the first for room over the words.
 *
 * ## Configured per block
 *
 * It draws the actions the passage it serves was opened with
 * ({@link FormatTarget.actions}): a Text is offered "B", "I", "Link", "Word
 * style", a text color, a highlight, Clear formatting and "Turn into"; a
 * Rich text adds "H2",
 * "H3", bullets, numbers and quote, each making the caret's block that one
 * and, pressed again, a paragraph. The verbs are the editor's own — the same
 * ⌘B and ⌘I the keys press — so a button and its shortcut cannot disagree.
 *
 * ## "Turn into" opens its choices in the bar
 *
 * The types the block can become, each with what it would remove, or dimmed
 * with why not, read from the same offer the block menu reads. Choosing one
 * finishes the edit, so the words typed are what is turned.
 *
 * ## A colour opens the site's colours in the bar
 *
 * The same list for the text color and the highlight, by name and in the
 * site's order, with the way back to none first (`word-colours.tsx`).
 * Choosing one gives it to the selected words and goes back to them.
 *
 * ## It never takes the caret away by pointer
 *
 * A press on a button keeps the focus in the passage (`mousedown` is not
 * allowed to move it), so the selection the button acts on is still there.
 * The keyboard reaches the toolbar with Alt+F10, as it reaches every toolbar
 * in the builder; Escape goes back to the words. While the focus is in the
 * toolbar on the passage's behalf, the passage's blur does not finish the
 * edit ({@link FormatBarStore.holdsFocus}); leaving it for anywhere else does
 * ({@link leaveBar}).
 *
 * @module format-bar
 */

import { ChevronDown } from "lucide-react";
import * as React from "react";

import type { Rect } from "../geometry";
import { WORD_STYLE_WORDS } from "../glossary/word-style-words";
import { BlockActionsContext } from "../shell/block-actions-context";

import { CANVAS_ROOT_CLASS, CHROME_ATTRIBUTE } from "./canvas";
import { watchCanvasFor } from "./canvas-geometry-watch";
import { overlaps } from "./canvas-tab-places";
import { isElement } from "./dom-kind";
import {
  BLOCK_BUTTON_FACES,
  blockIsOn,
  CLEAR_BUTTON_FACE,
  droppedNote,
  FORMAT_BAR_WORDS,
  linkTo,
  WORD_COLOUR_BUTTONS,
  wordColourIsOn,
} from "./format-actions";
import {
  formatBar,
  isBlockAction,
  isWordColourAction,
  type FormatAction,
  type FormatBarSnapshot,
  type FormatBlockAction,
  type FormatTarget,
  type WordColourAction,
} from "./format-bar-state";
import { useWordStyleChoices, WordStyleChoices } from "./format-word-style";
import { canvasContentRect, overlaySpaceOf } from "./geometry-dom";
import { useCanvasTokenModeAt } from "./prefers-dark";
import { TURN_INTO_TARGETS, type TurnIntoOffer } from "./turn-into-verb";
import {
  useCustomWordColours,
  useOffersWordColours,
  WordColourChoices,
} from "./word-colours";

// The bar's words, where the tests and the bar's users have always read them.
export { FORMAT_BAR_WORDS } from "./format-actions";

/** The buttons' class, and the notice's. */
const FORMAT_BAR_CLASS = "nx-format-bar";
const FORMAT_NOTICE_CLASS = "nx-format-notice";

/** How far the notice sits under the passage, in overlay pixels. */
const GAP_PX = 6;

/** Where the notice is drawn, in the overlay's coordinates. */
interface Placed {
  readonly x: number;
  readonly y: number;
}

/**
 * The store's state, read as it changes: the passage served, what is
 * selected in it, and whether the address field or the choices are open.
 */
export function useFormatBarState(): FormatBarSnapshot {
  return React.useSyncExternalStore(
    formatBar.subscribe,
    formatBar.get,
    formatBar.get
  );
}

/** "Turn into" for the passage the bar serves: its choices, and the turn. */
interface TurnIntoAt {
  readonly choices: () => readonly TurnIntoOffer[];
  readonly run: (to: string) => void;
}

/**
 * The editor's "Turn into" verbs for the passage, where both the passage and
 * the editor offer them: judged on the words as typed, and run on the page
 * the edit leaves once it is finished.
 */
function useTurnInto(target: FormatTarget | null): TurnIntoAt | undefined {
  const verbs = React.useContext(BlockActionsContext)?.turnIntoIn;
  // No passage served answers none, so the toolbar can ask on every render.
  const at = target?.turnInto;
  return React.useMemo(
    () =>
      verbs === undefined || at === undefined
        ? undefined
        : {
            choices: () => verbs.choices(at.typedPage(), at.nodeId),
            run: (to: string) => {
              const page = at.finish();
              if (page !== null) verbs.run(page, at.nodeId, to);
            },
          },
    [verbs, at]
  );
}

/**
 * The text buttons, in order, for the passage served: "Turn into" where the
 * block can be turned, the block buttons where the editor can change a
 * block, and the colour buttons where it can set one and the site has some.
 * None while no passage is served.
 */
function drawnActions(
  target: FormatTarget | null,
  turnInto: TurnIntoAt | undefined,
  offersColours: boolean
): readonly FormatAction[] {
  if (target === null) return [];
  return target.actions.filter(action => {
    if (action === "turnInto") return turnInto !== undefined;
    // Each drawn only where pressing it does something: the editor has the
    // verb behind it.
    if (action === "clear") return target.session.clearFormatting !== undefined;
    if (action === "wordStyle") return target.session.wordStyle !== undefined;
    if (isWordColourAction(action)) {
      return offersColours && target.session.setStyle !== undefined;
    }
    return !isBlockAction(action) || target.session.block !== undefined;
  });
}

/** The text buttons a passage is offered, and its "Turn into". */
export interface TextActions {
  readonly actions: readonly FormatAction[];
  readonly turnInto: TurnIntoAt | undefined;
}

/**
 * The text buttons for the passage served, asked of the editor's verbs above
 * the toolbar, so the toolbar can count them among its stops before drawing
 * them ({@link TextControls}).
 */
export function useTextActions(target: FormatTarget | null): TextActions {
  const turnInto = useTurnInto(target);
  const actions = drawnActions(target, turnInto, useOffersWordColours());
  return React.useMemo(() => ({ actions, turnInto }), [actions, turnInto]);
}

/** Keep a press on the bar from taking the focus out of the passage. */
function keepFocus(event: React.MouseEvent): void {
  event.preventDefault();
}

/**
 * Give the words back their caret, then let the passage finish on its own
 * blur again: in that order, so the move back is not read as leaving.
 */
export function backToWords(target: FormatTarget): void {
  target.session.focus();
  formatBar.setHoldsFocus(false);
}

/** Arrow keys move between the "Turn into" choices, wrapping. */
function moveAmongChoices(event: React.KeyboardEvent): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const list = event.currentTarget;
  const items = [
    ...list.querySelectorAll<HTMLElement>("[role='menuitem']:not([disabled])"),
  ];
  if (items.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  const at = items.indexOf(list.ownerDocument.activeElement as HTMLElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  items[(at + step + items.length) % items.length]?.focus();
}

/**
 * The "Turn into" choices: each type the block can become, with what it would
 * remove, or dimmed with why not. Choosing one turns the block; Escape goes
 * back to the words.
 */
function TurnChoices({
  target,
  turnInto,
}: {
  target: FormatTarget;
  turnInto: TurnIntoAt;
}): React.JSX.Element {
  const choices = React.useMemo(() => turnInto.choices(), [turnInto]);
  const list = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    formatBar.setHoldsFocus(true);
    // The first open choice, or the list itself when none is open, so the
    // focus stays in the bar and Escape still goes back to the words.
    const first = list.current?.querySelector<HTMLElement>(
      "[role='menuitem']:not([disabled])"
    );
    (first ?? list.current)?.focus();
  }, []);
  const close = (): void => {
    formatBar.setTurning(false);
    backToWords(target);
  };
  return (
    <div
      ref={list}
      role="menu"
      aria-label={FORMAT_BAR_WORDS.turnInto}
      tabIndex={-1}
      className={`${FORMAT_BAR_CLASS}__choices`}
      onKeyDown={event => {
        escapeCloses(event, close);
        moveAmongChoices(event);
      }}
    >
      {choices.map(choice => {
        const said = choice.reason ?? choice.note;
        return (
          <button
            key={choice.to}
            type="button"
            role="menuitem"
            className={`${FORMAT_BAR_CLASS}__choice`}
            disabled={!choice.enabled}
            onMouseDown={keepFocus}
            onClick={() => {
              formatBar.setTurning(false);
              turnInto.run(choice.to);
            }}
          >
            <span>{choice.name}</span>
            {said === undefined ? null : (
              <span className={`${FORMAT_BAR_CLASS}__choice-note`}>{said}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Escape in the address field closes it, and goes no further. */
function escapeCloses(event: React.KeyboardEvent, close: () => void): void {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  close();
}

/** "Remove link", offered while the selected words are a link. */
function RemoveLink({
  shown,
  target,
  close,
}: {
  shown: boolean;
  target: FormatTarget;
  close: () => void;
}): React.JSX.Element | null {
  if (!shown) return null;
  return (
    <button
      type="button"
      className={`${FORMAT_BAR_CLASS}__button`}
      onClick={() => {
        target.session.link(null);
        close();
      }}
    >
      {FORMAT_BAR_WORDS.removeLink}
    </button>
  );
}

/** Why an address was refused, read out as it is said. */
function RefusedAddress({
  id,
  shown,
}: {
  id: string;
  shown: boolean;
}): React.JSX.Element | null {
  if (!shown) return null;
  return (
    <p id={id} className={`${FORMAT_BAR_CLASS}__error`} role="alert">
      {FORMAT_BAR_WORDS.badAddress}
    </p>
  );
}

/** The address field: where a link goes, and whether it opens a new tab. */
function LinkField({
  state,
  target,
}: {
  state: FormatBarSnapshot;
  target: FormatTarget;
}): React.JSX.Element {
  const current = state.selection?.link ?? null;
  const [address, setAddress] = React.useState(current?.url ?? "");
  const [newTab, setNewTab] = React.useState(current?.newTab ?? false);
  const [refused, setRefused] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const errorId = React.useId();
  React.useEffect(() => {
    formatBar.setHoldsFocus(true);
    input.current?.focus();
  }, []);
  const close = (): void => {
    formatBar.setLinking(false);
    backToWords(target);
  };
  const apply = (): void => {
    if (linkTo(target.session, address, newTab, current !== null)) close();
    else setRefused(true);
  };
  return (
    <form
      className={`${FORMAT_BAR_CLASS}__link`}
      onSubmit={event => {
        event.preventDefault();
        apply();
      }}
      onKeyDown={event => escapeCloses(event, close)}
    >
      <input
        ref={input}
        className={`${FORMAT_BAR_CLASS}__address`}
        // Text, not `url`: the browser's own check refuses an address on this
        // site ("/about", "#team"), which a link may hold; the address is
        // judged by the format's own rule (`isLinkableUrl`) when applied.
        type="text"
        inputMode="url"
        aria-label={FORMAT_BAR_WORDS.address}
        placeholder={FORMAT_BAR_WORDS.addressHint}
        value={address}
        aria-invalid={refused}
        {...(refused ? { "aria-describedby": errorId } : {})}
        onChange={event => {
          setAddress(event.target.value);
          setRefused(false);
        }}
      />
      <label className={`${FORMAT_BAR_CLASS}__new-tab`}>
        <input
          type="checkbox"
          checked={newTab}
          onChange={event => setNewTab(event.target.checked)}
        />
        {FORMAT_BAR_WORDS.newTab}
      </label>
      <button type="submit" className={`${FORMAT_BAR_CLASS}__button`}>
        {FORMAT_BAR_WORDS.apply}
      </button>
      <RemoveLink shown={current !== null} target={target} close={close} />
      <RefusedAddress id={errorId} shown={refused} />
    </form>
  );
}

/**
 * One colour's choices, in place of the buttons: choosing one gives it to the
 * selected words; that and Escape both go back to them.
 */
function WordColours({
  action,
  state,
  target,
}: {
  action: WordColourAction;
  state: FormatBarSnapshot;
  target: FormatTarget;
}): React.JSX.Element {
  // Before paint, so ahead of the list taking the focus as it opens: the
  // words' blur has to find the bar holding the focus, or it ends the edit.
  React.useLayoutEffect(() => formatBar.setHoldsFocus(true), []);
  const { property } = WORD_COLOUR_BUTTONS[action];
  // The swatches show the light or dark the words' own block is drawn in.
  const mode = useCanvasTokenModeAt(
    target.element.closest("[data-nx-node]")?.getAttribute("data-nx-node") ??
      null
  );
  const close = (): void => {
    formatBar.setColouring(null);
    backToWords(target);
  };
  return (
    <WordColourChoices
      action={action}
      custom={state.customColours}
      held={state.selection?.styles?.[property]}
      mode={mode}
      className={`${FORMAT_BAR_CLASS}__choices`}
      onChoose={value => {
        target.session.setStyle?.(property, value);
        close();
      }}
      onClose={close}
    />
  );
}

/** What every button of the bar shares. */
interface ButtonProps {
  readonly action: FormatAction;
  readonly state: FormatBarSnapshot;
  readonly target: FormatTarget;
  readonly tabbable: boolean;
  readonly onFocusHere: () => void;
}

/** The attributes every button of the bar carries. */
function commonOf(props: ButtonProps) {
  return {
    type: "button" as const,
    className: `${FORMAT_BAR_CLASS}__button`,
    tabIndex: props.tabbable ? 0 : -1,
    onMouseDown: keepFocus,
    onFocus: props.onFocusHere,
    "data-format-action": props.action,
  };
}

/** B or I: a mark, said on when the selected words carry it. */
function MarkButton(
  props: ButtonProps & { readonly mark: "bold" | "italic" }
): React.JSX.Element {
  const { mark, state, target } = props;
  const bold = mark === "bold";
  return (
    <button
      {...commonOf(props)}
      aria-label={
        bold ? FORMAT_BAR_WORDS.boldName : FORMAT_BAR_WORDS.italicName
      }
      aria-pressed={state.selection?.[mark] === true}
      aria-keyshortcuts={bold ? "Meta+B Control+B" : "Meta+I Control+I"}
      data-mark={mark}
      onClick={() => target.session.format(mark)}
    >
      {bold ? FORMAT_BAR_WORDS.bold : FORMAT_BAR_WORDS.italic}
    </button>
  );
}

/** Link: opens the address field, said on when the words are a link. */
function LinkButton(props: ButtonProps): React.JSX.Element {
  return (
    <button
      {...commonOf(props)}
      aria-pressed={props.state.selection?.link != null}
      aria-keyshortcuts="Meta+K Control+K"
      onClick={() => formatBar.setLinking(true)}
    >
      {FORMAT_BAR_WORDS.link}
    </button>
  );
}

/**
 * Clear formatting: takes every word format off the selected words. A verb
 * rather than a state, so it is never said on.
 */
function ClearButton(props: ButtonProps): React.JSX.Element {
  return (
    <button
      {...commonOf(props)}
      aria-label={FORMAT_BAR_WORDS.clear}
      onClick={() => props.target.session.clearFormatting?.()}
    >
      {CLEAR_BUTTON_FACE}
    </button>
  );
}

/**
 * "Word style": opens the site's word styles in place of the buttons. Only
 * selected words take one, so with a caret alone it says so and opens
 * nothing; a choice marks the selected words only.
 */
function WordStyleButton(props: ButtonProps): React.JSX.Element {
  const words = props.state.selection;
  const caretOnly = words === null || words.collapsed;
  return (
    <button
      {...commonOf(props)}
      aria-haspopup="menu"
      aria-expanded={props.state.styling}
      aria-disabled={caretOnly ? true : undefined}
      title={caretOnly ? WORD_STYLE_WORDS.selectFirst : undefined}
      onClick={() => {
        if (!caretOnly) formatBar.setStyling(true);
      }}
    >
      {WORD_STYLE_WORDS.wordStyle}
      <ChevronDown aria-hidden="true" size={12} />
    </button>
  );
}

/**
 * The word styles, open in place of the buttons. Escape, or a choice, goes
 * back to the words, with the choice made on them.
 */
function BarWordStyles({
  state,
  target,
}: {
  state: FormatBarSnapshot;
  target: FormatTarget;
}): React.JSX.Element {
  const choices = useWordStyleChoices();
  // Before the list takes the focus (its own effect), so the words' blur is
  // read as moving into the bar rather than as leaving the edit.
  React.useLayoutEffect(() => formatBar.setHoldsFocus(true), []);
  const close = (): void => {
    formatBar.setStyling(false);
    backToWords(target);
  };
  return (
    <WordStyleChoices
      choices={choices}
      current={state.selection?.wordStyles}
      classPrefix={FORMAT_BAR_CLASS}
      onClose={close}
      onChoose={id => {
        target.session.wordStyle?.(id);
        close();
      }}
    />
  );
}

/**
 * H2, H3, bullets, numbers or quote: makes the caret's block that one, said
 * on while it is; pressed again, back to a paragraph.
 */
function BlockButton(
  props: ButtonProps & { readonly block: FormatBlockAction }
): React.JSX.Element {
  const { block, state, target } = props;
  const { face, name } = BLOCK_BUTTON_FACES[block];
  return (
    <button
      {...commonOf(props)}
      aria-label={name}
      aria-pressed={blockIsOn(state.selection, block)}
      onClick={() => target.session.block?.(block)}
    >
      {face}
    </button>
  );
}

/**
 * Text color or Highlight: opens the site's colours, said on while any of the
 * selected words has one.
 */
function ColourButton(
  props: ButtonProps & { readonly colour: WordColourAction }
): React.JSX.Element {
  const { colour, state } = props;
  const { face, name } = WORD_COLOUR_BUTTONS[colour];
  return (
    <button
      {...commonOf(props)}
      aria-label={name}
      aria-pressed={wordColourIsOn(state.selection, colour)}
      aria-expanded={state.colouring === colour}
      onClick={() => formatBar.setColouring(colour)}
    >
      {face}
    </button>
  );
}

/** One button of the bar. */
function ActionButton(props: ButtonProps): React.JSX.Element {
  const { action } = props;
  if (action === "bold" || action === "italic") {
    return <MarkButton {...props} mark={action} />;
  }
  if (action === "link") return <LinkButton {...props} />;
  if (isWordColourAction(action)) {
    return <ColourButton {...props} colour={action} />;
  }
  if (action === "clear") return <ClearButton {...props} />;
  if (action === "wordStyle") return <WordStyleButton {...props} />;
  if (isBlockAction(action)) return <BlockButton {...props} block={action} />;
  return (
    <button
      {...commonOf(props)}
      aria-haspopup="menu"
      aria-expanded={props.state.turning}
      onClick={() => formatBar.setTurning(true)}
    >
      {FORMAT_BAR_WORDS.turnInto}
    </button>
  );
}

/**
 * The notice a change that lost formatting leaves under the passage: what a
 * Text keeps, and the way to Rich text where the host offers it.
 */
function DroppedNotice({
  target,
}: {
  target: FormatTarget;
}): React.JSX.Element {
  const turnInto = useTurnInto(target);
  const custom = useCustomWordColours();
  return (
    <div
      className={FORMAT_NOTICE_CLASS}
      role="status"
      {...{ [CHROME_ATTRIBUTE]: "" }}
      onMouseDown={keepFocus}
    >
      <span>{droppedNote(custom)}</span>
      {turnInto === undefined ? null : (
        <button
          type="button"
          className={`${FORMAT_NOTICE_CLASS}__action`}
          onClick={() => turnInto.run(TURN_INTO_TARGETS["turn-into-rich-text"])}
        >
          {FORMAT_BAR_WORDS.toRichText}
        </button>
      )}
      <button
        type="button"
        className={`${FORMAT_NOTICE_CLASS}__action`}
        onClick={() => formatBar.setDropped(false)}
      >
        {FORMAT_BAR_WORDS.dismiss}
      </button>
    </div>
  );
}

/**
 * The notice's place: just under the passage, in the overlay, and under the
 * toolbar (`clearOf`) where that is where the toolbar is drawn.
 */
function useNoticePlace(
  notice: React.RefObject<HTMLDivElement | null>,
  target: FormatTarget | null,
  shown: boolean,
  clearOf: Rect | null
): Placed | null {
  const [place, setPlace] = React.useState<Placed | null>(null);
  const measure = React.useCallback(() => {
    const element = notice.current;
    setPlace(
      !shown || element === null || target === null
        ? null
        : placeUnder(element, target, clearOf)
    );
  }, [notice, target, shown, clearOf]);
  React.useLayoutEffect(measure, [measure]);
  React.useEffect(() => {
    if (!shown) return;
    return watchCanvasFor(() => notice.current, measure);
  }, [shown, measure, notice]);
  return place;
}

/**
 * Just under the passage, in the overlay; `null` outside this canvas. Where
 * the toolbar is drawn there, as it is below a Text's block, the notice goes
 * under the toolbar instead, so it never covers the text buttons.
 */
function placeUnder(
  element: HTMLElement,
  target: FormatTarget,
  clearOf: Rect | null
): Placed | null {
  const space = overlaySpaceOf(element, CANVAS_ROOT_CLASS);
  if (space === null || !space.root.contains(target.element)) return null;
  const box = space.place(canvasContentRect(target.element, space.root));
  const under = { x: box.x, y: box.y + box.height + GAP_PX };
  if (clearOf === null) return under;
  if (!overlaps({ ...under, ...space.sizeOf(element) }, clearOf)) return under;
  return { x: under.x, y: clearOf.y + clearOf.height + GAP_PX };
}

/**
 * Whether Alt+F10 asked for the toolbar and it has not taken the focus yet.
 * Answered once the toolbar is drawn with the text buttons, so a caret with
 * nothing selected can still reach them.
 */
export function useFocusRequest(request: number): {
  readonly asked: boolean;
  readonly done: () => void;
} {
  const seen = React.useRef(request);
  const [asked, setAsked] = React.useState(false);
  React.useEffect(() => {
    if (request === seen.current) return;
    seen.current = request;
    setAsked(true);
  }, [request]);
  const done = React.useCallback(() => setAsked(false), []);
  return React.useMemo(() => ({ asked, done }), [asked, done]);
}

/**
 * Take the focus to the toolbar's tab stop. The words' blur is told first
 * that the toolbar holds the focus, as moving there is still editing; and
 * told again that it does not when the focus did not arrive.
 */
export function focusBar(element: HTMLElement | null): void {
  const stop = element?.querySelector<HTMLElement>('[tabindex="0"]');
  if (element === null || stop === null || stop === undefined) return;
  formatBar.setHoldsFocus(true);
  stop.focus();
  if (!element.contains(element.ownerDocument.activeElement))
    formatBar.setHoldsFocus(false);
}

/**
 * The focus leaving the toolbar while it holds the text buttons, for `next`,
 * which the caller has found to be outside it and its menu. For another
 * element of the editor's own page it is known at once; across into the
 * canvas frame it is read once it has landed: back in the words is still
 * editing; anywhere else finishes the edit, as leaving the words does.
 * `holds` answers whether the focus is back in the toolbar or its menu by
 * then.
 */
export function leaveBar(
  target: FormatTarget,
  next: EventTarget | null,
  holds: () => boolean
): void {
  const passage = target.element;
  // Moving to another field of the editor: finished NOW, before that field can
  // take the shared editor and supersede the words still unwritten in it.
  if (isElement(next) && next !== passage) {
    formatBar.setHoldsFocus(false);
    target.finish();
    return;
  }
  setTimeout(() => {
    if (holds()) return;
    const inWords =
      passage.ownerDocument.activeElement === passage &&
      passage.ownerDocument.hasFocus();
    formatBar.setHoldsFocus(false);
    if (!inWords) target.finish();
  }, 0);
}

/** Which of the toolbar's stops a text button is, as the toolbar roves. */
export type TextStop = (index: number) => {
  readonly tabbable: boolean;
  readonly onFocusHere: () => void;
};

/**
 * The text half of the block toolbar while a passage is edited: its buttons,
 * or the address field while a link is being made, or the "Turn into" choices
 * or a colour's while they are open, each in place of the buttons. Drawn
 * inside the toolbar, which keeps one tab stop for all its buttons (`stopAt`).
 * While drawn it tells the store so (`FormatBarStore.drawn`).
 */
export function TextControls({
  state,
  target,
  text,
  stopAt,
}: {
  state: FormatBarSnapshot;
  target: FormatTarget;
  text: TextActions;
  stopAt: TextStop;
}): React.JSX.Element {
  // Drawn, so the address field and the choices may open for this passage.
  const passage = target.element;
  React.useLayoutEffect(() => formatBar.drawn(passage), [passage]);
  if (state.linking) return <LinkField state={state} target={target} />;
  if (state.turning && text.turnInto !== undefined) {
    return <TurnChoices target={target} turnInto={text.turnInto} />;
  }
  if (state.styling) return <BarWordStyles state={state} target={target} />;
  if (state.colouring !== null) {
    return (
      <WordColours action={state.colouring} state={state} target={target} />
    );
  }
  return (
    <>
      {text.actions.map((action, index) => {
        const stop = stopAt(index);
        return (
          <ActionButton
            key={action}
            action={action}
            state={state}
            target={target}
            tabbable={stop.tabbable}
            onFocusHere={stop.onFocusHere}
          />
        );
      })}
    </>
  );
}

/**
 * The notice a paste that lost formatting leaves under the passage being
 * edited, drawn in the canvas overlay; nothing while there is none. Kept
 * clear of the toolbar's box, `clearOf`, where one is drawn.
 */
export function FormatNotice({
  clearOf = null,
}: {
  clearOf?: Rect | null;
}): React.JSX.Element | null {
  const state = useFormatBarState();
  if (state.target === null || !state.dropped) return null;
  return <NoticeLayer target={state.target} clearOf={clearOf} />;
}

/** A placed layer's style: kept out of sight until it has a place. */
function placedStyle(placed: Placed | null): React.CSSProperties {
  return {
    left: placed?.x ?? 0,
    top: placed?.y ?? 0,
    visibility: placed === null ? "hidden" : undefined,
  };
}

/** The paste notice's layer, just under the passage. */
function NoticeLayer({
  target,
  clearOf,
}: {
  target: FormatTarget;
  clearOf: Rect | null;
}): React.JSX.Element {
  const notice = React.useRef<HTMLDivElement>(null);
  const place = useNoticePlace(notice, target, true, clearOf);
  return (
    <div
      ref={notice}
      className={`${FORMAT_NOTICE_CLASS}__place`}
      style={placedStyle(place)}
    >
      <DroppedNotice target={target} />
    </div>
  );
}

/**
 * The small toolbar beside selected text: bold, italic, underline, strikethrough, inline code and
 * link, as the field offers them, where the hand already is rather than at the top of a long text.
 *
 * It never takes the focus from the text. It appears as text is selected (not for a caret, and
 * not inside a code block), its buttons refuse the press that would move the focus, so the text
 * keeps it and its selection, and Escape closes it until the selection changes. Alt+F10 moves the
 * focus into it on request, as editors with such a toolbar do; there it is one stop in the tab
 * order with the arrows moving along it, and Escape gives the focus back to the text.
 *
 * Its state is the main toolbar's (`useToolbarState`), handed down, so the two never disagree on
 * what the selection holds.
 *
 * @module components/entries/fields/special/RichTextToolbar/SelectionToolbar
 */
import { $isCodeNode } from "@lexical/code-core";
// The kit's own layer, from the one copy of Radix's layer stack it shares with its popovers and
// dialogs, so Escape and an outside press reach whichever layer is on top.
import { DismissableLayer } from "@nextlyhq/ui";
import {
  $getSelection,
  $isRangeSelection,
  BLUR_COMMAND,
  COMMAND_PRIORITY_LOW,
  KEY_DOWN_COMMAND,
  KEY_ESCAPE_COMMAND,
  mergeRegister,
  type LexicalEditor,
  type TextFormatType,
} from "lexical";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import {
  Bold,
  Code,
  Italic,
  Link,
  Strikethrough,
  Underline,
} from "@admin/components/icons";

import { ToolbarButton } from "./ToolbarButton";
import { scrollerOf } from "./useCaretClearOfToolbar";

export interface SelectionToolbarProps {
  editor: LexicalEditor;
  /** The element the editable surface sits in, which the toolbar is placed against. */
  anchor: HTMLElement | null;
  /** The toolbar stuck above the text: this one is never placed under it. */
  ceilingRef?: RefObject<HTMLElement | null>;
  hasFeature: (feature: string) => boolean;
  formatText: (format: TextFormatType) => void;
  toggleLink: () => void;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrikethrough: boolean;
  isCode: boolean;
  isLink: boolean;
}

/** Space between the selection and the toolbar above it, so it never covers the words. */
const GAP = 8;

/** A selection the toolbar is for, named by its two ends; none for a caret or no selection. */
function selectedRange(): string | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return null;
  if (selection.getTextContent().trim() === "") return null;
  // Code keeps its own formatting: the toolbar's buttons do nothing useful there.
  if ($isCodeNode(selection.anchor.getNode().getTopLevelElement())) return null;
  const { anchor, focus } = selection;
  return `${anchor.key}:${anchor.offset}-${focus.key}:${focus.offset}`;
}

/**
 * Where the toolbar sits against `anchor`: above the selection where it has room there below the
 * highest it may be seen (`ceiling`, the toolbar stuck above the text, and the top of the screen),
 * else below the selection where it has room above the lowest (the field's bottom and the screen's);
 * and where it fits neither, as for a selection running past both, at the edge of what is seen
 * nearest the end the person is moving (`focusTop`). Moved left as far as it needs to stay within
 * the field, whose cards clip it. Hidden while no part of the selection is seen, as when the field
 * has been scrolled away: its buttons would act on words out of sight. None where the browser
 * gives no measure.
 */
function selectionPlace(
  anchor: HTMLElement,
  toolbar: { width: number; height: number },
  ceiling: number
): SelectionPlace | null {
  const range = window.getSelection()?.rangeCount
    ? window.getSelection()!.getRangeAt(0)
    : null;
  if (!range || typeof range.getBoundingClientRect !== "function") return null;
  const box = range.getBoundingClientRect();
  const frame = anchor.getBoundingClientRect();
  // A field with no size has not been laid out (or the browser measures nothing): no place yet.
  if (frame.width === 0 && frame.height === 0) return null;
  // What is seen of the field: within its scrolling area (a dialog's own, or the page), below the
  // toolbar stuck above the text, and on screen. A toolbar above the selection must start below
  // the top of it, and one below the selection must start below that top too (a selection under
  // the stuck toolbar would otherwise put it there) and end above its bottom.
  const port = scrollerOf(anchor);
  const shown =
    port === document.documentElement
      ? { top: 0, bottom: window.innerHeight }
      : port.getBoundingClientRect();
  const visibleTop = Math.max(frame.top, ceiling, shown.top, 0);
  const visibleBottom = Math.min(
    frame.bottom,
    shown.bottom,
    window.innerHeight
  );
  const above = box.top - toolbar.height - GAP;
  const below = box.bottom + GAP;
  const room = Math.max(0, frame.width - toolbar.width);
  const left = Math.min(Math.max(0, box.left - frame.left), room);
  // Nothing of the field or of the selection seen, as when it is scrolled away among others.
  if (
    visibleBottom <= visibleTop ||
    box.bottom <= visibleTop ||
    box.top >= visibleBottom
  ) {
    return { top: 0, left, hidden: true };
  }
  const fits = (at: number) =>
    at >= visibleTop && at + toolbar.height <= visibleBottom;
  const top = fits(above)
    ? above
    : fits(below)
      ? below
      : nearestVisibleEdge(
          focusTop(box.bottom),
          visibleTop,
          visibleBottom,
          toolbar.height
        );
  return { top: top - frame.top, left, hidden: false };
}

/** Where the toolbar sits against the field, and whether it is shown at all. */
interface SelectionPlace {
  top: number;
  left: number;
  hidden: boolean;
}

/**
 * The top of the end of the selection the person is moving, on screen: measured from a caret put
 * there, or `fallback` where the browser gives no measure.
 */
function focusTop(fallback: number): number {
  const selection = window.getSelection();
  if (!selection?.focusNode) return fallback;
  const caret = document.createRange();
  caret.setStart(selection.focusNode, selection.focusOffset);
  caret.collapse(true);
  if (typeof caret.getBoundingClientRect !== "function") return fallback;
  const { top, bottom } = caret.getBoundingClientRect();
  // An empty measure (all zero) is no measure.
  return top === 0 && bottom === 0 ? fallback : top;
}

/**
 * The toolbar's top at the edge of what is seen (between `visibleTop` and `visibleBottom`) nearest
 * `point`, kept inside it whole where it fits.
 */
function nearestVisibleEdge(
  point: number,
  visibleTop: number,
  visibleBottom: number,
  height: number
): number {
  const highest = visibleTop + GAP;
  const lowest = Math.max(highest, visibleBottom - height - GAP);
  return point - visibleTop <= visibleBottom - point ? highest : lowest;
}

/** A button of the toolbar: the feature it needs, and what it shows and does. */
interface SelectionItem {
  feature: string;
  label: string;
  shortcut?: string;
  on: boolean;
  act: () => void;
  icon: JSX.Element;
}

/** The buttons the field offers, in the main toolbar's order. */
function selectionItems(props: SelectionToolbarProps): SelectionItem[] {
  const { formatText, toggleLink } = props;
  const format = (
    feature: TextFormatType,
    label: string,
    on: boolean,
    icon: JSX.Element,
    shortcut?: string
  ): SelectionItem => ({
    feature,
    label,
    on,
    icon,
    shortcut,
    act: () => formatText(feature),
  });
  return [
    format(
      "bold",
      "Bold",
      props.isBold,
      <Bold className="h-4 w-4" />,
      "Ctrl+B"
    ),
    format(
      "italic",
      "Italic",
      props.isItalic,
      <Italic className="h-4 w-4" />,
      "Ctrl+I"
    ),
    format(
      "underline",
      "Underline",
      props.isUnderline,
      <Underline className="h-4 w-4" />,
      "Ctrl+U"
    ),
    format(
      "strikethrough",
      "Strikethrough",
      props.isStrikethrough,
      <Strikethrough className="h-4 w-4" />
    ),
    format("code", "Inline code", props.isCode, <Code className="h-4 w-4" />),
    {
      feature: "link",
      label: "Link",
      shortcut: "Ctrl+K",
      on: props.isLink,
      act: toggleLink,
      icon: <Link className="h-4 w-4" />,
    },
  ].filter(item => props.hasFeature(item.feature));
}

/** The toolbar's buttons as drawn, in order. */
function buttonsOf(toolbar: HTMLElement | null): HTMLButtonElement[] {
  return Array.from(toolbar?.querySelectorAll("button") ?? []);
}

/** Where an arrow, Home or End moves from button `at` of `count`; none for another key. */
function rovingTarget(
  key: string,
  at: number,
  count: number
): number | undefined {
  const moves: Record<string, number> = {
    ArrowRight: (at + 1) % count,
    ArrowLeft: (at - 1 + count) % count,
    Home: 0,
    End: count - 1,
  };
  return moves[key];
}

/**
 * The selection the toolbar is for, and the one Escape or leaving the text closed it for: it
 * opens again for the next selection, never for the one closed. Escape closes it, Alt+F10 moves
 * the focus into it, and leaving the text for anywhere but the toolbar closes it.
 */
function useSelectionToolbarState(
  editor: LexicalEditor,
  toolbarRef: RefObject<HTMLDivElement | null>,
  setActive: (index: number) => void
) {
  const [range, setRange] = useState<string | null>(null);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const open = range !== null && range !== closedFor;
  const openRef = useRef(open);
  openRef.current = open;
  // Set while Alt+F10 moves the focus in, so the text's blur that follows keeps the toolbar.
  const movingIn = useRef(false);
  // The selection last seen, to tell another one from the same one updated again.
  const shownRange = useRef<string | null>(null);

  useEffect(() => {
    const closeShown = () =>
      setClosedFor(editor.getEditorState().read(selectedRange));
    // The editor's own Escape takes the focus out of the text. While the toolbar is open, Escape
    // is the toolbar's (its layer closes it, before the text hears the key), so the editor's is
    // passed over and the text keeps the focus.
    const escape = () => openRef.current;
    const moveIn = (event: globalThis.KeyboardEvent) => {
      if (!openRef.current || !event.altKey || event.key !== "F10")
        return false;
      event.preventDefault();
      setActive(0);
      movingIn.current = true;
      buttonsOf(toolbarRef.current)[0]?.focus();
      movingIn.current = false;
      return true;
    };
    const leave = (event: FocusEvent) => {
      const next = event.relatedTarget;
      const intoToolbar =
        next instanceof Node && Boolean(toolbarRef.current?.contains(next));
      if (!movingIn.current && !intoToolbar) closeShown();
      return false;
    };
    return mergeRegister(
      editor.registerUpdateListener(({ editorState }) => {
        const next = editorState.read(selectedRange);
        // Another selection, a caret among them, ends a dismissal: Escape closes the toolbar
        // for the selection it was pressed on, never for the same words selected again later.
        if (next !== shownRange.current) setClosedFor(null);
        shownRange.current = next;
        setRange(next);
      }),
      editor.registerCommand(KEY_ESCAPE_COMMAND, escape, COMMAND_PRIORITY_LOW),
      editor.registerCommand(KEY_DOWN_COMMAND, moveIn, COMMAND_PRIORITY_LOW),
      editor.registerCommand(BLUR_COMMAND, leave, COMMAND_PRIORITY_LOW)
    );
  }, [editor, toolbarRef, setActive]);

  /** Close it for the selection now shown, giving the focus back to the text where asked. */
  const close = useCallback(
    (returnFocus: boolean) => {
      setClosedFor(current => range ?? current);
      if (!returnFocus) return;
      // The text takes the focus back, then the editor puts its selection back in it.
      editor.getRootElement()?.focus({ preventScroll: true });
      editor.focus();
    },
    [editor, range]
  );

  return { open, range, close };
}

/** Where the toolbar sits: above the selection, measured again as it or the page moves. */
function useSelectionPlace(
  shown: boolean,
  anchor: HTMLElement | null,
  range: string | null,
  toolbarRef: RefObject<HTMLDivElement | null>,
  ceilingRef: RefObject<HTMLElement | null> | undefined
) {
  const [place, setPlace] = useState<SelectionPlace>({
    top: 0,
    left: 0,
    hidden: false,
  });
  useLayoutEffect(() => {
    if (!shown || !anchor) return;
    const measure = () => {
      const next = selectionPlace(
        anchor,
        {
          width: toolbarRef.current?.offsetWidth ?? 0,
          height: toolbarRef.current?.offsetHeight ?? 0,
        },
        ceilingRef?.current?.getBoundingClientRect().bottom ?? 0
      );
      if (next) setPlace(next);
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [shown, anchor, range, toolbarRef, ceilingRef]);
  return place;
}

/** A press that would move the focus, refused so the text keeps it and its selection. */
const keepFocus = (event: MouseEvent<HTMLButtonElement>) =>
  event.preventDefault();

export function SelectionToolbar(
  props: SelectionToolbarProps
): JSX.Element | null {
  const { editor, anchor } = props;
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const { open, range, close } = useSelectionToolbarState(
    editor,
    toolbarRef,
    setActive
  );
  // Escape closes the toolbar alone: from the text the focus stays there, and from the toolbar it
  // goes back to the text. The toolbar is a dismissable layer, as Radix's dialogs are, so of the
  // layers up only the newest hears Escape: a dialog around the field (a relationship's quick
  // edit) stays open with its edits, and the shell's own Escape stands down for a key taken. From
  // the toolbar a button's tooltip may be the newest layer, so its own keys close it too
  // (`onKeyDown`).
  const onEscapeKeyDown = (event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    const target = event.target;
    const inToolbar =
      target instanceof Node && Boolean(toolbarRef.current?.contains(target));
    if (!inToolbar) close(false);
  };
  // A press or a focus elsewhere is the text's and the toolbar's own business (`onBlur`): the
  // layer dismisses nothing for it.
  const keepOpen = (event: Event) => event.preventDefault();
  const place = useSelectionPlace(
    open,
    anchor,
    range,
    toolbarRef,
    props.ceilingRef
  );
  const items = selectionItems(props);
  if (!open || !anchor || items.length === 0) return null;

  // One stop in the tab order; the arrows, Home and End move along it, Escape leaves it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = buttonsOf(toolbarRef.current);
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = rovingTarget(event.key, at, all.length);
    if (to !== undefined) {
      event.preventDefault();
      setActive(to);
      all[to]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };
  const stop = Math.min(active, items.length - 1);
  // The focus leaving its buttons for anywhere but the text, by Tab or a click, closes it and
  // leaves the focus where it went: the text's own blur never hears of a move from here.
  const onBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    const staysNear =
      next instanceof Node &&
      (Boolean(toolbarRef.current?.contains(next)) ||
        Boolean(editor.getRootElement()?.contains(next)));
    if (!staysNear) close(false);
  };

  return createPortal(
    <DismissableLayer
      asChild
      onEscapeKeyDown={onEscapeKeyDown}
      onPointerDownOutside={keepOpen}
      onFocusOutside={keepOpen}
    >
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Format the selected text"
        aria-orientation="horizontal"
        className="absolute z-30 flex items-center gap-0.5 rounded-md border border-border bg-background p-1 shadow-md"
        style={{
          top: place.top,
          left: place.left,
          // Hidden, it is out of the tab order and the accessibility tree too.
          visibility: place.hidden ? "hidden" : undefined,
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      >
        {items.map((item, index) => (
          <ToolbarButton
            key={item.feature}
            onClick={item.act}
            onMouseDown={keepFocus}
            tabIndex={index === stop ? 0 : -1}
            isActive={item.on}
            tooltip={item.label}
            shortcut={item.shortcut}
          >
            {item.icon}
          </ToolbarButton>
        ))}
      </div>
    </DismissableLayer>,
    anchor
  );
}

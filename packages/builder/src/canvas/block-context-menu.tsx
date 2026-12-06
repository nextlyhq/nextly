"use client";

/**
 * The right-click menu over the canvas, and the fourth surface over the block
 * verbs.
 *
 * The keystrokes, the floating toolbar and the command palette were the first
 * three. This one exists because it is where an author looks first — Webflow,
 * Framer, Figma and Gutenberg all put the block verbs on a secondary click, so
 * an editor without one reads as broken rather than as minimal.
 *
 * ## It derives; it does not decide
 *
 * Every question this menu could ask is already answered somewhere:
 *
 * - WHICH verbs, and whether each is available, comes from `toolbarActions` —
 *   the same call the floating bar makes, with the same order and the same
 *   reasons. `builder-commands` states the rule for the palette and it is the
 *   same one here: asking a second time is how a menu comes to offer a verb the
 *   button beside it shows as unavailable.
 * - WHAT each one runs comes from `blockActionRunners`, shared with the palette
 *   so the two cannot bind the same label to different verbs.
 * - WHICH block it acts on is the canvas's selection, which the canvas itself
 *   moves to the block under the pointer before this ever opens.
 *
 * What is left is presentation, which is this module's whole job.
 *
 * ## Labels come from the toolbar, not the palette
 *
 * The palette deliberately says "Duplicate block", because a palette row is
 * read in a list with no context. A context menu is drawn AT the block, like
 * the toolbar, so it takes the toolbar's shorter "Duplicate" for the same
 * reason the toolbar does.
 *
 * ## A disabled verb stays, and says why IN THE MENU
 *
 * The reason is VISIBLE text inside the item, not a `title`. The toolbar can
 * use a tooltip because its buttons stay hoverable; a disabled menu item does
 * not, since the shared item style sets `data-[disabled]:pointer-events-none`
 * — and Radix skips disabled items in keyboard navigation, so there is no
 * route to a tooltip by either input. A `title` there is an explanation that
 * exists in the markup and reaches nobody.
 *
 * `toolbarActions` sets `reason` only for a cause an author can act on — a lock
 * — and leaves self-evident ones unsaid. So an unavailable verb is drawn
 * disabled with its reason rather than removed: a menu that silently omits
 * Delete answers "why can I not delete this" with nothing at all, and the
 * remedy for the one reason it does report is one field away.
 *
 * ## Why the trigger generates no box
 *
 * Radix's trigger renders a `span`, and a span wrapped around the canvas is an
 * inline box holding a block one — it would change the layout of the thing it
 * is meant to be transparent over. `display: contents` makes the wrapper
 * generate no box at all while leaving it in the DOM, which is all this needs:
 * events bubble along the tree rather than along the layout, and Radix anchors
 * a context menu to the pointer's own coordinates rather than to the trigger's
 * rect.
 *
 * Keeping it ABOVE the canvas root, rather than on it, is also what keeps the
 * canvas's drag handlers intact. Radix binds its own pointer handlers for the
 * touch long-press, and the canvas root already carries a full set for
 * dragging; on one element the two would overwrite each other.
 *
 * ## Touch and pen open it by a different route, and act on the same subject
 *
 * Radix opens a long-press from its own 700ms `pointerdown` timer and never
 * dispatches a `contextmenu` event, so the canvas's filtering — which runs on
 * that event — does not see it at all. Left alone, a long press on a block that
 * was not selected opens the PREVIOUS selection's verbs, and Delete among them
 * acts on a block the author is not looking at.
 *
 * The press is therefore NOTED and nothing more. Acting on it would be acting
 * on a contact that has not yet become anything: a press becomes a long press
 * only after 700ms, and most never do — selecting there retargets the
 * inspector and the toolbar every time the author scrolls the canvas with a
 * finger, and Radix's own cancellation on `pointermove` would not put it back.
 *
 * The selection moves when the menu actually OPENS, which is the first moment
 * a long press is known to be one. For a mouse the canvas has already selected
 * by then, on the context event, and the check below makes that a no-op.
 *
 * Rejecting a press aimed at chrome or at text is the canvas's job rather than
 * this one's, and it does it by withholding the event — see its pointer-down
 * rule for why `preventDefault` here would be the wrong instrument.
 *
 * ## What opens it, and what is known about the keyboard
 *
 * Measured in a real browser: a right-click opens it at the pointer, both at
 * scale 1 and under the canvas's CSS `zoom`, and a touch long-press opens it
 * through Radix's own timer.
 *
 * The platform's context-menu key sends a `contextmenu` event from whatever
 * holds focus, so it reaches this by the same path a right-click does —
 * PROVIDED focus is on something inside a block. A block that renders a
 * focusable control is: `core/button` draws an anchor carrying the node marker
 * itself. Focus on the canvas REGION is not, and cannot be: that region is an
 * ancestor of this trigger, so an event from it travels away rather than into
 * it, and there is no block under it to act on either way.
 *
 * That keyboard path is reasoned, not measured. The automation available here
 * cannot generate the event — a synthesised `Shift+F10` produces no
 * `contextmenu` event at all, measured with a capture listener, so it can
 * neither confirm nor refute the behaviour and no claim is made from it.
 *
 * What does not depend on any of it: every verb here is reachable without a
 * pointer regardless, through the keystrokes, the block toolbar's roving tab
 * stop, and the command palette. This is one more route to them, never the
 * only one — which is why blocks that carry no focusable control cost nothing
 * by being unable to open it.
 *
 * @module block-context-menu
 */

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@nextlyhq/ui";
import * as React from "react";

import { ReuseMark } from "../shared/block-icon";
import type { EditorState } from "../store/editor-state";
import type { ReuseFamily } from "../glossary/words";
import { blockActionRunners } from "../shell/builder-commands";
import {
  useBlockActionsContext,
  type BlockActions,
} from "../shell/keyboard-actions";

import { CANVAS_ROOT_CLASS, contextMenuTargetOf } from "./canvas";
import { useCanvasFrame } from "./canvas-frame-context";
import { isElement } from "./dom-kind";
import { useSelectionVerbs } from "./selection-actions";
import { isTurnIntoAction } from "./turn-into-verb";

/**
 * The wrapper's style, hoisted so it is one object rather than one per render.
 *
 * A fresh literal here would give the wrapper a new `style` prop on every
 * render of the canvas, which React writes back to the DOM each time.
 */
const TRANSPARENT_WRAPPER: React.CSSProperties = { display: "contents" };

/** Where the menu's own verbs end and the editor-wide ones would begin. */
const DESTRUCTIVE: ReadonlySet<string> = new Set(["delete"]);

/** A menu entry, which may say the family of what its verb makes. */
interface MenuEntry {
  readonly id: string;
  readonly reason?: string | undefined;
  readonly note?: string | undefined;
  readonly family?: ReuseFamily | undefined;
}

/** The block menu's widest: 288px, so its reasons wrap under their items. */
const BLOCK_MENU_MAX_WIDTH = "288px";

/** The item's layout: stacked under a reason or note, with room for a mark. */
function itemClass(action: MenuEntry): string | undefined {
  const stacked =
    action.reason !== undefined || action.note !== undefined
      ? "flex-col items-start gap-0.5"
      : "";
  const marked = action.family === undefined ? "" : "relative pr-20";
  return `${stacked} ${marked}`.trim() || undefined;
}

/** The id of the mark describing an item, where its verb makes one. */
function familyMarkId(base: string, action: MenuEntry): string | undefined {
  return action.family === undefined ? undefined : `${base}-${action.id}`;
}

/** What the verb makes, at the item's end, beside its first line. */
function ItemFamilyMark({
  id,
  action,
}: {
  id: string | undefined;
  action: MenuEntry;
}): React.JSX.Element | null {
  if (action.family === undefined || id === undefined) return null;
  return (
    <span aria-hidden="true" className="absolute top-1.5 right-2 flex">
      <ReuseMark family={action.family} id={id} />
    </span>
  );
}

/**
 * Which group a verb is drawn in: "Turn into" Text, Rich text or Heading on
 * their own, so they read apart from "Turn into component…"; the other
 * menu-only verbs (the component verbs); and the structural ones.
 */
function groupOf(action: {
  readonly id: string;
  readonly inMenu?: true;
}): "turn-into" | "menu" | "structure" {
  if (isTurnIntoAction(action.id)) return "turn-into";
  return action.inMenu === true ? "menu" : "structure";
}

/**
 * Whether the verb at `index` opens a group: the menu-only verbs after the
 * structural ones, and the "Turn into" verbs, before and after them.
 */
function startsMenuGroup(
  actions: readonly { readonly id: string; readonly inMenu?: true }[],
  index: number
): boolean {
  const here = actions[index];
  const before = actions[index - 1];
  if (here === undefined || before === undefined) return false;
  const [now, then] = [groupOf(here), groupOf(before)];
  if (now === then) return false;
  return now !== "structure" || then === "turn-into";
}

export interface BlockContextMenuProps {
  /** The editor whose selection the verbs act on. */
  editor: EditorState;
  /** The canvas this menu opens over. */
  children: React.ReactNode;
}

export function BlockContextMenu({
  editor,
  children,
}: BlockContextMenuProps): React.JSX.Element {
  const verbs = useBlockActionsContext();
  // Still read directly: what the menu does on OPEN depends on what was clicked
  // relative to the selection, which is a different use from deciding which
  // verbs to offer.
  const { selectedId } = editor;
  const selectedIds = editor.selection.ids;

  const select = editor.select;
  /*
   * What the last press was aimed at, remembered rather than acted on.
   *
   * A ref because nothing renders from it and because the value has to survive
   * from the press to the open without causing a render in between — a state
   * update here would rerender the canvas on every contact.
   */
  const pressedTarget = React.useRef<string | null>(null);
  const canvas = useCanvasFrame();
  const noteTarget = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      /*
       * This wrapper's OWN canvas, which is the outermost one beneath it. A
       * canvas nested inside a block of that canvas is deeper, so it is not
       * what `querySelector` returns — and a block belonging to it is refused
       * here rather than answered for by this menu.
       *
       * A canvas in a frame is not beneath the wrapper in the DOM, only in
       * the component tree, which is how its events reach this handler; it
       * is the outermost canvas in the frame's document.
       */
      const root =
        event.currentTarget.querySelector(`.${CANVAS_ROOT_CLASS}`) ??
        (canvas.frame === null
          ? null
          : (canvas.document?.querySelector(`.${CANVAS_ROOT_CLASS}`) ?? null));
      pressedTarget.current =
        root === null ? null : contextMenuTargetOf(event.target, root);
      /*
       * The menu opens where the press was, read from this event's client
       * coordinates. A press inside the frame reports them in the FRAME's
       * viewport while the menu is drawn in the editor's, so they are carried
       * across here, before the trigger's own handler reads them.
       */
      if (
        canvas.frame !== null &&
        isElement(event.target) &&
        event.target.ownerDocument !== event.currentTarget.ownerDocument
      ) {
        const at = canvas.toHost({ x: event.clientX, y: event.clientY });
        Object.assign(event, { clientX: at.x, clientY: at.y });
      }
    },
    [canvas]
  );
  const opened = React.useCallback(
    (open: boolean) => {
      // CONSUMED, whether or not this is an opening. A value left behind is a
      // value some later opening can read: a keyboard menu key arrives as a
      // context event with no press before it, and would otherwise be answered
      // with whatever the last press happened to be pointing at.
      const id = pressedTarget.current;
      pressedTarget.current = null;
      if (!open || id === null) return;
      // Already chosen means already correct — every route selects through the
      // canvas first — and replacing would drop the rest of a multiple
      // selection the gesture was meant to act on.
      if (selectedIds.includes(id)) return;
      select(id, "replace");
    },
    [select, selectedIds]
  );

  return (
    // Not modal: a modal menu marks the editor around it aria-hidden while its
    // controls stay focusable (axe: aria-hidden-focus). Escape, a click
    // outside and Tab still close it.
    <ContextMenu modal={false} onOpenChange={opened}>
      <ContextMenuTrigger asChild>
        <div
          style={TRANSPARENT_WRAPPER}
          onPointerDown={noteTarget}
          onContextMenu={noteTarget}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      {/*
        Nothing to act on means nothing to draw. The canvas stops the event
        before it reaches the trigger when the pointer was over the background,
        so this is the other route to the same state: a selection that was
        cleared while the menu's own markup still existed.
      */}
      {selectedId === null ? null : (
        <ContextMenuContent
          aria-label="Block actions"
          // Never wider than 288px: a long reason wraps under the verb it
          // explains rather than widening the menu to a sentence. Set on this
          // menu alone, so the shared menu keeps its own width elsewhere.
          style={{ maxWidth: BLOCK_MENU_MAX_WIDTH }}
        >
          <BlockMenuItems editor={editor} verbs={verbs} />
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

/**
 * The menu's items, drawn only while it is open: so the locks are asked about
 * its verbs when it opens, and never merely because a block was selected.
 */
function BlockMenuItems({
  editor,
  verbs,
}: {
  editor: EditorState;
  verbs: BlockActions;
}): React.JSX.Element {
  // The same question the bar asks, asked once, with the locks asked too:
  // the author is about to choose between these, so each is dimmed with the
  // lock's reason where a lock refuses it.
  const { actions, depthMoves } = useSelectionVerbs(editor, true);
  const run = React.useMemo(() => blockActionRunners(verbs), [verbs]);
  const familyId = React.useId();

  /*
   * Move in and Move out, after Move down: the menu's way to every move a
   * Layers drag makes, for an author who does not drag. Run through the same
   * verb as Alt+ArrowRight and Alt+ArrowLeft, which judges the move by the
   * placement rule and the locks and says why when it refuses. Judged by the
   * provider with the position function the move verb runs, component
   * definitions included, so an item is offered exactly when pressing it
   * would move.
   */
  // A verb that can never apply where the block is (Move up on the first
  // block, Select parent at the top level) is left out, so the menu stays
  // short; one that applies but is refused stays, dimmed with its reason.
  const entries = React.useMemo(
    () =>
      actions
        // The depth moves keep their place after Move down even where Move
        // down itself is left out.
        .flatMap(action => {
          const own = { ...action, run: run[action.id] };
          return action.id !== "move-down"
            ? [own]
            : [
                own,
                ...depthMoves.map(move => ({
                  ...move,
                  run: () => verbs.move(move.direction),
                })),
              ];
        })
        .filter(action => action.atEdge !== true),
    [actions, run, verbs, depthMoves]
  );

  return (
    <>
      {entries.map((action, index) => (
        <React.Fragment key={action.id}>
          {DESTRUCTIVE.has(action.id) || startsMenuGroup(entries, index) ? (
            <ContextMenuSeparator />
          ) : null}
          <ContextMenuItem
            disabled={!action.enabled}
            // Stacked once there is a reason, so the explanation sits under
            // the verb rather than running on from it; with room at the end
            // for the mark of what the verb makes.
            className={itemClass(action)}
            onSelect={() => {
              action.run();
            }}
            // What the verb makes, said after its name.
            aria-describedby={familyMarkId(familyId, action)}
          >
            <span>{action.label}</span>
            <ItemFamilyMark
              id={familyMarkId(familyId, action)}
              action={action}
            />
            {action.reason === undefined ? null : (
              // Part of the item's own content, so it is both on screen and
              // in the name the item is announced by. Nothing here stays
              // hoverable or focusable once disabled, so an explanation
              // carried outside the content would reach nobody.
              <span className="text-xs opacity-80">{action.reason}</span>
            )}
            {action.note === undefined || action.reason !== undefined ? null : (
              // What the verb removes, said before it is chosen, where its
              // reason would go: an open verb has no reason to show.
              <span className="text-xs opacity-80">{action.note}</span>
            )}
          </ContextMenuItem>
        </React.Fragment>
      ))}
    </>
  );
}

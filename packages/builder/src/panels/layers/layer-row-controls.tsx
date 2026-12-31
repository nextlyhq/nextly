"use client";

/**
 * A Layers row's controls at its right edge: the eye, the padlock and the
 * ⋯ that opens the row's menu. Each is for the pointer, with a tooltip that
 * says what it does on the live site and the keystroke that does the same.
 *
 * @module layer-row-controls
 */
import { Ellipsis, Eye, EyeOff, Lock, LockOpen } from "lucide-react";
import type * as React from "react";

import { boxInFrameViewport } from "../../canvas/geometry-dom";
import {
  hideOnScreenSize,
  LAYERS_ROW_WORDS,
  showOnScreenSize,
} from "../../glossary/words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import { keyHint } from "../../shell/key-hint";

import { ROW_KEYS, type RowKeyAction } from "./layer-row-actions";
import type { LayerNode } from "./layers";

/** What a row's controls need from the row they sit on. */
export interface RowControlView {
  /** The device the eye acts on, by name ("Mobile"); absent, no eye. */
  readonly deviceName: string | undefined;
  readonly onAct: (id: string, action: RowKeyAction) => void;
  /** Whether the reader's keyboard is Apple's, `null` until known. */
  readonly apple: boolean | null;
}

/**
 * A row control's tooltip: what it does, and the keystroke that does the
 * same from the keyboard, spelled for the reader's keyboard; no keystroke
 * until that is known.
 */
function RowTooltip({
  words,
  keys,
  apple,
  children,
}: {
  words: string;
  /** The keystroke, in the binding grammar; none for a control without one. */
  keys?: string;
  apple: boolean | null;
  children: React.ReactElement;
}): React.JSX.Element {
  const shown =
    keys === undefined || apple === null ? null : keyHint(keys, apple);
  return (
    <ChromeTooltip
      side="top"
      className="flex items-center gap-2"
      content={
        <>
          <span>{words}</span>
          {shown === null ? null : (
            <kbd className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">
              {shown}
            </kbd>
          )}
        </>
      }
    >
      {children}
    </ChromeTooltip>
  );
}

/** What a press on a row control must not also be: a drag, a selection, a rename. */
function rowControlHandlers(): Pick<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "onPointerDown" | "onMouseDown" | "onDoubleClick"
> {
  const stop = (event: React.SyntheticEvent): void => event.stopPropagation();
  return {
    // Neither a drag nor a selection of the row: the press is the action.
    // Nor a focus: the row keeps it, so its keystrokes still reach it.
    onPointerDown: stop,
    onMouseDown: event => event.preventDefault(),
    onDoubleClick: stop,
  };
}

/**
 * A row's eye or padlock. Pointer-only, so it is out of the Tab order and
 * hidden from assistive technology: the keyboard reaches the same verb by its
 * chord and the row's menu, and the row says hidden and locked in words. Its
 * tooltip says what it does on the live site, and its keystroke.
 */
function RowAction({
  id,
  action,
  words,
  pinned,
  view,
  children,
}: {
  id: string;
  action: RowKeyAction;
  words: string;
  /** Shown at rest, not only on hover, because it states something true. */
  pinned: boolean;
  view: RowControlView;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <RowTooltip words={words} keys={ROW_KEYS[action]} apple={view.apple}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="nx-layer-row__action"
        data-action={action}
        {...(pinned ? { "data-pinned": "" } : {})}
        {...rowControlHandlers()}
        onClick={event => {
          event.stopPropagation();
          view.onAct(id, action);
        }}
      >
        {children}
      </button>
    </RowTooltip>
  );
}

/**
 * The row's ⋯: opens the menu a right-click on the row opens, just under
 * the button, by sending the same event a right-click sends, so the two
 * can never offer different verbs. Pointer-only, as the eye and the
 * padlock are: the keyboard opens the menu with the platform's menu key.
 */
function RowMore({ view }: { view: RowControlView }): React.JSX.Element {
  return (
    <RowTooltip words={LAYERS_ROW_WORDS.moreActions} apple={view.apple}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="nx-layer-row__action"
        data-action="more"
        {...rowControlHandlers()}
        onClick={event => {
          event.stopPropagation();
          // Under the button rather than at the click's point: a click with
          // no pointer behind it (assistive technology, a script) carries
          // 0,0, which would open the menu in the window's corner. The
          // button is in the editor's own document, so its own viewport is
          // the one the menu is placed in.
          const button = event.currentTarget;
          const box = boxInFrameViewport(button);
          button.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: box.x,
              clientY: box.y + box.height,
            })
          );
        }}
      >
        <Ellipsis size={14} />
      </button>
    </RowTooltip>
  );
}

/** The row's eye and padlock, at its right edge. */
export function RowActions({
  node,
  view,
}: {
  node: LayerNode;
  view: RowControlView;
}): React.JSX.Element {
  return (
    <span className="nx-layer-row__actions">
      <RowEye node={node} view={view} />
      <RowPadlock node={node} view={view} />
      <RowMore view={view} />
    </span>
  );
}

/**
 * The row's eye. Not on a block a lock holds, which refuses the change, nor
 * on one hidden with the block around it, which is shown again there.
 */
function RowEye({
  node,
  view,
}: {
  node: LayerNode;
  view: RowControlView;
}): React.JSX.Element | null {
  const { deviceName } = view;
  const offered =
    deviceName !== undefined &&
    !node.locked &&
    node.lockedBy === undefined &&
    node.hiddenWith === undefined;
  if (!offered) return null;
  const hidden = node.hiddenHere === true;
  return (
    <RowAction
      id={node.id}
      action="toggle-hidden"
      words={
        hidden ? showOnScreenSize(deviceName) : hideOnScreenSize(deviceName)
      }
      pinned={hidden}
      view={view}
    >
      {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
    </RowAction>
  );
}

/** The row's padlock: the block's own lock; one held from around it is lifted there. */
function RowPadlock({
  node,
  view,
}: {
  node: LayerNode;
  view: RowControlView;
}): React.JSX.Element | null {
  if (node.lockedBy !== undefined) return null;
  return (
    <RowAction
      id={node.id}
      action="toggle-lock"
      words={node.locked ? LAYERS_ROW_WORDS.unlock : LAYERS_ROW_WORDS.lock}
      pinned={node.locked}
      view={view}
    >
      {node.locked ? (
        <Lock size={14} strokeWidth={2.5} />
      ) : (
        <LockOpen size={14} />
      )}
    </RowAction>
  );
}

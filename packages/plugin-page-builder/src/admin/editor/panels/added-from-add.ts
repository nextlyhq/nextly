"use client";

/**
 * A block just added from a panel (Add, or Components), carried to the
 * canvas and to the right panel: the canvas scrolls it into view and
 * outlines it for a moment, and the right panel shows its Content tab.
 *
 * Counted here, by the editor, because the panel that inserts holds neither
 * the canvas nor the right panel. One count reaches both, and it moves on
 * every add, so a block added twice in a row is shown twice. A click and a
 * drop both arrive here: the panel reports either through its `onInsert`.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/panels/added-from-add
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { revealNode } from "@nextlyhq/builder";
import { useCallback, useEffect, useRef, useState } from "react";

/** What the editor holds of the blocks added from a panel. */
export interface AddedFromAdd {
  /**
   * How many blocks have been added from a panel, or `undefined` before the
   * first: the right panel shows Content once for each new count.
   */
  addedFromAdd: number | undefined;
  /** Called by a panel with each block it added. */
  onAddedFromAdd: (node: BlockNode) => void;
}

/**
 * The count of blocks added from a panel, and the reveal of the newest.
 *
 * The reveal waits a frame after the add has drawn, since the block does not
 * exist on the canvas until the insert's render commits, and it is made once
 * per add: a canvas root replaced later (the frame reloading) reveals
 * nothing again.
 *
 * @param canvasRoot - the canvas's root element, where blocks are drawn
 */
export function useAddedFromAdd(canvasRoot: HTMLElement | null): AddedFromAdd {
  const [added, setAdded] = useState<
    { readonly count: number; readonly nodeId: string } | undefined
  >(undefined);
  const onAddedFromAdd = useCallback((node: BlockNode): void => {
    setAdded(previous => ({
      count: (previous?.count ?? 0) + 1,
      nodeId: node.id,
    }));
  }, []);

  const revealed = useRef(0);
  useEffect(() => {
    if (added === undefined || canvasRoot === null) return undefined;
    if (revealed.current === added.count) return undefined;
    const view = canvasRoot.ownerDocument.defaultView;
    if (view === null) return undefined;
    const frame = view.requestAnimationFrame(() => {
      revealed.current = added.count;
      revealNode(canvasRoot, added.nodeId, { outline: true });
    });
    return () => {
      view.cancelAnimationFrame(frame);
    };
  }, [added, canvasRoot]);

  return { addedFromAdd: added?.count, onAddedFromAdd };
}

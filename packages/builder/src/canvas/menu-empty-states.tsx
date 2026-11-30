"use client";

/**
 * A Menu with no links, on the canvas: "No links yet · Add link" over the
 * empty box the block draws where an author is looking. "Add link" selects
 * the Menu and opens the site's link picker from its Content › Links, the
 * one place links are added, so the canvas never holds a second picker.
 *
 * Drawn in the first-add layer, like the chooser, at each box's measured
 * rectangle and kept current by `watchCanvasFor`; the Menu asking its first
 * question is left to the question. Nothing is written to the document: the
 * published page still draws nothing for an empty Menu.
 *
 * @module canvas/menu-empty-states
 */
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { Button } from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import type { EditorState } from "../editor-state";
import type { Rect } from "../geometry";
import { ADD_LINK_ITEM } from "../inspector/content/menu-links-control";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { watchCanvasFor } from "./canvas-geometry-watch";
import { shownRectOf } from "./first-add-choosers";
import { overlaySpaceOf } from "./geometry-dom";

/** What marks an empty Menu's box, as the Menu block draws it. */
const MENU_EMPTY_ATTRIBUTE = "data-nx-menu-empty";

/** The words the empty state says. */
export const MENU_EMPTY_WORDS = {
  empty: "No links yet",
  addLink: "Add link",
} as const;

/** One empty Menu on the canvas, where it is drawn; `null` until laid out. */
interface EmptyMenu {
  readonly nodeId: string;
  readonly rect: Rect | null;
}

/** Every empty Menu the canvas draws, measured in the layer's space. */
function emptyMenusIn(layer: HTMLElement): EmptyMenu[] {
  const root = overlaySpaceOf(layer, CANVAS_ROOT_CLASS)?.root;
  if (root === undefined) return [];
  return [
    ...root.querySelectorAll<HTMLElement>(
      `[${MENU_EMPTY_ATTRIBUTE}][${NODE_ID_ATTRIBUTE}]`
    ),
  ].flatMap(box => {
    const nodeId = box.getAttribute(NODE_ID_ATTRIBUTE) ?? "";
    if (nodeId === "") return [];
    return [{ nodeId, rect: shownRectOf(layer, nodeId)?.rect ?? null }];
  });
}

/** Two rectangles at the same place and size, or both not laid out. */
function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

/** Two lists of empty Menus at the same places. */
function sameMenus(a: readonly EmptyMenu[], b: readonly EmptyMenu[]): boolean {
  return (
    a.length === b.length &&
    a.every((menu, at) => {
      const other = b[at];
      return (
        other !== undefined &&
        other.nodeId === menu.nodeId &&
        sameRect(other.rect, menu.rect)
      );
    })
  );
}

export interface MenuEmptyStatesProps {
  readonly editor: Pick<EditorState, "document" | "select" | "askSetting">;
  /** A block is being dragged: nothing is drawn, so the drag reaches the canvas. */
  readonly hidden?: boolean;
  /** The Menu asking its first question, which draws its own plate. */
  readonly asking?: string | undefined;
}

/** "No links yet · Add link" over each empty Menu on the canvas. */
export function MenuEmptyStates({
  editor,
  hidden = false,
  asking,
}: MenuEmptyStatesProps): React.JSX.Element {
  const layer = React.useRef<HTMLDivElement | null>(null);
  const [menus, setMenus] = React.useState<readonly EmptyMenu[]>([]);
  const measure = React.useCallback(() => {
    const element = layer.current;
    const next = element === null ? [] : emptyMenusIn(element);
    setMenus(current => (sameMenus(current, next) ? current : next));
  }, []);
  React.useLayoutEffect(() => {
    measure();
  }, [measure, editor.document]);
  React.useEffect(() => watchCanvasFor(() => layer.current, measure), [measure]);

  const { select, askSetting } = editor;
  const addLink = (nodeId: string): void => {
    if (askSetting === undefined) {
      select(nodeId);
      return;
    }
    // Selects the Menu, and opens "Add link" in its Content › Links.
    askSetting(nodeId, { tab: "content", id: "links", item: ADD_LINK_ITEM });
  };

  return (
    <div ref={layer} className="nx-menu-empty">
      {hidden
        ? null
        : menus
            .filter(menu => menu.nodeId !== asking)
            .map(menu => (
              <div
                key={menu.nodeId}
                className="nx-menu-empty__plate"
                data-menu-empty={menu.nodeId}
                // Off screen until measured, so nothing is reached that the
                // author cannot see.
                style={
                  menu.rect === null
                    ? { visibility: "hidden", left: 0, top: 0 }
                    : {
                        left: menu.rect.x,
                        top: menu.rect.y,
                        width: menu.rect.width,
                        minHeight: menu.rect.height,
                      }
                }
                // A press on the plate's own text selects the Menu, as a
                // press on the block does; its button stays its own.
                onClick={event => {
                  event.stopPropagation();
                  select(menu.nodeId);
                }}
                onPointerDown={event => event.stopPropagation()}
              >
                <span className="nx-menu-empty__words">
                  {MENU_EMPTY_WORDS.empty}
                </span>
                <span className="nx-menu-empty__dot" aria-hidden="true">
                  ·
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="nx-menu-empty__add"
                  onClick={event => {
                    event.stopPropagation();
                    addLink(menu.nodeId);
                  }}
                >
                  <Plus aria-hidden="true" />
                  {MENU_EMPTY_WORDS.addLink}
                </Button>
              </div>
            ))}
    </div>
  );
}
